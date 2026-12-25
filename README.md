# Starthere × StartCheck 로컬 해커톤 빌더 (무료 정적 배포 패키지)

Cloudflare Pages(무료) + Supabase Free Tier(무료)만으로 운영 가능한 정적 웹 프로젝트입니다.  
별도 번들러나 유료 서버 없이 참가자용 4단계 해커톤 빌더(`/`)와 운영자용 팀별 어드민(`/admin.html`)을 바로 배포할 수 있습니다.

---

## 핵심 기능 요약

1. **최소 입력(3개 항목):** 참가자 정보는 **이름 / 전화번호 / 학교** 3개 항목만 입력받습니다.
2. **승인코드 자동 만료·폐기·연장:** `expires_at` 기준으로 유효기간이 지나면 자동 차단되며, 어드민에서 `+7일 연장`, `즉시 만료`, `폐기 / 복원`이 가능합니다.
3. **팀 프로젝트 공동 공유 (리더 1명 + 최대 5명):** 승인코드로 새 팀을 생성하면 `TEAM-XXXX` 공유코드가 발급되며, DB 트리거(`trg_team_member_limit`)가 리더 포함 최대 5명 정원을 강제합니다.
4. **팀 리더 전용 상단 팀명 배지 수정:** UI와 Supabase RPC(`update_team_name`) 양쪽에서 팀 리더만 상단 팀명을 수정할 수 있도록 제한합니다.
5. **팀별 어드민 (`/admin.html`):** 팀별 카드 관리(리더 지정·팀원 추가/제외·팀명 수정·팀 차단/삭제·프로젝트 요약) + 승인코드 발급·연장·만료·폐기 + 팀별/승인코드 **CSV 내보내기**(UTF-8 BOM, 엑셀 한글 호환)를 지원합니다.
6. **로컬 데모 폴백 지원:** `SUPABASE_URL`, `SUPABASE_ANON_KEY`를 설정하기 전에도 `index.html`과 `admin.html`이 브라우저 내 공용 저장소로 연동되어 전체 흐름을 즉시 테스트할 수 있습니다.

---

## 프로젝트 폴더 구조

```text
local-hackathon-deploy/
├── index.html                  # 참가자용 4단계 로컬 해커톤 빌더 (/)
├── admin.html                  # 운영자용 팀별 어드민 (/admin.html, /admin)
├── config.js                   # Supabase 연결 설정 (로컬/직접 업로드용)
├── js/
│   └── backend.js              # Supabase Free Tier + 로컬 폴백 공용 데이터 레이어
├── functions/
│   └── api/
│       └── config.js           # Cloudflare Pages Function: 환경변수 자동 주입 (/api/config)
├── scripts/
│   └── generate-config.mjs     # .env 또는 환경변수로 config.js 생성 (선택)
├── supabase/
│   └── schema.sql              # 테이블 / 인덱스 / 트리거 / RPC / RLS / Realtime SQL
├── _headers                    # Cloudflare Pages 보안 헤더 & 설정 캐시 방지
├── _redirects                  # /admin → /admin.html 리다이렉트
├── wrangler.toml               # Cloudflare Pages Wrangler 배포 설정
├── .env.example                # 환경변수 템플릿
├── package.json                # 편의 스크립트
├── MANUAL.md                   # 참가자용 가입 및 사용 안내 매뉴얼
└── README.md                   # 배포 및 운영 가이드 (현재 문서)
```

---

## 1단계: Supabase Free Tier DB 구축

1. [Supabase](https://supabase.com/)에서 무료 계정을 만들고 **New Project**를 생성합니다. (Free Tier)
2. 왼쪽 메뉴 **SQL Editor → New query**로 이동합니다.
3. 이 프로젝트의 [`supabase/schema.sql`](./supabase/schema.sql) 파일 전체를 복사해 붙여넣고 **Run**을 클릭합니다.
   - 생성되는 테이블: `approval_codes`, `teams`, `team_members`
   - 생성되는 트리거/인덱스:
     - `trg_team_member_limit`: 팀당 리더 포함 **최대 5명** 초과 등록 차단
     - `uq_team_single_leader`: 팀당 **리더 1명** 유일성 보장
     - `trg_teams_updated_at`: 프로젝트 수정 시각 자동 갱신
   - 생성되는 RPC 함수:
     - `verify_approval_code`: 승인코드 만료/폐기 자동 검사
     - `create_team_with_leader`: 승인코드 검증 후 팀 + 리더 생성 및 공유코드 발급
     - `join_team_by_share_code`: 공유코드 기반 팀 합류(최대 5명, 기존 멤버 재입장 지원)
     - `update_team_name`: 팀 리더 전용 팀명 수정 권한 검증
     - `save_team_project` / `get_team_session`: 공동 프로젝트 저장 및 만료/차단 세션 동기화
     - `transfer_team_leader` / `expire_approval_code_now` / `extend_approval_code`: 어드민 관리용
   - 초기 테스트용 승인코드 `START-7D-DEMO` (7일 유효)가 함께 생성됩니다.

---

## 2단계: 환경변수 (`SUPABASE_URL`, `SUPABASE_ANON_KEY`) 확인

Supabase 대시보드에서 **Project Settings → API** (또는 **Data API / API Keys**)로 이동해 아래 2개 값을 복사합니다.

| 환경변수 이름 | Supabase 위치 | 설명 |
| --- | --- | --- |
| `SUPABASE_URL` | Project URL (`https://<project-ref>.supabase.co`) | Supabase 프로젝트 엔드포인트 URL |
| `SUPABASE_ANON_KEY` | Project API keys → `anon` `public` 키 | 브라우저에서 사용하는 공개 익명 키 |

> **주의:** `service_role` 키는 절대 프론트엔드나 환경변수(`SUPABASE_ANON_KEY`)에 넣지 마세요. 반드시 `anon` (`public`) 키만 사용합니다.

---

## 3단계: Cloudflare Pages 무료 배포 (3가지 방법 중 택 1)

### 방법 A. GitHub 연동 배포 (가장 권장 — 환경변수 자동 주입)
`functions/api/config.js`가 Cloudflare Pages 환경변수를 자동으로 읽어 클라이언트에 전달하므로 **비밀키를 Git에 커밋할 필요가 없습니다.**

1. 이 폴더를 GitHub 저장소에 Push합니다. (`.env`는 `.gitignore`로 제외됨)
2. [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages → Create → Pages → Connect to Git**에서 저장소를 선택합니다.
3. 빌드 설정을 아래와 같이 입력합니다.
   - **Framework preset:** `None`
   - **Build command:** *(비워둠)*
   - **Build output directory:** `.` (또는 `/` — 프로젝트 루트)
4. **Environment variables (Production & Preview)**에 아래 2개를 추가합니다.
   - `SUPABASE_URL` = `https://<project-ref>.supabase.co`
   - `SUPABASE_ANON_KEY` = `<anon public key>`
5. **Save and Deploy**를 클릭합니다.

### 방법 B. Wrangler CLI 배포 (터미널에서 바로 배포)
```bash
# 1. Cloudflare 로그인
npx wrangler login

# 2. Pages 프로젝트 최초 배포 (functions/api/config.js 포함 배포됨)
npx wrangler pages deploy . --project-name=local-hackathon-builder
```
배포 후 Cloudflare 대시보드 **Workers & Pages → `local-hackathon-builder` → Settings → Environment variables**에서 `SUPABASE_URL`과 `SUPABASE_ANON_KEY`를 등록한 뒤 한 번 더 재배포하면 즉시 반영됩니다.

### 방법 C. Direct Upload (폴더 드래그 앤 드롭 배포)
Direct Upload 방식은 Pages Functions(`functions/`)가 실행되지 않으므로, 업로드 전에 `config.js`에 키를 채워야 합니다.

```bash
# .env.example을 .env로 복사해 값 입력 후 config.js 자동 생성
cp .env.example .env
node scripts/generate-config.mjs
```
또는 `config.js`를 직접 열어 `SUPABASE_URL`, `SUPABASE_ANON_KEY`를 입력한 뒤, Cloudflare Pages → **Upload assets**로 이 폴더를 업로드합니다.

---

## 배포 후 3종 URL 체계 (여러 학교·여러 팀 동시 출전)

배포 도메인이 `https://<프로젝트명>.pages.dev` 일 때 아래 3가지 URL로 운영합니다.

| 구분 | URL 형식 | 단축 URL (Cloudflare Pages) | 용도 |
| --- | --- | --- | --- |
| **관리자 URL** | `https://<프로젝트명>.pages.dev/admin.html` | `/admin` | 학교별·승인코드별 팀 카드 관리, 승인코드 발급/연장/만료/폐기, 팀별 URL·등록 URL 복사, CSV 내보내기 |
| **참가자 등록 URL (공통)** | `https://<프로젝트명>.pages.dev/?register=1` | `/register` | 여러 학교·팀이 동시에 접속해 승인코드로 새 팀을 등록하거나 공유코드로 합류 |
| **참가자 등록 URL (학교/행사 코드 자동입력)** | `https://<프로젝트명>.pages.dev/?code=<승인코드>` | `/join/<승인코드>` | 어드민에서 학교·기관별 승인코드를 발급하고 **등록 URL 복사**로 배포 → 승인코드가 자동 입력된 상태로 팀 등록 시작 |
| **팀별 전용 URL** | `https://<프로젝트명>.pages.dev/?team=<공유코드>` | `/team/<공유코드>` | 어드민 팀 카드 또는 팀 리더의 **팀별 URL 복사**로 배포 → 팀원이 링크를 열면 팀명·학교·정원이 표시되고 이름/전화번호/학교만 입력해 즉시 합류 |

정상 연동되면 상단 상태 배지에 **`Supabase 연동`** / **`Supabase Free Tier 연동됨`**이 표시됩니다.

---

## 운영 보안 팁 (무료로 `/admin.html` 보호하기)

정적 어드민 페이지(`/admin.html`)는 누구나 URL을 알면 접근할 수 있으므로, 실제 행사 운영 시에는 **Cloudflare Zero Trust Access (무료 티어, 최대 50명)**를 설정하는 것을 권장합니다.

1. Cloudflare Dashboard → **Zero Trust → Access → Applications → Add an application → Self-hosted**
2. Application domain: `<프로젝트명>.pages.dev`, Path: `admin.html` (및 `admin`)
3. Policy에 운영자 이메일(One-time PIN)만 허용하도록 추가하면 별도 로그인 서버 없이 어드민 페이지가 안전하게 보호됩니다.

---

## 로컬 실행 및 테스트

```bash
# 방법 1: Wrangler로 Pages Functions 포함 로컬 실행 (권장)
# (.dev.vars 파일에 SUPABASE_URL, SUPABASE_ANON_KEY를 넣으면 /api/config 테스트 가능)
npx wrangler pages dev .

# 방법 2: 단순 정적 서버로 확인 (config.js 미설정 시 로컬 데모 모드로 동작)
npx serve .
```
로컬 데모 모드에서는 기본 승인코드 **`START-7D-DEMO`**, 샘플 팀 공유코드 **`TEAM-8K2P`**로 바로 로그인·합류·어드민 연동을 테스트할 수 있습니다.
