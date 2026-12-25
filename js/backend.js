/* ============================================================================
 * Starthere × StartCheck 로컬 해커톤 빌더 공용 백엔드 어댑터
 * - Supabase Free Tier 실제 DB 연동 (SUPABASE_URL + SUPABASE_ANON_KEY 설정 시)
 * - 미설정 시 index.html ↔ admin.html 공용 localStorage 폴백 모드로 자동 동작
 * ============================================================================ */
(function (global) {
  'use strict';

  var LS_CODES = 'lhb_shared_codes_v1';
  var LS_TEAMS = 'lhb_shared_teams_v1';
  var memFallback = {};

  var state = {
    initialized: false,
    mode: 'local', // 'supabase' | 'local'
    client: null,
    config: { SUPABASE_URL: '', SUPABASE_ANON_KEY: '' }
  };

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

  function seedLocalDataIfNeeded() {
    if (!lsGet(LS_CODES)) {
      var now = Date.now();
      var defaultCodes = [
        {
          id: uuidLike('code'),
          code: 'START-7D-DEMO',
          memo: '2026 로컬 해커톤 기본 승인코드 (7일)',
          expires_at: new Date(now + 7 * 86400000).toISOString(),
          is_revoked: false,
          created_at: new Date(now).toISOString()
        },
        {
          id: uuidLike('code'),
          code: 'START-30D-EDU1',
          memo: '대학 정규 창업교육 (30일)',
          expires_at: new Date(now + 30 * 86400000).toISOString(),
          is_revoked: false,
          created_at: new Date(now - 3600000).toISOString()
        },
        {
          id: uuidLike('code'),
          code: 'START-1D-OLD9',
          memo: '만료 테스트용 코드',
          expires_at: new Date(now - 86400000).toISOString(),
          is_revoked: false,
          created_at: new Date(now - 2 * 86400000).toISOString()
        }
      ];
      lsSet(LS_CODES, JSON.stringify(defaultCodes));
    }

    if (!lsGet(LS_TEAMS)) {
      var nowIso = new Date().toISOString();
      var m1Id = uuidLike('mem');
      var m4Id = uuidLike('mem');
      var defaultTeams = [
        {
          id: uuidLike('team'),
          name: '궁동레이더',
          share_code: 'TEAM-8K2P',
          approval_code: 'START-7D-DEMO',
          leader_member_id: m1Id,
          is_blocked: false,
          project_data: {},
          created_at: nowIso,
          updated_at: nowIso,
          members: [
            { id: m1Id, display_name: '김민수', phone: '010-1234-5678', school: '충남대학교', role: 'leader', joined_at: nowIso },
            { id: uuidLike('mem'), display_name: '이서연', phone: '010-2345-6789', school: '충남대학교', role: 'member', joined_at: nowIso },
            { id: uuidLike('mem'), display_name: '박지훈', phone: '010-3456-7890', school: 'KAIST', role: 'member', joined_at: nowIso }
          ]
        },
        {
          id: uuidLike('team'),
          name: '딸기시계',
          share_code: 'TEAM-3M9R',
          approval_code: 'START-30D-EDU1',
          leader_member_id: m4Id,
          is_blocked: false,
          project_data: {},
          created_at: nowIso,
          updated_at: nowIso,
          members: [
            { id: m4Id, display_name: '최유진', phone: '010-4567-8901', school: '건양대학교', role: 'leader', joined_at: nowIso },
            { id: uuidLike('mem'), display_name: '정우성', phone: '010-5678-9012', school: '건양대학교', role: 'member', joined_at: nowIso }
          ]
        }
      ];
      lsSet(LS_TEAMS, JSON.stringify(defaultTeams));
    }
  }

  function readLocalCodes() {
    seedLocalDataIfNeeded();
    try { return JSON.parse(lsGet(LS_CODES) || '[]'); } catch (e) { return []; }
  }

  function writeLocalCodes(list) {
    lsSet(LS_CODES, JSON.stringify(list));
  }

  function readLocalTeams() {
    seedLocalDataIfNeeded();
    try { return JSON.parse(lsGet(LS_TEAMS) || '[]'); } catch (e) { return []; }
  }

  function writeLocalTeams(list) {
    lsSet(LS_TEAMS, JSON.stringify(list));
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
    if (state.initialized) return { mode: state.mode, config: state.config };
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
      seedLocalDataIfNeeded();
    }

    state.initialized = true;
    return { mode: state.mode, config: state.config };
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
      if (e.key === LS_TEAMS || e.key === LS_CODES) onChange();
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
