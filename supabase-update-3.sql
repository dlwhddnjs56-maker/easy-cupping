-- 팀 커핑 노트 · 업데이트 3 (한 번이라도 참여한 사람은 비밀번호 없이 세션 만들기)
-- Supabase > SQL Editor 에 통째로 붙여 넣고 Run. 여러 번 실행해도 안전하고, 저장된 세션과 점수는 지우지 않습니다.
-- 진행자 비밀번호는 바뀌지 않습니다. 한 번도 참여하지 않은 사람은 지금처럼 비밀번호가 필요합니다.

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
