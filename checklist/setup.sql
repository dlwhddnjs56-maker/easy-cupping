-- 카페 체크리스트 · Supabase 설정 SQL (구조만)
-- 커핑 앱의 표는 건드리지 않습니다. 이름이 모두 chk_ 로 시작합니다.
-- 여러 번 실행해도 안전합니다. 업무 목록, 직원 이름, 비밀번호는 이 파일에 넣지 않습니다(공개 저장소).

create schema if not exists private;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ===== 1. 표 ===== (private 은 웹에서 직접 읽거나 쓸 수 없는 영역)
create table if not exists private.chk_meta (
  one    boolean primary key default true check (one),
  ver    bigint not null default 1,                                   -- 업무, 직원, 휴무일이 바뀔 때마다 1씩 증가
  start  date not null default (now() at time zone 'Asia/Seoul')::date, -- 이날부터 미실시를 표시
  store_pass   text,
  manager_pass text
);
insert into private.chk_meta (one) values (true) on conflict do nothing;

create table if not exists private.chk_devices (
  hash  text primary key,
  at    timestamptz not null default now(),
  manager_until timestamptz
);
create table if not exists private.chk_attempts (at timestamptz not null default now(), kind text not null);

create table if not exists private.chk_tasks (
  id    text primary key check (char_length(id) between 1 and 40),
  sort  numeric not null default 0,
  data  jsonb not null check (pg_column_size(data) < 20000)
);
create table if not exists private.chk_staff (name text primary key check (char_length(name) between 1 and 12), sort int not null default 0);
create table if not exists private.chk_holidays (day date primary key, name text not null default '휴무');
-- 빨간날은 앱이 계산합니다. 여기에는 직접 넣은 휴무일과, 빨간날이지만 영업하는 날(open)만 둡니다.
alter table private.chk_holidays add column if not exists open boolean not null default false;
alter table private.chk_holidays add column if not exists made date not null default (now() at time zone 'Asia/Seoul')::date;

-- 체크 기록: 고치거나 지우지 않고 계속 쌓기만 합니다. 마지막 기록이 현재 상태이고, 앞의 기록은 수정 이력이 됩니다.
create table if not exists private.chk_events (
  seq    bigint generated always as identity primary key,
  id     uuid not null unique,
  task   text not null,
  title  text not null default '',
  due    date not null,                     -- 원래 하기로 한 날
  day    date not null,                     -- 실제로 한 날
  kind   text not null check (kind in ('d', 'w', 'o')),   -- 일일, 주간, 하루짜리
  act    text not null check (act in ('done', 'na', 'undo')),
  names  text[] not null default '{}',
  at     timestamptz not null,              -- 누른 시각
  mgr    boolean not null default false,    -- 매니저가 수정한 기록
  src    text not null default 'app',
  got    timestamptz not null default now() -- 서버에 도착한 시각
);
create index if not exists chk_events_due on private.chk_events (kind, due);
create index if not exists chk_events_day on private.chk_events (day);
create index if not exists chk_events_key on private.chk_events (task, due, at desc);

alter table private.chk_meta     enable row level security;
alter table private.chk_devices  enable row level security;
alter table private.chk_attempts enable row level security;
alter table private.chk_tasks    enable row level security;
alter table private.chk_staff    enable row level security;
alter table private.chk_holidays enable row level security;
alter table private.chk_events   enable row level security;
revoke all on schema private from public, anon, authenticated;
revoke all on private.chk_meta, private.chk_devices, private.chk_attempts, private.chk_tasks,
  private.chk_staff, private.chk_holidays, private.chk_events from public, anon, authenticated;

-- ===== 2. 안에서만 쓰는 함수 =====
-- Supabase는 앱에서 온 요청의 WHERE 없는 UPDATE/DELETE를 거절하므로 한 줄짜리 표에도 조건을 붙입니다.
create or replace function private.chk_hash(p text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(coalesce(p, ''), 'sha256'), 'hex');
$$;
create or replace function private.chk_set_pass(p_which text, p_new text) returns void
language plpgsql set search_path = '' as $$
begin
  if p_new is null or p_new like '여기에%' then raise exception '비밀번호를 정해서 적어 주세요'; end if;
  if p_which = 'store' then
    if char_length(p_new) < 6 then raise exception '매장 비밀번호는 6자 이상이어야 합니다'; end if;
    update private.chk_meta set store_pass = extensions.crypt(p_new, extensions.gen_salt('bf')) where one;
  elsif p_which = 'manager' then
    if char_length(p_new) < 4 then raise exception '매니저 비밀번호는 4자 이상이어야 합니다'; end if;
    update private.chk_meta set manager_pass = extensions.crypt(p_new, extensions.gen_salt('bf')) where one;
  else raise exception 'which';
  end if;
end $$;
create or replace function private.chk_dev(p_token text) returns private.chk_devices
language sql stable set search_path = '' as $$
  select d from private.chk_devices d where d.hash = private.chk_hash(p_token);
$$;
create or replace function private.chk_ev(e private.chk_events) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('id', e.id, 's', e.seq, 'k', e.task, 't', e.title, 'due', e.due, 'day', e.day, 'kind', e.kind,
    'act', e.act, 'names', to_jsonb(e.names), 'at', (extract(epoch from e.at) * 1000)::bigint, 'mgr', e.mgr, 'src', e.src);
$$;
revoke all on function private.chk_hash(text), private.chk_set_pass(text, text), private.chk_dev(text),
  private.chk_ev(private.chk_events) from public, anon, authenticated;

-- ===== 3. 앱이 부르는 함수 =====
-- 기기 등록: 매장 비밀번호가 맞으면 이 기기 전용 열쇠를 돌려줍니다. 서버에는 열쇠의 해시만 남깁니다.
create or replace function public.chk_join(p_pass text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v text; k text;
begin
  if (select count(*) from private.chk_attempts where kind = 'store' and at > now() - interval '10 minutes') >= 20 then
    return '{"error":"too_many"}';
  end if;
  select store_pass into v from private.chk_meta;
  if v is null then return '{"error":"no_pass"}'; end if;
  if extensions.crypt(coalesce(p_pass, ''), v) <> v then
    delete from private.chk_attempts where at < now() - interval '1 day';
    insert into private.chk_attempts (kind) values ('store');
    return '{"error":"bad_pass"}';
  end if;
  k := encode(extensions.gen_random_bytes(24), 'hex');
  insert into private.chk_devices (hash) values (private.chk_hash(k));
  return jsonb_build_object('token', k);
end $$;

-- 매니저 모드: 10분 동안 켜집니다. 비밀번호를 비우면 끕니다.
create or replace function public.chk_manager(p_token text, p_pass text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare d private.chk_devices; v text; u timestamptz := now() + interval '10 minutes';
begin
  d := private.chk_dev(p_token);
  if d.hash is null then return '{"error":"device"}'; end if;
  if p_pass is null then
    update private.chk_devices set manager_until = null where hash = d.hash;
    return '{"mgr":0}';
  end if;
  if (select count(*) from private.chk_attempts where kind = 'manager' and at > now() - interval '10 minutes') >= 10 then
    return '{"error":"too_many"}';
  end if;
  select manager_pass into v from private.chk_meta;
  if v is null then return '{"error":"no_pass"}'; end if;
  if extensions.crypt(p_pass, v) <> v then
    insert into private.chk_attempts (kind) values ('manager');
    return '{"error":"bad_pass"}';
  end if;
  update private.chk_devices set manager_until = u where hash = d.hash;
  return jsonb_build_object('mgr', (extract(epoch from u) * 1000)::bigint);
end $$;

-- 바뀐 것만 받아 가기
create or replace function public.chk_pull(p_token text, p_ver bigint, p_seq bigint, p_from date, p_wfrom date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d private.chk_devices; m private.chk_meta; ev jsonb; mx bigint; n int; r jsonb;
begin
  d := private.chk_dev(p_token);
  if d.hash is null then return '{"error":"device"}'; end if;
  select * into m from private.chk_meta;
  select coalesce(jsonb_agg(private.chk_ev(x::private.chk_events) order by x.seq), '[]'), max(x.seq), count(*) into ev, mx, n
  from (select * from private.chk_events e where e.seq > coalesce(p_seq, 0)
        and (e.kind = 'o' or (e.kind = 'd' and e.day >= p_from) or (e.kind = 'w' and (e.due >= p_wfrom or e.day >= p_wfrom)))
        order by e.seq limit 1500) x;
  r := jsonb_build_object('now', (extract(epoch from clock_timestamp()) * 1000)::bigint, 'ver', m.ver, 'start', m.start,
    'ev', ev, 'seq', coalesce(mx, p_seq, 0), 'more', n = 1500,
    'mgr', case when d.manager_until > now() then (extract(epoch from d.manager_until) * 1000)::bigint else 0 end);
  if p_ver is distinct from m.ver then
    r := r || jsonb_build_object('cfg', jsonb_build_object(
      'tasks', (select coalesce(jsonb_agg(t.data || jsonb_build_object('id', t.id, 'sort', t.sort) order by t.sort, t.id), '[]') from private.chk_tasks t),
      'staff', (select coalesce(jsonb_agg(s.name order by s.sort, s.name), '[]') from private.chk_staff s),
      'off',   (select coalesce(jsonb_agg(jsonb_build_array(h.day, h.name, h.open, h.made) order by h.day), '[]') from private.chk_holidays h)));
  end if;
  return r;
end $$;

-- 지난 기록 조회
create or replace function public.chk_range(p_token text, p_kind text, p_from date, p_to date, p_seq bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d private.chk_devices; ev jsonb; mx bigint; n int;
begin
  d := private.chk_dev(p_token);
  if d.hash is null then return '{"error":"device"}'; end if;
  select coalesce(jsonb_agg(private.chk_ev(x::private.chk_events) order by x.seq), '[]'), max(x.seq), count(*) into ev, mx, n
  from (select * from private.chk_events e where e.seq > coalesce(p_seq, 0) and e.kind = p_kind
        and (e.due between p_from and p_to or e.day between p_from and p_to) order by e.seq limit 1500) x;
  return jsonb_build_object('ev', ev, 'seq', coalesce(mx, 0), 'more', n = 1500);
end $$;

-- 체크 올리기. 지난 날짜 기록은 매니저 모드에서만 바꿀 수 있습니다.
create or replace function public.chk_push(p_token text, p_events jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare d private.chk_devices; e jsonb; is_mgr boolean; ok jsonb := '[]'; no jsonb := '[]'; why text;
  v_id uuid; v_task text; v_due date; v_day date; v_kind text; v_act text; v_at timestamptz; v_names text[]; last private.chk_events;
begin
  d := private.chk_dev(p_token);
  if d.hash is null then return '{"error":"device"}'; end if;
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 300 then return '{"error":"bad"}'; end if;
  is_mgr := coalesce(d.manager_until > now(), false);
  perform pg_advisory_xact_lock(770231);  -- 순서대로 저장해야 받아 갈 때 빠지지 않습니다
  for e in select * from jsonb_array_elements(p_events) loop
    why := null;
    begin
      v_id := (e->>'id')::uuid; v_task := left(e->>'k', 40); v_due := (e->>'due')::date; v_day := (e->>'day')::date;
      v_kind := e->>'kind'; v_act := e->>'act'; v_at := to_timestamp((e->>'at')::numeric / 1000);
      v_names := array(select left(trim(x), 12) from jsonb_array_elements_text(coalesce(e->'names', '[]')) x where trim(x) <> '' limit 8);
      if v_id is null or v_task is null or v_due is null or v_day is null or v_at is null
         or v_kind is null or v_act is null or v_kind not in ('d', 'w', 'o') or v_act not in ('done', 'na', 'undo')
         or (v_act <> 'undo' and cardinality(v_names) = 0) then why := 'bad';
      elsif not exists (select 1 from private.chk_tasks where id = v_task) then why := 'task';
      end if;
    exception when others then why := 'bad';
    end;
    if why is null and not exists (select 1 from private.chk_events where id = v_id) then
      if v_at > now() + interval '10 minutes' or v_day > (now() at time zone 'Asia/Seoul')::date then why := 'date';
      elsif not is_mgr then
        if v_day <> (v_at at time zone 'Asia/Seoul')::date or v_at < now() - interval '14 days'
           or v_due > v_day + 14 or (v_kind = 'd' and v_due < v_day) or (v_kind = 'w' and v_due < v_day - 35) then why := 'date';
        else
          select * into last from private.chk_events where task = v_task and due = v_due order by at desc, seq desc limit 1;
          if last.id is not null and last.act <> 'undo' and last.day <> v_day then why := 'locked'; end if;
        end if;
      end if;
      if why is null then
        insert into private.chk_events (id, task, title, due, day, kind, act, names, at, mgr)
        values (v_id, v_task, left(coalesce(e->>'t', ''), 80), v_due, v_day, v_kind, v_act, v_names, v_at,
                is_mgr and v_day <> (v_at at time zone 'Asia/Seoul')::date);
      end if;
    end if;
    if why is null then ok := ok || jsonb_build_array(e->>'id');
    else no := no || jsonb_build_array(jsonb_build_object('id', e->>'id', 'why', why)); end if;
  end loop;
  return jsonb_build_object('ok', ok, 'no', no);
end $$;

-- 업무, 직원, 휴무일 저장
create or replace function public.chk_save(p_token text, p_kind text, p_row jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare d private.chk_devices; is_mgr boolean; x jsonb; v bigint; u timestamptz := now() + interval '10 minutes';
begin
  d := private.chk_dev(p_token);
  if d.hash is null then return '{"error":"device"}'; end if;
  is_mgr := coalesce(d.manager_until > now(), false);
  if p_kind = 'tasks' then
    if jsonb_typeof(p_row) <> 'array' or jsonb_array_length(p_row) = 0 then return '{"error":"bad"}'; end if;
    for x in select * from jsonb_array_elements(p_row) loop
      -- 직원은 기타 탭의 하루짜리 업무만 새로 추가할 수 있습니다
      if not is_mgr and (x->>'b' is distinct from 'e1' or x->>'once' is null or x->>'ended' is not null
         or exists (select 1 from private.chk_tasks where id = x->>'id')) then return '{"error":"manager"}'; end if;
      if coalesce(trim(x->>'t'), '') = '' or coalesce(x->>'id', '') = '' then return '{"error":"bad"}'; end if;
      insert into private.chk_tasks (id, sort, data) values (x->>'id', coalesce((x->>'sort')::numeric, 0), x - 'id' - 'sort')
      on conflict (id) do update set sort = excluded.sort, data = excluded.data;
    end loop;
  elsif not is_mgr then return '{"error":"manager"}';
  elsif p_kind = 'staff' then
    delete from private.chk_staff where true;
    insert into private.chk_staff (name, sort)
      select left(trim(n), 12), min(o) from jsonb_array_elements_text(p_row) with ordinality q(n, o) where trim(n) <> '' group by 1;
  elsif p_kind = 'off' then
    insert into private.chk_holidays (day, name, open) values ((p_row->>'day')::date, left(coalesce(nullif(trim(p_row->>'name'), ''), '휴무'), 20), coalesce((p_row->>'open')::boolean, false))
    on conflict (day) do update set name = excluded.name, open = excluded.open;
  elsif p_kind = 'off_del' then delete from private.chk_holidays where day = (p_row->>'day')::date;
  elsif p_kind in ('pass_store', 'pass_manager') then
    if char_length(coalesce(p_row->>'new', '')) < (case when p_kind = 'pass_store' then 6 else 4 end) then return '{"error":"short"}'; end if;
    perform private.chk_set_pass(substr(p_kind, 6), p_row->>'new');
    if p_kind = 'pass_store' then delete from private.chk_devices where hash <> d.hash; end if;  -- 다른 기기는 새 비밀번호로 다시 등록
  else return '{"error":"bad"}';
  end if;
  update private.chk_meta set ver = ver + 1 where one returning ver into v;
  if is_mgr then update private.chk_devices set manager_until = u where hash = d.hash; end if;
  return jsonb_build_object('ver', v, 'mgr', case when is_mgr then (extract(epoch from u) * 1000)::bigint else 0 end);
end $$;

revoke execute on function public.chk_join(text), public.chk_manager(text, text), public.chk_pull(text, bigint, bigint, date, date),
  public.chk_range(text, text, date, date, bigint), public.chk_push(text, jsonb), public.chk_save(text, text, jsonb) from public;
grant execute on function public.chk_join(text), public.chk_manager(text, text), public.chk_pull(text, bigint, bigint, date, date),
  public.chk_range(text, text, date, date, bigint), public.chk_push(text, jsonb), public.chk_save(text, text, jsonb) to anon, authenticated;
notify pgrst, 'reload schema';
