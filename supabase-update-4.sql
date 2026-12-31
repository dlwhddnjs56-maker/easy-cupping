-- 팀 커핑 노트 · 업데이트 4 (팀 링크: 누르면 팀원으로 다시 인식)
-- Supabase > SQL Editor 에 통째로 붙여 넣고 Run. 여러 번 실행해도 안전하고, 저장된 세션과 점수는 지우지 않습니다.
-- 팀 링크의 암호는 이때 자동으로 만들어지고, 다시 실행해도 바뀌지 않습니다.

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
