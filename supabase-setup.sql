-- 팀 커핑 노트 · Supabase 설정 SQL
-- Supabase 화면 왼쪽 메뉴 SQL Editor 에 이 파일 내용을 통째로 붙여 넣고 Run 을 누르세요.
-- 맨 아래 '진행자 비밀번호' 한 줄만 직접 바꿔서 실행합니다. (그 줄은 GitHub에 올리지 않습니다)
-- 여러 번 실행해도 안전하도록 만들었습니다.

-- ===== 1. 표(테이블) =====
create table if not exists public.sessions (
  id          text primary key default substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
  code        text not null unique,
  host        uuid not null default auth.uid(),
  title       text not null default '',
  date        text not null default '',
  mode        text not null default 'desc' check (mode in ('desc', 'aff', 'cls')),
  purpose     text not null default '',
  ity         boolean not null default true,
  samples     jsonb not null default '[]'::jsonb,
  revealed    boolean not null default false,
  info_shown  boolean not null default false,
  created_at  timestamptz not null default now()
);

-- 원두 정보(블라인드)는 따로 보관: 진행자가 공개하기 전에는 참가자에게 아예 전송되지 않습니다.
create table if not exists public.sample_info (
  sid   text primary key references public.sessions(id) on delete cascade,
  info  jsonb not null default '{}'::jsonb
);

create table if not exists public.members (
  sid        text not null references public.sessions(id) on delete cascade,
  uid        uuid not null,
  name       text not null check (char_length(name) between 1 and 20),
  joined_at  timestamptz not null default now(),
  primary key (sid, uid)
);

create table if not exists public.responses (
  sid  text not null,
  uid  uuid not null,
  s    jsonb not null default '{}'::jsonb check (pg_column_size(s) < 200000),
  at   bigint,
  primary key (sid, uid),
  foreign key (sid, uid) references public.members(sid, uid) on delete cascade
);

-- 웹에 노출되지 않는 비공개 영역: 진행자 비밀번호, 코드 입력 실패 기록
create schema if not exists private;
create table if not exists private.settings (key text primary key, value text not null);
create table if not exists private.attempts (uid uuid not null, kind text not null, at timestamptz not null default now());
revoke all on schema private from public, anon, authenticated;
revoke all on all tables in schema private from public, anon, authenticated;

-- ===== 2. 보안 규칙에서 쓰는 도우미 함수 =====
create or replace function public.is_member(p_sid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members where sid = p_sid and uid = auth.uid());
$$;
create or replace function public.is_host(p_sid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.sessions where id = p_sid and host = auth.uid());
$$;
create or replace function public.is_revealed(p_sid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select revealed from public.sessions where id = p_sid), false);
$$;
create or replace function public.is_info_shown(p_sid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select info_shown from public.sessions where id = p_sid), false);
$$;

-- ===== 3. 테이블 보안 규칙(RLS) =====
alter table public.sessions    enable row level security;
alter table public.sample_info enable row level security;
alter table public.members     enable row level security;
alter table public.responses   enable row level security;

-- 로그인 안 한 접속(anon)은 아무것도 못 하게
revoke all on public.sessions, public.sample_info, public.members, public.responses from anon;
-- 참가자(익명 로그인 = authenticated)도 필요한 것만
revoke all on public.sessions, public.sample_info, public.members, public.responses from authenticated;
grant select, delete on public.sessions to authenticated;
grant update (title, date, samples, revealed, info_shown, purpose, ity) on public.sessions to authenticated;
grant select, insert, update, delete on public.sample_info to authenticated;
grant select on public.members to authenticated;
grant select, insert, update on public.responses to authenticated;

drop policy if exists sess_read   on public.sessions;
drop policy if exists sess_update on public.sessions;
drop policy if exists sess_delete on public.sessions;
create policy sess_read   on public.sessions for select to authenticated using (host = auth.uid() or public.is_member(id));
create policy sess_update on public.sessions for update to authenticated using (host = auth.uid()) with check (host = auth.uid());
create policy sess_delete on public.sessions for delete to authenticated using (host = auth.uid());
-- 세션 만들기는 아래 create_session 함수(진행자 비밀번호 확인)로만 가능합니다.

drop policy if exists info_read  on public.sample_info;
drop policy if exists info_write on public.sample_info;
create policy info_read  on public.sample_info for select to authenticated
  using (public.is_host(sid) or (public.is_member(sid) and public.is_info_shown(sid)));
create policy info_write on public.sample_info for all to authenticated
  using (public.is_host(sid)) with check (public.is_host(sid));

drop policy if exists mem_read on public.members;
create policy mem_read on public.members for select to authenticated using (public.is_member(sid) or public.is_host(sid));
-- 참여는 아래 join_session 함수(세션 코드 확인)로만 가능합니다.

drop policy if exists resp_read   on public.responses;
drop policy if exists resp_insert on public.responses;
drop policy if exists resp_update on public.responses;
-- 내 평가는 항상, 남의 평가는 진행자이거나 결과가 공개된 뒤에만 보입니다.
create policy resp_read on public.responses for select to authenticated
  using (uid = auth.uid() or public.is_host(sid) or (public.is_member(sid) and public.is_revealed(sid)));
create policy resp_insert on public.responses for insert to authenticated
  with check (uid = auth.uid() and public.is_member(sid));
create policy resp_update on public.responses for update to authenticated
  using (uid = auth.uid()) with check (uid = auth.uid() and public.is_member(sid));

-- ===== 4. 세션 만들기 / 코드로 참여하기 =====
create or replace function public.create_session(p_pass text, p_name text, p_session jsonb, p_info jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_pass text; v_code text; v_id text; v_name text := left(trim(coalesce(p_name, '')), 20);
begin
  if auth.uid() is null then return '{"error":"login"}'; end if;
  if (select count(*) from private.attempts where uid = auth.uid() and at > now() - interval '1 hour') >= 10 then
    return '{"error":"too_many"}';
  end if;
  select value into v_pass from private.settings where key = 'host_pass';
  if v_pass is null or coalesce(p_pass, '') <> v_pass then
    insert into private.attempts(uid, kind) values (auth.uid(), 'pass');
    return '{"error":"bad_pass"}';
  end if;
  if v_name = '' then return '{"error":"bad_name"}'; end if;
  loop
    v_code := lpad((floor(random() * 1000000))::int::text, 6, '0');
    exit when not exists (select 1 from public.sessions where code = v_code);
  end loop;
  insert into public.sessions (code, host, title, date, mode, purpose, ity, samples)
  values (v_code, auth.uid(),
          left(coalesce(p_session->>'title', ''), 80),
          left(coalesce(p_session->>'date', ''), 20),
          case when p_session->>'mode' in ('aff', 'cls') then p_session->>'mode' else 'desc' end,
          left(coalesce(p_session->>'purpose', ''), 60),
          coalesce((p_session->>'ity')::boolean, true),
          coalesce(p_session->'samples', '[]'::jsonb))
  returning id into v_id;
  insert into public.sample_info (sid, info) values (v_id, coalesce(p_info, '{}'::jsonb));
  insert into public.members (sid, uid, name) values (v_id, auth.uid(), v_name);
  return jsonb_build_object('id', v_id, 'code', v_code);
end $$;

create or replace function public.join_session(p_code text, p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id text; v_name text := left(trim(coalesce(p_name, '')), 20);
begin
  if auth.uid() is null then return '{"error":"login"}'; end if;
  if v_name = '' then return '{"error":"bad_name"}'; end if;
  if (select count(*) from private.attempts where uid = auth.uid() and at > now() - interval '1 hour') >= 10 then
    return '{"error":"too_many"}';
  end if;
  select id into v_id from public.sessions where code = trim(coalesce(p_code, ''));
  if v_id is null then
    insert into private.attempts(uid, kind) values (auth.uid(), 'code');
    return '{"error":"bad_code"}';
  end if;
  insert into public.members (sid, uid, name) values (v_id, auth.uid(), v_name)
  on conflict (sid, uid) do update set name = excluded.name;
  return jsonb_build_object('id', v_id);
end $$;

revoke execute on function public.create_session(text, text, jsonb, jsonb) from public, anon;
revoke execute on function public.join_session(text, text) from public, anon;
revoke execute on function public.is_member(text), public.is_host(text), public.is_revealed(text), public.is_info_shown(text) from public, anon;
grant execute on function public.create_session(text, text, jsonb, jsonb) to authenticated;
grant execute on function public.join_session(text, text) to authenticated;
grant execute on function public.is_member(text), public.is_host(text), public.is_revealed(text), public.is_info_shown(text) to authenticated;

-- ===== 5. 실시간 반영 =====
do $$
declare t text;
begin
  foreach t in array array['sessions', 'sample_info', 'members', 'responses'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ===== 6. 타이머, 지난 세션 팀 공개 (supabase-update-1.sql 과 같은 내용) =====
-- 1. 모두가 같이 보는 타이머
alter table public.sessions add column if not exists timer_at bigint;
alter table public.sessions add column if not exists timer_acc bigint not null default 0;
grant update (timer_at, timer_acc) on public.sessions to authenticated;

create or replace function public.server_ms() returns bigint
language sql volatile security definer set search_path = '' as $$
  select (extract(epoch from clock_timestamp()) * 1000)::bigint;
$$;

-- 2. 팀원 명단: 링크나 코드로 한 번이라도 참여한 기기
create table if not exists private.team (uid uuid primary key, at timestamptz not null default now());
alter table private.team enable row level security;
revoke all on private.team from public, anon, authenticated;
insert into private.team (uid) select distinct uid from public.members on conflict do nothing;

create or replace function private.add_team() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.team (uid) values (new.uid) on conflict do nothing;
  return new;
end $$;
drop trigger if exists members_add_team on public.members;
create trigger members_add_team after insert on public.members for each row execute function private.add_team();

create or replace function public.is_team() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.team where uid = auth.uid());
$$;

revoke execute on function public.is_team(), public.server_ms() from public, anon;
grant execute on function public.is_team(), public.server_ms() to authenticated;

-- 3. 결과가 공개된 세션은 팀원 모두 읽기만 가능 (점수 입력은 여전히 참여자만)
drop policy if exists sess_read on public.sessions;
create policy sess_read on public.sessions for select to authenticated
  using (host = auth.uid() or public.is_member(id) or (revealed and public.is_team()));

drop policy if exists info_read on public.sample_info;
create policy info_read on public.sample_info for select to authenticated
  using (public.is_host(sid) or (public.is_info_shown(sid)
    and (public.is_member(sid) or (public.is_revealed(sid) and public.is_team()))));

drop policy if exists mem_read on public.members;
create policy mem_read on public.members for select to authenticated
  using (public.is_member(sid) or public.is_host(sid) or (public.is_revealed(sid) and public.is_team()));

drop policy if exists resp_read on public.responses;
create policy resp_read on public.responses for select to authenticated
  using (uid = auth.uid() or public.is_host(sid)
    or (public.is_revealed(sid) and (public.is_member(sid) or public.is_team())));

-- ===== 업데이트 2: 공개하면 점수 잠금, 새 참여 마감, 진행자 권한 되찾기 =====
-- 1. 결과를 공개한 동안에는 점수를 넣거나 고칠 수 없음 (공개를 끄면 다시 고칠 수 있음)
drop policy if exists resp_insert on public.responses;
drop policy if exists resp_update on public.responses;
create policy resp_insert on public.responses for insert to authenticated
  with check (uid = auth.uid() and public.is_member(sid) and not public.is_revealed(sid));
create policy resp_update on public.responses for update to authenticated
  using (uid = auth.uid() and not public.is_revealed(sid))
  with check (uid = auth.uid() and public.is_member(sid) and not public.is_revealed(sid));

-- 2. 결과를 공개한 세션에는 새로 참여할 수 없음 (이미 참여한 사람과 기존 팀원은 결과 보기 가능)
create or replace function public.join_session(p_code text, p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id text; v_rev boolean; v_name text := left(trim(coalesce(p_name, '')), 20);
begin
  if auth.uid() is null then return '{"error":"login"}'; end if;
  if v_name = '' then return '{"error":"bad_name"}'; end if;
  if (select count(*) from private.attempts where uid = auth.uid() and at > now() - interval '1 hour') >= 10 then
    return '{"error":"too_many"}';
  end if;
  select id, revealed into v_id, v_rev from public.sessions where code = trim(coalesce(p_code, ''));
  if v_id is null then
    insert into private.attempts(uid, kind) values (auth.uid(), 'code');
    return '{"error":"bad_code"}';
  end if;
  if v_rev and not public.is_member(v_id) then
    if public.is_team() then return jsonb_build_object('id', v_id); end if;
    return '{"error":"closed"}';
  end if;
  insert into public.members (sid, uid, name) values (v_id, auth.uid(), v_name)
  on conflict (sid, uid) do update set name = excluded.name;
  return jsonb_build_object('id', v_id);
end $$;

-- 3. 휴대폰이나 브라우저를 바꾼 진행자가 비밀번호로 권한을 되찾음 (예전 기기의 권한은 사라짐)
create or replace function public.claim_host(p_code text, p_pass text, p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_pass text; v_id text; v_rev boolean; v_name text := left(trim(coalesce(p_name, '')), 20);
begin
  if auth.uid() is null then return '{"error":"login"}'; end if;
  if v_name = '' then return '{"error":"bad_name"}'; end if;
  if (select count(*) from private.attempts where uid = auth.uid() and at > now() - interval '1 hour') >= 10 then
    return '{"error":"too_many"}';
  end if;
  select value into v_pass from private.settings where key = 'host_pass';
  if v_pass is null or coalesce(p_pass, '') <> v_pass then
    insert into private.attempts(uid, kind) values (auth.uid(), 'pass');
    return '{"error":"bad_pass"}';
  end if;
  select id, revealed into v_id, v_rev from public.sessions where code = trim(coalesce(p_code, ''));
  if v_id is null then
    insert into private.attempts(uid, kind) values (auth.uid(), 'code');
    return '{"error":"bad_code"}';
  end if;
  update public.sessions set host = auth.uid() where id = v_id;
  if v_rev then
    insert into private.team (uid) values (auth.uid()) on conflict do nothing;
  else
    insert into public.members (sid, uid, name) values (v_id, auth.uid(), v_name) on conflict (sid, uid) do nothing;
  end if;
  return jsonb_build_object('id', v_id);
end $$;

revoke execute on function public.join_session(text, text), public.claim_host(text, text, text) from public, anon;
grant execute on function public.join_session(text, text), public.claim_host(text, text, text) to authenticated;

-- ===== 7. 진행자 비밀번호 (세션을 만들 때만 필요) =====
-- 아래 '여기에-비밀번호' 를 원하는 비밀번호로 바꾼 뒤 실행하세요. 나중에 바꿀 때도 이 줄만 다시 실행하면 됩니다.
insert into private.settings (key, value) values ('host_pass', '여기에-비밀번호')
on conflict (key) do update set value = excluded.value;

-- ===== 업데이트 3: 한 번이라도 참여한 사람은 비밀번호 없이 세션 만들기 =====
-- 1. 비밀번호 없이 만들 수 있는 사람인지 화면에서 확인
create or replace function public.can_open() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_team();
$$;

-- 2. 세션 만들기: 참여한 적이 있으면 비밀번호를 묻지 않음
create or replace function public.create_session(p_pass text, p_name text, p_session jsonb, p_info jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_pass text; v_code text; v_id text; v_name text := left(trim(coalesce(p_name, '')), 20);
begin
  if auth.uid() is null then return '{"error":"login"}'; end if;
  if not public.is_team() then
    if (select count(*) from private.attempts where uid = auth.uid() and at > now() - interval '1 hour') >= 10 then
      return '{"error":"too_many"}';
    end if;
    select value into v_pass from private.settings where key = 'host_pass';
    if v_pass is null or coalesce(p_pass, '') <> v_pass then
      insert into private.attempts(uid, kind) values (auth.uid(), 'pass');
      return '{"error":"bad_pass"}';
    end if;
  end if;
  if v_name = '' then return '{"error":"bad_name"}'; end if;
  loop
    v_code := lpad((floor(random() * 1000000))::int::text, 6, '0');
    exit when not exists (select 1 from public.sessions where code = v_code);
  end loop;
  insert into public.sessions (code, host, title, date, mode, purpose, ity, samples)
  values (v_code, auth.uid(),
          left(coalesce(p_session->>'title', ''), 80),
          left(coalesce(p_session->>'date', ''), 20),
          case when p_session->>'mode' in ('aff', 'cls') then p_session->>'mode' else 'desc' end,
          left(coalesce(p_session->>'purpose', ''), 60),
          coalesce((p_session->>'ity')::boolean, true),
          coalesce(p_session->'samples', '[]'::jsonb))
  returning id into v_id;
  insert into public.sample_info (sid, info) values (v_id, coalesce(p_info, '{}'::jsonb));
  insert into public.members (sid, uid, name) values (v_id, auth.uid(), v_name);
  return jsonb_build_object('id', v_id, 'code', v_code);
end $$;

revoke execute on function public.can_open(), public.create_session(text, text, jsonb, jsonb) from public, anon;
grant execute on function public.can_open(), public.create_session(text, text, jsonb, jsonb) to authenticated;

-- ===== 업데이트 4: 팀 링크 =====
insert into private.settings (key, value)
values ('team_code', substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))
on conflict (key) do nothing;

-- 1. 팀원만 팀 링크의 암호를 볼 수 있음
create or replace function public.team_code() returns text
language sql stable security definer set search_path = '' as $$
  select value from private.settings where key = 'team_code' and public.is_team();
$$;

-- 2. 팀 링크로 들어온 사람을 팀원으로 등록 (지난 결과 보기, 세션 만들기)
create or replace function public.join_team(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  if auth.uid() is null then return '{"error":"login"}'; end if;
  if public.is_team() then return '{"ok":true}'; end if;
  if (select count(*) from private.attempts where uid = auth.uid() and at > now() - interval '1 hour') >= 10 then
    return '{"error":"too_many"}';
  end if;
  select value into v_code from private.settings where key = 'team_code';
  if v_code is null or coalesce(p_code, '') <> v_code then
    insert into private.attempts(uid, kind) values (auth.uid(), 'code');
    return '{"error":"bad_team"}';
  end if;
  insert into private.team (uid) values (auth.uid()) on conflict do nothing;
  return '{"ok":true}';
end $$;

revoke execute on function public.team_code(), public.join_team(text) from public, anon;
grant execute on function public.team_code(), public.join_team(text) to authenticated;
