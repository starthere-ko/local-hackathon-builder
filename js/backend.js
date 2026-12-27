/* ============================================================================
 * StartCheck 공용 백엔드 어댑터 (v5)
 * - Supabase Free Tier RPC + 세션 토큰 검증 + 섹션별 병합 저장 + Private Storage
 * - ?demo=1 또는 미설정 시 독립 localStorage 샌드박스 폴백 (동일 로직 보장)
 * ============================================================================ */
(function (global) {
  'use strict';

  var LS_CODES_BASE = 'lhb_shared_codes_v5';
  var LS_TEAMS_BASE = 'lhb_shared_teams_v5';
  var LS_CODES_DEMO = 'lhb_demo_codes_v5';
  var LS_TEAMS_DEMO = 'lhb_demo_teams_v5';
  var SS_CF_ADMIN_TOKEN = 'lhb_cf_admin_token_v5';
  var memFallback = {};

  function getCfAdminToken() {
    try { return (global.sessionStorage && global.sessionStorage.getItem(SS_CF_ADMIN_TOKEN)) || ''; } catch (e) { return memFallback[SS_CF_ADMIN_TOKEN] || ''; }
  }

  function setCfAdminToken(tok) {
    try {
      if (global.sessionStorage) {
        if (tok) global.sessionStorage.setItem(SS_CF_ADMIN_TOKEN, tok);
        else global.sessionStorage.removeItem(SS_CF_ADMIN_TOKEN);
      }
    } catch (e) {}
    memFallback[SS_CF_ADMIN_TOKEN] = tok || '';
  }

  function isDemoModeRequested() {
    try {
      if (!global.location || !global.URLSearchParams) return false;
      return new global.URLSearchParams(global.location.search).get('demo') === '1';
    } catch (e) {
      return false;
    }
  }

  var state = {
    initialized: false,
    demo: isDemoModeRequested(),
    mode: 'local', // 'cloudflare' | 'supabase' | 'demo' | 'local'
    client: null,
    config: {
      BACKEND_MODE: '',
      API_BASE: '/api',
      STORAGE_MODE: '',
      SUPABASE_URL: '',
      SUPABASE_ANON_KEY: '',
      SCHOOL_NAME: '',
      AUTH_IDENTIFIER_MODE: 'student_code',
      SLIDE_PHOTO_BUCKET: 'team-slide-photos'
    }
  };

  function codesKey() { return state.demo ? LS_CODES_DEMO : LS_CODES_BASE; }
  function teamsKey() { return state.demo ? LS_TEAMS_DEMO : LS_TEAMS_BASE; }

  function clean(v) {
    return String(v === undefined || v === null ? '' : v).trim();
  }

  function normPhone(v) {
    return clean(v).replace(/[^0-9]/g, '');
  }

  function randCode(len) {
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var out = '';
    for (var i = 0; i < len; i++) {
      out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
  }

  function randHex(len) {
    var chars = 'abcdef0123456789';
    var out = '';
    for (var i = 0; i < len; i++) {
      out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
  }

  function uuidLike(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + randCode(6).toLowerCase();
  }

  function lsGet(key) {
    try { return global.localStorage.getItem(key); } catch (e) { return memFallback[key] || null; }
  }

  function lsSet(key, val) {
    try {
      global.localStorage.setItem(key, val);
    } catch (e) {
      memFallback[key] = val;
      if (e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014)) {
        var err = new Error('브라우저 저장 공간이 부족합니다. 사진 용량이나 개수를 줄인 뒤 다시 시도해 주세요.');
        err.code = 'QUOTA_EXCEEDED';
        throw err;
      }
    }
  }

  function getIdentifierMode() {
    var m = clean((global.APP_CONFIG && global.APP_CONFIG.AUTH_IDENTIFIER_MODE) || state.config.AUTH_IDENTIFIER_MODE || 'student_code');
    return m === 'phone' ? 'phone' : 'student_code';
  }

  function getPhotoBucket() {
    return clean((global.APP_CONFIG && global.APP_CONFIG.SLIDE_PHOTO_BUCKET) || state.config.SLIDE_PHOTO_BUCKET || 'team-slide-photos');
  }

  function getIdentifierMeta() {
    var mode = getIdentifierMode();
    if (mode === 'phone') {
      return {
        mode: 'phone',
        label: '전화번호',
        inputType: 'tel',
        placeholder: '010-1234-5678',
        column: 'phone',
        validate: function (val) {
          var v = clean(val);
          if (!/^01[016789]-?\d{3,4}-?\d{4}$/.test(v)) {
            return '전화번호는 010-0000-0000 형식으로 입력해 주세요.';
          }
          return '';
        }
      };
    }
    return {
      mode: 'student_code',
      label: '학번 (또는 닉네임)',
      inputType: 'text',
      placeholder: '예: 20260001 또는 민수',
      column: 'student_code',
      validate: function (val) {
        var v = clean(val);
        if (v.length < 2 || v.length > 30) {
          return '학번(또는 닉네임)은 2~30자로 입력해 주세요.';
        }
        return '';
      }
    };
  }

  function validatePin(pin) {
    return /^\d{4}$/.test(clean(pin));
  }

  function codeStatus(c) {
    if (!c) return 'missing';
    if (c.is_revoked) return 'revoked';
    var exp = new Date(c.expires_at).getTime();
    if (!exp || Date.now() >= exp) return 'expired';
    return 'active';
  }

  function sortMembers(members) {
    return (members || []).slice().sort(function (a, b) {
      if (a.role === 'leader' && b.role !== 'leader') return -1;
      if (b.role === 'leader' && a.role !== 'leader') return 1;
      return String(a.joined_at || '').localeCompare(String(b.joined_at || ''));
    });
  }

  function sanitizeLocalMember(m) {
    return {
      id: m.id,
      team_id: m.team_id || '',
      display_name: m.display_name,
      phone: m.phone || null,
      student_code: m.student_code || null,
      school: m.school || '',
      role: m.role || 'member',
      joined_at: m.joined_at,
      privacy_agreed_at: m.privacy_agreed_at || null,
      has_pin: Boolean(m.pin_plain),
      pin_fail_count: m.pin_fail_count || 0,
      pin_locked_until: m.pin_locked_until || null
    };
  }

  function buildSeedCodes() {
    var now = Date.now();
    return [
      {
        id: 'demo-code-1',
        code: 'DEMO-7D-A1B2',
        memo: '2026 충남·대전 연합 체험 트랙 (7일)',
        expires_at: new Date(now + 7 * 86400000).toISOString(),
        is_revoked: false,
        created_at: new Date(now).toISOString()
      },
      {
        id: 'demo-code-2',
        code: 'KYU-30D-LOCAL',
        memo: '건양대학교 창업실전 트랙 (30일)',
        expires_at: new Date(now + 30 * 86400000).toISOString(),
        is_revoked: false,
        created_at: new Date(now - 3600000).toISOString()
      },
      {
        id: 'demo-code-3',
        code: 'DEMO-1D-EXPIRED',
        memo: '만료 자동 차단 체험용 코드',
        expires_at: new Date(now - 86400000).toISOString(),
        is_revoked: false,
        created_at: new Date(now - 2 * 86400000).toISOString()
      },
      {
        id: 'demo-code-4',
        code: 'DEMO-7D-REVOKED',
        memo: '폐기 차단 체험용 코드',
        expires_at: new Date(now + 14 * 86400000).toISOString(),
        is_revoked: true,
        created_at: new Date(now - 7200000).toISOString()
      }
    ];
  }

  function buildSeedTeams() {
    var nowIso = new Date().toISOString();
    return [
      {
        id: 'demo-team-1',
        name: '궁동레이더',
        school: '충남대학교',
        share_code: 'TEAM-8K2P',
        approval_code: 'DEMO-7D-A1B2',
        leader_member_id: 'demo-mem-1',
        is_blocked: false,
        section_updated_at: { problem: nowIso, startcheck: nowIso, mvp: nowIso, slide: nowIso },
        project_data: {
          problem: {
            id: 'scout-1',
            source: 'live',
            title: '눈오는날에 자전거를 타면 위험하다.',
            region: '대전광역시 유성구 궁동·어은동',
            body: '눈 오는 날 어은동·궁동 일대에서 자전거 이용 시 미끄럼 사고 위험이 높다. 안전한 우회 경로 안내나 결빙 주의 구간 공유가 부족한 상황이다.',
            tags: '#어은동 #궁동 #자전거 #겨울안전',
            url: 'https://scoutedu.kr/localHeroes/map',
            author: '김세훈',
            date: '2026.10.26'
          },
          startcheck: {
            memos: {
              real: '눈 오는 날 궁동·어은동 언덕과 이면도로에서 자전거 미끄럼 사고 위험이 반복됨',
              target: '궁동·어은동 거주 대학생 및 공용자전거(타슈) 통학 이용자',
              access: '충남대·KAIST 인근 자전거 거치대와 교내 커뮤니티에서 즉시 인터뷰 가능',
              scope: '결빙 주의 구간 원클릭 제보 + 안전 우회 경로 보기',
              sustain: '대학 학생회·지자체 겨울철 안전 캠페인 연동 및 제설 우선 구역 데이터 제공'
            },
            hypothesis: '결빙 위험 구간을 지도에서 미리 보고 우회하면 눈 오는 날 자전거 이용자의 미끄럼 불안이 줄어들 것이다.',
            question: '최근 눈 온 날 자전거를 타다가 위험하다고 느낀 구간이 어디였고, 그때 어떻게 대처하셨나요?',
            validationResult: '타슈 이용 학생 5명 중 4명이 내리막길 결빙 구간을 모르고 들어갔다가 넘어질 뻔했다고 답함.',
            validationPivot: '단순 지도 표시 대신 "가장 위험한 내리막 3곳" 카드와 우회 길 안내를 첫 화면 상단에 배치하기로 변경.'
          },
          mvp: {
            teamName: '궁동레이더',
            solTitle: '눈 오는 날 자전거 안전 우회 지도',
            target: '궁동·어은동 거주 대학생 및 공용자전거(타슈) 통학 이용자',
            approach: '이용자가 미끄러운 결빙 구간을 핀으로 제보하면 다른 이용자가 안전한 우회 길을 바로 확인한다.',
            f1: '미끄러운 구간 원클릭 제보',
            f2: '안전한 길·위험 구간 골라 보기',
            f3: '눈 치워진 길 체크 및 한 줄 후기',
            model: '지자체 안전 캠페인 제휴 및 학교 커뮤니티 홍보',
            tool: 'aistudio'
          },
          slide: { designId: 'editorial', refUrl: '', contentStyle: 'text', photos: [] }
        },
        created_at: nowIso,
        updated_at: nowIso,
        members: [
          { id: 'demo-mem-1', team_id: 'demo-team-1', display_name: '김민수', student_code: '20260001', phone: '010-1234-5678', school: '충남대학교', role: 'leader', pin_plain: '1234', pin_fail_count: 0, pin_locked_until: null, privacy_agreed_at: nowIso, session_token: 'demo-tok-1', joined_at: nowIso },
          { id: 'demo-mem-2', team_id: 'demo-team-1', display_name: '이서연', student_code: '20260002', phone: '010-2345-6789', school: '충남대학교', role: 'member', pin_plain: '1234', pin_fail_count: 0, pin_locked_until: null, privacy_agreed_at: nowIso, session_token: 'demo-tok-2', joined_at: nowIso },
          { id: 'demo-mem-3', team_id: 'demo-team-1', display_name: '박지훈', student_code: '20260003', phone: '010-3456-7890', school: 'KAIST', role: 'member', pin_plain: '1234', pin_fail_count: 0, pin_locked_until: null, privacy_agreed_at: nowIso, session_token: 'demo-tok-3', joined_at: nowIso }
        ]
      },
      {
        id: 'demo-team-2',
        name: '딸기시계',
        school: '건양대학교',
        share_code: 'TEAM-3M9R',
        approval_code: 'KYU-30D-LOCAL',
        leader_member_id: 'demo-mem-4',
        is_blocked: false,
        section_updated_at: { problem: nowIso, startcheck: nowIso, mvp: nowIso, slide: nowIso },
        project_data: {
          problem: {
            id: 'sample-1',
            source: 'sample',
            title: '끝물 딸기 수확 일손 부족과 청년 놀거리 부족',
            region: '충청남도 논산시',
            body: '논산은 청년이 즐길 거리가 부족하고, 딸기 농가는 끝물 딸기를 싸게 넘기면서도 수확에 계속 일손을 들여야 한다.',
            tags: '#논산 #딸기 #농촌일손 #청년',
            url: 'https://scoutedu.kr/localHeroes/map',
            author: '대표 사례',
            date: '사례'
          },
          startcheck: {
            memos: {
              real: '끝물 딸기는 단가가 낮아도 수확 일손이 필요하고, 지역 청년은 즐길 거리가 부족함',
              target: '주말에 논산을 찾는 2030 청년과 일손이 부족한 딸기 농가',
              access: '논산 딸기 농가 2~3곳과 대학 청년 커뮤니티에서 바로 확인 가능',
              scope: '주말 수확 체험 예약 + 농가별 남은 일손 현황 보기',
              sustain: '농가 홍보·체험 프로그램 수수료(청년은 무료 예약)'
            },
            hypothesis: '수확을 주말 체험으로 바꾸면 농가 일손과 청년 놀거리 문제가 동시에 풀릴 것이다.',
            question: '주말에 농촌 체험을 예약한다면 시간·가격·혜택 중 무엇이 가장 중요하신가요?',
            validationResult: '',
            validationPivot: ''
          },
          mvp: {
            teamName: '딸기시계',
            solTitle: '끝물 딸기 주말 수확 체험 예약',
            target: '주말에 논산을 찾는 2030 청년과 일손이 부족한 딸기 농가',
            approach: '청년이 주말 체험을 예약하면 농가의 남은 일손 수요와 자동으로 연결한다.',
            f1: '주말 수확 체험 날짜·인원 예약',
            f2: '농가별 필요한 일손 현황 보기',
            f3: '수확 인증샷 및 후기 공유',
            model: '농가 홍보·체험 프로그램 수수료(참가자 무료)',
            tool: 'lovable'
          },
          slide: { designId: 'local-warm', refUrl: '', contentStyle: 'image', photos: [] }
        },
        created_at: nowIso,
        updated_at: nowIso,
        members: [
          { id: 'demo-mem-4', team_id: 'demo-team-2', display_name: '최유진', student_code: '20260004', phone: '010-4567-8901', school: '건양대학교', role: 'leader', pin_plain: '1234', pin_fail_count: 0, pin_locked_until: null, privacy_agreed_at: nowIso, session_token: 'demo-tok-4', joined_at: nowIso },
          { id: 'demo-mem-5', team_id: 'demo-team-2', display_name: '정우성', student_code: '20260005', phone: '010-5678-9012', school: '건양대학교', role: 'member', pin_plain: '1234', pin_fail_count: 0, pin_locked_until: null, privacy_agreed_at: nowIso, session_token: 'demo-tok-5', joined_at: nowIso }
        ]
      },
      {
        id: 'demo-team-3',
        name: '배터리링크',
        school: '한밭대학교',
        share_code: 'TEAM-5N7Q',
        approval_code: 'DEMO-7D-A1B2',
        leader_member_id: 'demo-mem-6',
        is_blocked: false,
        section_updated_at: { problem: nowIso, mvp: nowIso, slide: nowIso },
        project_data: {
          problem: {
            id: 'scout-7',
            source: 'live',
            title: '대학가 외부 활동 중 스마트폰 배터리 부족 시 즉시 충전할 곳을 찾기 어렵다.',
            region: '대전광역시 유성구 궁동·어은동',
            body: '궁동·어은동 대학가에서 학생들이 외부 활동 중 배터리가 부족해졌을 때 필요한 순간에 간편히 충전할 거점 파악이 어렵다.',
            tags: '#궁동 #어은동 #충전 #대학생활',
            url: 'https://scoutedu.kr/localHeroes/map',
            author: '하재민',
            date: '2026.10.19'
          },
          mvp: {
            teamName: '배터리링크',
            solTitle: '대학가 1분 무료 충전·콘센트 지도',
            target: '궁동·어은동에서 장시간 머무는 대학생 및 방문객',
            approach: '현재 위치 기준 콘센트·보조배터리 대여 가능 카페와 학생회관을 실시간 표시한다.',
            f1: '내 주변 충전 가능 거점 필터',
            f2: '콘센트 좌석 혼잡도 제보',
            f3: '제휴 카페 음료 할인 쿠폰',
            model: '제휴 카페 노출·방문 유도 쿠폰 연동',
            tool: 'general'
          },
          slide: { designId: 'card-grid', refUrl: '', contentStyle: 'text', photos: [] }
        },
        created_at: nowIso,
        updated_at: nowIso,
        members: [
          { id: 'demo-mem-6', team_id: 'demo-team-3', display_name: '강도윤', student_code: '20260006', phone: '010-6789-0123', school: '한밭대학교', role: 'leader', pin_plain: '1234', pin_fail_count: 0, pin_locked_until: null, privacy_agreed_at: nowIso, session_token: 'demo-tok-6', joined_at: nowIso },
          { id: 'demo-mem-7', team_id: 'demo-team-3', display_name: '윤하은', student_code: '20260007', phone: '010-7890-1234', school: '한밭대학교', role: 'member', pin_plain: '1234', pin_fail_count: 0, pin_locked_until: null, privacy_agreed_at: nowIso, session_token: 'demo-tok-7', joined_at: nowIso },
          { id: 'demo-mem-8', team_id: 'demo-team-3', display_name: '서준호', student_code: '20260008', phone: '010-8901-2345', school: '충남대학교', role: 'member', pin_plain: '1234', pin_fail_count: 0, pin_locked_until: null, privacy_agreed_at: nowIso, session_token: 'demo-tok-8', joined_at: nowIso },
          { id: 'demo-mem-9', team_id: 'demo-team-3', display_name: '임지아', student_code: '20260009', phone: '010-9012-3456', school: 'KAIST', role: 'member', pin_plain: '1234', pin_fail_count: 0, pin_locked_until: null, privacy_agreed_at: nowIso, session_token: 'demo-tok-9', joined_at: nowIso },
          { id: 'demo-mem-10', team_id: 'demo-team-3', display_name: '한승우', student_code: '20260010', phone: '010-9123-4567', school: '한밭대학교', role: 'member', pin_plain: '1234', pin_fail_count: 0, pin_locked_until: null, privacy_agreed_at: nowIso, session_token: 'demo-tok-10', joined_at: nowIso }
        ]
      }
    ];
  }

  function seedLocalDataIfNeeded(force) {
    if (force || !lsGet(codesKey())) {
      lsSet(codesKey(), JSON.stringify(buildSeedCodes()));
    }
    if (force || !lsGet(teamsKey())) {
      lsSet(teamsKey(), JSON.stringify(buildSeedTeams()));
    }
  }

  function resetDemoData() {
    var prev = state.demo;
    state.demo = true;
    seedLocalDataIfNeeded(true);
    state.demo = prev;
    return true;
  }

  function readLocalCodes() {
    seedLocalDataIfNeeded(false);
    try { return JSON.parse(lsGet(codesKey()) || '[]'); } catch (e) { return []; }
  }

  function writeLocalCodes(list) {
    lsSet(codesKey(), JSON.stringify(list));
  }

  function readLocalTeams() {
    seedLocalDataIfNeeded(false);
    try { return JSON.parse(lsGet(teamsKey()) || '[]'); } catch (e) { return []; }
  }

  function writeLocalTeams(list) {
    lsSet(teamsKey(), JSON.stringify(list));
  }

  async function loadRuntimeConfig() {
    var cfg = Object.assign({
      BACKEND_MODE: '',
      API_BASE: '/api',
      STORAGE_MODE: '',
      SUPABASE_URL: '',
      SUPABASE_ANON_KEY: '',
      SCHOOL_NAME: '',
      AUTH_IDENTIFIER_MODE: 'student_code',
      SLIDE_PHOTO_BUCKET: 'team-slide-photos'
    }, global.APP_CONFIG || {});

    if (global.location && /^https?:$/i.test(global.location.protocol) && typeof fetch === 'function') {
      try {
        var res = await fetch('/api/config', { cache: 'no-store' });
        if (res.ok) {
          var ct = res.headers.get('content-type') || '';
          if (ct.indexOf('application/json') >= 0) {
            var json = await res.json();
            if (clean(json.BACKEND_MODE)) cfg.BACKEND_MODE = clean(json.BACKEND_MODE);
            if (clean(json.API_BASE)) cfg.API_BASE = clean(json.API_BASE);
            if (clean(json.STORAGE_MODE)) cfg.STORAGE_MODE = clean(json.STORAGE_MODE);
            if (clean(json.SUPABASE_URL)) cfg.SUPABASE_URL = clean(json.SUPABASE_URL);
            if (clean(json.SUPABASE_ANON_KEY)) cfg.SUPABASE_ANON_KEY = clean(json.SUPABASE_ANON_KEY);
            if (clean(json.SCHOOL_NAME) && !clean(cfg.SCHOOL_NAME)) cfg.SCHOOL_NAME = clean(json.SCHOOL_NAME);
            if (clean(json.AUTH_IDENTIFIER_MODE)) cfg.AUTH_IDENTIFIER_MODE = clean(json.AUTH_IDENTIFIER_MODE);
          }
        }
      } catch (e) {}
    }

    cfg.BACKEND_MODE = clean(cfg.BACKEND_MODE).toLowerCase();
    cfg.API_BASE = clean(cfg.API_BASE).replace(/\/+$/, '') || '/api';
    cfg.STORAGE_MODE = clean(cfg.STORAGE_MODE).toLowerCase();
    cfg.SUPABASE_URL = clean(cfg.SUPABASE_URL);
    cfg.SUPABASE_ANON_KEY = clean(cfg.SUPABASE_ANON_KEY);
    cfg.SCHOOL_NAME = clean(cfg.SCHOOL_NAME);
    cfg.AUTH_IDENTIFIER_MODE = cfg.AUTH_IDENTIFIER_MODE === 'phone' ? 'phone' : 'student_code';
    cfg.SLIDE_PHOTO_BUCKET = clean(cfg.SLIDE_PHOTO_BUCKET) || 'team-slide-photos';
    global.APP_CONFIG = cfg;
    return cfg;
  }

  async function cfRequest(subPath, opts) {
    opts = opts || {};
    var method = opts.method || 'POST';
    var base = (state.config && state.config.API_BASE) || '/api';
    var url = base + (subPath.charAt(0) === '/' ? subPath : '/' + subPath);
    var headers = {};
    if (opts.admin) {
      var tok = getCfAdminToken();
      if (tok) headers['Authorization'] = 'Bearer ' + tok;
    }

    var fetchOpts = { method: method, headers: headers, cache: 'no-store' };
    if (opts.formData) {
      fetchOpts.body = opts.formData;
    } else if (method !== 'GET' && opts.body !== undefined) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      fetchOpts.body = JSON.stringify(opts.body);
    }

    var res = await fetch(url, fetchOpts);
    var data = null;
    try { data = await res.json(); } catch (e) {}

    if (!res.ok) {
      throw new Error((data && data.error) || ('요청 처리에 실패했습니다. (HTTP ' + res.status + ')'));
    }
    if (data && data.ok === false && !opts.allowFailPayload) {
      throw new Error(data.error || '요청 처리에 실패했습니다.');
    }
    return data;
  }

  async function init(opts) {
    opts = opts || {};
    if (state.initialized) return { mode: state.mode, demo: state.demo, config: state.config };
    state.demo = isDemoModeRequested();

    var cfg = await loadRuntimeConfig();
    state.config = cfg;

    if (state.demo) {
      state.client = null;
      state.mode = 'demo';
      seedLocalDataIfNeeded(false);
      state.initialized = true;
      return { mode: state.mode, demo: true, config: state.config };
    }

    if (cfg.BACKEND_MODE === 'cloudflare') {
      state.client = null;
      state.mode = 'cloudflare';
    } else if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && global.supabase && typeof global.supabase.createClient === 'function') {
      state.client = global.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
        auth: {
          persistSession: Boolean(opts.persistAuth),
          autoRefreshToken: Boolean(opts.persistAuth)
        }
      });
      state.mode = 'supabase';
    } else {
      state.client = null;
      state.mode = 'local';
      seedLocalDataIfNeeded(false);
    }

    state.initialized = true;
    return { mode: state.mode, demo: false, config: state.config };
  }

  function errMsg(err, fallback) {
    if (!err) return fallback || '요청 처리 중 오류가 발생했습니다.';
    return err.message || err.details || err.hint || fallback || '요청 처리 중 오류가 발생했습니다.';
  }

  function matchLocalMember(members, name, identifier, mode) {
    var cleanName = clean(name);
    var cleanIdent = clean(identifier);
    return (members || []).find(function (m) {
      if (m.display_name !== cleanName) return false;
      if (mode === 'phone') {
        return normPhone(m.phone || '') === normPhone(cleanIdent);
      }
      return clean(m.student_code || m.phone || '').toLowerCase() === cleanIdent.toLowerCase();
    });
  }

  function verifyLocalSession(team, memberId, sessionToken) {
    var member = (team.members || []).find(function (m) { return m.id === memberId; });
    if (!member) throw new Error('팀 구성원 정보를 찾을 수 없습니다.');
    if (!sessionToken || member.session_token !== sessionToken) {
      throw new Error('세션이 만료되었거나 다른 기기에서 재로그인되었습니다. 다시 로그인해 주세요.');
    }
    return member;
  }

  /* ==========================================================================
   * 참가자용 API (index.html)
   * ========================================================================== */

  async function createTeam(params) {
    await init();
    var mode = getIdentifierMode();
    var meta = getIdentifierMeta();
    var approvalCode = clean(params.approvalCode).toUpperCase();
    var teamName = clean(params.teamName);
    var name = clean(params.name);
    var identifier = clean(params.identifier !== undefined ? params.identifier : params.phone);
    var school = clean(params.school);
    var pin = clean(params.pin);
    var privacyAgreed = Boolean(params.privacyAgreed);

    if (!privacyAgreed) throw new Error('개인정보 수집·이용에 동의해 주세요.');
    if (!name || !identifier || !school) throw new Error('이름, 학교, ' + meta.label + '을 모두 입력해 주세요.');
    var identErr = meta.validate(identifier);
    if (identErr) throw new Error(identErr);
    if (!validatePin(pin)) throw new Error('개인 PIN은 숫자 4자리로 입력해 주세요.');
    if (!approvalCode) throw new Error('승인코드를 입력해 주세요.');

    if (state.mode === 'cloudflare') {
      return await cfRequest('/teams/create', {
        body: {
          approvalCode: approvalCode,
          teamName: teamName,
          name: name,
          identifier: identifier,
          identifierMode: mode,
          school: school,
          pin: pin,
          privacyAgreed: privacyAgreed
        }
      });
    }

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('create_team', {
        p_approval_code: approvalCode,
        p_team_name: teamName,
        p_display_name: name,
        p_identifier: identifier,
        p_identifier_mode: mode,
        p_school: school,
        p_pin: pin,
        p_privacy_agreed: privacyAgreed
      });
      if (res.error) throw new Error(errMsg(res.error, '팀 생성에 실패했습니다.'));
      if (res.data && res.data.ok === false) throw new Error(res.data.error || '팀 생성에 실패했습니다.');
      return res.data;
    }

    var codes = readLocalCodes();
    var codeRow = codes.find(function (c) { return c.code.toUpperCase() === approvalCode; });
    if (!codeRow) throw new Error('존재하지 않는 승인코드입니다.');
    if (codeRow.is_revoked) throw new Error('폐기된 승인코드입니다. 운영자에게 문의해 주세요.');
    if (codeStatus(codeRow) !== 'active') throw new Error('유효기간이 만료된 승인코드입니다.');

    var teams = readLocalTeams();
    var shareCode;
    do {
      shareCode = 'TEAM-' + randCode(4);
    } while (teams.some(function (t) { return t.share_code === shareCode; }));

    var nowIso = new Date().toISOString();
    var token = randHex(32);
    var teamId = uuidLike('team');
    var member = {
      id: uuidLike('mem'),
      team_id: teamId,
      display_name: name,
      phone: mode === 'phone' ? identifier : null,
      student_code: mode === 'student_code' ? identifier : null,
      school: school,
      role: 'leader',
      pin_plain: pin,
      pin_fail_count: 0,
      pin_locked_until: null,
      privacy_agreed_at: nowIso,
      session_token: token,
      joined_at: nowIso
    };
    var team = {
      id: teamId,
      name: teamName || (name + ' 팀'),
      school: school,
      share_code: shareCode,
      approval_code: codeRow.code,
      leader_member_id: member.id,
      is_blocked: false,
      section_updated_at: {},
      project_data: {},
      created_at: nowIso,
      updated_at: nowIso,
      members: [member]
    };
    teams.unshift(team);
    writeLocalTeams(teams);

    return {
      ok: true,
      session_token: token,
      team: Object.assign({}, team, { members: undefined }),
      member: sanitizeLocalMember(member),
      members: sortMembers(team.members).map(sanitizeLocalMember),
      approval: {
        code: codeRow.code,
        memo: codeRow.memo,
        expires_at: codeRow.expires_at,
        is_revoked: codeRow.is_revoked
      }
    };
  }

  async function joinTeam(params) {
    await init();
    var mode = getIdentifierMode();
    var meta = getIdentifierMeta();
    var shareCode = clean(params.shareCode).toUpperCase();
    var name = clean(params.name);
    var identifier = clean(params.identifier !== undefined ? params.identifier : params.phone);
    var school = clean(params.school);
    var pin = clean(params.pin);
    var privacyAgreed = Boolean(params.privacyAgreed);

    if (!name || !identifier || !school) throw new Error('이름, 학교, ' + meta.label + '을 모두 입력해 주세요.');
    var identErr = meta.validate(identifier);
    if (identErr) throw new Error(identErr);
    if (!validatePin(pin)) throw new Error('개인 PIN은 숫자 4자리로 입력해 주세요.');
    if (!shareCode) throw new Error('팀 공유코드를 입력해 주세요.');

    if (state.mode === 'cloudflare') {
      return await cfRequest('/teams/join', {
        body: {
          shareCode: shareCode,
          name: name,
          identifier: identifier,
          identifierMode: mode,
          school: school,
          pin: pin,
          privacyAgreed: privacyAgreed
        }
      });
    }

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('join_team', {
        p_share_code: shareCode,
        p_display_name: name,
        p_identifier: identifier,
        p_identifier_mode: mode,
        p_school: school,
        p_pin: pin,
        p_privacy_agreed: privacyAgreed
      });
      if (res.error) throw new Error(errMsg(res.error, '팀 합류에 실패했습니다.'));
      if (res.data && res.data.ok === false) throw new Error(res.data.error || '팀 합류에 실패했습니다.');
      return res.data;
    }

    var teams = readLocalTeams();
    var team = teams.find(function (t) { return t.share_code.toUpperCase() === shareCode; });
    if (!team) throw new Error('일치하는 팀 공유코드를 찾을 수 없습니다.');
    if (team.is_blocked) throw new Error('현재 접근이 차단된 팀입니다. 운영자에게 문의해 주세요.');

    var codes = readLocalCodes();
    var codeRow = codes.find(function (c) { return c.code === team.approval_code; });
    if (!codeRow || codeStatus(codeRow) !== 'active') {
      throw new Error('이 팀의 승인코드가 만료되었거나 폐기되었습니다.');
    }

    var existing = matchLocalMember(team.members, name, identifier, mode);
    var token = randHex(32);
    var nowIso = new Date().toISOString();
    var pinWasSet = false;
    var member;

    if (existing) {
      if (existing.pin_locked_until && new Date(existing.pin_locked_until).getTime() > Date.now()) {
        throw new Error('PIN 5회 연속 오류로 5분간 잠겼습니다. 잠시 후 다시 시도하거나 운영자에게 PIN 초기화를 요청하세요.');
      }
      if (!existing.pin_plain) {
        if (!privacyAgreed && !existing.privacy_agreed_at) {
          throw new Error('개인정보 수집·이용에 동의해 주세요.');
        }
        existing.pin_plain = pin;
        existing.pin_fail_count = 0;
        existing.pin_locked_until = null;
        existing.school = school;
        existing.privacy_agreed_at = existing.privacy_agreed_at || nowIso;
        existing.session_token = token;
        pinWasSet = true;
      } else {
        if (existing.pin_plain !== pin) {
          existing.pin_fail_count = (existing.pin_fail_count || 0) + 1;
          if (existing.pin_fail_count >= 5) {
            existing.pin_locked_until = new Date(Date.now() + 5 * 60000).toISOString();
          }
          writeLocalTeams(teams);
          if (existing.pin_fail_count >= 5) {
            throw new Error('PIN을 5회 틀려 5분간 잠겼습니다. 운영자에게 PIN 초기화를 요청하세요.');
          }
          throw new Error('개인 PIN 4자리가 일치하지 않습니다. (' + existing.pin_fail_count + '/5회 오류)');
        }
        existing.pin_fail_count = 0;
        existing.pin_locked_until = null;
        existing.school = school;
        existing.session_token = token;
      }
      member = existing;
    } else {
      if (!privacyAgreed) throw new Error('개인정보 수집·이용에 동의해 주세요.');
      if ((team.members || []).length >= 5) {
        throw new Error('팀원은 리더 포함 최대 5명까지만 등록할 수 있습니다.');
      }
      member = {
        id: uuidLike('mem'),
        team_id: team.id,
        display_name: name,
        phone: mode === 'phone' ? identifier : null,
        student_code: mode === 'student_code' ? identifier : null,
        school: school,
        role: 'member',
        pin_plain: pin,
        pin_fail_count: 0,
        pin_locked_until: null,
        privacy_agreed_at: nowIso,
        session_token: token,
        joined_at: nowIso
      };
      team.members.push(member);
    }

    team.updated_at = nowIso;
    writeLocalTeams(teams);

    return {
      ok: true,
      session_token: token,
      pin_was_set: pinWasSet,
      team: Object.assign({}, team, { members: undefined }),
      member: sanitizeLocalMember(member),
      members: sortMembers(team.members).map(sanitizeLocalMember),
      approval: {
        code: codeRow.code,
        memo: codeRow.memo,
        expires_at: codeRow.expires_at,
        is_revoked: codeRow.is_revoked
      }
    };
  }

  async function loginMember(params) {
    await init();
    var mode = getIdentifierMode();
    var meta = getIdentifierMeta();
    var shareCode = clean(params.shareCode).toUpperCase();
    var name = clean(params.name);
    var identifier = clean(params.identifier !== undefined ? params.identifier : params.phone);
    var pin = clean(params.pin);

    if (!shareCode || !name || !identifier || !validatePin(pin)) {
      throw new Error('공유코드, 이름, ' + meta.label + ', 개인 PIN 4자리를 모두 입력해 주세요.');
    }

    if (state.mode === 'cloudflare') {
      return await cfRequest('/teams/login', {
        body: {
          shareCode: shareCode,
          name: name,
          identifier: identifier,
          identifierMode: mode,
          pin: pin
        }
      });
    }

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('login_member', {
        p_share_code: shareCode,
        p_display_name: name,
        p_identifier: identifier,
        p_identifier_mode: mode,
        p_pin: pin
      });
      if (res.error) throw new Error(errMsg(res.error, '로그인에 실패했습니다.'));
      if (res.data && res.data.ok === false) throw new Error(res.data.error || '로그인에 실패했습니다.');
      return res.data;
    }

    var teams = readLocalTeams();
    var team = teams.find(function (t) { return t.share_code.toUpperCase() === shareCode; });
    if (!team) throw new Error('일치하는 팀 공유코드를 찾을 수 없습니다.');
    if (team.is_blocked) throw new Error('현재 접근이 차단된 팀입니다.');

    var codes = readLocalCodes();
    var codeRow = codes.find(function (c) { return c.code === team.approval_code; });
    if (!codeRow || codeStatus(codeRow) !== 'active') {
      throw new Error('이 팀의 승인코드가 만료되었거나 폐기되었습니다.');
    }

    var existing = matchLocalMember(team.members, name, identifier, mode);
    if (!existing) throw new Error('등록된 팀원 정보를 찾지 못했습니다. 처음 참여라면 [기존 팀 합류]로 들어가세요.');
    if (existing.pin_locked_until && new Date(existing.pin_locked_until).getTime() > Date.now()) {
      throw new Error('PIN 5회 연속 오류로 5분간 잠겼습니다. 운영자에게 PIN 초기화를 요청하세요.');
    }

    var token = randHex(32);
    var pinWasSet = false;
    if (!existing.pin_plain) {
      existing.pin_plain = pin;
      existing.pin_fail_count = 0;
      existing.pin_locked_until = null;
      existing.session_token = token;
      pinWasSet = true;
    } else if (existing.pin_plain !== pin) {
      existing.pin_fail_count = (existing.pin_fail_count || 0) + 1;
      if (existing.pin_fail_count >= 5) {
        existing.pin_locked_until = new Date(Date.now() + 5 * 60000).toISOString();
      }
      writeLocalTeams(teams);
      if (existing.pin_fail_count >= 5) {
        throw new Error('PIN을 5회 틀려 5분간 잠겼습니다. 운영자에게 PIN 초기화를 요청하세요.');
      }
      throw new Error('개인 PIN 4자리가 일치하지 않습니다. (' + existing.pin_fail_count + '/5회 오류)');
    } else {
      existing.pin_fail_count = 0;
      existing.pin_locked_until = null;
      existing.session_token = token;
    }

    writeLocalTeams(teams);
    return {
      ok: true,
      session_token: token,
      pin_was_set: pinWasSet,
      team: Object.assign({}, team, { members: undefined }),
      member: sanitizeLocalMember(existing),
      members: sortMembers(team.members).map(sanitizeLocalMember),
      approval: {
        code: codeRow.code,
        memo: codeRow.memo,
        expires_at: codeRow.expires_at,
        is_revoked: codeRow.is_revoked
      }
    };
  }

  async function getTeamData(teamId, memberId, sessionToken) {
    await init();
    if (!teamId || !memberId || !sessionToken) return { valid: false, reason: 'no_session' };

    if (state.mode === 'cloudflare') {
      return await cfRequest('/teams/data', {
        allowFailPayload: true,
        body: { teamId: teamId, memberId: memberId, sessionToken: sessionToken }
      });
    }

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('get_team_data', {
        p_team_id: teamId,
        p_member_id: memberId,
        p_session_token: sessionToken
      });
      if (res.error) throw new Error(errMsg(res.error, '세션 확인에 실패했습니다.'));
      return res.data;
    }

    var teams = readLocalTeams();
    var team = teams.find(function (t) { return t.id === teamId; });
    if (!team) return { valid: false, reason: 'team_not_found' };

    var member = (team.members || []).find(function (m) { return m.id === memberId; });
    if (!member) return { valid: false, reason: 'member_removed' };
    if (member.session_token !== sessionToken) return { valid: false, reason: 'session_invalid' };

    var codes = readLocalCodes();
    var codeRow = codes.find(function (c) { return c.code === team.approval_code; });
    var st = codeStatus(codeRow);
    var reason = team.is_blocked ? 'team_blocked'
      : !codeRow ? 'code_missing'
      : st === 'revoked' ? 'code_revoked'
      : st === 'expired' ? 'code_expired'
      : 'ok';

    return {
      valid: reason === 'ok',
      reason: reason,
      team: Object.assign({}, team, { members: undefined }),
      member: sanitizeLocalMember(member),
      members: sortMembers(team.members).map(sanitizeLocalMember),
      approval: codeRow ? {
        code: codeRow.code,
        memo: codeRow.memo,
        expires_at: codeRow.expires_at,
        is_revoked: codeRow.is_revoked
      } : null,
      section_updated_at: team.section_updated_at || {}
    };
  }

  async function getTeamPublicPreview(shareCode) {
    await init();
    var code = clean(shareCode).toUpperCase();
    if (!code) return { found: false };

    if (state.mode === 'cloudflare') {
      return await cfRequest('/teams/preview?shareCode=' + encodeURIComponent(code), { method: 'GET', allowFailPayload: true });
    }

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('get_team_public_preview', { p_share_code: code });
      if (res.error) throw new Error(errMsg(res.error, '팀 초대 정보 확인 실패'));
      return res.data || { found: false };
    }

    var teams = readLocalTeams();
    var team = teams.find(function (t) { return t.share_code.toUpperCase() === code; });
    if (!team) return { found: false };

    var codes = readLocalCodes();
    var codeRow = codes.find(function (c) { return c.code === team.approval_code; });
    var schoolSet = [];
    (team.members || []).forEach(function (m) {
      var s = clean(m.school);
      if (s && schoolSet.indexOf(s) < 0) schoolSet.push(s);
    });

    return {
      found: true,
      team_name: team.name,
      share_code: team.share_code,
      school: team.school || (schoolSet[0] || ''),
      member_count: (team.members || []).length,
      max_members: 5,
      schools: schoolSet,
      is_blocked: Boolean(team.is_blocked),
      code_status: codeStatus(codeRow)
    };
  }

  async function updateTeamName(teamId, memberId, sessionToken, newName) {
    await init();
    var cleanName = clean(newName);
    if (!cleanName) throw new Error('팀명을 입력해 주세요.');

    if (state.mode === 'cloudflare') {
      return await cfRequest('/teams/rename', {
        body: { teamId: teamId, memberId: memberId, sessionToken: sessionToken, newName: cleanName }
      });
    }

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('update_team_name', {
        p_team_id: teamId,
        p_member_id: memberId,
        p_session_token: sessionToken,
        p_new_name: cleanName
      });
      if (res.error) throw new Error(errMsg(res.error, '팀명 수정에 실패했습니다.'));
      return res.data;
    }

    var teams = readLocalTeams();
    var team = teams.find(function (t) { return t.id === teamId; });
    if (!team) throw new Error('팀 정보를 찾을 수 없습니다.');
    if (team.is_blocked) throw new Error('차단된 팀은 수정할 수 없습니다.');

    var codes = readLocalCodes();
    var codeRow = codes.find(function (c) { return c.code === team.approval_code; });
    if (!codeRow || codeStatus(codeRow) !== 'active') {
      throw new Error('승인코드가 만료되었거나 폐기되었습니다.');
    }

    var member = verifyLocalSession(team, memberId, sessionToken);
    if (member.role !== 'leader' || team.leader_member_id !== memberId) {
      throw new Error('팀 리더만 팀명을 수정할 수 있습니다.');
    }

    team.name = cleanName;
    if (team.project_data && team.project_data.mvp) {
      team.project_data.mvp.teamName = cleanName;
    }
    team.updated_at = new Date().toISOString();
    writeLocalTeams(teams);
    return Object.assign({}, team, { members: undefined });
  }

  async function saveTeamSection(teamId, memberId, sessionToken, sectionKey, payload, expectedUpdatedAt) {
    await init();
    if (!teamId || !memberId || !sessionToken) return null;
    if (['problem', 'startcheck', 'mvp', 'slide'].indexOf(sectionKey) < 0) {
      throw new Error('허용되지 않은 섹션 키입니다.');
    }

    if (state.mode === 'cloudflare') {
      return await cfRequest('/teams/section', {
        allowFailPayload: true,
        body: {
          teamId: teamId,
          memberId: memberId,
          sessionToken: sessionToken,
          sectionKey: sectionKey,
          payload: payload || {},
          expectedUpdatedAt: expectedUpdatedAt || null
        }
      });
    }

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('save_team_section', {
        p_team_id: teamId,
        p_member_id: memberId,
        p_session_token: sessionToken,
        p_section_key: sectionKey,
        p_payload: payload || {},
        p_expected_updated_at: expectedUpdatedAt || null
      });
      if (res.error) throw new Error(errMsg(res.error, '작업 저장에 실패했습니다.'));
      return res.data;
    }

    var teams = readLocalTeams();
    var team = teams.find(function (t) { return t.id === teamId; });
    if (!team) throw new Error('팀 정보를 찾을 수 없습니다.');
    if (team.is_blocked) throw new Error('차단된 팀은 저장할 수 없습니다.');

    var codes = readLocalCodes();
    var codeRow = codes.find(function (c) { return c.code === team.approval_code; });
    if (!codeRow || codeStatus(codeRow) !== 'active') {
      throw new Error('승인코드가 만료되었거나 폐기되었습니다.');
    }

    verifyLocalSession(team, memberId, sessionToken);

    team.section_updated_at = team.section_updated_at || {};
    var existingIso = team.section_updated_at[sectionKey];
    if (expectedUpdatedAt && existingIso) {
      var existingMs = new Date(existingIso).getTime();
      var expectedMs = new Date(expectedUpdatedAt).getTime();
      if (!isNaN(existingMs) && !isNaN(expectedMs) && existingMs > expectedMs + 50) {
        return {
          ok: false,
          conflict: true,
          section_key: sectionKey,
          server_updated_at: existingIso,
          server_section: (team.project_data || {})[sectionKey] || {},
          section_updated_at: team.section_updated_at
        };
      }
    }

    var nowIso = new Date().toISOString();
    team.project_data = team.project_data || {};
    team.project_data[sectionKey] = payload || {};
    team.section_updated_at[sectionKey] = nowIso;
    team.updated_at = nowIso;
    writeLocalTeams(teams);

    return {
      ok: true,
      conflict: false,
      section_key: sectionKey,
      updated_at: nowIso,
      section_updated_at: Object.assign({}, team.section_updated_at)
    };
  }

  async function removeTeamMember(teamId, memberId, sessionToken, targetMemberId) {
    await init();
    if (state.mode === 'cloudflare') {
      await cfRequest('/teams/remove-member', {
        body: { teamId: teamId, memberId: memberId, sessionToken: sessionToken, targetMemberId: targetMemberId }
      });
      return true;
    }

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('remove_team_member', {
        p_team_id: teamId,
        p_member_id: memberId,
        p_session_token: sessionToken,
        p_target_member_id: targetMemberId
      });
      if (res.error) throw new Error(errMsg(res.error, '팀원 제외에 실패했습니다.'));
      return true;
    }

    var teams = readLocalTeams();
    var team = teams.find(function (t) { return t.id === teamId; });
    if (!team) throw new Error('팀 정보를 찾을 수 없습니다.');
    var caller = verifyLocalSession(team, memberId, sessionToken);
    if (caller.role !== 'leader' || team.leader_member_id !== memberId) {
      throw new Error('팀 리더만 팀원을 제외할 수 있습니다.');
    }
    team.members = (team.members || []).filter(function (m) {
      return !(m.id === targetMemberId && m.role !== 'leader');
    });
    team.updated_at = new Date().toISOString();
    writeLocalTeams(teams);
    return true;
  }

  /* ---------- Private Storage 사진 업로드 / 1시간 Signed URL ---------- */

  async function uploadSlidePhoto(teamId, memberId, sessionToken, blob, fileName) {
    await init();
    if (state.mode === 'cloudflare' && teamId && memberId && sessionToken) {
      var fd = new FormData();
      fd.append('teamId', teamId);
      fd.append('memberId', memberId);
      fd.append('sessionToken', sessionToken);
      fd.append('fileName', fileName || 'photo.jpg');
      fd.append('file', blob, fileName || 'photo.jpg');
      var cfRes = await cfRequest('/photos/upload', { formData: fd });
      return { path: cfRes.path, url: cfRes.url, name: cfRes.name || fileName };
    }

    if (state.mode === 'supabase' && teamId && memberId && sessionToken) {
      var okRes = await state.client.rpc('verify_team_photo_access', {
        p_team_id: teamId,
        p_member_id: memberId,
        p_session_token: sessionToken
      });
      if (okRes.error || !okRes.data) {
        throw new Error('사진 업로드 권한이 없습니다. 로그인 상태를 확인해 주세요.');
      }

      var bucket = getPhotoBucket();
      var ext = (blob.type === 'image/webp') ? 'webp' : 'jpg';
      var randomPath = teamId + '/' + Date.now().toString(36) + '-' + randHex(16) + '.' + ext;
      var upRes = await state.client.storage.from(bucket).upload(randomPath, blob, {
        contentType: blob.type || 'image/jpeg',
        upsert: false
      });
      if (upRes.error) {
        throw new Error(errMsg(upRes.error, '사진 저장소에 올리지 못했습니다.'));
      }

      var signRes = await state.client.storage.from(bucket).createSignedUrl(randomPath, 3600);
      if (signRes.error) {
        throw new Error(errMsg(signRes.error, '사진 미리보기 링크 발급에 실패했습니다.'));
      }

      return {
        path: randomPath,
        url: signRes.data.signedUrl,
        name: fileName
      };
    }

    // Local / Demo 모드에서는 dataUrl 반환
    var dataUrl = await new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result || '')); };
      r.onerror = function () { reject(new Error('사진을 읽지 못했습니다.')); };
      r.readAsDataURL(blob);
    });
    return { path: '', url: dataUrl, dataUrl: dataUrl, name: fileName };
  }

  async function refreshSlidePhotoUrls(teamId, memberId, sessionToken, photos) {
    await init();
    var list = Array.isArray(photos) ? photos : [];
    if (!list.length || !teamId || !memberId || !sessionToken) {
      return list;
    }

    if (state.mode === 'cloudflare') {
      var paths = list.map(function (p) { return p && p.path ? p.path : ''; }).filter(Boolean);
      if (!paths.length) return list;
      try {
        var signed = await cfRequest('/photos/sign', {
          body: { teamId: teamId, memberId: memberId, sessionToken: sessionToken, paths: paths }
        });
        var urlMap = (signed && signed.urls) || {};
        return list.map(function (ph) {
          var copy = Object.assign({}, ph);
          if (copy.path && urlMap[copy.path]) copy.url = urlMap[copy.path];
          return copy;
        });
      } catch (e) {
        return list;
      }
    }

    if (state.mode !== 'supabase') {
      return list;
    }

    var bucket = getPhotoBucket();
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var ph = Object.assign({}, list[i]);
      if (ph.path) {
        try {
          var signRes = await state.client.storage.from(bucket).createSignedUrl(ph.path, 3600);
          if (!signRes.error && signRes.data && signRes.data.signedUrl) {
            ph.url = signRes.data.signedUrl;
          }
        } catch (e) {}
      }
      out.push(ph);
    }
    return out;
  }

  async function deleteSlidePhoto(teamId, memberId, sessionToken, path) {
    await init();
    if (state.mode === 'cloudflare' && path && teamId && memberId && sessionToken) {
      try {
        await cfRequest('/photos/delete', {
          body: { teamId: teamId, memberId: memberId, sessionToken: sessionToken, path: path }
        });
      } catch (e) {}
      return true;
    }
    if (state.mode === 'supabase' && path && teamId && memberId && sessionToken) {
      try {
        var bucket = getPhotoBucket();
        await state.client.storage.from(bucket).remove([path]);
      } catch (e) {}
    }
    return true;
  }

  /* ---------- RLS 호환 동시편집 폴링 (8초 간격 + 탭 비활성 중지 + 포커스 즉시 동기화) ---------- */

  function subscribeTeam(teamId, memberId, sessionToken, onUpdate) {
    if (!teamId || !memberId || !sessionToken || typeof onUpdate !== 'function') {
      return function () {};
    }

    var timerId = null;
    var stopped = false;

    function trigger() {
      if (stopped) return;
      if (global.document && global.document.hidden) return;
      onUpdate();
    }

    function startPolling() {
      if (timerId) clearInterval(timerId);
      timerId = setInterval(trigger, 8000);
    }

    function stopPolling() {
      if (timerId) {
        clearInterval(timerId);
        timerId = null;
      }
    }

    function onVisibility() {
      if (global.document && global.document.hidden) {
        stopPolling();
      } else {
        trigger();
        startPolling();
      }
    }

    function onFocus() {
      trigger();
    }

    function onStorage(e) {
      if (state.mode !== 'supabase' && state.mode !== 'cloudflare' && (e.key === teamsKey() || e.key === codesKey())) {
        trigger();
      }
    }

    if (!global.document || !global.document.hidden) {
      startPolling();
    }
    if (global.document && global.document.addEventListener) {
      global.document.addEventListener('visibilitychange', onVisibility);
    }
    if (global.addEventListener) {
      global.addEventListener('focus', onFocus);
      global.addEventListener('storage', onStorage);
    }

    return function () {
      stopped = true;
      stopPolling();
      if (global.document && global.document.removeEventListener) {
        global.document.removeEventListener('visibilitychange', onVisibility);
      }
      if (global.removeEventListener) {
        global.removeEventListener('focus', onFocus);
        global.removeEventListener('storage', onStorage);
      }
    };
  }

  /* ==========================================================================
   * 어드민 인증 & 관리 API (admin.html)
   * ========================================================================== */

  async function adminGetSession() {
    await init({ persistAuth: true });
    if (state.mode === 'cloudflare') {
      try {
        var res = await cfRequest('/admin/session', { method: 'GET', admin: true, allowFailPayload: true });
        return { authenticated: Boolean(res && res.authenticated), demo: false, email: (res && res.email) || '' };
      } catch (e) {
        return { authenticated: false, demo: false, email: '' };
      }
    }
    if (state.mode !== 'supabase') {
      return { authenticated: true, demo: state.demo, email: state.demo ? 'demo-admin@startcheck.local' : 'local-admin' };
    }
    var userRes = await state.client.auth.getUser();
    var user = userRes.data && userRes.data.user;
    if (!user) return { authenticated: false, email: '' };

    var wlRes = await state.client
      .from('admin_users')
      .select('user_id, email, note')
      .eq('user_id', user.id)
      .maybeSingle();

    if (wlRes.error || !wlRes.data) {
      return { authenticated: false, notWhitelisted: true, email: user.email || '' };
    }
    return { authenticated: true, demo: false, userId: user.id, email: user.email || wlRes.data.email || '' };
  }

  async function adminSignIn(email, password) {
    await init({ persistAuth: true });
    if (state.mode === 'cloudflare') {
      var cleanMail = clean(email);
      if (!cleanMail || !password) throw new Error('관리자 이메일과 비밀번호를 입력해 주세요.');
      var cfLogin = await cfRequest('/admin/login', {
        body: { email: cleanMail, password: password }
      });
      if (cfLogin && cfLogin.token) setCfAdminToken(cfLogin.token);
      return { authenticated: true, demo: false, email: (cfLogin && cfLogin.email) || cleanMail };
    }
    if (state.mode !== 'supabase') {
      return { authenticated: true, demo: state.demo, email: email || 'demo-admin@startcheck.local' };
    }
    var cleanEmail = clean(email);
    if (!cleanEmail || !password) throw new Error('관리자 이메일과 비밀번호를 입력해 주세요.');

    var res = await state.client.auth.signInWithPassword({ email: cleanEmail, password: password });
    if (res.error) throw new Error(errMsg(res.error, '이메일 또는 비밀번호가 올바르지 않습니다.'));

    var check = await adminGetSession();
    if (!check.authenticated) {
      await state.client.auth.signOut();
      throw new Error('관리자 화이트리스트(admin_users)에 등록되지 않은 계정입니다.');
    }
    return check;
  }

  async function adminSignOut() {
    await init({ persistAuth: true });
    if (state.mode === 'cloudflare') {
      try { await cfRequest('/admin/logout', { admin: true, body: {} }); } catch (e) {}
      setCfAdminToken('');
      return true;
    }
    if (state.mode === 'supabase' && state.client) {
      await state.client.auth.signOut();
    }
    return true;
  }

  async function adminListAll() {
    await init({ persistAuth: true });
    if (state.mode === 'cloudflare') {
      var cfData = await cfRequest('/admin/list', { method: 'GET', admin: true });
      return {
        codes: (cfData && cfData.codes) || [],
        teams: (cfData && cfData.teams) || []
      };
    }
    if (state.mode === 'supabase') {
      var res = await state.client.rpc('admin_list_all');
      if (res.error) throw new Error(errMsg(res.error, '어드민 데이터 조회 실패'));
      return {
        codes: (res.data && res.data.codes) || [],
        teams: (res.data && res.data.teams) || []
      };
    }

    return {
      codes: readLocalCodes(),
      teams: readLocalTeams().map(function (t) {
        return Object.assign({}, t, { members: sortMembers(t.members || []).map(sanitizeLocalMember) });
      })
    };
  }

  async function adminGenerateCodes(opts) {
    await init({ persistAuth: true });
    var prefix = clean(opts.prefix || 'START').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'START';
    var days = Math.max(1, parseInt(opts.days, 10) || 7);
    var count = Math.min(50, Math.max(1, parseInt(opts.count, 10) || 1));
    var memo = clean(opts.memo) || (days + '일 승인코드');
    var expiresAt = new Date(Date.now() + days * 86400000).toISOString();

    var rows = [];
    for (var i = 0; i < count; i++) {
      rows.push({
        code: prefix + '-' + days + 'D-' + randCode(4),
        memo: memo,
        expires_at: expiresAt,
        is_revoked: false
      });
    }

    if (state.mode === 'cloudflare') {
      var cfGen = await cfRequest('/admin/codes/generate', {
        admin: true,
        body: { prefix: prefix, days: days, count: count, memo: memo }
      });
      return (cfGen && cfGen.codes) || [];
    }

    if (state.mode === 'supabase') {
      var res = await state.client.from('approval_codes').insert(rows).select();
      if (res.error) throw new Error(errMsg(res.error, '승인코드 발급에 실패했습니다.'));
      return res.data || [];
    }

    var codes = readLocalCodes();
    var created = rows.map(function (r) {
      return Object.assign({ id: uuidLike('code'), created_at: new Date().toISOString() }, r);
    });
    writeLocalCodes(created.concat(codes));
    return created;
  }

  async function adminExtendCode(code, days) {
    await init({ persistAuth: true });
    var addDays = Math.max(1, parseInt(days, 10) || 7);

    if (state.mode === 'cloudflare') {
      return await cfRequest('/admin/codes/extend', { admin: true, body: { code: code, days: addDays } });
    }

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('admin_extend_code', { p_code: code, p_days: addDays });
      if (res.error) throw new Error(errMsg(res.error, '승인코드 연장에 실패했습니다.'));
      return res.data;
    }

    var codes = readLocalCodes();
    var row = codes.find(function (c) { return c.code === code; });
    if (!row) throw new Error('승인코드를 찾을 수 없습니다.');
    var base = Math.max(Date.now(), new Date(row.expires_at).getTime());
    row.expires_at = new Date(base + addDays * 86400000).toISOString();
    row.is_revoked = false;
    writeLocalCodes(codes);
    return row;
  }

  async function adminExpireCode(code) {
    await init({ persistAuth: true });
    if (state.mode === 'cloudflare') {
      return await cfRequest('/admin/codes/expire', { admin: true, body: { code: code } });
    }
    if (state.mode === 'supabase') {
      var res = await state.client.rpc('admin_expire_code_now', { p_code: code });
      if (res.error) throw new Error(errMsg(res.error, '승인코드 만료 처리에 실패했습니다.'));
      return res.data;
    }

    var codes = readLocalCodes();
    var row = codes.find(function (c) { return c.code === code; });
    if (!row) throw new Error('승인코드를 찾을 수 없습니다.');
    row.expires_at = new Date(Date.now() - 1000).toISOString();
    writeLocalCodes(codes);
    return row;
  }

  async function adminToggleRevokeCode(code, isRevoked) {
    await init({ persistAuth: true });
    if (state.mode === 'cloudflare') {
      return await cfRequest('/admin/codes/revoke', { admin: true, body: { code: code, isRevoked: Boolean(isRevoked) } });
    }
    if (state.mode === 'supabase') {
      var res = await state.client
        .from('approval_codes')
        .update({ is_revoked: Boolean(isRevoked) })
        .eq('code', code)
        .select()
        .single();
      if (res.error) throw new Error(errMsg(res.error, '승인코드 상태 변경 실패'));
      return res.data;
    }

    var codes = readLocalCodes();
    var row = codes.find(function (c) { return c.code === code; });
    if (!row) throw new Error('승인코드를 찾을 수 없습니다.');
    row.is_revoked = Boolean(isRevoked);
    writeLocalCodes(codes);
    return row;
  }

  async function adminRenameTeam(teamId, newName) {
    await init({ persistAuth: true });
    var cleanName = clean(newName);
    if (!cleanName) throw new Error('팀명을 입력해 주세요.');

    if (state.mode === 'cloudflare') {
      return await cfRequest('/admin/teams/rename', { admin: true, body: { teamId: teamId, newName: cleanName } });
    }

    if (state.mode === 'supabase') {
      var res = await state.client
        .from('teams')
        .update({ name: cleanName })
        .eq('id', teamId)
        .select()
        .single();
      if (res.error) throw new Error(errMsg(res.error, '팀명 수정 실패'));
      return res.data;
    }

    var teams = readLocalTeams();
    var t = teams.find(function (x) { return x.id === teamId; });
    if (!t) throw new Error('팀을 찾을 수 없습니다.');
    t.name = cleanName;
    if (t.project_data && t.project_data.mvp) t.project_data.mvp.teamName = cleanName;
    t.updated_at = new Date().toISOString();
    writeLocalTeams(teams);
    return t;
  }

  async function adminToggleBlockTeam(teamId, isBlocked) {
    await init({ persistAuth: true });
    if (state.mode === 'cloudflare') {
      return await cfRequest('/admin/teams/block', { admin: true, body: { teamId: teamId, isBlocked: Boolean(isBlocked) } });
    }
    if (state.mode === 'supabase') {
      var res = await state.client
        .from('teams')
        .update({ is_blocked: Boolean(isBlocked) })
        .eq('id', teamId)
        .select()
        .single();
      if (res.error) throw new Error(errMsg(res.error, '팀 상태 변경 실패'));
      return res.data;
    }

    var teams = readLocalTeams();
    var t = teams.find(function (x) { return x.id === teamId; });
    if (!t) throw new Error('팀을 찾을 수 없습니다.');
    t.is_blocked = Boolean(isBlocked);
    t.updated_at = new Date().toISOString();
    writeLocalTeams(teams);
    return t;
  }

  async function deleteTeamStorageFolder(teamId) {
    if (state.mode !== 'supabase' || !state.client || !teamId) return;
    var bucket = getPhotoBucket();
    try {
      var listed = await state.client.storage.from(bucket).list(String(teamId), { limit: 100 });
      if (!listed.error && listed.data && listed.data.length) {
        var paths = listed.data.map(function (obj) { return teamId + '/' + obj.name; });
        await state.client.storage.from(bucket).remove(paths);
      }
    } catch (e) {}
  }

  async function adminDeleteTeam(teamId) {
    await init({ persistAuth: true });
    if (state.mode === 'cloudflare') {
      await cfRequest('/admin/teams/delete', { admin: true, body: { teamId: teamId } });
      return true;
    }
    if (state.mode === 'supabase') {
      await deleteTeamStorageFolder(teamId);
      var res = await state.client.from('teams').delete().eq('id', teamId);
      if (res.error) throw new Error(errMsg(res.error, '팀 삭제 실패'));
      return true;
    }

    var teams = readLocalTeams().filter(function (x) { return x.id !== teamId; });
    writeLocalTeams(teams);
    return true;
  }

  async function adminRemoveMember(teamId, targetMemberId) {
    await init({ persistAuth: true });
    if (state.mode === 'cloudflare') {
      await cfRequest('/admin/members/remove', { admin: true, body: { teamId: teamId, targetMemberId: targetMemberId } });
      return true;
    }
    if (state.mode === 'supabase') {
      var res = await state.client
        .from('team_members')
        .delete()
        .eq('id', targetMemberId)
        .eq('team_id', teamId)
        .neq('role', 'leader');
      if (res.error) throw new Error(errMsg(res.error, '팀원 제외 실패'));
      return true;
    }

    var teams = readLocalTeams();
    var team = teams.find(function (t) { return t.id === teamId; });
    if (!team) throw new Error('팀 정보를 찾을 수 없습니다.');
    team.members = (team.members || []).filter(function (m) {
      return !(m.id === targetMemberId && m.role !== 'leader');
    });
    team.updated_at = new Date().toISOString();
    writeLocalTeams(teams);
    return true;
  }

  async function adminTransferLeader(teamId, newLeaderId) {
    await init({ persistAuth: true });
    if (state.mode === 'cloudflare') {
      await cfRequest('/admin/members/transfer-leader', { admin: true, body: { teamId: teamId, newLeaderId: newLeaderId } });
      return true;
    }
    if (state.mode === 'supabase') {
      var res = await state.client.rpc('admin_transfer_leader', {
        p_team_id: teamId,
        p_new_leader_id: newLeaderId
      });
      if (res.error) throw new Error(errMsg(res.error, '리더 변경에 실패했습니다.'));
      return true;
    }

    var teams = readLocalTeams();
    var t = teams.find(function (x) { return x.id === teamId; });
    if (!t) throw new Error('팀을 찾을 수 없습니다.');
    (t.members || []).forEach(function (m) {
      m.role = m.id === newLeaderId ? 'leader' : 'member';
    });
    t.leader_member_id = newLeaderId;
    t.updated_at = new Date().toISOString();
    writeLocalTeams(teams);
    return true;
  }

  async function adminResetMemberPin(teamId, memberId) {
    await init({ persistAuth: true });
    if (state.mode === 'cloudflare') {
      await cfRequest('/admin/members/reset-pin', { admin: true, body: { teamId: teamId, memberId: memberId } });
      return true;
    }
    if (state.mode === 'supabase') {
      var res = await state.client.rpc('admin_reset_member_pin', {
        p_team_id: teamId,
        p_member_id: memberId
      });
      if (res.error) throw new Error(errMsg(res.error, 'PIN 초기화에 실패했습니다.'));
      return true;
    }

    var teams = readLocalTeams();
    var t = teams.find(function (x) { return x.id === teamId; });
    if (!t) throw new Error('팀을 찾을 수 없습니다.');
    var m = (t.members || []).find(function (x) { return x.id === memberId; });
    if (!m) throw new Error('팀원을 찾을 수 없습니다.');
    m.pin_plain = null;
    m.pin_fail_count = 0;
    m.pin_locked_until = null;
    m.session_token = null;
    writeLocalTeams(teams);
    return true;
  }

  async function adminPurgeExpiredTeams(graceDays) {
    await init({ persistAuth: true });
    var days = Math.max(0, parseInt(graceDays, 10) || 0);

    if (state.mode === 'cloudflare') {
      return await cfRequest('/admin/teams/purge-expired', { admin: true, body: { graceDays: days } });
    }

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('admin_purge_expired_teams', { p_grace_days: days });
      if (res.error) throw new Error(errMsg(res.error, '만료 팀 일괄 삭제에 실패했습니다.'));
      var payload = res.data || { deleted_count: 0, deleted_team_ids: [], photo_paths: [] };
      var bucket = getPhotoBucket();

      if (payload.photo_paths && payload.photo_paths.length) {
        try { await state.client.storage.from(bucket).remove(payload.photo_paths); } catch (e) {}
      }
      var deletedIds = payload.deleted_team_ids || [];
      for (var i = 0; i < deletedIds.length; i++) {
        await deleteTeamStorageFolder(deletedIds[i]);
      }
      return payload;
    }

    var codes = readLocalCodes();
    var teams = readLocalTeams();
    var cutoff = Date.now() - days * 86400000;
    var toDelete = [];
    var kept = [];

    teams.forEach(function (t) {
      var c = codes.find(function (x) { return x.code === t.approval_code; });
      var expMs = c ? new Date(c.expires_at).getTime() : 0;
      if (!c || c.is_revoked || expMs <= cutoff) {
        toDelete.push(t.id);
      } else {
        kept.push(t);
      }
    });
    writeLocalTeams(kept);
    return { deleted_count: toDelete.length, deleted_team_ids: toDelete, photo_paths: [] };
  }

  global.HackathonBackend = {
    init: init,
    getMode: function () { return state.mode; },
    getStorageMode: function () { return (state.config && state.config.STORAGE_MODE) || ''; },
    isDemoMode: function () { return Boolean(state.demo); },
    getIdentifierMode: getIdentifierMode,
    getIdentifierMeta: getIdentifierMeta,
    validatePin: validatePin,
    resetDemoData: resetDemoData,
    codeStatus: codeStatus,
    // Participant
    createTeam: createTeam,
    joinTeam: joinTeam,
    loginMember: loginMember,
    getTeamData: getTeamData,
    getTeamPublicPreview: getTeamPublicPreview,
    updateTeamName: updateTeamName,
    saveTeamSection: saveTeamSection,
    removeTeamMember: removeTeamMember,
    uploadSlidePhoto: uploadSlidePhoto,
    refreshSlidePhotoUrls: refreshSlidePhotoUrls,
    deleteSlidePhoto: deleteSlidePhoto,
    subscribeTeam: subscribeTeam,
    // Admin
    adminGetSession: adminGetSession,
    adminSignIn: adminSignIn,
    adminSignOut: adminSignOut,
    adminListAll: adminListAll,
    adminGenerateCodes: adminGenerateCodes,
    adminExtendCode: adminExtendCode,
    adminExpireCode: adminExpireCode,
    adminToggleRevokeCode: adminToggleRevokeCode,
    adminRenameTeam: adminRenameTeam,
    adminToggleBlockTeam: adminToggleBlockTeam,
    adminDeleteTeam: adminDeleteTeam,
    adminRemoveMember: adminRemoveMember,
    adminTransferLeader: adminTransferLeader,
    adminResetMemberPin: adminResetMemberPin,
    adminPurgeExpiredTeams: adminPurgeExpiredTeams
  };
})(window);
