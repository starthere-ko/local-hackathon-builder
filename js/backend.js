/* ============================================================================
 * Starthere × StartCheck 로컬 해커톤 빌더 공용 백엔드 어댑터
 * - Supabase Free Tier 실제 DB 연동 (SUPABASE_URL + SUPABASE_ANON_KEY 설정 시)
 * - 미설정 시 index.html ↔ admin.html 공용 localStorage 폴백 모드로 자동 동작
 * ============================================================================ */
(function (global) {
  'use strict';

  var LS_CODES_BASE = 'lhb_shared_codes_v1';
  var LS_TEAMS_BASE = 'lhb_shared_teams_v1';
  var LS_CODES_DEMO = 'lhb_demo_codes_v1';
  var LS_TEAMS_DEMO = 'lhb_demo_teams_v1';
  var memFallback = {};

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
    mode: 'local', // 'supabase' | 'demo' | 'local'
    client: null,
    config: { SUPABASE_URL: '', SUPABASE_ANON_KEY: '' }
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

  function uuidLike(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + randCode(6).toLowerCase();
  }

  function lsGet(key) {
    try { return global.localStorage.getItem(key); } catch (e) { return memFallback[key] || null; }
  }

  function lsSet(key, val) {
    try { global.localStorage.setItem(key, val); } catch (e) { memFallback[key] = val; }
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

  function buildSeedCodes() {
    var now = Date.now();
    return [
      {
        id: 'demo-code-1',
        code: 'START-7D-DEMO',
        memo: '2026 충남·대전 연합 로컬 해커톤 (7일)',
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
        code: 'START-1D-EXPIRED',
        memo: '만료 자동 차단 체험용 코드',
        expires_at: new Date(now - 86400000).toISOString(),
        is_revoked: false,
        created_at: new Date(now - 2 * 86400000).toISOString()
      },
      {
        id: 'demo-code-4',
        code: 'START-7D-REVOKED',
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
        share_code: 'TEAM-8K2P',
        approval_code: 'START-7D-DEMO',
        leader_member_id: 'demo-mem-1',
        is_blocked: false,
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
            question: '최근 눈 온 날 자전거를 타다가 위험하다고 느낀 구간이 어디였고, 그때 어떻게 대처하셨나요?'
          },
          mvp: {
            teamName: '궁동레이더',
            solTitle: '눈 오는 날 자전거 안전 우회 지도',
            target: '궁동·어은동 거주 대학생 및 공용자전거(타슈) 통학 이용자',
            approach: '이용자가 미끄러운 결빙 구간을 핀으로 제보하면 다른 이용자가 안전한 우회 경로를 바로 확인한다.',
            f1: '결빙 주의 구간 원클릭 제보',
            f2: '안전 우회 경로·위험 구간 필터 보기',
            f3: '제설 완료 체크 및 한 줄 후기',
            model: '지자체 안전 캠페인 제휴 및 대학 커뮤니티 홍보',
            tool: 'aistudio'
          },
          slide: { designId: 'editorial', refUrl: '', contentStyle: 'text' }
        },
        created_at: nowIso,
        updated_at: nowIso,
        members: [
          { id: 'demo-mem-1', display_name: '김민수', phone: '010-1234-5678', school: '충남대학교', role: 'leader', joined_at: nowIso },
          { id: 'demo-mem-2', display_name: '이서연', phone: '010-2345-6789', school: '충남대학교', role: 'member', joined_at: nowIso },
          { id: 'demo-mem-3', display_name: '박지훈', phone: '010-3456-7890', school: 'KAIST', role: 'member', joined_at: nowIso }
        ]
      },
      {
        id: 'demo-team-2',
        name: '딸기시계',
        share_code: 'TEAM-3M9R',
        approval_code: 'KYU-30D-LOCAL',
        leader_member_id: 'demo-mem-4',
        is_blocked: false,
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
            question: '주말에 농촌 체험을 예약한다면 시간·가격·혜택 중 무엇이 가장 중요하신가요?'
          },
          mvp: {
            teamName: '딸기시계',
            solTitle: '끝물 딸기 주말 수확 체험 예약',
            target: '주말에 논산을 찾는 2030 청년과 일손이 부족한 딸기 농가',
            approach: '청년이 주말 체험을 예약하면 농가의 남은 일손 수요와 자동으로 연결한다.',
            f1: '주말 수확 체험 날짜·인원 예약',
            f2: '농가별 남은 일손 현황 보기',
            f3: '수확 인증샷 및 후기 공유',
            model: '농가 홍보·체험 프로그램 수수료(청년 무료)',
            tool: 'lovable'
          },
          slide: { designId: 'local-warm', refUrl: '', contentStyle: 'image' }
        },
        created_at: nowIso,
        updated_at: nowIso,
        members: [
          { id: 'demo-mem-4', display_name: '최유진', phone: '010-4567-8901', school: '건양대학교', role: 'leader', joined_at: nowIso },
          { id: 'demo-mem-5', display_name: '정우성', phone: '010-5678-9012', school: '건양대학교', role: 'member', joined_at: nowIso }
        ]
      },
      {
        id: 'demo-team-3',
        name: '배터리링크',
        share_code: 'TEAM-5N7Q',
        approval_code: 'START-7D-DEMO',
        leader_member_id: 'demo-mem-6',
        is_blocked: false,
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
          slide: { designId: 'card-grid', refUrl: '', contentStyle: 'text' }
        },
        created_at: nowIso,
        updated_at: nowIso,
        members: [
          { id: 'demo-mem-6', display_name: '강도윤', phone: '010-6789-0123', school: '한밭대학교', role: 'leader', joined_at: nowIso },
          { id: 'demo-mem-7', display_name: '윤하은', phone: '010-7890-1234', school: '한밭대학교', role: 'member', joined_at: nowIso },
          { id: 'demo-mem-8', display_name: '서준호', phone: '010-8901-2345', school: '충남대학교', role: 'member', joined_at: nowIso },
          { id: 'demo-mem-9', display_name: '임지아', phone: '010-9012-3456', school: 'KAIST', role: 'member', joined_at: nowIso },
          { id: 'demo-mem-10', display_name: '한승우', phone: '010-9123-4567', school: '한밭대학교', role: 'member', joined_at: nowIso }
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
    var cfg = Object.assign({ SUPABASE_URL: '', SUPABASE_ANON_KEY: '' }, global.APP_CONFIG || {});
    // Cloudflare Pages Function (/api/config)에서 환경변수 자동 로드
    if ((!clean(cfg.SUPABASE_URL) || !clean(cfg.SUPABASE_ANON_KEY)) &&
        global.location && /^https?:$/i.test(global.location.protocol)) {
      try {
        var res = await fetch('/api/config', { cache: 'no-store' });
        if (res.ok) {
          var ct = res.headers.get('content-type') || '';
          if (ct.indexOf('application/json') >= 0) {
            var json = await res.json();
            if (clean(json.SUPABASE_URL)) cfg.SUPABASE_URL = clean(json.SUPABASE_URL);
            if (clean(json.SUPABASE_ANON_KEY)) cfg.SUPABASE_ANON_KEY = clean(json.SUPABASE_ANON_KEY);
          }
        }
      } catch (e) {
        // 정적 파일 서버 등 /api/config 미지원 환경에서는 조용히 무시
      }
    }
    cfg.SUPABASE_URL = clean(cfg.SUPABASE_URL);
    cfg.SUPABASE_ANON_KEY = clean(cfg.SUPABASE_ANON_KEY);
    global.APP_CONFIG = cfg;
    return cfg;
  }

  async function init() {
    if (state.initialized) return { mode: state.mode, demo: state.demo, config: state.config };
    state.demo = isDemoModeRequested();

    if (state.demo) {
      state.client = null;
      state.mode = 'demo';
      seedLocalDataIfNeeded(false);
      state.initialized = true;
      return { mode: state.mode, demo: true, config: state.config };
    }

    var cfg = await loadRuntimeConfig();
    state.config = cfg;

    if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && global.supabase && typeof global.supabase.createClient === 'function') {
      state.client = global.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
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

  /* ==========================================================================
   * 참가자용 API (index.html)
   * ========================================================================== */

  async function createTeamWithLeader(params) {
    await init();
    var approvalCode = clean(params.approvalCode).toUpperCase();
    var teamName = clean(params.teamName);
    var name = clean(params.name);
    var phone = clean(params.phone);
    var school = clean(params.school);

    if (!name || !phone || !school) throw new Error('이름, 전화번호, 학교를 모두 입력해 주세요.');
    if (!approvalCode) throw new Error('승인코드를 입력해 주세요.');

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('create_team_with_leader', {
        p_approval_code: approvalCode,
        p_team_name: teamName,
        p_display_name: name,
        p_phone: phone,
        p_school: school
      });
      if (res.error) throw new Error(errMsg(res.error, '팀 생성에 실패했습니다.'));
      return res.data;
    }

    // Local fallback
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
    var member = {
      id: uuidLike('mem'),
      display_name: name,
      phone: phone,
      school: school,
      role: 'leader',
      joined_at: nowIso
    };
    var team = {
      id: uuidLike('team'),
      name: teamName || (name + ' 팀'),
      share_code: shareCode,
      approval_code: codeRow.code,
      leader_member_id: member.id,
      is_blocked: false,
      project_data: {},
      created_at: nowIso,
      updated_at: nowIso,
      members: [member]
    };
    teams.unshift(team);
    writeLocalTeams(teams);

    return {
      team: Object.assign({}, team, { members: undefined }),
      member: member,
      members: sortMembers(team.members),
      approval: {
        code: codeRow.code,
        memo: codeRow.memo,
        expires_at: codeRow.expires_at,
        is_revoked: codeRow.is_revoked
      }
    };
  }

  async function joinTeamByShareCode(params) {
    await init();
    var shareCode = clean(params.shareCode).toUpperCase();
    var name = clean(params.name);
    var phone = clean(params.phone);
    var school = clean(params.school);

    if (!name || !phone || !school) throw new Error('이름, 전화번호, 학교를 모두 입력해 주세요.');
    if (!shareCode) throw new Error('팀 공유코드를 입력해 주세요.');

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('join_team_by_share_code', {
        p_share_code: shareCode,
        p_display_name: name,
        p_phone: phone,
        p_school: school
      });
      if (res.error) throw new Error(errMsg(res.error, '팀 합류에 실패했습니다.'));
      return res.data;
    }

    // Local fallback
    var teams = readLocalTeams();
    var team = teams.find(function (t) { return t.share_code.toUpperCase() === shareCode; });
    if (!team) throw new Error('일치하는 팀 공유코드를 찾을 수 없습니다.');
    if (team.is_blocked) throw new Error('현재 접근이 차단된 팀입니다. 운영자에게 문의해 주세요.');

    var codes = readLocalCodes();
    var codeRow = codes.find(function (c) { return c.code === team.approval_code; });
    if (!codeRow || codeStatus(codeRow) !== 'active') {
      throw new Error('이 팀의 승인코드가 만료되었거나 폐기되었습니다.');
    }

    var existing = (team.members || []).find(function (m) {
      return m.display_name === name && normPhone(m.phone) === normPhone(phone);
    });
    var member;
    if (existing) {
      existing.phone = phone;
      existing.school = school;
      member = existing;
    } else {
      if ((team.members || []).length >= 5) {
        throw new Error('팀원은 리더 포함 최대 5명까지만 등록할 수 있습니다.');
      }
      member = {
        id: uuidLike('mem'),
        display_name: name,
        phone: phone,
        school: school,
        role: 'member',
        joined_at: new Date().toISOString()
      };
      team.members.push(member);
    }
    team.updated_at = new Date().toISOString();
    writeLocalTeams(teams);

    return {
      team: Object.assign({}, team, { members: undefined }),
      member: member,
      members: sortMembers(team.members),
      approval: {
        code: codeRow.code,
        memo: codeRow.memo,
        expires_at: codeRow.expires_at,
        is_revoked: codeRow.is_revoked
      }
    };
  }

  async function getTeamSession(teamId, memberId) {
    await init();
    if (!teamId || !memberId) return { valid: false, reason: 'no_session' };

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('get_team_session', {
        p_team_id: teamId,
        p_member_id: memberId
      });
      if (res.error) throw new Error(errMsg(res.error, '세션 확인에 실패했습니다.'));
      return res.data;
    }

    var teams = readLocalTeams();
    var team = teams.find(function (t) { return t.id === teamId; });
    if (!team) return { valid: false, reason: 'team_not_found' };

    var member = (team.members || []).find(function (m) { return m.id === memberId; });
    if (!member) return { valid: false, reason: 'member_removed' };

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
      member: member,
      members: sortMembers(team.members),
      approval: codeRow ? {
        code: codeRow.code,
        memo: codeRow.memo,
        expires_at: codeRow.expires_at,
        is_revoked: codeRow.is_revoked
      } : null
    };
  }

  async function getTeamPublicPreview(shareCode) {
    await init();
    var code = clean(shareCode).toUpperCase();
    if (!code) return { found: false };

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
      member_count: (team.members || []).length,
      max_members: 5,
      schools: schoolSet,
      is_blocked: Boolean(team.is_blocked),
      code_status: codeStatus(codeRow)
    };
  }

  async function updateTeamName(teamId, memberId, newName) {
    await init();
    var cleanName = clean(newName);
    if (!cleanName) throw new Error('팀명을 입력해 주세요.');

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('update_team_name', {
        p_team_id: teamId,
        p_member_id: memberId,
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

    var member = (team.members || []).find(function (m) { return m.id === memberId; });
    if (!member || member.role !== 'leader' || team.leader_member_id !== memberId) {
      throw new Error('팀 리더만 팀명을 수정할 수 있습니다.');
    }

    team.name = cleanName;
    team.updated_at = new Date().toISOString();
    writeLocalTeams(teams);
    return Object.assign({}, team, { members: undefined });
  }

  async function saveTeamProject(teamId, memberId, projectData) {
    await init();
    if (!teamId || !memberId) return null;

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('save_team_project', {
        p_team_id: teamId,
        p_member_id: memberId,
        p_project_data: projectData || {}
      });
      if (res.error) throw new Error(errMsg(res.error, '프로젝트 저장에 실패했습니다.'));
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

    var exists = (team.members || []).some(function (m) { return m.id === memberId; });
    if (!exists) throw new Error('해당 팀의 구성원이 아닙니다.');

    team.project_data = projectData || {};
    team.updated_at = new Date().toISOString();
    writeLocalTeams(teams);
    return team.updated_at;
  }

  async function addTeamMember(teamId, memberInfo) {
    await init();
    var name = clean(memberInfo.name);
    var phone = clean(memberInfo.phone);
    var school = clean(memberInfo.school);
    if (!name || !phone || !school) throw new Error('이름, 전화번호, 학교를 모두 입력해 주세요.');

    if (state.mode === 'supabase') {
      var res = await state.client
        .from('team_members')
        .insert({
          team_id: teamId,
          display_name: name,
          phone: phone,
          school: school,
          role: 'member'
        })
        .select()
        .single();
      if (res.error) throw new Error(errMsg(res.error, '팀원 추가에 실패했습니다.'));
      return res.data;
    }

    var teams = readLocalTeams();
    var team = teams.find(function (t) { return t.id === teamId; });
    if (!team) throw new Error('팀 정보를 찾을 수 없습니다.');
    if ((team.members || []).length >= 5) {
      throw new Error('팀원은 리더 포함 최대 5명까지만 등록할 수 있습니다.');
    }
    var m = {
      id: uuidLike('mem'),
      display_name: name,
      phone: phone,
      school: school,
      role: 'member',
      joined_at: new Date().toISOString()
    };
    team.members.push(m);
    team.updated_at = new Date().toISOString();
    writeLocalTeams(teams);
    return m;
  }

  async function removeTeamMember(teamId, targetMemberId) {
    await init();
    if (state.mode === 'supabase') {
      var res = await state.client
        .from('team_members')
        .delete()
        .eq('id', targetMemberId)
        .eq('team_id', teamId)
        .neq('role', 'leader');
      if (res.error) throw new Error(errMsg(res.error, '팀원 제외에 실패했습니다.'));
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

  function subscribeTeam(teamId, onChange) {
    if (!teamId || typeof onChange !== 'function') return function () {};

    if (state.mode === 'supabase' && state.client) {
      var channel = state.client
        .channel('team-sync-' + teamId)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'teams', filter: 'id=eq.' + teamId }, function () {
          onChange();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'team_members', filter: 'team_id=eq.' + teamId }, function () {
          onChange();
        })
        .subscribe();

      return function () {
        try { state.client.removeChannel(channel); } catch (e) {}
      };
    }

    var handler = function (e) {
      if (e.key === teamsKey() || e.key === codesKey()) onChange();
    };
    global.addEventListener('storage', handler);
    return function () {
      global.removeEventListener('storage', handler);
    };
  }

  /* ==========================================================================
   * 어드민용 API (admin.html)
   * ========================================================================== */

  async function adminListAll() {
    await init();
    if (state.mode === 'supabase') {
      var [cRes, tRes, mRes] = await Promise.all([
        state.client.from('approval_codes').select('*').order('created_at', { ascending: false }),
        state.client.from('teams').select('*').order('created_at', { ascending: false }),
        state.client.from('team_members').select('*').order('joined_at', { ascending: true })
      ]);
      if (cRes.error) throw new Error(errMsg(cRes.error, '승인코드 목록 조회 실패'));
      if (tRes.error) throw new Error(errMsg(tRes.error, '팀 목록 조회 실패'));
      if (mRes.error) throw new Error(errMsg(mRes.error, '팀원 목록 조회 실패'));

      var byTeam = {};
      (mRes.data || []).forEach(function (m) {
        if (!byTeam[m.team_id]) byTeam[m.team_id] = [];
        byTeam[m.team_id].push(m);
      });
      var teams = (tRes.data || []).map(function (t) {
        return Object.assign({}, t, { members: sortMembers(byTeam[t.id] || []) });
      });
      return { codes: cRes.data || [], teams: teams };
    }

    return {
      codes: readLocalCodes(),
      teams: readLocalTeams().map(function (t) {
        return Object.assign({}, t, { members: sortMembers(t.members || []) });
      })
    };
  }

  async function adminGenerateCodes(opts) {
    await init();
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
    await init();
    var addDays = Math.max(1, parseInt(days, 10) || 7);

    if (state.mode === 'supabase') {
      var res = await state.client.rpc('extend_approval_code', {
        p_code: code,
        p_days: addDays
      });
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
    await init();
    if (state.mode === 'supabase') {
      var res = await state.client.rpc('expire_approval_code_now', { p_code: code });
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
    await init();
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

  async function adminCreateTeam(opts) {
    return createTeamWithLeader({
      approvalCode: opts.approvalCode,
      teamName: opts.teamName,
      name: opts.leaderName,
      phone: opts.leaderPhone,
      school: opts.leaderSchool
    });
  }

  async function adminRenameTeam(teamId, newName) {
    await init();
    var cleanName = clean(newName);
    if (!cleanName) throw new Error('팀명을 입력해 주세요.');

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
    t.updated_at = new Date().toISOString();
    writeLocalTeams(teams);
    return t;
  }

  async function adminToggleBlockTeam(teamId, isBlocked) {
    await init();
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

  async function adminDeleteTeam(teamId) {
    await init();
    if (state.mode === 'supabase') {
      var res = await state.client.from('teams').delete().eq('id', teamId);
      if (res.error) throw new Error(errMsg(res.error, '팀 삭제 실패'));
      return true;
    }

    var teams = readLocalTeams().filter(function (x) { return x.id !== teamId; });
    writeLocalTeams(teams);
    return true;
  }

  async function adminTransferLeader(teamId, newLeaderId) {
    await init();
    if (state.mode === 'supabase') {
      var res = await state.client.rpc('transfer_team_leader', {
        p_team_id: teamId,
        p_new_leader_id: newLeaderId
      });
      if (res.error) throw new Error(errMsg(res.error, '리더 지정에 실패했습니다.'));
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

  global.HackathonBackend = {
    init: init,
    getMode: function () { return state.mode; },
    isDemoMode: function () { return Boolean(state.demo); },
    resetDemoData: resetDemoData,
    codeStatus: codeStatus,
    // Participant
    createTeamWithLeader: createTeamWithLeader,
    joinTeamByShareCode: joinTeamByShareCode,
    getTeamSession: getTeamSession,
    getTeamPublicPreview: getTeamPublicPreview,
    updateTeamName: updateTeamName,
    saveTeamProject: saveTeamProject,
    addTeamMember: addTeamMember,
    removeTeamMember: removeTeamMember,
    subscribeTeam: subscribeTeam,
    // Admin
    adminListAll: adminListAll,
    adminGenerateCodes: adminGenerateCodes,
    adminExtendCode: adminExtendCode,
    adminExpireCode: adminExpireCode,
    adminToggleRevokeCode: adminToggleRevokeCode,
    adminCreateTeam: adminCreateTeam,
    adminRenameTeam: adminRenameTeam,
    adminToggleBlockTeam: adminToggleBlockTeam,
    adminDeleteTeam: adminDeleteTeam,
    adminAddMember: addTeamMember,
    adminRemoveMember: removeTeamMember,
    adminTransferLeader: adminTransferLeader
  };
})(window);
