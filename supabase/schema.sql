-- ============================================================================
-- Starthere × StartCheck 로컬 해커톤 빌더 (Supabase Free Tier 전용 스키마)
-- ============================================================================
-- 사용 방법:
-- 1. Supabase 대시보드 > SQL Editor > New query
-- 2. 이 파일 전체를 붙여넣고 Run 클릭
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. 승인코드 테이블 (유효기간 자동 만료 + 폐기/연장 지원)
-- ----------------------------------------------------------------------------
create table if not exists approval_codes (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  memo text default '',
  expires_at timestamptz not null,
  is_revoked boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_approval_codes_code on approval_codes (code);
create index if not exists idx_approval_codes_expires_at on approval_codes (expires_at);

-- ----------------------------------------------------------------------------
-- 2. 팀 테이블 (리더 1명 + 공유코드로 공동 프로젝트 JSONB 공유)
-- ----------------------------------------------------------------------------
create table if not exists teams (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  share_code text unique not null,
  approval_code text not null references approval_codes(code) on update cascade,
  leader_member_id uuid,
  is_blocked boolean not null default false,
  project_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_teams_share_code on teams (share_code);
create index if not exists idx_teams_approval_code on teams (approval_code);

-- ----------------------------------------------------------------------------
-- 3. 팀원 테이블 (사용자 입력은 이름 / 전화번호 / 학교 3개만 저장, 팀당 최대 5명)
-- ----------------------------------------------------------------------------
create table if not exists team_members (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams(id) on delete cascade,
  display_name text not null,
  phone text not null,
  school text not null,
  role text not null check (role in ('leader', 'member')) default 'member',
  joined_at timestamptz not null default now()
);

create index if not exists idx_team_members_team_id on team_members (team_id);

-- 팀당 리더 1명 유일성 보장
create unique index if not exists uq_team_single_leader
  on team_members (team_id)
  where role = 'leader';

-- ----------------------------------------------------------------------------
-- 4. 트리거: 팀당 최대 5명 초과 방지 & updated_at 자동 갱신
-- ----------------------------------------------------------------------------
create or replace function check_team_member_limit()
returns trigger as $$
begin
  if (select count(*) from team_members where team_id = new.team_id) >= 5 then
    raise exception '팀원은 리더 포함 최대 5명까지만 등록할 수 있습니다.';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_team_member_limit on team_members;
create trigger trg_team_member_limit
before insert on team_members
for each row execute function check_team_member_limit();

create or replace function touch_teams_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_teams_updated_at on teams;
create trigger trg_teams_updated_at
before update on teams
for each row execute function touch_teams_updated_at();

-- ----------------------------------------------------------------------------
-- 5. 승인코드 유효성 검사 함수 (만료/폐기 자동 차단)
-- ----------------------------------------------------------------------------
create or replace function verify_approval_code(input_code text)
returns boolean as $$
  select exists (
    select 1 from approval_codes
    where upper(code) = upper(trim(input_code))
      and is_revoked = false
      and expires_at > now()
  );
$$ language sql stable security definer;

-- ----------------------------------------------------------------------------
-- 6. 내부 헬퍼: 중복 없는 팀 공유코드 생성 (TEAM-XXXX)
-- ----------------------------------------------------------------------------
create or replace function generate_team_share_code()
returns text as $$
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
    exit when not exists (select 1 from teams where share_code = candidate);
  end loop;
  return candidate;
end;
$$ language plpgsql volatile;

-- ----------------------------------------------------------------------------
-- 7. RPC: 승인코드 인증 후 새 팀 생성 (팀 리더 1명 자동 지정)
-- ----------------------------------------------------------------------------
create or replace function create_team_with_leader(
  p_approval_code text,
  p_team_name text,
  p_display_name text,
  p_phone text,
  p_school text
)
returns jsonb as $$
declare
  v_code approval_codes%rowtype;
  v_team teams%rowtype;
  v_member team_members%rowtype;
  v_clean_name text := trim(coalesce(p_display_name, ''));
  v_clean_phone text := trim(coalesce(p_phone, ''));
  v_clean_school text := trim(coalesce(p_school, ''));
  v_clean_team text := trim(coalesce(p_team_name, ''));
begin
  if v_clean_name = '' or v_clean_phone = '' or v_clean_school = '' then
    raise exception '이름, 전화번호, 학교를 모두 입력해 주세요.';
  end if;

  select * into v_code
  from approval_codes
  where upper(code) = upper(trim(coalesce(p_approval_code, '')))
  limit 1;

  if not found then
    raise exception '존재하지 않는 승인코드입니다.';
  end if;
  if v_code.is_revoked then
    raise exception '폐기된 승인코드입니다. 운영자에게 문의해 주세요.';
  end if;
  if v_code.expires_at <= now() then
    raise exception '유효기간이 만료된 승인코드입니다.';
  end if;

  if v_clean_team = '' then
    v_clean_team := v_clean_name || ' 팀';
  end if;

  insert into teams (name, share_code, approval_code)
  values (v_clean_team, generate_team_share_code(), v_code.code)
  returning * into v_team;

  insert into team_members (team_id, display_name, phone, school, role)
  values (v_team.id, v_clean_name, v_clean_phone, v_clean_school, 'leader')
  returning * into v_member;

  update teams
  set leader_member_id = v_member.id
  where id = v_team.id
  returning * into v_team;

  return jsonb_build_object(
    'team', to_jsonb(v_team),
    'member', to_jsonb(v_member),
    'members', coalesce((
      select jsonb_agg(to_jsonb(tm) order by (tm.role = 'leader') desc, tm.joined_at asc)
      from team_members tm where tm.team_id = v_team.id
    ), '[]'::jsonb),
    'approval', jsonb_build_object(
      'code', v_code.code,
      'memo', v_code.memo,
      'expires_at', v_code.expires_at,
      'is_revoked', v_code.is_revoked
    )
  );
end;
$$ language plpgsql security definer;

-- ----------------------------------------------------------------------------
-- 8. RPC: 공유코드로 기존 팀 합류 (최대 5명, 기존 멤버 재입장 지원)
-- ----------------------------------------------------------------------------
create or replace function join_team_by_share_code(
  p_share_code text,
  p_display_name text,
  p_phone text,
  p_school text
)
returns jsonb as $$
declare
  v_team teams%rowtype;
  v_code approval_codes%rowtype;
  v_member team_members%rowtype;
  v_clean_name text := trim(coalesce(p_display_name, ''));
  v_clean_phone text := trim(coalesce(p_phone, ''));
  v_clean_school text := trim(coalesce(p_school, ''));
begin
  if v_clean_name = '' or v_clean_phone = '' or v_clean_school = '' then
    raise exception '이름, 전화번호, 학교를 모두 입력해 주세요.';
  end if;

  select * into v_team
  from teams
  where upper(share_code) = upper(trim(coalesce(p_share_code, '')))
  limit 1;

  if not found then
    raise exception '일치하는 팀 공유코드를 찾을 수 없습니다.';
  end if;
  if v_team.is_blocked then
    raise exception '현재 접근이 차단된 팀입니다. 운영자에게 문의해 주세요.';
  end if;

  select * into v_code
  from approval_codes
  where code = v_team.approval_code
  limit 1;

  if not found or v_code.is_revoked or v_code.expires_at <= now() then
    raise exception '이 팀의 승인코드가 만료되었거나 폐기되었습니다.';
  end if;

  -- 동일 이름+전화번호로 이미 등록된 팀원이면 기존 역할(리더 포함) 그대로 재접속
  select * into v_member
  from team_members
  where team_id = v_team.id
    and display_name = v_clean_name
    and regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(v_clean_phone, '[^0-9]', '', 'g')
  limit 1;

  if found then
    update team_members
    set school = v_clean_school, phone = v_clean_phone
    where id = v_member.id
    returning * into v_member;
  else
    insert into team_members (team_id, display_name, phone, school, role)
    values (v_team.id, v_clean_name, v_clean_phone, v_clean_school, 'member')
    returning * into v_member;
  end if;

  return jsonb_build_object(
    'team', to_jsonb(v_team),
    'member', to_jsonb(v_member),
    'members', coalesce((
      select jsonb_agg(to_jsonb(tm) order by (tm.role = 'leader') desc, tm.joined_at asc)
      from team_members tm where tm.team_id = v_team.id
    ), '[]'::jsonb),
    'approval', jsonb_build_object(
      'code', v_code.code,
      'memo', v_code.memo,
      'expires_at', v_code.expires_at,
      'is_revoked', v_code.is_revoked
    )
  );
end;
$$ language plpgsql security definer;

-- ----------------------------------------------------------------------------
-- 9. RPC: 팀 리더 전용 상단 팀명 수정 (서버 측 리더 권한 강제)
-- ----------------------------------------------------------------------------
create or replace function update_team_name(
  p_team_id uuid,
  p_member_id uuid,
  p_new_name text
)
returns teams as $$
declare
  v_team teams%rowtype;
  v_clean_name text := trim(coalesce(p_new_name, ''));
begin
  if v_clean_name = '' then
    raise exception '팀명을 입력해 주세요.';
  end if;

  select * into v_team from teams where id = p_team_id limit 1;
  if not found then
    raise exception '팀 정보를 찾을 수 없습니다.';
  end if;
  if v_team.is_blocked then
    raise exception '차단된 팀은 수정할 수 없습니다.';
  end if;
  if not verify_approval_code(v_team.approval_code) then
    raise exception '승인코드가 만료되었거나 폐기되었습니다.';
  end if;

  if not exists (
    select 1 from team_members
    where id = p_member_id
      and team_id = p_team_id
      and role = 'leader'
  ) or v_team.leader_member_id is distinct from p_member_id then
    raise exception '팀 리더만 팀명을 수정할 수 있습니다.';
  end if;

  update teams
  set name = v_clean_name
  where id = p_team_id
  returning * into v_team;

  return v_team;
end;
$$ language plpgsql security definer;

-- ----------------------------------------------------------------------------
-- 10. RPC: 팀 프로젝트 공동 저장 (팀원 검증 + 승인코드 유효성 검증)
-- ----------------------------------------------------------------------------
create or replace function save_team_project(
  p_team_id uuid,
  p_member_id uuid,
  p_project_data jsonb
)
returns timestamptz as $$
declare
  v_team teams%rowtype;
  v_updated timestamptz;
begin
  select * into v_team from teams where id = p_team_id limit 1;
  if not found then
    raise exception '팀 정보를 찾을 수 없습니다.';
  end if;
  if v_team.is_blocked then
    raise exception '차단된 팀은 저장할 수 없습니다.';
  end if;
  if not verify_approval_code(v_team.approval_code) then
    raise exception '승인코드가 만료되었거나 폐기되었습니다.';
  end if;
  if not exists (
    select 1 from team_members where id = p_member_id and team_id = p_team_id
  ) then
    raise exception '해당 팀의 구성원이 아닙니다.';
  end if;

  update teams
  set project_data = coalesce(p_project_data, '{}'::jsonb)
  where id = p_team_id
  returning updated_at into v_updated;

  return v_updated;
end;
$$ language plpgsql security definer;

-- ----------------------------------------------------------------------------
-- 11. RPC: 팀 세션 동기화 조회 (만료/차단/리더변경/팀원/프로젝트 일괄 조회)
-- ----------------------------------------------------------------------------
create or replace function get_team_session(
  p_team_id uuid,
  p_member_id uuid
)
returns jsonb as $$
declare
  v_team teams%rowtype;
  v_code approval_codes%rowtype;
  v_member team_members%rowtype;
begin
  select * into v_team from teams where id = p_team_id limit 1;
  if not found then
    return jsonb_build_object('valid', false, 'reason', 'team_not_found');
  end if;

  select * into v_code from approval_codes where code = v_team.approval_code limit 1;
  select * into v_member from team_members where id = p_member_id and team_id = p_team_id limit 1;

  if not found then
    return jsonb_build_object('valid', false, 'reason', 'member_removed');
  end if;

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
    'member', to_jsonb(v_member),
    'members', coalesce((
      select jsonb_agg(to_jsonb(tm) order by (tm.role = 'leader') desc, tm.joined_at asc)
      from team_members tm where tm.team_id = v_team.id
    ), '[]'::jsonb),
    'approval', case when v_code.id is not null then jsonb_build_object(
      'code', v_code.code,
      'memo', v_code.memo,
      'expires_at', v_code.expires_at,
      'is_revoked', v_code.is_revoked
    ) else null end
  );
end;
$$ language plpgsql stable security definer;

-- ----------------------------------------------------------------------------
-- 11-2. RPC: 팀별 URL 접속 시 팀 공개 요약 조회 (개인정보 비노출, 팀명/정원/학교만 반환)
-- ----------------------------------------------------------------------------
create or replace function get_team_public_preview(p_share_code text)
returns jsonb as $$
declare
  v_team teams%rowtype;
  v_code approval_codes%rowtype;
  v_count integer;
  v_schools jsonb;
begin
  select * into v_team
  from teams
  where upper(share_code) = upper(trim(coalesce(p_share_code, '')))
  limit 1;

  if not found then
    return jsonb_build_object('found', false);
  end if;

  select * into v_code from approval_codes where code = v_team.approval_code limit 1;
  select count(*)::int into v_count from team_members where team_id = v_team.id;
  select coalesce(jsonb_agg(distinct school), '[]'::jsonb)
    into v_schools
  from team_members
  where team_id = v_team.id and trim(coalesce(school, '')) <> '';

  return jsonb_build_object(
    'found', true,
    'team_name', v_team.name,
    'share_code', v_team.share_code,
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
$$ language plpgsql stable security definer;

-- ----------------------------------------------------------------------------
-- 12. RPC: 어드민 전용 헬퍼 (리더 위임 / 승인코드 즉시 만료 / 연장)
-- ----------------------------------------------------------------------------
create or replace function transfer_team_leader(
  p_team_id uuid,
  p_new_leader_id uuid
)
returns void as $$
begin
  if not exists (
    select 1 from team_members where id = p_new_leader_id and team_id = p_team_id
  ) then
    raise exception '해당 팀에 속한 팀원이 아닙니다.';
  end if;

  -- 기존 리더 해제 후 새 리더 지정 (uq_team_single_leader 제약 준수)
  update team_members set role = 'member' where team_id = p_team_id and role = 'leader';
  update team_members set role = 'leader' where id = p_new_leader_id and team_id = p_team_id;
  update teams set leader_member_id = p_new_leader_id where id = p_team_id;
end;
$$ language plpgsql security definer;

create or replace function expire_approval_code_now(p_code text)
returns approval_codes as $$
declare
  v_row approval_codes%rowtype;
begin
  update approval_codes
  set expires_at = now() - interval '1 second'
  where code = p_code
  returning * into v_row;
  return v_row;
end;
$$ language plpgsql security definer;

create or replace function extend_approval_code(p_code text, p_days integer default 7)
returns approval_codes as $$
declare
  v_row approval_codes%rowtype;
begin
  update approval_codes
  set expires_at = greatest(now(), expires_at) + make_interval(days => greatest(1, p_days)),
      is_revoked = false
  where code = p_code
  returning * into v_row;
  return v_row;
end;
$$ language plpgsql security definer;

-- ----------------------------------------------------------------------------
-- 13. Row Level Security (RLS) 정책 — Supabase Free Tier 정적 배포용
--     운영 환경에서 /admin.html은 Cloudflare Access(무료)로 보호하세요.
-- ----------------------------------------------------------------------------
alter table approval_codes enable row level security;
alter table teams enable row level security;
alter table team_members enable row level security;

drop policy if exists "public_all_approval_codes" on approval_codes;
create policy "public_all_approval_codes"
  on approval_codes for all to anon, authenticated
  using (true) with check (true);

drop policy if exists "public_all_teams" on teams;
create policy "public_all_teams"
  on teams for all to anon, authenticated
  using (true) with check (true);

drop policy if exists "public_all_team_members" on team_members;
create policy "public_all_team_members"
  on team_members for all to anon, authenticated
  using (true) with check (true);

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on table approval_codes, teams, team_members to anon, authenticated;
grant execute on function verify_approval_code(text) to anon, authenticated;
grant execute on function create_team_with_leader(text, text, text, text, text) to anon, authenticated;
grant execute on function join_team_by_share_code(text, text, text, text) to anon, authenticated;
grant execute on function update_team_name(uuid, uuid, text) to anon, authenticated;
grant execute on function save_team_project(uuid, uuid, jsonb) to anon, authenticated;
grant execute on function get_team_session(uuid, uuid) to anon, authenticated;
grant execute on function get_team_public_preview(text) to anon, authenticated;
grant execute on function transfer_team_leader(uuid, uuid) to anon, authenticated;
grant execute on function expire_approval_code_now(text) to anon, authenticated;
grant execute on function extend_approval_code(text, integer) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 14. Realtime 활성화 (팀 공동 작업 실시간 반영)
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'teams'
  ) then
    alter publication supabase_realtime add table teams;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'team_members'
  ) then
    alter publication supabase_realtime add table team_members;
  end if;
exception when others then
  -- supabase_realtime publication이 없는 환경에서는 무시
  null;
end $$;

-- ----------------------------------------------------------------------------
-- 15. 초기 테스트용 승인코드 1개 시드 (원치 않으면 주석 처리하세요)
-- ----------------------------------------------------------------------------
insert into approval_codes (code, memo, expires_at, is_revoked)
values ('START-7D-DEMO', '초기 테스트용 승인코드 (7일)', now() + interval '7 days', false)
on conflict (code) do nothing;
