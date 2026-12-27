-- ============================================================================
-- StartCheck 로컬 해커톤 빌더 · Cloudflare D1 (SQLite) 스키마
-- ============================================================================
-- 적용 방법:
--   1) Cloudflare 대시보드 > Workers & Pages > D1 SQL Database > Create (예: startcheck-db)
--   2) 생성된 DB > Console 탭에 이 파일 전체를 붙여넣고 Execute 클릭
--      (또는 wrangler d1 execute startcheck-db --remote --file=./cloudflare/d1-schema.sql)
-- ============================================================================

PRAGMA foreign_keys = ON;

-- 1. 승인코드 테이블 (만료일 자동 검사 · 연장 · 즉시 만료 · 폐기/복원)
CREATE TABLE IF NOT EXISTS approval_codes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  memo TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  is_revoked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_approval_codes_expires_at
  ON approval_codes (expires_at);

-- 2. 팀 테이블 (리더 1명 + 섹션별 동시편집 타임스탬프)
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  school TEXT,
  share_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  approval_code TEXT NOT NULL,
  leader_member_id TEXT,
  is_blocked INTEGER NOT NULL DEFAULT 0,
  project_data TEXT NOT NULL DEFAULT '{}',
  section_updated_at TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (approval_code) REFERENCES approval_codes(code) ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_teams_approval_code
  ON teams (approval_code);

-- 3. 팀원 테이블 (리더 포함 최대 5명 · 학번/연락처 · PIN 4자리 · 5회 오류 잠금 · 세션 토큰)
CREATE TABLE IF NOT EXISTS team_members (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  phone TEXT,
  student_code TEXT,
  school TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('leader', 'member')),
  pin_hash TEXT,
  pin_fail_count INTEGER NOT NULL DEFAULT 0,
  pin_locked_until TEXT,
  privacy_agreed_at TEXT,
  session_token_hash TEXT,
  joined_at TEXT NOT NULL,
  FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_team_members_team_id
  ON team_members (team_id);

CREATE INDEX IF NOT EXISTS idx_team_members_student_code
  ON team_members (team_id, student_code);

CREATE INDEX IF NOT EXISTS idx_team_members_session_hash
  ON team_members (team_id, id, session_token_hash);

-- 팀당 리더 1명 유일성 보장
CREATE UNIQUE INDEX IF NOT EXISTS uq_team_single_leader
  ON team_members (team_id)
  WHERE role = 'leader';

-- 팀당 리더 포함 최대 5명 초과 등록 차단 트리거
CREATE TRIGGER IF NOT EXISTS trg_team_member_limit
BEFORE INSERT ON team_members
FOR EACH ROW
BEGIN
  SELECT CASE
    WHEN (SELECT COUNT(*) FROM team_members WHERE team_id = NEW.team_id) >= 5
    THEN RAISE(ABORT, '팀원은 리더 포함 최대 5명까지만 등록할 수 있습니다.')
  END;
END;

-- 4. 어드민 세션 테이블 (Cloudflare Pages Secrets 관리자 로그인용)
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at
  ON admin_sessions (expires_at);

-- 5. 슬라이드 첨부 사진 D1 폴백 테이블 (R2 버킷 미연결 시 자동 사용, R2 연결 시 R2 우선)
CREATE TABLE IF NOT EXISTS slide_photos (
  path TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  content_type TEXT NOT NULL,
  data_base64 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_slide_photos_team_id
  ON slide_photos (team_id);
