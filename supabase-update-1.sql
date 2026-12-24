-- 팀 커핑 노트 · 업데이트 1 (타이머, 지난 세션 팀 공개)
-- Supabase > SQL Editor 에 통째로 붙여 넣고 Run. 여러 번 실행해도 안전하고, 저장된 세션과 점수는 지우지 않습니다.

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
