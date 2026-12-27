-- 팀 커핑 노트 · 업데이트 2 (공개하면 점수 잠금, 새 참여 마감, 진행자 권한 되찾기)
-- Supabase > SQL Editor 에 통째로 붙여 넣고 Run. 여러 번 실행해도 안전하고, 저장된 세션과 점수는 지우지 않습니다.
-- 진행자 비밀번호는 바뀌지 않습니다.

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
