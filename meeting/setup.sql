-- 회의록 앱 Supabase 설정
-- 새 Supabase 프로젝트의 SQL Editor에 전체를 붙여 넣고 Run 하세요.
-- 바꿀 곳은 맨 아래 "스케줄러" 부분의 프로젝트 주소 두 군데뿐입니다.
-- 여러 번 실행해도 안전합니다.

-- ─────────────────────────────────────────────
-- 1. 표(테이블)
-- ─────────────────────────────────────────────

-- 내 설정: 보내는 사람 이름, 용어집, 자동 발송 여부
create table if not exists public.settings (
  owner       uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  sender_name text not null default '',
  glossary    text not null default '',
  auto_send   boolean not null default false,
  updated_at  timestamptz not null default now()
);

-- 참석자 주소록 (회의를 만들 때 입력한 사람이 자동 저장됨)
create table if not exists public.contacts (
  id           bigint generated always as identity primary key,
  owner        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name         text not null default '',
  email        text not null,
  last_used_at timestamptz not null default now(),
  unique (owner, email)
);

-- 회의
-- status 흐름: recording → uploaded → submitting → transcribing → transcribed
--             → summarizing → review → sending → sent   (실패 시 error)
create table if not exists public.meetings (
  id               uuid primary key default gen_random_uuid(),
  owner            uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title            text not null,
  started_at       timestamptz not null default now(),
  ended_at         timestamptz,
  attendees        jsonb not null default '[]'::jsonb,
  status           text not null default 'recording'
                   check (status in ('recording','uploaded','submitting','transcribing','transcribed',
                                     'summarizing','review','sending','sent','error')),
  error            text,
  retry_status     text,
  speaker_names    jsonb not null default '{}'::jsonb,
  minutes          jsonb,
  attempts         int not null default 0,
  locked_until     timestamptz,
  sent_at          timestamptz,
  sent_to          jsonb,
  audio_deleted_at timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists meetings_owner_created_idx on public.meetings (owner, created_at desc);
create index if not exists meetings_status_idx on public.meetings (status);

-- 녹음 구간. 녹음이 끊겼다가 이어지면 구간이 하나 더 생김
create table if not exists public.meeting_segments (
  meeting_id uuid not null references public.meetings (id) on delete cascade,
  seg        int not null,
  offset_ms  bigint not null default 0,
  mime       text not null,
  status     text not null default 'recording'
             check (status in ('recording','submitted','done','failed')),
  stt_token  text,
  transcript jsonb,
  error      text,
  primary key (meeting_id, seg)
);

-- updated_at 자동 갱신
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

drop trigger if exists meetings_touch on public.meetings;
create trigger meetings_touch before update on public.meetings
for each row execute function public.touch_updated_at();

drop trigger if exists settings_touch on public.settings;
create trigger settings_touch before update on public.settings
for each row execute function public.touch_updated_at();

-- ─────────────────────────────────────────────
-- 2. 권한: 로그인한 본인 자료만 보고 고칠 수 있음
-- ─────────────────────────────────────────────
alter table public.settings         enable row level security;
alter table public.contacts         enable row level security;
alter table public.meetings         enable row level security;
alter table public.meeting_segments enable row level security;

revoke all on public.settings, public.contacts, public.meetings, public.meeting_segments from anon;
grant select, insert, update, delete on public.settings, public.contacts, public.meetings, public.meeting_segments to authenticated;

drop policy if exists settings_own on public.settings;
create policy settings_own on public.settings for all to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));

drop policy if exists contacts_own on public.contacts;
create policy contacts_own on public.contacts for all to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));

drop policy if exists meetings_own on public.meetings;
create policy meetings_own on public.meetings for all to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));

drop policy if exists segments_own on public.meeting_segments;
create policy segments_own on public.meeting_segments for all to authenticated
  using (exists (select 1 from public.meetings m where m.id = meeting_id and m.owner = (select auth.uid())))
  with check (exists (select 1 from public.meetings m where m.id = meeting_id and m.owner = (select auth.uid())));

-- ─────────────────────────────────────────────
-- 3. 녹음 파일 보관함 (비공개). 경로: 사용자ID/회의ID/구간/조각
-- ─────────────────────────────────────────────
insert into storage.buckets (id, name, public)
values ('recordings', 'recordings', false)
on conflict (id) do nothing;

drop policy if exists rec_insert on storage.objects;
create policy rec_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'recordings' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists rec_select on storage.objects;
create policy rec_select on storage.objects for select to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists rec_update on storage.objects;
create policy rec_update on storage.objects for update to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists rec_delete on storage.objects;
create policy rec_delete on storage.objects for delete to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ─────────────────────────────────────────────
-- 4. 스케줄러: 1분마다 처리 대기 중인 회의가 있으면 서버 함수를 깨움.
--    휴대폰 앱을 닫아도 정리가 진행되게 하는 장치입니다.
--    아래 두 줄의 https://여기에-프로젝트주소.supabase.co 를 내 프로젝트 주소로 바꾸세요.
-- ─────────────────────────────────────────────
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.schedule(
  'meeting-worker',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://여기에-프로젝트주소.supabase.co/functions/v1/meeting',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{"action": "tick"}'::jsonb
  )
  where exists (
    select 1 from public.meetings
    where status in ('uploaded','submitting','transcribing','transcribed','summarizing','sending')
  );
  $$
);

-- 매일 새벽 4시(한국 시간)에 보관 기간이 지난 녹음 파일 삭제. 회의록 글은 남습니다.
select cron.schedule(
  'meeting-cleanup',
  '0 19 * * *',
  $$
  select net.http_post(
    url := 'https://여기에-프로젝트주소.supabase.co/functions/v1/meeting',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{"action": "cleanup"}'::jsonb
  );
  $$
);
