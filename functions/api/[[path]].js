// ============================================================================
// StartCheck 로컬 해커톤 빌더 · Cloudflare Pages Functions API (/api/*)
// D1 (SQLite) + R2 (선택 바인딩, 미연결 시 D1 slide_photos 자동 폴백)
// ============================================================================

const MAX_PHOTO_BYTES = 1048576; // 1MB
const SIGNED_URL_TTL_SEC = 3600; // 1시간
const ADMIN_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24시간
const VALID_SECTIONS = new Set(["problem", "startcheck", "mvp", "slide"]);
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, max-age=0"
    }
  });
}

function errResp(message, status = 400, extra = {}) {
  return jsonResp(Object.assign({ ok: false, error: message }, extra), status);
}

function clean(v) {
  return String(v === undefined || v === null ? "" : v).trim();
}

function digitsOnly(v) {
  return clean(v).replace(/[^0-9]/g, "");
}

function nowIso() {
  return new Date().toISOString();
}

function parseJsonSafe(str, fallback) {
  if (!str) return fallback;
  if (typeof str === "object") return str;
  try { return JSON.parse(str); } catch { return fallback; }
}

/* ---------- Web Crypto 보안 유틸 (timing-safe, CSPRNG) ---------- */

function randomHex(bytes = 32) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let out = "";
  for (let i = 0; i < buf.length; i++) out += buf[i].toString(16).padStart(2, "0");
  return out;
}

function randomCode(len = 4) {
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  let out = "";
  for (let i = 0; i < len; i++) out += CODE_CHARS[buf[i] % CODE_CHARS.length];
  return out;
}

function bytesToHex(buf) {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < arr.length; i++) out += arr[i].toString(16).padStart(2, "0");
  return out;
}

function hexToBytes(hex) {
  const cleanHex = String(hex || "");
  if (cleanHex.length % 2 !== 0) return new Uint8Array(0);
  const out = new Uint8Array(cleanHex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(cleanHex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    binary += String.fromCharCode.apply(null, arr.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function constantTimeEqualBytes(a, b) {
  const ua = a instanceof Uint8Array ? a : new Uint8Array(a);
  const ub = b instanceof Uint8Array ? b : new Uint8Array(b);
  if (ua.byteLength !== ub.byteLength) return false;
  if (typeof crypto.subtle.timingSafeEqual === "function") {
    return crypto.subtle.timingSafeEqual(ua, ub);
  }
  let diff = 0;
  for (let i = 0; i < ua.byteLength; i++) diff |= ua[i] ^ ub[i];
  return diff === 0;
}

async function sha256Bytes(text) {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(String(text || "")));
  return new Uint8Array(digest);
}

async function sha256Hex(text) {
  return bytesToHex(await sha256Bytes(text));
}

async function constantTimeEqualStrings(a, b) {
  const [ha, hb] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  return constantTimeEqualBytes(ha, hb);
}

// PBKDF2-SHA256 PIN 해싱 (솔트 16바이트, 60,000 iterations)
async function hashPin(pin) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 60000, hash: "SHA-256" },
    key,
    256
  );
  return "pbkdf2$60000$" + bytesToHex(salt) + "$" + bytesToHex(bits);
}

async function verifyPin(pin, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = parseInt(parts[1], 10);
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (!iterations || !salt.length || !expected.length) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(String(pin || "")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    key,
    expected.byteLength * 8
  );
  return constantTimeEqualBytes(new Uint8Array(bits), expected);
}

function getSigningSecret(env) {
  const sec = clean(env.SIGNING_SECRET) || clean(env.ADMIN_PASSWORD);
  if (sec) return sec;
  // 환경변수 미설정 시 개발용 폴백(운영 시 반드시 ADMIN_PASSWORD/SIGNING_SECRET 설정)
  return "startcheck-dev-fallback-secret-set-env";
}

async function signPhotoPath(env, photoPath, expSec) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(getSigningSecret(env)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${photoPath}:${expSec}`));
  return bytesToHex(sig);
}

async function verifyPhotoSignature(env, photoPath, expStr, sigHex) {
  const exp = parseInt(expStr, 10);
  if (!exp || exp * 1000 <= Date.now()) return false;
  const expected = await signPhotoPath(env, photoPath, exp);
  return constantTimeEqualStrings(String(sigHex || ""), expected);
}

async function buildSignedPhotoUrl(env, photoPath) {
  const exp = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SEC;
  const sig = await signPhotoPath(env, photoPath, exp);
  return `/api/photos/file?path=${encodeURIComponent(photoPath)}&exp=${exp}&sig=${sig}`;
}

/* ---------- DB 도메인 헬퍼 ---------- */

function codeStatus(row) {
  if (!row) return "missing";
  if (Number(row.is_revoked) === 1 || row.is_revoked === true) return "revoked";
  const ts = new Date(row.expires_at).getTime();
  if (!ts || isNaN(ts) || ts <= Date.now()) return "expired";
  return "active";
}

function formatCodeRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    memo: row.memo || "",
    expires_at: row.expires_at,
    is_revoked: Boolean(Number(row.is_revoked)),
    created_at: row.created_at
  };
}

function formatTeamRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    school: row.school || "",
    share_code: row.share_code,
    approval_code: row.approval_code,
    leader_member_id: row.leader_member_id || null,
    is_blocked: Boolean(Number(row.is_blocked)),
    project_data: parseJsonSafe(row.project_data, {}),
    section_updated_at: parseJsonSafe(row.section_updated_at, {}),
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function sanitizeMemberRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    team_id: row.team_id,
    display_name: row.display_name,
    phone: row.phone || null,
    student_code: row.student_code || null,
    school: row.school || "",
    role: row.role,
    joined_at: row.joined_at,
    privacy_agreed_at: row.privacy_agreed_at || null,
    has_pin: Boolean(row.pin_hash),
    pin_fail_count: Number(row.pin_fail_count || 0),
    pin_locked_until: row.pin_locked_until || null
  };
}

async function getTeamMembers(db, teamId) {
  const res = await db
    .prepare("SELECT * FROM team_members WHERE team_id = ? ORDER BY (role = 'leader') DESC, joined_at ASC")
    .bind(teamId)
    .all();
  return (res.results || []).map(sanitizeMemberRow);
}

async function generateUniqueShareCode(db) {
  for (let i = 0; i < 20; i++) {
    const candidate = "TEAM-" + randomCode(4);
    const exists = await db.prepare("SELECT 1 FROM teams WHERE UPPER(share_code) = UPPER(?) LIMIT 1").bind(candidate).first();
    if (!exists) return candidate;
  }
  return "TEAM-" + randomCode(6);
}

async function assertMemberSession(db, teamId, memberId, sessionToken) {
  if (!teamId || !memberId || !clean(sessionToken)) {
    throw Object.assign(new Error("로그인 세션이 없습니다. 다시 로그인해 주세요."), { status: 401 });
  }
  const tokenHash = await sha256Hex(sessionToken);
  const member = await db
    .prepare("SELECT * FROM team_members WHERE id = ? AND team_id = ? AND session_token_hash = ? LIMIT 1")
    .bind(memberId, teamId, tokenHash)
    .first();
  if (!member) {
    throw Object.assign(new Error("세션이 만료되었거나 다른 기기에서 재로그인되었습니다. 다시 로그인해 주세요."), { status: 401 });
  }
  return member;
}

async function findMemberByIdentity(db, teamId, name, identifier, mode) {
  const res = await db
    .prepare("SELECT * FROM team_members WHERE team_id = ? AND display_name = ?")
    .bind(teamId, name)
    .all();
  const rows = res.results || [];
  if (mode === "phone") {
    const targetDigits = digitsOnly(identifier);
    return rows.find((m) => digitsOnly(m.phone) === targetDigits) || null;
  }
  const targetLower = clean(identifier).toLowerCase();
  return rows.find((m) => clean(m.student_code || m.phone).toLowerCase() === targetLower) || null;
}

/* ---------- R2 / D1 사진 저장 추상화 ---------- */

async function putPhotoObject(env, teamId, photoPath, bytes, contentType) {
  if (env.PHOTOS) {
    await env.PHOTOS.put(photoPath, bytes, {
      httpMetadata: { contentType: contentType || "image/jpeg" }
    });
    return;
  }
  await env.DB.prepare(
    "INSERT OR REPLACE INTO slide_photos (path, team_id, content_type, data_base64, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(photoPath, teamId, contentType || "image/jpeg", bytesToBase64(bytes), bytes.byteLength, nowIso()).run();
}

async function getPhotoObject(env, photoPath) {
  if (env.PHOTOS) {
    const obj = await env.PHOTOS.get(photoPath);
    if (!obj) return null;
    return {
      body: obj.body,
      contentType: (obj.httpMetadata && obj.httpMetadata.contentType) || "image/jpeg"
    };
  }
  const row = await env.DB.prepare("SELECT content_type, data_base64 FROM slide_photos WHERE path = ? LIMIT 1")
    .bind(photoPath)
    .first();
  if (!row) return null;
  return {
    body: base64ToBytes(row.data_base64),
    contentType: row.content_type || "image/jpeg"
  };
}

async function deletePhotoObject(env, photoPath) {
  if (!photoPath) return;
  if (env.PHOTOS) {
    try { await env.PHOTOS.delete(photoPath); } catch {}
  }
  try {
    await env.DB.prepare("DELETE FROM slide_photos WHERE path = ?").bind(photoPath).run();
  } catch {}
}

async function deleteTeamPhotoFolder(env, teamId) {
  if (!teamId) return;
  if (env.PHOTOS) {
    try {
      let cursor = undefined;
      for (let page = 0; page < 10; page++) {
        const listed = await env.PHOTOS.list({ prefix: `${teamId}/`, limit: 100, cursor });
        const keys = (listed.objects || []).map((o) => o.key);
        if (keys.length) await env.PHOTOS.delete(keys);
        if (!listed.truncated) break;
        cursor = listed.cursor;
      }
    } catch {}
  }
  try {
    await env.DB.prepare("DELETE FROM slide_photos WHERE team_id = ?").bind(teamId).run();
  } catch {}
}

/* ---------- 어드민 인증 (Cloudflare Secrets + D1 세션 / Zero Trust Access 호환) ---------- */

function getBearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}

async function verifyAdminRequest(request, env) {
  // 1) Cloudflare Zero Trust Access가 활성화되어 헤더를 주입한 경우 자동 인정
  const accessEmail = clean(request.headers.get("CF-Access-Authenticated-User-Email"));
  if (accessEmail) {
    const expectedEmail = clean(env.ADMIN_EMAIL);
    if (!expectedEmail || accessEmail.toLowerCase() === expectedEmail.toLowerCase()) {
      return { authenticated: true, email: accessEmail, via: "cf-access" };
    }
  }

  // 2) Bearer 관리자 세션 토큰 검증
  const token = getBearerToken(request);
  if (!token) return { authenticated: false, email: "" };
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare("SELECT email, expires_at FROM admin_sessions WHERE token_hash = ? LIMIT 1")
    .bind(tokenHash)
    .first();
  if (!row) return { authenticated: false, email: "" };
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").bind(tokenHash).run();
    return { authenticated: false, email: "" };
  }
  return { authenticated: true, email: row.email, via: "session" };
}

async function requireAdmin(request, env) {
  const sess = await verifyAdminRequest(request, env);
  if (!sess.authenticated) {
    throw Object.assign(new Error("관리자 로그인이 필요합니다."), { status: 401 });
  }
  return sess;
}

/* ---------- 참가자 API 핸들러 ---------- */

async function handleCreateTeam(body, env) {
  const mode = body.identifierMode === "phone" ? "phone" : "student_code";
  const approvalCode = clean(body.approvalCode).toUpperCase();
  const teamNameRaw = clean(body.teamName);
  const name = clean(body.name);
  const identifier = clean(body.identifier);
  const school = clean(body.school);
  const pin = clean(body.pin);
  const privacyAgreed = Boolean(body.privacyAgreed);

  if (!privacyAgreed) return errResp("개인정보 수집·이용에 동의해 주세요.");
  if (!name || !identifier || !school) {
    return errResp("이름, 학교, " + (mode === "phone" ? "전화번호" : "학번(또는 닉네임)") + "을 모두 입력해 주세요.");
  }
  if (!/^\d{4}$/.test(pin)) return errResp("개인 PIN은 숫자 4자리로 입력해 주세요.");

  const codeRow = await env.DB.prepare("SELECT * FROM approval_codes WHERE UPPER(code) = UPPER(?) LIMIT 1")
    .bind(approvalCode)
    .first();
  if (!codeRow) return errResp("존재하지 않는 승인코드입니다.");
  if (Number(codeRow.is_revoked) === 1) return errResp("폐기된 승인코드입니다. 운영자에게 문의해 주세요.");
  if (new Date(codeRow.expires_at).getTime() <= Date.now()) return errResp("유효기간이 만료된 승인코드입니다.");

  const teamId = crypto.randomUUID();
  const memberId = crypto.randomUUID();
  const shareCode = await generateUniqueShareCode(env.DB);
  const teamName = teamNameRaw || `${name} 팀`;
  const token = randomHex(32);
  const [tokenHash, pinHash] = await Promise.all([sha256Hex(token), hashPin(pin)]);
  const ts = nowIso();

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO teams (id, name, school, share_code, approval_code, leader_member_id, is_blocked, project_data, section_updated_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, '{}', '{}', ?, ?)"
    ).bind(teamId, teamName, school, shareCode, codeRow.code, memberId, ts, ts),
    env.DB.prepare(
      "INSERT INTO team_members (id, team_id, display_name, phone, student_code, school, role, pin_hash, pin_fail_count, pin_locked_until, privacy_agreed_at, session_token_hash, joined_at) VALUES (?, ?, ?, ?, ?, ?, 'leader', ?, 0, NULL, ?, ?, ?)"
    ).bind(
      memberId,
      teamId,
      name,
      mode === "phone" ? identifier : null,
      mode === "student_code" ? identifier : null,
      school,
      pinHash,
      ts,
      tokenHash,
      ts
    )
  ]);

  const [teamRow, memberRow, members] = await Promise.all([
    env.DB.prepare("SELECT * FROM teams WHERE id = ? LIMIT 1").bind(teamId).first(),
    env.DB.prepare("SELECT * FROM team_members WHERE id = ? LIMIT 1").bind(memberId).first(),
    getTeamMembers(env.DB, teamId)
  ]);

  return jsonResp({
    ok: true,
    session_token: token,
    team: formatTeamRow(teamRow),
    member: sanitizeMemberRow(memberRow),
    members,
    approval: {
      code: codeRow.code,
      memo: codeRow.memo || "",
      expires_at: codeRow.expires_at,
      is_revoked: Boolean(Number(codeRow.is_revoked))
    }
  });
}

async function handleJoinOrLogin(body, env, isLoginOnly) {
  const mode = body.identifierMode === "phone" ? "phone" : "student_code";
  const shareCode = clean(body.shareCode).toUpperCase();
  const name = clean(body.name);
  const identifier = clean(body.identifier);
  const school = clean(body.school);
  const pin = clean(body.pin);
  const privacyAgreed = Boolean(body.privacyAgreed);

  if (!shareCode || !name || !identifier || (!isLoginOnly && !school)) {
    return errResp("필수 입력 항목을 모두 채워 주세요.");
  }
  if (!/^\d{4}$/.test(pin)) return errResp("개인 PIN은 숫자 4자리로 입력해 주세요.");

  const teamRow = await env.DB.prepare("SELECT * FROM teams WHERE UPPER(share_code) = UPPER(?) LIMIT 1")
    .bind(shareCode)
    .first();
  if (!teamRow) return errResp("일치하는 팀 공유코드를 찾을 수 없습니다.");
  if (Number(teamRow.is_blocked) === 1) return errResp("현재 접근이 차단된 팀입니다. 운영자에게 문의해 주세요.");

  const codeRow = await env.DB.prepare("SELECT * FROM approval_codes WHERE code = ? LIMIT 1")
    .bind(teamRow.approval_code)
    .first();
  if (!codeRow || codeStatus(codeRow) !== "active") {
    return errResp("이 팀의 승인코드가 만료되었거나 폐기되었습니다.");
  }

  const existing = await findMemberByIdentity(env.DB, teamRow.id, name, identifier, mode);
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  const ts = nowIso();
  let memberId = "";
  let pinWasSet = false;

  if (existing) {
    if (existing.pin_locked_until && new Date(existing.pin_locked_until).getTime() > Date.now()) {
      return jsonResp({
        ok: false,
        code: "PIN_LOCKED",
        locked_until: existing.pin_locked_until,
        error: "PIN 5회 연속 오류로 5분간 잠겼습니다. 잠시 후 다시 시도하거나 운영자에게 PIN 초기화를 요청하세요."
      }, 200);
    }

    if (!existing.pin_hash) {
      if (!isLoginOnly && !privacyAgreed && !existing.privacy_agreed_at) {
        return errResp("개인정보 수집·이용에 동의해 주세요.");
      }
      const newPinHash = await hashPin(pin);
      pinWasSet = true;
      await env.DB.prepare(
        "UPDATE team_members SET pin_hash = ?, pin_fail_count = 0, pin_locked_until = NULL, school = COALESCE(NULLIF(?, ''), school), student_code = CASE WHEN ? = 'student_code' THEN ? ELSE student_code END, phone = CASE WHEN ? = 'phone' THEN ? ELSE phone END, privacy_agreed_at = COALESCE(privacy_agreed_at, ?), session_token_hash = ? WHERE id = ?"
      ).bind(newPinHash, school, mode, identifier, mode, identifier, ts, tokenHash, existing.id).run();
    } else {
      const valid = await verifyPin(pin, existing.pin_hash);
      if (!valid) {
        const fails = Number(existing.pin_fail_count || 0) + 1;
        const lockedUntil = fails >= 5 ? new Date(Date.now() + 5 * 60000).toISOString() : null;
        await env.DB.prepare(
          "UPDATE team_members SET pin_fail_count = ?, pin_locked_until = ? WHERE id = ?"
        ).bind(fails, lockedUntil, existing.id).run();

        if (fails >= 5) {
          return jsonResp({
            ok: false,
            code: "PIN_LOCKED",
            fail_count: fails,
            locked_until: lockedUntil,
            error: "PIN을 5회 틀려 5분간 잠겼습니다. 운영자에게 PIN 초기화를 요청하세요."
          }, 200);
        }
        return jsonResp({
          ok: false,
          code: "PIN_MISMATCH",
          fail_count: fails,
          error: `개인 PIN 4자리가 일치하지 않습니다. (${fails}/5회 오류)`
        }, 200);
      }

      await env.DB.prepare(
        "UPDATE team_members SET pin_fail_count = 0, pin_locked_until = NULL, school = COALESCE(NULLIF(?, ''), school), privacy_agreed_at = COALESCE(privacy_agreed_at, CASE WHEN ? = 1 THEN ? ELSE NULL END), session_token_hash = ? WHERE id = ?"
      ).bind(school, privacyAgreed ? 1 : 0, ts, tokenHash, existing.id).run();
    }
    memberId = existing.id;
  } else {
    if (isLoginOnly) {
      return errResp("등록된 팀원 정보를 찾지 못했습니다. 처음 참여라면 [기존 팀 합류]로 들어가세요.");
    }
    if (!privacyAgreed) return errResp("개인정보 수집·이용에 동의해 주세요.");

    const cntRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM team_members WHERE team_id = ?").bind(teamRow.id).first();
    if (Number((cntRow && cntRow.cnt) || 0) >= 5) {
      return errResp("팀원은 리더 포함 최대 5명까지만 등록할 수 있습니다.");
    }

    memberId = crypto.randomUUID();
    const pinHash = await hashPin(pin);
    await env.DB.prepare(
      "INSERT INTO team_members (id, team_id, display_name, phone, student_code, school, role, pin_hash, pin_fail_count, pin_locked_until, privacy_agreed_at, session_token_hash, joined_at) VALUES (?, ?, ?, ?, ?, ?, 'member', ?, 0, NULL, ?, ?, ?)"
    ).bind(
      memberId,
      teamRow.id,
      name,
      mode === "phone" ? identifier : null,
      mode === "student_code" ? identifier : null,
      school,
      pinHash,
      ts,
      tokenHash,
      ts
    ).run();
  }

  const [freshTeam, memberRow, members] = await Promise.all([
    env.DB.prepare("SELECT * FROM teams WHERE id = ? LIMIT 1").bind(teamRow.id).first(),
    env.DB.prepare("SELECT * FROM team_members WHERE id = ? LIMIT 1").bind(memberId).first(),
    getTeamMembers(env.DB, teamRow.id)
  ]);

  return jsonResp({
    ok: true,
    session_token: token,
    pin_was_set: pinWasSet,
    team: formatTeamRow(freshTeam),
    member: sanitizeMemberRow(memberRow),
    members,
    approval: {
      code: codeRow.code,
      memo: codeRow.memo || "",
      expires_at: codeRow.expires_at,
      is_revoked: Boolean(Number(codeRow.is_revoked))
    }
  });
}

async function handleGetTeamData(body, env) {
  const teamId = clean(body.teamId);
  const memberId = clean(body.memberId);
  const sessionToken = clean(body.sessionToken);
  if (!teamId || !memberId || !sessionToken) {
    return jsonResp({ valid: false, reason: "no_session" });
  }

  const teamRow = await env.DB.prepare("SELECT * FROM teams WHERE id = ? LIMIT 1").bind(teamId).first();
  if (!teamRow) return jsonResp({ valid: false, reason: "team_not_found" });

  const memberRow = await env.DB.prepare("SELECT * FROM team_members WHERE id = ? AND team_id = ? LIMIT 1")
    .bind(memberId, teamId)
    .first();
  if (!memberRow) return jsonResp({ valid: false, reason: "member_removed" });

  const tokenHash = await sha256Hex(sessionToken);
  if (!memberRow.session_token_hash || !(await constantTimeEqualStrings(tokenHash, memberRow.session_token_hash))) {
    return jsonResp({ valid: false, reason: "session_invalid" });
  }

  const [codeRow, members] = await Promise.all([
    env.DB.prepare("SELECT * FROM approval_codes WHERE code = ? LIMIT 1").bind(teamRow.approval_code).first(),
    getTeamMembers(env.DB, teamId)
  ]);

  const st = codeStatus(codeRow);
  const reason = Number(teamRow.is_blocked) === 1 ? "team_blocked"
    : !codeRow ? "code_missing"
    : st === "revoked" ? "code_revoked"
    : st === "expired" ? "code_expired"
    : "ok";

  const formattedTeam = formatTeamRow(teamRow);
  return jsonResp({
    valid: reason === "ok",
    reason,
    team: formattedTeam,
    member: sanitizeMemberRow(memberRow),
    members,
    approval: codeRow ? {
      code: codeRow.code,
      memo: codeRow.memo || "",
      expires_at: codeRow.expires_at,
      is_revoked: Boolean(Number(codeRow.is_revoked))
    } : null,
    section_updated_at: formattedTeam.section_updated_at
  });
}

async function handleTeamPreview(url, env) {
  const shareCode = clean(url.searchParams.get("shareCode")).toUpperCase();
  if (!shareCode) return jsonResp({ found: false });

  const teamRow = await env.DB.prepare("SELECT * FROM teams WHERE UPPER(share_code) = UPPER(?) LIMIT 1")
    .bind(shareCode)
    .first();
  if (!teamRow) return jsonResp({ found: false });

  const [codeRow, membersRes] = await Promise.all([
    env.DB.prepare("SELECT * FROM approval_codes WHERE code = ? LIMIT 1").bind(teamRow.approval_code).first(),
    env.DB.prepare("SELECT school FROM team_members WHERE team_id = ?").bind(teamRow.id).all()
  ]);

  const rows = membersRes.results || [];
  const schools = [];
  for (const r of rows) {
    const s = clean(r.school);
    if (s && !schools.includes(s)) schools.push(s);
  }

  return jsonResp({
    found: true,
    team_name: teamRow.name,
    share_code: teamRow.share_code,
    school: teamRow.school || schools[0] || "",
    member_count: rows.length,
    max_members: 5,
    schools,
    is_blocked: Boolean(Number(teamRow.is_blocked)),
    code_status: codeStatus(codeRow)
  });
}

async function handleUpdateTeamName(body, env) {
  const teamId = clean(body.teamId);
  const memberId = clean(body.memberId);
  const sessionToken = clean(body.sessionToken);
  const newName = clean(body.newName);
  if (!newName) return errResp("팀명을 입력해 주세요.");

  const caller = await assertMemberSession(env.DB, teamId, memberId, sessionToken);
  const teamRow = await env.DB.prepare("SELECT * FROM teams WHERE id = ? LIMIT 1").bind(teamId).first();
  if (!teamRow) return errResp("팀 정보를 찾을 수 없습니다.", 404);
  if (Number(teamRow.is_blocked) === 1) return errResp("차단된 팀은 수정할 수 없습니다.", 403);

  const codeRow = await env.DB.prepare("SELECT * FROM approval_codes WHERE code = ? LIMIT 1").bind(teamRow.approval_code).first();
  if (!codeRow || codeStatus(codeRow) !== "active") return errResp("승인코드가 만료되었거나 폐기되었습니다.", 403);

  if (caller.role !== "leader" || teamRow.leader_member_id !== memberId) {
    return errResp("팀 리더만 팀명을 수정할 수 있습니다.", 403);
  }

  const pd = parseJsonSafe(teamRow.project_data, {});
  if (pd.mvp && typeof pd.mvp === "object") pd.mvp.teamName = newName;
  const ts = nowIso();

  await env.DB.prepare("UPDATE teams SET name = ?, project_data = ?, updated_at = ? WHERE id = ?")
    .bind(newName, JSON.stringify(pd), ts, teamId)
    .run();

  const updated = await env.DB.prepare("SELECT * FROM teams WHERE id = ? LIMIT 1").bind(teamId).first();
  return jsonResp(formatTeamRow(updated));
}

async function handleSaveSection(body, env) {
  const teamId = clean(body.teamId);
  const memberId = clean(body.memberId);
  const sessionToken = clean(body.sessionToken);
  const sectionKey = clean(body.sectionKey);
  const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
  const expectedUpdatedAt = clean(body.expectedUpdatedAt) || null;

  if (!VALID_SECTIONS.has(sectionKey)) return errResp("허용되지 않은 섹션 키입니다.");
  await assertMemberSession(env.DB, teamId, memberId, sessionToken);

  const teamRow = await env.DB.prepare("SELECT * FROM teams WHERE id = ? LIMIT 1").bind(teamId).first();
  if (!teamRow) return errResp("팀 정보를 찾을 수 없습니다.", 404);
  if (Number(teamRow.is_blocked) === 1) return errResp("차단된 팀은 저장할 수 없습니다.", 403);

  const codeRow = await env.DB.prepare("SELECT * FROM approval_codes WHERE code = ? LIMIT 1").bind(teamRow.approval_code).first();
  if (!codeRow || codeStatus(codeRow) !== "active") return errResp("승인코드가 만료되었거나 폐기되었습니다.", 403);

  const pd = parseJsonSafe(teamRow.project_data, {});
  const secMap = parseJsonSafe(teamRow.section_updated_at, {});
  const existingIso = secMap[sectionKey] || null;

  if (expectedUpdatedAt && existingIso) {
    const existingMs = new Date(existingIso).getTime();
    const expectedMs = new Date(expectedUpdatedAt).getTime();
    if (!isNaN(existingMs) && !isNaN(expectedMs) && existingMs > expectedMs + 50) {
      return jsonResp({
        ok: false,
        conflict: true,
        section_key: sectionKey,
        server_updated_at: existingIso,
        server_section: pd[sectionKey] || {},
        section_updated_at: secMap
      });
    }
  }

  const ts = nowIso();
  pd[sectionKey] = payload;
  secMap[sectionKey] = ts;

  await env.DB.prepare(
    "UPDATE teams SET project_data = ?, section_updated_at = ?, updated_at = ? WHERE id = ?"
  ).bind(JSON.stringify(pd), JSON.stringify(secMap), ts, teamId).run();

  return jsonResp({
    ok: true,
    conflict: false,
    section_key: sectionKey,
    updated_at: ts,
    section_updated_at: secMap
  });
}

async function handleRemoveMember(body, env) {
  const teamId = clean(body.teamId);
  const memberId = clean(body.memberId);
  const sessionToken = clean(body.sessionToken);
  const targetMemberId = clean(body.targetMemberId);

  const caller = await assertMemberSession(env.DB, teamId, memberId, sessionToken);
  const teamRow = await env.DB.prepare("SELECT * FROM teams WHERE id = ? LIMIT 1").bind(teamId).first();
  if (!teamRow || caller.role !== "leader" || teamRow.leader_member_id !== memberId) {
    return errResp("팀 리더만 팀원을 제외할 수 있습니다.", 403);
  }

  await env.DB.prepare("DELETE FROM team_members WHERE id = ? AND team_id = ? AND role <> 'leader'")
    .bind(targetMemberId, teamId)
    .run();

  return jsonResp({ ok: true });
}

/* ---------- 사진 업로드 / Signed URL / 스트리밍 / 삭제 ---------- */

async function verifyActiveTeamMemberForPhoto(env, teamId, memberId, sessionToken) {
  await assertMemberSession(env.DB, teamId, memberId, sessionToken);
  const teamRow = await env.DB.prepare("SELECT * FROM teams WHERE id = ? LIMIT 1").bind(teamId).first();
  if (!teamRow || Number(teamRow.is_blocked) === 1) {
    throw Object.assign(new Error("차단되었거나 존재하지 않는 팀입니다."), { status: 403 });
  }
  const codeRow = await env.DB.prepare("SELECT * FROM approval_codes WHERE code = ? LIMIT 1").bind(teamRow.approval_code).first();
  if (!codeRow || codeStatus(codeRow) !== "active") {
    throw Object.assign(new Error("승인코드가 만료되었거나 폐기되었습니다."), { status: 403 });
  }
  return teamRow;
}

async function handlePhotoUpload(request, env) {
  const ct = request.headers.get("Content-Type") || "";
  let teamId = "", memberId = "", sessionToken = "", fileName = "photo.jpg", mimeType = "image/jpeg";
  let bytes = null;

  if (ct.includes("multipart/form-data")) {
    const form = await request.formData();
    teamId = clean(form.get("teamId"));
    memberId = clean(form.get("memberId"));
    sessionToken = clean(form.get("sessionToken"));
    fileName = clean(form.get("fileName")) || "photo.jpg";
    const file = form.get("file");
    if (!file || typeof file.arrayBuffer !== "function") return errResp("업로드할 사진 파일이 없습니다.");
    mimeType = file.type || "image/jpeg";
    if (!["image/webp", "image/jpeg", "image/png"].includes(mimeType)) {
      return errResp("WebP, JPEG, PNG 이미지만 업로드할 수 있습니다.");
    }
    if (file.size > MAX_PHOTO_BYTES) return errResp("사진 크기는 1MB 이하만 업로드할 수 있습니다.");
    bytes = new Uint8Array(await file.arrayBuffer());
  } else {
    const body = await request.json();
    teamId = clean(body.teamId);
    memberId = clean(body.memberId);
    sessionToken = clean(body.sessionToken);
    fileName = clean(body.fileName) || "photo.jpg";
    mimeType = clean(body.contentType) || "image/jpeg";
    if (!["image/webp", "image/jpeg", "image/png"].includes(mimeType)) {
      return errResp("WebP, JPEG, PNG 이미지만 업로드할 수 있습니다.");
    }
    bytes = base64ToBytes(body.dataBase64 || "");
    if (!bytes.byteLength || bytes.byteLength > MAX_PHOTO_BYTES) {
      return errResp("사진 크기는 1MB 이하만 업로드할 수 있습니다.");
    }
  }

  await verifyActiveTeamMemberForPhoto(env, teamId, memberId, sessionToken);

  const ext = mimeType === "image/webp" ? "webp" : mimeType === "image/png" ? "png" : "jpg";
  const photoPath = `${teamId}/${Date.now().toString(36)}-${randomHex(16)}.${ext}`;
  await putPhotoObject(env, teamId, photoPath, bytes, mimeType);
  const signedUrl = await buildSignedPhotoUrl(env, photoPath);

  return jsonResp({ ok: true, path: photoPath, url: signedUrl, name: fileName });
}

async function handlePhotoSign(body, env) {
  const teamId = clean(body.teamId);
  const memberId = clean(body.memberId);
  const sessionToken = clean(body.sessionToken);
  const paths = Array.isArray(body.paths) ? body.paths : [];

  await verifyActiveTeamMemberForPhoto(env, teamId, memberId, sessionToken);

  const urls = {};
  for (const p of paths) {
    const cleanPath = clean(p);
    if (cleanPath && cleanPath.startsWith(`${teamId}/`)) {
      urls[cleanPath] = await buildSignedPhotoUrl(env, cleanPath);
    }
  }
  return jsonResp({ ok: true, urls });
}

async function handlePhotoDelete(body, env) {
  const teamId = clean(body.teamId);
  const memberId = clean(body.memberId);
  const sessionToken = clean(body.sessionToken);
  const photoPath = clean(body.path);

  await verifyActiveTeamMemberForPhoto(env, teamId, memberId, sessionToken);
  if (photoPath && photoPath.startsWith(`${teamId}/`)) {
    await deletePhotoObject(env, photoPath);
  }
  return jsonResp({ ok: true });
}

async function handlePhotoFile(url, env) {
  const photoPath = clean(url.searchParams.get("path"));
  const exp = clean(url.searchParams.get("exp"));
  const sig = clean(url.searchParams.get("sig"));

  if (!photoPath || !exp || !sig) return errResp("잘못된 사진 요청입니다.", 400);
  const ok = await verifyPhotoSignature(env, photoPath, exp, sig);
  if (!ok) return errResp("사진 링크가 만료되었거나 서명이 올바르지 않습니다.", 403);

  const obj = await getPhotoObject(env, photoPath);
  if (!obj) return errResp("사진을 찾을 수 없습니다.", 404);

  return new Response(obj.body, {
    status: 200,
    headers: {
      "Content-Type": obj.contentType,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

/* ---------- 어드민 API 핸들러 ---------- */

async function handleAdminLogin(body, env) {
  const email = clean(body.email);
  const password = String(body.password || "");
  const expectedEmail = clean(env.ADMIN_EMAIL);
  const expectedPassword = String(env.ADMIN_PASSWORD || "");

  if (!expectedEmail || !expectedPassword) {
    return errResp("Cloudflare Pages 환경변수에 ADMIN_EMAIL과 ADMIN_PASSWORD 시크릿을 먼저 설정해 주세요.", 500);
  }
  if (!email || !password) return errResp("관리자 이메일과 비밀번호를 입력해 주세요.");

  const [emailOk, pwOk] = await Promise.all([
    constantTimeEqualStrings(email.toLowerCase(), expectedEmail.toLowerCase()),
    constantTimeEqualStrings(password, expectedPassword)
  ]);
  if (!emailOk || !pwOk) {
    return errResp("이메일 또는 비밀번호가 올바르지 않습니다.", 401);
  }

  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  const ts = nowIso();
  const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString();

  await env.DB.batch([
    env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at <= ?").bind(ts),
    env.DB.prepare("INSERT INTO admin_sessions (token_hash, email, expires_at, created_at) VALUES (?, ?, ?, ?)")
      .bind(tokenHash, expectedEmail, expiresAt, ts)
  ]);

  return jsonResp({
    ok: true,
    authenticated: true,
    email: expectedEmail,
    token,
    expires_at: expiresAt
  });
}

async function handleAdminLogout(request, env) {
  const token = getBearerToken(request);
  if (token) {
    const tokenHash = await sha256Hex(token);
    await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").bind(tokenHash).run();
  }
  return jsonResp({ ok: true });
}

async function handleAdminListAll(env) {
  const [codesRes, teamsRes, membersRes] = await Promise.all([
    env.DB.prepare("SELECT * FROM approval_codes ORDER BY created_at DESC").all(),
    env.DB.prepare("SELECT * FROM teams ORDER BY created_at DESC").all(),
    env.DB.prepare("SELECT * FROM team_members ORDER BY (role = 'leader') DESC, joined_at ASC").all()
  ]);

  const membersByTeam = new Map();
  for (const m of (membersRes.results || [])) {
    if (!membersByTeam.has(m.team_id)) membersByTeam.set(m.team_id, []);
    membersByTeam.get(m.team_id).push(sanitizeMemberRow(m));
  }

  const teams = (teamsRes.results || []).map((t) => Object.assign(formatTeamRow(t), {
    members: membersByTeam.get(t.id) || []
  }));

  return jsonResp({
    codes: (codesRes.results || []).map(formatCodeRow),
    teams
  });
}

async function handleAdminGenerateCodes(body, env) {
  const prefix = clean(body.prefix || "START").toUpperCase().replace(/[^A-Z0-9]/g, "") || "START";
  const days = Math.max(1, parseInt(body.days, 10) || 7);
  const count = Math.min(50, Math.max(1, parseInt(body.count, 10) || 1));
  const memo = clean(body.memo) || `${days}일 승인코드`;
  const ts = nowIso();
  const expiresAt = new Date(Date.now() + days * 86400000).toISOString();

  const created = [];
  const stmts = [];
  for (let i = 0; i < count; i++) {
    const id = crypto.randomUUID();
    const code = `${prefix}-${days}D-${randomCode(4)}`;
    created.push({ id, code, memo, expires_at: expiresAt, is_revoked: false, created_at: ts });
    stmts.push(
      env.DB.prepare("INSERT INTO approval_codes (id, code, memo, expires_at, is_revoked, created_at) VALUES (?, ?, ?, ?, 0, ?)")
        .bind(id, code, memo, expiresAt, ts)
    );
  }
  await env.DB.batch(stmts);
  return jsonResp({ ok: true, codes: created });
}

async function handleAdminExtendCode(body, env) {
  const code = clean(body.code);
  const addDays = Math.max(1, parseInt(body.days, 10) || 7);
  const row = await env.DB.prepare("SELECT * FROM approval_codes WHERE code = ? LIMIT 1").bind(code).first();
  if (!row) return errResp("승인코드를 찾을 수 없습니다.", 404);

  const baseMs = Math.max(Date.now(), new Date(row.expires_at).getTime());
  const nextExp = new Date(baseMs + addDays * 86400000).toISOString();
  await env.DB.prepare("UPDATE approval_codes SET expires_at = ?, is_revoked = 0 WHERE code = ?")
    .bind(nextExp, code)
    .run();
  const updated = await env.DB.prepare("SELECT * FROM approval_codes WHERE code = ? LIMIT 1").bind(code).first();
  return jsonResp(formatCodeRow(updated));
}

async function handleAdminExpireCode(body, env) {
  const code = clean(body.code);
  const expIso = new Date(Date.now() - 1000).toISOString();
  await env.DB.prepare("UPDATE approval_codes SET expires_at = ? WHERE code = ?").bind(expIso, code).run();
  const updated = await env.DB.prepare("SELECT * FROM approval_codes WHERE code = ? LIMIT 1").bind(code).first();
  return jsonResp(formatCodeRow(updated));
}

async function handleAdminRevokeCode(body, env) {
  const code = clean(body.code);
  const isRevoked = body.isRevoked ? 1 : 0;
  await env.DB.prepare("UPDATE approval_codes SET is_revoked = ? WHERE code = ?").bind(isRevoked, code).run();
  const updated = await env.DB.prepare("SELECT * FROM approval_codes WHERE code = ? LIMIT 1").bind(code).first();
  return jsonResp(formatCodeRow(updated));
}

async function handleAdminRenameTeam(body, env) {
  const teamId = clean(body.teamId);
  const newName = clean(body.newName);
  if (!newName) return errResp("팀명을 입력해 주세요.");
  const teamRow = await env.DB.prepare("SELECT * FROM teams WHERE id = ? LIMIT 1").bind(teamId).first();
  if (!teamRow) return errResp("팀을 찾을 수 없습니다.", 404);

  const pd = parseJsonSafe(teamRow.project_data, {});
  if (pd.mvp && typeof pd.mvp === "object") pd.mvp.teamName = newName;
  await env.DB.prepare("UPDATE teams SET name = ?, project_data = ?, updated_at = ? WHERE id = ?")
    .bind(newName, JSON.stringify(pd), nowIso(), teamId)
    .run();
  const updated = await env.DB.prepare("SELECT * FROM teams WHERE id = ? LIMIT 1").bind(teamId).first();
  return jsonResp(formatTeamRow(updated));
}

async function handleAdminBlockTeam(body, env) {
  const teamId = clean(body.teamId);
  const isBlocked = body.isBlocked ? 1 : 0;
  await env.DB.prepare("UPDATE teams SET is_blocked = ?, updated_at = ? WHERE id = ?")
    .bind(isBlocked, nowIso(), teamId)
    .run();
  const updated = await env.DB.prepare("SELECT * FROM teams WHERE id = ? LIMIT 1").bind(teamId).first();
  return jsonResp(formatTeamRow(updated));
}

async function handleAdminDeleteTeam(body, env) {
  const teamId = clean(body.teamId);
  await deleteTeamPhotoFolder(env, teamId);
  await env.DB.prepare("DELETE FROM teams WHERE id = ?").bind(teamId).run();
  return jsonResp({ ok: true });
}

async function handleAdminRemoveMember(body, env) {
  const teamId = clean(body.teamId);
  const targetMemberId = clean(body.targetMemberId);
  await env.DB.prepare("DELETE FROM team_members WHERE id = ? AND team_id = ? AND role <> 'leader'")
    .bind(targetMemberId, teamId)
    .run();
  return jsonResp({ ok: true });
}

async function handleAdminTransferLeader(body, env) {
  const teamId = clean(body.teamId);
  const newLeaderId = clean(body.newLeaderId);
  const exists = await env.DB.prepare("SELECT 1 FROM team_members WHERE id = ? AND team_id = ? LIMIT 1")
    .bind(newLeaderId, teamId)
    .first();
  if (!exists) return errResp("해당 팀에 속한 팀원이 아닙니다.", 404);

  await env.DB.batch([
    env.DB.prepare("UPDATE team_members SET role = 'member' WHERE team_id = ? AND role = 'leader'").bind(teamId),
    env.DB.prepare("UPDATE team_members SET role = 'leader' WHERE id = ? AND team_id = ?").bind(newLeaderId, teamId),
    env.DB.prepare("UPDATE teams SET leader_member_id = ?, updated_at = ? WHERE id = ?").bind(newLeaderId, nowIso(), teamId)
  ]);
  return jsonResp({ ok: true });
}

async function handleAdminResetPin(body, env) {
  const teamId = clean(body.teamId);
  const memberId = clean(body.memberId);
  await env.DB.prepare(
    "UPDATE team_members SET pin_hash = NULL, pin_fail_count = 0, pin_locked_until = NULL, session_token_hash = NULL WHERE id = ? AND team_id = ?"
  ).bind(memberId, teamId).run();
  return jsonResp({ ok: true });
}

async function handleAdminPurgeExpired(body, env) {
  const graceDays = Math.max(0, parseInt(body.graceDays, 10) || 0);
  const cutoffIso = new Date(Date.now() - graceDays * 86400000).toISOString();

  const targetsRes = await env.DB.prepare(
    `SELECT t.id, t.project_data
     FROM teams t
     LEFT JOIN approval_codes ac ON ac.code = t.approval_code
     WHERE ac.code IS NULL OR ac.is_revoked = 1 OR ac.expires_at <= ?`
  ).bind(cutoffIso).all();

  const rows = targetsRes.results || [];
  const deletedIds = [];
  const photoPaths = [];

  for (const row of rows) {
    deletedIds.push(row.id);
    const pd = parseJsonSafe(row.project_data, {});
    const photos = (pd.slide && Array.isArray(pd.slide.photos)) ? pd.slide.photos : [];
    for (const ph of photos) {
      if (ph && ph.path) {
        photoPaths.push(ph.path);
        await deletePhotoObject(env, ph.path);
      }
    }
    await deleteTeamPhotoFolder(env, row.id);
    await env.DB.prepare("DELETE FROM teams WHERE id = ?").bind(row.id).run();
  }

  return jsonResp({
    ok: true,
    deleted_count: deletedIds.length,
    deleted_team_ids: deletedIds,
    photo_paths: photoPaths
  });
}

/* ---------- 메인 라우터 ---------- */

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const subPath = url.pathname.replace(/^\/api\/?/, "").replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }

  if (!env || !env.DB) {
    return errResp("Cloudflare D1 데이터베이스 바인딩(DB)이 연결되지 않았습니다.", 503);
  }

  try {
    // GET 라우트
    if (method === "GET") {
      if (subPath === "teams/preview") return await handleTeamPreview(url, env);
      if (subPath === "photos/file") return await handlePhotoFile(url, env);
      if (subPath === "admin/session") {
        const sess = await verifyAdminRequest(request, env);
        return jsonResp(sess);
      }
      if (subPath === "admin/list") {
        await requireAdmin(request, env);
        return await handleAdminListAll(env);
      }
      return errResp("요청한 API 경로를 찾을 수 없습니다.", 404);
    }

    if (method !== "POST") {
      return errResp("허용되지 않은 HTTP 메서드입니다.", 405);
    }

    // multipart 사진 업로드
    if (subPath === "photos/upload") {
      return await handlePhotoUpload(request, env);
    }

    // JSON POST 라우트
    let body = {};
    try {
      const text = await request.text();
      body = text ? JSON.parse(text) : {};
    } catch {
      return errResp("올바르지 않은 JSON 요청입니다.", 400);
    }

    // 참가자 엔드포인트
    if (subPath === "teams/create") return await handleCreateTeam(body, env);
    if (subPath === "teams/join") return await handleJoinOrLogin(body, env, false);
    if (subPath === "teams/login") return await handleJoinOrLogin(body, env, true);
    if (subPath === "teams/data") return await handleGetTeamData(body, env);
    if (subPath === "teams/rename") return await handleUpdateTeamName(body, env);
    if (subPath === "teams/section") return await handleSaveSection(body, env);
    if (subPath === "teams/remove-member") return await handleRemoveMember(body, env);
    if (subPath === "photos/sign") return await handlePhotoSign(body, env);
    if (subPath === "photos/delete") return await handlePhotoDelete(body, env);

    // 어드민 인증 엔드포인트
    if (subPath === "admin/login") return await handleAdminLogin(body, env);
    if (subPath === "admin/logout") return await handleAdminLogout(request, env);

    // 어드민 보호 엔드포인트
    await requireAdmin(request, env);
    if (subPath === "admin/codes/generate") return await handleAdminGenerateCodes(body, env);
    if (subPath === "admin/codes/extend") return await handleAdminExtendCode(body, env);
    if (subPath === "admin/codes/expire") return await handleAdminExpireCode(body, env);
    if (subPath === "admin/codes/revoke") return await handleAdminRevokeCode(body, env);
    if (subPath === "admin/teams/rename") return await handleAdminRenameTeam(body, env);
    if (subPath === "admin/teams/block") return await handleAdminBlockTeam(body, env);
    if (subPath === "admin/teams/delete") return await handleAdminDeleteTeam(body, env);
    if (subPath === "admin/members/remove") return await handleAdminRemoveMember(body, env);
    if (subPath === "admin/members/transfer-leader") return await handleAdminTransferLeader(body, env);
    if (subPath === "admin/members/reset-pin") return await handleAdminResetPin(body, env);
    if (subPath === "admin/teams/purge-expired") return await handleAdminPurgeExpired(body, env);

    return errResp("요청한 API 경로를 찾을 수 없습니다.", 404);
  } catch (err) {
    const status = (err && err.status) || 500;
    const message = (err && err.message) || "서버 처리 중 오류가 발생했습니다.";
    if (status >= 500) {
      console.error(JSON.stringify({ message: "api_error", path: subPath, error: message }));
    }
    return errResp(message, status);
  }
}
