-- ============================================================================
-- StartCheck 로컬 해커톤 빌더 v5 마이그레이션 (Supabase Free Tier)
-- ============================================================================
-- 적용 방법:
-- 1. Supabase 대시보드 > SQL Editor > New query
-- 2. 이 파일 전체를 붙여넣고 Run 클릭
-- 3. 하단의 관리자 등록(INSERT INTO public.admin_users ...) 주석을 참고해
--    Supabase Auth에서 생성한 운영자 계정을 화이트리스트에 등록하세요.
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;

-- ----------------------------------------------------------------------------
-- 1. 테이블 확장 (기존 행 호환을 위해 신규 컬럼은 모두 nullable 또는 default 지정)
-- ----------------------------------------------------------------------------
alter table public.teams
  add column if not exists school text,
  add column if not exists section_updated_at jsonb not null default '{}'::jsonb;

-- phone 컬럼은 student_code 모드 호환을 위해 NOT NULL 해제
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'team_members'
      and column_name = 'phone' and is_nullable = 'NO'
  ) then
    alter table public.team_members alter column phone drop not null;
  end if;
end $$;

alter table public.team_members
  add column if not exists student_code text,
  add column if not exists pin_hash text,
  add column if not exists pin_fail_count integer not null default 0,
  add column if not exists pin_locked_until timestamptz,
  add column if not exists privacy_agreed_at timestamptz,
  add column if not exists session_token_hash text;

create index if not exists idx_team_members_student_code
  on public.team_members (team_id, student_code);

create index if not exists idx_team_members_session_hash
  on public.team_members (team_id, id, session_token_hash);

-- ----------------------------------------------------------------------------
-- 2. 관리자 화이트리스트 테이블 (Supabase Auth 이메일/비밀번호 연동)
-- ----------------------------------------------------------------------------
create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text unique,
  note text default '',
  created_at timestamptz not null default now()
);

alter table public.admin_users enable row level security;

drop policy if exists "admin_users_select_self" on public.admin_users;
create policy "admin_users_select_self"
  on public.admin_users for select
  to authenticated
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 3. 내부 보안/검증 헬퍼 함수 (모든 SECURITY DEFINER에 search_path 고정)
-- ----------------------------------------------------------------------------
create or replace function public.is_admin_user()
returns boolean
language sql
stable
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1 from public.admin_users
    where user_id = auth.uid()
  );
$$;

create or replace function public._hash_token(p_token text)
returns text
language sql
immutable
security definer
set search_path = public, extensions
as $$
  select encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex');
$$;

create or replace function public._gen_session_token()
returns text
language sql
volatile
security definer
set search_path = public, extensions
as $$
  select encode(extensions.gen_random_bytes(32), 'hex');
$$;

create or replace function public._hash_pin(p_pin text)
returns text
language sql
volatile
security definer
set search_path = public, extensions
as $$
  select extensions.crypt(p_pin, extensions.gen_salt('bf', 8));
$$;

create or replace function public._verify_pin(p_pin text, p_hash text)
returns boolean
language sql
immutable
security definer
set search_path = public, extensions
as $$
  select p_hash is not null and extensions.crypt(coalesce(p_pin, ''), p_hash) = p_hash;
$$;

create or replace function public._sanitize_member(p_m public.team_members)
returns jsonb
language sql
immutable
set search_path = public, extensions
as $$
  select jsonb_build_object(
    'id', p_m.id,
    'team_id', p_m.team_id,
    'display_name', p_m.display_name,
    'phone', p_m.phone,
    'student_code', p_m.student_code,
    'school', p_m.school,
    'role', p_m.role,
    'joined_at', p_m.joined_at,
    'privacy_agreed_at', p_m.privacy_agreed_at,
    'has_pin', (p_m.pin_hash is not null),
    'pin_fail_count', p_m.pin_fail_count,
    'pin_locked_until', p_m.pin_locked_until
  );
$$;

create or replace function public._assert_member_session(
  p_team_id uuid,
  p_member_id uuid,
  p_session_token text
)
returns public.team_members
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_member public.team_members%rowtype;
begin
  if p_team_id is null or p_member_id is null or trim(coalesce(p_session_token, '')) = '' then
    raise exception '로그인 세션이 없습니다. 다시 로그인해 주세요.';
  end if;

  select * into v_member
  from public.team_members
  where id = p_member_id
    and team_id = p_team_id
    and session_token_hash = public._hash_token(p_session_token)
  limit 1;

  if not found then
    raise exception '세션이 만료되었거나 다른 기기에서 재로그인되었습니다. 다시 로그인해 주세요.';
  end if;

  return v_member;
end;
$$;

-- 기존 트리거/헬퍼 함수들도 search_path 고정으로 안전하게 재정의
create or replace function public.check_team_member_limit()
returns trigger
language plpgsql
set search_path = public, extensions
as $$
begin
  if (select count(*) from public.team_members where team_id = new.team_id) >= 5 then
    raise exception '팀원은 리더 포함 최대 5명까지만 등록할 수 있습니다.';
  end if;
  return new;
end;
$$;

create or replace function public.touch_teams_updated_at()
returns trigger
language plpgsql
set search_path = public, extensions
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.verify_approval_code(input_code text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1 from public.approval_codes
    where upper(code) = upper(trim(coalesce(input_code, '')))
      and is_revoked = false
      and expires_at > now()
  );
$$;

create or replace function public.generate_team_share_code()
returns text
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  candidate text;
  i integer;
begin
  loop
    candidate := 'TEAM-';
    for i in 1..4 loop
      candidate := candidate || substr(chars, 1 + floor(random() * length(chars))::int, 1);
    end loop;
    exit when not exists (select 1 from public.teams where share_code = candidate);
  end loop;
  return candidate;
end;
$$;

-- ----------------------------------------------------------------------------
-- 4. RLS 잠금: anon의 테이블 직접 SELECT/INSERT/UPDATE/DELETE 전면 차단
-- ----------------------------------------------------------------------------
alter table public.approval_codes enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;

drop policy if exists "public_all_approval_codes" on public.approval_codes;
drop policy if exists "public_all_teams" on public.teams;
drop policy if exists "public_all_team_members" on public.team_members;

revoke all on table public.approval_codes, public.teams, public.team_members from anon;
revoke all on table public.approval_codes, public.teams, public.team_members from public;
grant select, insert, update, delete on table public.approval_codes, public.teams, public.team_members to authenticated;

drop policy if exists "admin_all_approval_codes" on public.approval_codes;
create policy "admin_all_approval_codes"
  on public.approval_codes for all
  to authenticated
  using (public.is_admin_user())
  with check (public.is_admin_user());

drop policy if exists "admin_all_teams" on public.teams;
create policy "admin_all_teams"
  on public.teams for all
  to authenticated
  using (public.is_admin_user())
  with check (public.is_admin_user());

drop policy if exists "admin_all_team_members" on public.team_members;
create policy "admin_all_team_members"
  on public.team_members for all
  to authenticated
  using (public.is_admin_user())
  with check (public.is_admin_user());

-- 구버전 비보안 RPC(세션 토큰 없는 구 시그니처) 차단
revoke execute on function public.create_team_with_leader(text, text, text, text, text) from anon, authenticated, public;
revoke execute on function public.join_team_by_share_code(text, text, text, text) from anon, authenticated, public;
revoke execute on function public.update_team_name(uuid, uuid, text) from anon, authenticated, public;
revoke execute on function public.save_team_project(uuid, uuid, jsonb) from anon, authenticated, public;
revoke execute on function public.get_team_session(uuid, uuid) from anon, authenticated, public;
revoke execute on function public.transfer_team_leader(uuid, uuid) from anon, authenticated, public;
revoke execute on function public.expire_approval_code_now(text) from anon, authenticated, public;
revoke execute on function public.extend_approval_code(text, integer) from anon, authenticated, public;

-- ----------------------------------------------------------------------------
-- 5. 참가자 RPC: 새 팀 생성 (PIN 4자리 + 개인정보 동의 + 세션 토큰 발급)
-- ----------------------------------------------------------------------------
create or replace function public.create_team(
  p_approval_code text,
  p_team_name text,
  p_display_name text,
  p_identifier text,
  p_identifier_mode text default 'student_code',
  p_school text default '',
  p_pin text default '',
  p_privacy_agreed boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_code public.approval_codes%rowtype;
  v_team public.teams%rowtype;
  v_member public.team_members%rowtype;
  v_clean_name text := trim(coalesce(p_display_name, ''));
  v_clean_ident text := trim(coalesce(p_identifier, ''));
  v_clean_school text := trim(coalesce(p_school, ''));
  v_clean_team text := trim(coalesce(p_team_name, ''));
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_mode text := case when p_identifier_mode = 'phone' then 'phone' else 'student_code' end;
  v_token text;
begin
  if not coalesce(p_privacy_agreed, false) then
    return jsonb_build_object('ok', false, 'error', '개인정보 수집·이용에 동의해 주세요.');
  end if;
  if v_clean_name = '' or v_clean_ident = '' or v_clean_school = '' then
    return jsonb_build_object('ok', false, 'error', '이름, 학교, ' || case when v_mode = 'phone' then '전화번호' else '학번(또는 닉네임)' end || '을 모두 입력해 주세요.');
  end if;
  if v_clean_pin !~ '^\d{4}$' then
    return jsonb_build_object('ok', false, 'error', '개인 PIN은 숫자 4자리로 입력해 주세요.');
  end if;

  select * into v_code
  from public.approval_codes
  where upper(code) = upper(trim(coalesce(p_approval_code, '')))
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'error', '존재하지 않는 승인코드입니다.');
  end if;
  if v_code.is_revoked then
    return jsonb_build_object('ok', false, 'error', '폐기된 승인코드입니다. 운영자에게 문의해 주세요.');
  end if;
  if v_code.expires_at <= now() then
    return jsonb_build_object('ok', false, 'error', '유효기간이 만료된 승인코드입니다.');
  end if;

  if v_clean_team = '' then
    v_clean_team := v_clean_name || ' 팀';
  end if;

  v_token := public._gen_session_token();

  insert into public.teams (name, share_code, approval_code, school)
  values (v_clean_team, public.generate_team_share_code(), v_code.code, v_clean_school)
  returning * into v_team;

  insert into public.team_members (
    team_id, display_name, phone, student_code, school, role,
    pin_hash, pin_fail_count, pin_locked_until, privacy_agreed_at, session_token_hash
  )
  values (
    v_team.id,
    v_clean_name,
    case when v_mode = 'phone' then v_clean_ident else null end,
    case when v_mode = 'student_code' then v_clean_ident else null end,
    v_clean_school,
    'leader',
    public._hash_pin(v_clean_pin),
    0,
    null,
    now(),
    public._hash_token(v_token)
  )
  returning * into v_member;

  update public.teams
  set leader_member_id = v_member.id
  where id = v_team.id
  returning * into v_team;

  return jsonb_build_object(
    'ok', true,
    'session_token', v_token,
    'team', to_jsonb(v_team),
    'member', public._sanitize_member(v_member),
    'members', coalesce((
      select jsonb_agg(public._sanitize_member(tm) order by (tm.role = 'leader') desc, tm.joined_at asc)
      from public.team_members tm where tm.team_id = v_team.id
    ), '[]'::jsonb),
    'approval', jsonb_build_object(
      'code', v_code.code,
      'memo', v_code.memo,
      'expires_at', v_code.expires_at,
      'is_revoked', v_code.is_revoked
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6. 참가자 RPC: 공유코드 합류 / 기존 멤버 PIN 로그인 (5회 오류 시 5분 잠금)
--    ※ 오류 카운트 영속화를 위해 예외 대신 { ok: false, ... } 반환
-- ----------------------------------------------------------------------------
create or replace function public.join_team(
  p_share_code text,
  p_display_name text,
  p_identifier text,
  p_identifier_mode text default 'student_code',
  p_school text default '',
  p_pin text default '',
  p_privacy_agreed boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_team public.teams%rowtype;
  v_code public.approval_codes%rowtype;
  v_member public.team_members%rowtype;
  v_clean_name text := trim(coalesce(p_display_name, ''));
  v_clean_ident text := trim(coalesce(p_identifier, ''));
  v_clean_school text := trim(coalesce(p_school, ''));
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_mode text := case when p_identifier_mode = 'phone' then 'phone' else 'student_code' end;
  v_token text;
  v_fails integer;
  v_locked timestamptz;
  v_pin_set boolean := false;
  v_cnt integer;
begin
  if v_clean_name = '' or v_clean_ident = '' or v_clean_school = '' then
    return jsonb_build_object('ok', false, 'error', '이름, 학교, ' || case when v_mode = 'phone' then '전화번호' else '학번(또는 닉네임)' end || '을 모두 입력해 주세요.');
  end if;
  if v_clean_pin !~ '^\d{4}$' then
    return jsonb_build_object('ok', false, 'error', '개인 PIN은 숫자 4자리로 입력해 주세요.');
  end if;

  select * into v_team
  from public.teams
  where upper(share_code) = upper(trim(coalesce(p_share_code, '')))
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'error', '일치하는 팀 공유코드를 찾을 수 없습니다.');
  end if;
  if v_team.is_blocked then
    return jsonb_build_object('ok', false, 'error', '현재 접근이 차단된 팀입니다. 운영자에게 문의해 주세요.');
  end if;

  select * into v_code from public.approval_codes where code = v_team.approval_code limit 1;
  if not found or v_code.is_revoked or v_code.expires_at <= now() then
    return jsonb_build_object('ok', false, 'error', '이 팀의 승인코드가 만료되었거나 폐기되었습니다.');
  end if;

  -- 기존 팀원 매칭 (모드에 따라 student_code 또는 phone 비교)
  if v_mode = 'phone' then
    select * into v_member
    from public.team_members
    where team_id = v_team.id
      and display_name = v_clean_name
      and regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') = regexp_replace(v_clean_ident, '[^0-9]', '', 'g')
    limit 1;
  else
    select * into v_member
    from public.team_members
    where team_id = v_team.id
      and display_name = v_clean_name
      and lower(trim(coalesce(student_code, phone, ''))) = lower(v_clean_ident)
    limit 1;
  end if;

  v_token := public._gen_session_token();

  if found then
    -- 잠금 상태 확인
    if v_member.pin_locked_until is not null and v_member.pin_locked_until > now() then
      return jsonb_build_object(
        'ok', false,
        'code', 'PIN_LOCKED',
        'locked_until', v_member.pin_locked_until,
        'error', 'PIN 5회 연속 오류로 5분간 잠겼습니다. 잠시 후 다시 시도하거나 운영자에게 PIN 초기화를 요청하세요.'
      );
    end if;

    -- 기존 행(pin_hash IS NULL) 또는 어드민 PIN 초기화 직후: 최초 PIN 신규 설정 허용
    if v_member.pin_hash is null then
      if not coalesce(p_privacy_agreed, false) and v_member.privacy_agreed_at is null then
        return jsonb_build_object('ok', false, 'error', '개인정보 수집·이용에 동의해 주세요.');
      end if;
      v_pin_set := true;
      update public.team_members
      set pin_hash = public._hash_pin(v_clean_pin),
          pin_fail_count = 0,
          pin_locked_until = null,
          school = v_clean_school,
          student_code = case when v_mode = 'student_code' then v_clean_ident else student_code end,
          phone = case when v_mode = 'phone' then v_clean_ident else phone end,
          privacy_agreed_at = coalesce(privacy_agreed_at, now()),
          session_token_hash = public._hash_token(v_token)
      where id = v_member.id
      returning * into v_member;
    else
      -- 기존 PIN 검증 (실패 시 DB 내부에서만 fail_count 증가 및 5회 시 5분 잠금)
      if not public._verify_pin(v_clean_pin, v_member.pin_hash) then
        v_fails := coalesce(v_member.pin_fail_count, 0) + 1;
        v_locked := case when v_fails >= 5 then now() + interval '5 minutes' else null end;
        update public.team_members
        set pin_fail_count = v_fails,
            pin_locked_until = v_locked
        where id = v_member.id;

        if v_fails >= 5 then
          return jsonb_build_object(
            'ok', false,
            'code', 'PIN_LOCKED',
            'fail_count', v_fails,
            'locked_until', v_locked,
            'error', 'PIN을 5회 틀려 5분간 잠겼습니다. 운영자에게 PIN 초기화를 요청하세요.'
          );
        end if;
        return jsonb_build_object(
          'ok', false,
          'code', 'PIN_MISMATCH',
          'fail_count', v_fails,
          'error', '개인 PIN 4자리가 일치하지 않습니다. (' || v_fails || '/5회 오류)'
        );
      end if;

      update public.team_members
      set pin_fail_count = 0,
          pin_locked_until = null,
          school = v_clean_school,
          privacy_agreed_at = coalesce(privacy_agreed_at, case when coalesce(p_privacy_agreed, false) then now() else null end),
          session_token_hash = public._hash_token(v_token)
      where id = v_member.id
      returning * into v_member;
    end if;
  else
    -- 신규 팀원 합류 (개인정보 동의 필수 + 리더 포함 최대 5명 제한)
    if not coalesce(p_privacy_agreed, false) then
      return jsonb_build_object('ok', false, 'error', '개인정보 수집·이용에 동의해 주세요.');
    end if;
    select count(*)::int into v_cnt from public.team_members where team_id = v_team.id;
    if v_cnt >= 5 then
      return jsonb_build_object('ok', false, 'error', '팀원은 리더 포함 최대 5명까지만 등록할 수 있습니다.');
    end if;

    insert into public.team_members (
      team_id, display_name, phone, student_code, school, role,
      pin_hash, pin_fail_count, pin_locked_until, privacy_agreed_at, session_token_hash
    )
    values (
      v_team.id,
      v_clean_name,
      case when v_mode = 'phone' then v_clean_ident else null end,
      case when v_mode = 'student_code' then v_clean_ident else null end,
      v_clean_school,
      'member',
      public._hash_pin(v_clean_pin),
      0,
      null,
      now(),
      public._hash_token(v_token)
    )
    returning * into v_member;
  end if;

  return jsonb_build_object(
    'ok', true,
    'session_token', v_token,
    'pin_was_set', v_pin_set,
    'team', to_jsonb(v_team),
    'member', public._sanitize_member(v_member),
    'members', coalesce((
      select jsonb_agg(public._sanitize_member(tm) order by (tm.role = 'leader') desc, tm.joined_at asc)
      from public.team_members tm where tm.team_id = v_team.id
    ), '[]'::jsonb),
    'approval', jsonb_build_object(
      'code', v_code.code,
      'memo', v_code.memo,
      'expires_at', v_code.expires_at,
      'is_revoked', v_code.is_revoked
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7. 참가자 RPC: 기존 멤버 전용 로그인 (신규 등록 없이 기존 역할/세션 복원)
-- ----------------------------------------------------------------------------
create or replace function public.login_member(
  p_share_code text,
  p_display_name text,
  p_identifier text,
  p_identifier_mode text default 'student_code',
  p_pin text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_team public.teams%rowtype;
  v_code public.approval_codes%rowtype;
  v_member public.team_members%rowtype;
  v_clean_name text := trim(coalesce(p_display_name, ''));
  v_clean_ident text := trim(coalesce(p_identifier, ''));
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_mode text := case when p_identifier_mode = 'phone' then 'phone' else 'student_code' end;
  v_token text;
  v_fails integer;
  v_locked timestamptz;
  v_pin_set boolean := false;
begin
  if v_clean_name = '' or v_clean_ident = '' or v_clean_pin !~ '^\d{4}$' then
    return jsonb_build_object('ok', false, 'error', '이름, ' || case when v_mode = 'phone' then '전화번호' else '학번(또는 닉네임)' end || ', 개인 PIN 4자리를 모두 입력해 주세요.');
  end if;

  select * into v_team
  from public.teams
  where upper(share_code) = upper(trim(coalesce(p_share_code, '')))
  limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', '일치하는 팀 공유코드를 찾을 수 없습니다.');
  end if;
  if v_team.is_blocked then
    return jsonb_build_object('ok', false, 'error', '현재 접근이 차단된 팀입니다.');
  end if;

  select * into v_code from public.approval_codes where code = v_team.approval_code limit 1;
  if not found or v_code.is_revoked or v_code.expires_at <= now() then
    return jsonb_build_object('ok', false, 'error', '이 팀의 승인코드가 만료되었거나 폐기되었습니다.');
  end if;

  if v_mode = 'phone' then
    select * into v_member
    from public.team_members
    where team_id = v_team.id
      and display_name = v_clean_name
      and regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') = regexp_replace(v_clean_ident, '[^0-9]', '', 'g')
    limit 1;
  else
    select * into v_member
    from public.team_members
    where team_id = v_team.id
      and display_name = v_clean_name
      and lower(trim(coalesce(student_code, phone, ''))) = lower(v_clean_ident)
    limit 1;
  end if;

  if not found then
    return jsonb_build_object('ok', false, 'error', '등록된 팀원 정보를 찾지 못했습니다. 처음 참여라면 [기존 팀 합류]로 들어가세요.');
  end if;

  if v_member.pin_locked_until is not null and v_member.pin_locked_until > now() then
    return jsonb_build_object(
      'ok', false,
      'code', 'PIN_LOCKED',
      'locked_until', v_member.pin_locked_until,
      'error', 'PIN 5회 연속 오류로 5분간 잠겼습니다. 운영자에게 PIN 초기화를 요청하세요.'
    );
  end if;

  v_token := public._gen_session_token();

  if v_member.pin_hash is null then
    v_pin_set := true;
    update public.team_members
    set pin_hash = public._hash_pin(v_clean_pin),
        pin_fail_count = 0,
        pin_locked_until = null,
        session_token_hash = public._hash_token(v_token)
    where id = v_member.id
    returning * into v_member;
  else
    if not public._verify_pin(v_clean_pin, v_member.pin_hash) then
      v_fails := coalesce(v_member.pin_fail_count, 0) + 1;
      v_locked := case when v_fails >= 5 then now() + interval '5 minutes' else null end;
      update public.team_members
      set pin_fail_count = v_fails, pin_locked_until = v_locked
      where id = v_member.id;

      return jsonb_build_object(
        'ok', false,
        'code', case when v_fails >= 5 then 'PIN_LOCKED' else 'PIN_MISMATCH' end,
        'fail_count', v_fails,
        'locked_until', v_locked,
        'error', case
          when v_fails >= 5 then 'PIN을 5회 틀려 5분간 잠겼습니다. 운영자에게 PIN 초기화를 요청하세요.'
          else '개인 PIN 4자리가 일치하지 않습니다. (' || v_fails || '/5회 오류)'
        end
      );
    end if;

    update public.team_members
    set pin_fail_count = 0,
        pin_locked_until = null,
        session_token_hash = public._hash_token(v_token)
    where id = v_member.id
    returning * into v_member;
  end if;

  return jsonb_build_object(
    'ok', true,
    'session_token', v_token,
    'pin_was_set', v_pin_set,
    'team', to_jsonb(v_team),
    'member', public._sanitize_member(v_member),
    'members', coalesce((
      select jsonb_agg(public._sanitize_member(tm) order by (tm.role = 'leader') desc, tm.joined_at asc)
      from public.team_members tm where tm.team_id = v_team.id
    ), '[]'::jsonb),
    'approval', jsonb_build_object(
      'code', v_code.code,
      'memo', v_code.memo,
      'expires_at', v_code.expires_at,
      'is_revoked', v_code.is_revoked
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 8. 참가자 RPC: 팀 세션/데이터 조회 (세션 토큰 필수 검증, 8초 폴링용)
-- ----------------------------------------------------------------------------
create or replace function public.get_team_data(
  p_team_id uuid,
  p_member_id uuid,
  p_session_token text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_team public.teams%rowtype;
  v_code public.approval_codes%rowtype;
  v_member public.team_members%rowtype;
begin
  select * into v_team from public.teams where id = p_team_id limit 1;
  if not found then
    return jsonb_build_object('valid', false, 'reason', 'team_not_found');
  end if;

  select * into v_member
  from public.team_members
  where id = p_member_id and team_id = p_team_id
  limit 1;

  if not found then
    return jsonb_build_object('valid', false, 'reason', 'member_removed');
  end if;

  if v_member.session_token_hash is distinct from public._hash_token(p_session_token) then
    return jsonb_build_object('valid', false, 'reason', 'session_invalid');
  end if;

  select * into v_code from public.approval_codes where code = v_team.approval_code limit 1;

  return jsonb_build_object(
    'valid', (not v_team.is_blocked and v_code.id is not null and not v_code.is_revoked and v_code.expires_at > now()),
    'reason', case
      when v_team.is_blocked then 'team_blocked'
      when v_code.id is null then 'code_missing'
      when v_code.is_revoked then 'code_revoked'
      when v_code.expires_at <= now() then 'code_expired'
      else 'ok'
    end,
    'team', to_jsonb(v_team),
    'member', public._sanitize_member(v_member),
    'members', coalesce((
      select jsonb_agg(public._sanitize_member(tm) order by (tm.role = 'leader') desc, tm.joined_at asc)
      from public.team_members tm where tm.team_id = v_team.id
    ), '[]'::jsonb),
    'approval', case when v_code.id is not null then jsonb_build_object(
      'code', v_code.code,
      'memo', v_code.memo,
      'expires_at', v_code.expires_at,
      'is_revoked', v_code.is_revoked
    ) else null end,
    'section_updated_at', coalesce(v_team.section_updated_at, '{}'::jsonb)
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 9. 참가자 RPC: 섹션별 병합 저장 + 섹션 단위 충돌 판정 (동시편집 안정화)
-- ----------------------------------------------------------------------------
create or replace function public.save_team_section(
  p_team_id uuid,
  p_member_id uuid,
  p_session_token text,
  p_section_key text,
  p_payload jsonb,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_team public.teams%rowtype;
  v_existing_str text;
  v_existing_ts timestamptz;
  v_now timestamptz := now();
  v_new_section_map jsonb;
begin
  if p_section_key not in ('problem', 'startcheck', 'mvp', 'slide') then
    raise exception '허용되지 않은 섹션 키입니다.';
  end if;

  perform public._assert_member_session(p_team_id, p_member_id, p_session_token);

  -- 행 잠금으로 동시 섹션 병합 레이스 방지
  select * into v_team from public.teams where id = p_team_id for update;
  if not found then
    raise exception '팀 정보를 찾을 수 없습니다.';
  end if;
  if v_team.is_blocked then
    raise exception '차단된 팀은 저장할 수 없습니다.';
  end if;
  if not public.verify_approval_code(v_team.approval_code) then
    raise exception '승인코드가 만료되었거나 폐기되었습니다.';
  end if;

  v_existing_str := coalesce(v_team.section_updated_at, '{}'::jsonb) ->> p_section_key;
  if v_existing_str is not null and v_existing_str <> '' then
    v_existing_ts := v_existing_str::timestamptz;
  end if;

  -- 동일 섹션 키만 비교 (다른 섹션 동시 편집 시 가짜 충돌 방지)
  if p_expected_updated_at is not null
     and v_existing_ts is not null
     and v_existing_ts > (p_expected_updated_at + interval '50 milliseconds') then
    return jsonb_build_object(
      'ok', false,
      'conflict', true,
      'section_key', p_section_key,
      'server_updated_at', v_existing_ts,
      'server_section', coalesce(v_team.project_data, '{}'::jsonb) -> p_section_key,
      'section_updated_at', coalesce(v_team.section_updated_at, '{}'::jsonb)
    );
  end if;

  v_new_section_map := jsonb_set(
    coalesce(v_team.section_updated_at, '{}'::jsonb),
    array[p_section_key],
    to_jsonb(v_now),
    true
  );

  update public.teams
  set project_data = jsonb_set(
        coalesce(project_data, '{}'::jsonb),
        array[p_section_key],
        coalesce(p_payload, '{}'::jsonb),
        true
      ),
      section_updated_at = v_new_section_map
  where id = p_team_id;

  return jsonb_build_object(
    'ok', true,
    'conflict', false,
    'section_key', p_section_key,
    'updated_at', v_now,
    'section_updated_at', v_new_section_map
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 10. 참가자 RPC: 리더 전용 팀명 수정 & 팀원 제외 (세션 토큰 필수)
-- ----------------------------------------------------------------------------
create or replace function public.update_team_name(
  p_team_id uuid,
  p_member_id uuid,
  p_session_token text,
  p_new_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_member public.team_members%rowtype;
  v_team public.teams%rowtype;
  v_clean_name text := trim(coalesce(p_new_name, ''));
begin
  if v_clean_name = '' then
    raise exception '팀명을 입력해 주세요.';
  end if;

  v_member := public._assert_member_session(p_team_id, p_member_id, p_session_token);

  select * into v_team from public.teams where id = p_team_id for update;
  if not found then
    raise exception '팀 정보를 찾을 수 없습니다.';
  end if;
  if v_team.is_blocked then
    raise exception '차단된 팀은 수정할 수 없습니다.';
  end if;
  if not public.verify_approval_code(v_team.approval_code) then
    raise exception '승인코드가 만료되었거나 폐기되었습니다.';
  end if;
  if v_member.role <> 'leader' or v_team.leader_member_id is distinct from p_member_id then
    raise exception '팀 리더만 팀명을 수정할 수 있습니다.';
  end if;

  update public.teams
  set name = v_clean_name,
      project_data = case
        when project_data ? 'mvp' then jsonb_set(project_data, '{mvp,teamName}', to_jsonb(v_clean_name), true)
        else project_data
      end
  where id = p_team_id
  returning * into v_team;

  return to_jsonb(v_team);
end;
$$;

create or replace function public.remove_team_member(
  p_team_id uuid,
  p_member_id uuid,
  p_session_token text,
  p_target_member_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_caller public.team_members%rowtype;
  v_team public.teams%rowtype;
begin
  v_caller := public._assert_member_session(p_team_id, p_member_id, p_session_token);
  select * into v_team from public.teams where id = p_team_id limit 1;
  if not found or v_caller.role <> 'leader' or v_team.leader_member_id is distinct from p_member_id then
    raise exception '팀 리더만 팀원을 제외할 수 있습니다.';
  end if;

  delete from public.team_members
  where id = p_target_member_id
    and team_id = p_team_id
    and role <> 'leader';

  return true;
end;
$$;

create or replace function public.verify_team_photo_access(
  p_team_id uuid,
  p_member_id uuid,
  p_session_token text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_team public.teams%rowtype;
begin
  perform public._assert_member_session(p_team_id, p_member_id, p_session_token);
  select * into v_team from public.teams where id = p_team_id limit 1;
  if not found or v_team.is_blocked or not public.verify_approval_code(v_team.approval_code) then
    return false;
  end if;
  return true;
end;
$$;

-- 팀별 초대 URL 공개 요약 (개인정보 비노출)
create or replace function public.get_team_public_preview(p_share_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_team public.teams%rowtype;
  v_code public.approval_codes%rowtype;
  v_count integer;
  v_schools jsonb;
begin
  select * into v_team
  from public.teams
  where upper(share_code) = upper(trim(coalesce(p_share_code, '')))
  limit 1;

  if not found then
    return jsonb_build_object('found', false);
  end if;

  select * into v_code from public.approval_codes where code = v_team.approval_code limit 1;
  select count(*)::int into v_count from public.team_members where team_id = v_team.id;
  select coalesce(jsonb_agg(distinct school), '[]'::jsonb)
    into v_schools
  from public.team_members
  where team_id = v_team.id and trim(coalesce(school, '')) <> '';

  return jsonb_build_object(
    'found', true,
    'team_name', v_team.name,
    'share_code', v_team.share_code,
    'school', v_team.school,
    'member_count', v_count,
    'max_members', 5,
    'schools', v_schools,
    'is_blocked', v_team.is_blocked,
    'code_status', case
      when v_code.id is null then 'missing'
      when v_code.is_revoked then 'revoked'
      when v_code.expires_at <= now() then 'expired'
      else 'active'
    end
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 11. 어드민 전용 RPC (Supabase Auth + admin_users 화이트리스트 검증)
-- ----------------------------------------------------------------------------
create or replace function public.admin_list_all()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_admin_user() then
    raise exception '관리자 권한이 필요합니다.';
  end if;

  return jsonb_build_object(
    'codes', coalesce((
      select jsonb_agg(to_jsonb(c) order by c.created_at desc)
      from public.approval_codes c
    ), '[]'::jsonb),
    'teams', coalesce((
      select jsonb_agg(
        to_jsonb(t) || jsonb_build_object(
          'members', coalesce((
            select jsonb_agg(public._sanitize_member(tm) order by (tm.role = 'leader') desc, tm.joined_at asc)
            from public.team_members tm where tm.team_id = t.id
          ), '[]'::jsonb)
        )
        order by t.created_at desc
      )
      from public.teams t
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_extend_code(p_code text, p_days integer default 7)
returns public.approval_codes
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_row public.approval_codes%rowtype;
begin
  if not public.is_admin_user() then
    raise exception '관리자 권한이 필요합니다.';
  end if;
  update public.approval_codes
  set expires_at = greatest(now(), expires_at) + make_interval(days => greatest(1, p_days)),
      is_revoked = false
  where code = p_code
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.admin_expire_code_now(p_code text)
returns public.approval_codes
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_row public.approval_codes%rowtype;
begin
  if not public.is_admin_user() then
    raise exception '관리자 권한이 필요합니다.';
  end if;
  update public.approval_codes
  set expires_at = now() - interval '1 second'
  where code = p_code
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.admin_transfer_leader(p_team_id uuid, p_new_leader_id uuid)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_admin_user() then
    raise exception '관리자 권한이 필요합니다.';
  end if;
  if not exists (
    select 1 from public.team_members where id = p_new_leader_id and team_id = p_team_id
  ) then
    raise exception '해당 팀에 속한 팀원이 아닙니다.';
  end if;

  update public.team_members set role = 'member' where team_id = p_team_id and role = 'leader';
  update public.team_members set role = 'leader' where id = p_new_leader_id and team_id = p_team_id;
  update public.teams set leader_member_id = p_new_leader_id where id = p_team_id;
end;
$$;

create or replace function public.admin_reset_member_pin(p_team_id uuid, p_member_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_admin_user() then
    raise exception '관리자 권한이 필요합니다.';
  end if;

  update public.team_members
  set pin_hash = null,
      pin_fail_count = 0,
      pin_locked_until = null,
      session_token_hash = null
  where id = p_member_id and team_id = p_team_id;

  return found;
end;
$$;

create or replace function public.admin_purge_expired_teams(p_grace_days integer default 0)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_deleted_ids uuid[];
  v_photo_paths text[];
begin
  if not public.is_admin_user() then
    raise exception '관리자 권한이 필요합니다.';
  end if;

  select
    coalesce(array_agg(t.id), '{}'::uuid[]),
    coalesce(
      (
        select array_agg(elem->>'path')
        from public.teams t2
        join public.approval_codes ac2 on ac2.code = t2.approval_code
        cross join lateral jsonb_array_elements(coalesce(t2.project_data->'slide'->'photos', '[]'::jsonb)) elem
        where (ac2.expires_at <= now() - make_interval(days => greatest(0, p_grace_days)) or ac2.is_revoked = true)
          and coalesce(elem->>'path', '') <> ''
      ),
      '{}'::text[]
    )
  into v_deleted_ids, v_photo_paths
  from public.teams t
  join public.approval_codes ac on ac.code = t.approval_code
  where ac.expires_at <= now() - make_interval(days => greatest(0, p_grace_days))
     or ac.is_revoked = true;

  if array_length(v_deleted_ids, 1) is not null then
    delete from public.teams where id = any(v_deleted_ids);
  end if;

  return jsonb_build_object(
    'deleted_count', coalesce(array_length(v_deleted_ids, 1), 0),
    'deleted_team_ids', coalesce(to_jsonb(v_deleted_ids), '[]'::jsonb),
    'photo_paths', coalesce(to_jsonb(v_photo_paths), '[]'::jsonb)
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 12. 함수 실행 권한 정리
-- ----------------------------------------------------------------------------
grant execute on function public.verify_approval_code(text) to anon, authenticated;
grant execute on function public.get_team_public_preview(text) to anon, authenticated;
grant execute on function public.create_team(text, text, text, text, text, text, text, boolean) to anon, authenticated;
grant execute on function public.join_team(text, text, text, text, text, text, boolean) to anon, authenticated;
grant execute on function public.login_member(text, text, text, text, text) to anon, authenticated;
grant execute on function public.get_team_data(uuid, uuid, text) to anon, authenticated;
grant execute on function public.save_team_section(uuid, uuid, text, text, jsonb, timestamptz) to anon, authenticated;
grant execute on function public.update_team_name(uuid, uuid, text, text) to anon, authenticated;
grant execute on function public.remove_team_member(uuid, uuid, text, uuid) to anon, authenticated;
grant execute on function public.verify_team_photo_access(uuid, uuid, text) to anon, authenticated;

grant execute on function public.is_admin_user() to authenticated;
grant execute on function public.admin_list_all() to authenticated;
grant execute on function public.admin_extend_code(text, integer) to authenticated;
grant execute on function public.admin_expire_code_now(text) to authenticated;
grant execute on function public.admin_transfer_leader(uuid, uuid) to authenticated;
grant execute on function public.admin_reset_member_pin(uuid, uuid) to authenticated;
grant execute on function public.admin_purge_expired_teams(integer) to authenticated;

-- ----------------------------------------------------------------------------
-- 13. Private Storage 버킷 (team-slide-photos) 생성 및 정책
--     경로 규칙: {team_id}/{random-uuid}.{webp|jpg} · Signed URL(1시간) 조회
-- ----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'team-slide-photos',
  'team-slide-photos',
  false,
  1048576,
  array['image/webp', 'image/jpeg', 'image/png']
)
on conflict (id) do update
set public = false,
    file_size_limit = 1048576,
    allowed_mime_types = array['image/webp', 'image/jpeg', 'image/png'];

drop policy if exists "team_slide_photos_admin_all" on storage.objects;
create policy "team_slide_photos_admin_all"
  on storage.objects for all
  to authenticated
  using (bucket_id = 'team-slide-photos' and public.is_admin_user())
  with check (bucket_id = 'team-slide-photos' and public.is_admin_user());

-- 참가자 업로드/Signed URL 생성 정책 (유효한 활성 팀 폴더 하위의 랜덤 파일명만 허용)
drop policy if exists "team_slide_photos_team_insert" on storage.objects;
create policy "team_slide_photos_team_insert"
  on storage.objects for insert
  to anon, authenticated
  with check (
    bucket_id = 'team-slide-photos'
    and exists (
      select 1 from public.teams t
      where t.id::text = (storage.foldername(name))[1]
        and t.is_blocked = false
        and public.verify_approval_code(t.approval_code)
    )
  );

drop policy if exists "team_slide_photos_team_select" on storage.objects;
create policy "team_slide_photos_team_select"
  on storage.objects for select
  to anon, authenticated
  using (
    bucket_id = 'team-slide-photos'
    and exists (
      select 1 from public.teams t
      where t.id::text = (storage.foldername(name))[1]
        and t.is_blocked = false
        and public.verify_approval_code(t.approval_code)
    )
  );

drop policy if exists "team_slide_photos_team_delete" on storage.objects;
create policy "team_slide_photos_team_delete"
  on storage.objects for delete
  to anon, authenticated
  using (
    bucket_id = 'team-slide-photos'
    and exists (
      select 1 from public.teams t
      where t.id::text = (storage.foldername(name))[1]
        and t.is_blocked = false
        and public.verify_approval_code(t.approval_code)
    )
  );

-- ============================================================================
-- [필수 수동 작업 1] 최초 관리자 등록 예시
-- 1. Supabase 대시보드 > Authentication > Users > Add user 로 운영자 이메일/비밀번호 생성
-- 2. 생성된 사용자의 UID를 확인한 뒤 아래 주석을 해제해 SQL Editor에서 실행하세요.
-- ============================================================================
-- insert into public.admin_users (user_id, email, note)
-- values (
--   '00000000-0000-0000-0000-000000000000', -- auth.users.id 로 교체
--   'admin@example.com',
--   '최초 운영 관리자'
-- )
-- on conflict (user_id) do nothing;

-- ============================================================================
-- [선택 사항] pg_cron 기반 만료 후 30일 경과 팀 자동 파기 SQL (주석 참고용)
-- ※ Storage 객체까지 함께 삭제하려면 어드민 화면의
--    [만료 경과 팀 CSV 백업 후 일괄 삭제] 버튼 사용을 권장합니다.
-- ============================================================================
-- create extension if not exists pg_cron;
-- select cron.schedule(
--   'purge-expired-hackathon-teams-daily',
--   '0 19 * * *', -- 매일 새벽 4시 (KST)
--   $$
--     delete from public.teams t
--     using public.approval_codes ac
--     where t.approval_code = ac.code
--       and ac.expires_at <= now() - interval '30 days';
--   $$
-- );
