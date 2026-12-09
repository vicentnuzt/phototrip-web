/**
 * PhotoTrip Share — trạm trung chuyển ảnh gốc giữa các thiết bị trong nhóm nhỏ.
 *
 * - Phiên tạm thời cho 2–4 người, sống tối đa MAX_DAYS ngày, người tạo đóng sớm được.
 * - Tổng dung lượng mọi phiên không vượt LIMIT_BYTES (giữ chỗ trước khi tải lên, cập nhật nguyên tử trong D1).
 * - File gốc lưu trong R2, ảnh thu nhỏ / xem trước do trình duyệt tạo sẵn.
 * - Cron mỗi giờ xoá phiên hết hạn, tải lên dở dang và file mồ côi.
 */

const PART_SIZE = 10 * 1024 * 1024;      // mỗi phần khi tải file lớn; nhiều phần nhỏ gửi song song nhanh hơn
const SINGLE_MAX = 10 * 1024 * 1024;     // file nhỏ hơn: tải lên một lần
const MAX_EXTRA = 4 * 1024 * 1024;       // ảnh thu nhỏ + xem trước tối đa cho mỗi file
const STALE_UPLOAD_MS = 6 * 3600 * 1000; // tải lên dở quá 6 giờ thì huỷ
const KEEP_ROWS_MS = 30 * 86400 * 1000;  // giữ thông tin phiên đã kết thúc 30 ngày (không còn file)
const COOKIE_AGE = 8 * 86400;
const MAX_MEMBERS = 4;                   // tối đa 4 người mỗi phiên
const TICKET_MS = 12 * 3600 * 1000;      // liên kết cho Phím tắt iPhone dùng được 12 giờ

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sessions (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, join_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, closed_at INTEGER,
     version INTEGER NOT NULL DEFAULT 1, max_members INTEGER NOT NULL DEFAULT 2)`,
  `CREATE TABLE IF NOT EXISTS members (
     session_id TEXT NOT NULL, token_hash TEXT NOT NULL, mid TEXT NOT NULL, role TEXT NOT NULL,
     label TEXT, joined_at INTEGER NOT NULL, PRIMARY KEY (session_id, token_hash))`,
  `CREATE TABLE IF NOT EXISTS files (
     id TEXT PRIMARY KEY, session_id TEXT NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL,
     type TEXT, kind TEXT, size INTEGER NOT NULL, extra INTEGER NOT NULL DEFAULT 0,
     taken_at INTEGER, width INTEGER, height INTEGER, duration INTEGER,
     has_thumb INTEGER NOT NULL DEFAULT 0, has_preview INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL, upload_id TEXT, created_at INTEGER NOT NULL, done_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS files_by_session ON files (session_id)`,
  `CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, v INTEGER NOT NULL)`,
  `INSERT OR IGNORE INTO counters (k, v) VALUES ('used', 0)`,
  `CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS fails (ip TEXT PRIMARY KEY, n INTEGER NOT NULL, since INTEGER NOT NULL)`,
  // Danh sách file cho Phím tắt "PhotoTrip" trên iPhone tải về và lưu thẳng vào app Ảnh.
  `CREATE TABLE IF NOT EXISTS tickets (
     token_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL, fids TEXT NOT NULL,
     created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
];

let ready = null;
async function migrate(env) {
  await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s)));
  // Bảng sessions tạo từ bản cũ chưa có cột max_members.
  const cols = await env.DB.prepare(`PRAGMA table_info(sessions)`).all();
  if (!cols.results.some(c => c.name === 'max_members')) {
    await env.DB.prepare(`ALTER TABLE sessions ADD COLUMN max_members INTEGER NOT NULL DEFAULT 2`).run();
  }
}
function init(env) {
  ready ??= migrate(env).catch(e => { ready = null; throw e; });
  return ready;
}

/* ---------------- tiện ích ---------------- */

const enc = new TextEncoder();
const limitOf = env => Number(env.LIMIT_BYTES || 9.5e9);
const maxDays = env => Math.min(7, Number(env.MAX_DAYS || 7));

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}
const fail = (status, error, extra = {}) => json({ error, ...extra }, status);

function b64url(bytes) {
  let s = '';
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const randomId = (n = 16) => b64url(crypto.getRandomValues(new Uint8Array(n)));
async function sha(s) {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));
}
function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function cookieOf(req, name) {
  const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function setCookie(sid, token, req) {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `pt_${sid}=${encodeURIComponent(token)}; Path=/; Max-Age=${COOKIE_AGE}; HttpOnly; SameSite=Lax${secure}`;
}
async function body(req) {
  try { return await req.json(); } catch { return {}; }
}
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
const alive = s => !s.closed_at && s.expires_at > Date.now();
const key = (sid, fid, v) => `s/${sid}/${fid}/${v}`;

async function used(env) {
  const r = await env.DB.prepare(`SELECT v FROM counters WHERE k = 'used'`).first();
  return r ? r.v : 0;
}
async function usage(env) {
  const u = await used(env);
  const limit = limitOf(env);
  return { used: u, limit, free: Math.max(0, limit - u) };
}
async function bump(env, sid) {
  await env.DB.prepare(`UPDATE sessions SET version = version + 1 WHERE id = ?`).bind(sid).run();
}
/** Giữ chỗ dung lượng. Một câu UPDATE có điều kiện nên an toàn khi nhiều người tải lên cùng lúc. */
async function reserve(env, bytes) {
  const r = await env.DB.prepare(`UPDATE counters SET v = v + ?1 WHERE k = 'used' AND v + ?1 <= ?2`)
    .bind(bytes, limitOf(env)).run();
  return r.meta.changes === 1;
}
async function release(env, bytes) {
  if (bytes > 0) await env.DB.prepare(`UPDATE counters SET v = MAX(0, v - ?) WHERE k = 'used'`).bind(bytes).run();
}

/* ---------------- mã PIN của chủ trang ---------------- */

async function pinHash(env) {
  if (env.CREATE_PIN) return { hash: await sha('pin:' + env.CREATE_PIN), salt: '', fromEnv: true };
  const r = await env.DB.prepare(`SELECT v FROM settings WHERE k = 'pin'`).first();
  if (!r) return null;
  const [salt, hash] = r.v.split(':');
  return { hash, salt, fromEnv: false };
}
async function checkPin(env, req, pin) {
  const ip = req.headers.get('cf-connecting-ip') || 'local';
  const now = Date.now();
  const f = await env.DB.prepare(`SELECT n, since FROM fails WHERE ip = ?`).bind(ip).first();
  if (f && f.n >= 10 && now - f.since < 3600e3) return 'locked';
  const p = await pinHash(env);
  if (!p) return 'unset';
  const h = p.fromEnv ? await sha('pin:' + String(pin || '')) : await sha(p.salt + ':' + String(pin || ''));
  if (sameText(h, p.hash)) {
    if (f) await env.DB.prepare(`DELETE FROM fails WHERE ip = ?`).bind(ip).run();
    return 'ok';
  }
  if (!f || now - f.since >= 3600e3) {
    await env.DB.prepare(`INSERT OR REPLACE INTO fails (ip, n, since) VALUES (?, 1, ?)`).bind(ip, now).run();
  } else {
    await env.DB.prepare(`UPDATE fails SET n = n + 1 WHERE ip = ?`).bind(ip).run();
  }
  return 'wrong';
}
function pinError(r) {
  if (r === 'locked') return fail(429, 'Nhập sai mã PIN quá nhiều lần. Thử lại sau 1 giờ.');
  if (r === 'unset') return fail(409, 'Trang chưa có mã PIN.', { code: 'pin_unset' });
  return fail(403, 'Sai mã PIN.', { code: 'pin_wrong' });
}

/* ---------------- thành viên phiên ---------------- */

async function auth(env, req, sid) {
  const hdr = req.headers.get('authorization');
  const token = hdr?.startsWith('Bearer ') ? hdr.slice(7) : cookieOf(req, 'pt_' + sid);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT m.mid, m.role, m.label, s.id, s.name, s.created_at, s.expires_at, s.closed_at, s.version, s.max_members
       FROM members m JOIN sessions s ON s.id = m.session_id
      WHERE m.session_id = ? AND m.token_hash = ?`,
  ).bind(sid, await sha(token)).first();
  return row ? { ...row, token } : null;
}
function ended(s) {
  return fail(410, s.closed_at ? 'Phiên đã được đóng.' : 'Phiên đã hết hạn.', {
    code: 'ended', reason: s.closed_at ? 'closed' : 'expired',
  });
}

/* ---------------- xoá dữ liệu ---------------- */

/** Các bucket đang dùng: FILES (mới) và OLD_FILES (bucket cũ, chỉ đọc và xoá cho đến khi trống). */
const buckets = env => [env.FILES, env.OLD_FILES].filter(Boolean);

async function deletePrefix(env, prefix) {
  let count = 0;
  for (const b of buckets(env)) {
    let cursor;
    do {
      const list = await b.list({ prefix, cursor, limit: 1000 });
      const keys = list.objects.map(o => o.key);
      if (keys.length) await b.delete(keys);
      count += keys.length;
      cursor = list.truncated ? list.cursor : undefined;
    } while (cursor);
  }
  return count;
}
async function abortUpload(env, f) {
  if (!f.upload_id) return;
  for (const b of buckets(env)) {
    try { await b.resumeMultipartUpload(key(f.session_id, f.id, 'o'), f.upload_id).abort(); } catch {}
  }
}
async function getObject(env, k, opts) {
  for (const b of buckets(env)) {
    const obj = await b.get(k, opts);
    if (obj) return obj;
  }
  return null;
}
/** Xoá mọi file của phiên (R2 + D1) và trả lại dung lượng. */
async function purgeSession(env, sid) {
  const { results } = await env.DB.prepare(
    `SELECT id, session_id, upload_id, status, size + extra AS total FROM files WHERE session_id = ?`,
  ).bind(sid).all();
  for (const f of results) if (f.status === 'uploading') await abortUpload(env, f);
  await deletePrefix(env, `s/${sid}/`);
  const total = results.reduce((a, f) => a + f.total, 0);
  await env.DB.prepare(`DELETE FROM files WHERE session_id = ?`).bind(sid).run();
  await release(env, total);
}

async function cleanup(env) {
  const now = Date.now();
  // 1. Phiên hết hạn / đã đóng nhưng còn file.
  const { results: endedSessions } = await env.DB.prepare(
    `SELECT DISTINCT f.session_id AS id FROM files f JOIN sessions s ON s.id = f.session_id
      WHERE s.closed_at IS NOT NULL OR s.expires_at <= ? LIMIT 5`,
  ).bind(now).all();
  for (const s of endedSessions) {
    await purgeSession(env, s.id);
    await env.DB.prepare(`UPDATE sessions SET closed_at = COALESCE(closed_at, expires_at), version = version + 1 WHERE id = ?`)
      .bind(s.id).run();
  }
  // 2. Tải lên dở dang quá lâu.
  const { results: stale } = await env.DB.prepare(
    `SELECT id, session_id, upload_id, status, size + extra AS total FROM files
      WHERE status = 'uploading' AND created_at < ? LIMIT 10`,
  ).bind(now - STALE_UPLOAD_MS).all();
  for (const f of stale) {
    await abortUpload(env, f);
    await deletePrefix(env, `s/${f.session_id}/${f.id}/`);
    await env.DB.prepare(`DELETE FROM files WHERE id = ?`).bind(f.id).run();
    await release(env, f.total);
  }
  // 3. File mồ côi trong R2 (không thuộc phiên còn sống) — lưới an toàn cho giới hạn dung lượng.
  for (const b of buckets(env)) {
    const top = await b.list({ prefix: 's/', delimiter: '/', limit: 1000 });
    for (const p of (top.delimitedPrefixes || []).slice(0, 10)) {
      const sid = p.slice(2, -1);
      const s = await env.DB.prepare(`SELECT closed_at, expires_at FROM sessions WHERE id = ?`).bind(sid).first();
      if (!s || !alive(s)) await deletePrefix(env, p);
    }
  }
  // 4. Dọn bảng.
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM members WHERE session_id IN (SELECT id FROM sessions WHERE expires_at < ?)`).bind(now - KEEP_ROWS_MS),
    env.DB.prepare(`DELETE FROM sessions WHERE expires_at < ?`).bind(now - KEEP_ROWS_MS),
    env.DB.prepare(`DELETE FROM fails WHERE since < ?`).bind(now - 86400e3),
    env.DB.prepare(`DELETE FROM tickets WHERE expires_at < ?`).bind(now),
    // Tính lại dung lượng đã dùng từ bảng files để tự sửa sai lệch (nếu có).
    env.DB.prepare(`UPDATE counters SET v = (SELECT COALESCE(SUM(size + extra), 0) FROM files) WHERE k = 'used'`),
  ]);
}

/* ---------------- API ---------------- */

async function api(req, env, ctx, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;

  // GET /api/status
  if (parts[1] === 'status' && method === 'GET') {
    const p = await pinHash(env);
    return json({ ...(await usage(env)), pinSet: !!p, maxDays: maxDays(env) });
  }

  // POST /api/setup { pin } — đặt mã PIN lần đầu (khi chưa đặt CREATE_PIN trong Cloudflare)
  if (parts[1] === 'setup' && method === 'POST') {
    if (await pinHash(env)) return fail(409, 'Mã PIN đã được đặt.');
    const { pin } = await body(req);
    if (typeof pin !== 'string' || pin.length < 6) return fail(400, 'Mã PIN cần ít nhất 6 ký tự.');
    const salt = randomId(12);
    const r = await env.DB.prepare(`INSERT OR IGNORE INTO settings (k, v) VALUES ('pin', ?)`)
      .bind(salt + ':' + (await sha(salt + ':' + pin))).run();
    if (r.meta.changes !== 1) return fail(409, 'Mã PIN đã được đặt.');
    return json({ ok: true });
  }

  // POST /api/sessions { pin, name, label, days }
  if (parts[1] === 'sessions' && parts.length === 2 && method === 'POST') {
    const b = await body(req);
    const r = await checkPin(env, req, b.pin);
    if (r !== 'ok') return pinError(r);
    const days = Math.max(1, Math.min(maxDays(env), Math.round(Number(b.days) || 1)));
    const people = Math.max(2, Math.min(MAX_MEMBERS, Math.round(Number(b.members) || 2)));
    const now = Date.now();
    const sid = randomId(12);
    const joinKey = randomId(18);
    const token = randomId(24);
    const name = clean(b.name, 80) || 'Chia sẻ ảnh';
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO sessions (id, name, join_hash, created_at, expires_at, max_members) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(sid, name, await sha(joinKey), now, now + days * 86400e3, people),
      env.DB.prepare(`INSERT INTO members (session_id, token_hash, mid, role, label, joined_at) VALUES (?, ?, ?, 'owner', ?, ?)`)
        .bind(sid, await sha(token), randomId(6), clean(b.label, 40) || null, now),
    ]);
    ctx.waitUntil(cleanup(env).catch(() => {}));
    return json({ id: sid, token, joinKey, name, expiresAt: now + days * 86400e3, maxMembers: people }, 200, { 'set-cookie': setCookie(sid, token, req) });
  }

  // /api/admin/*  { pin }
  if (parts[1] === 'admin' && method === 'POST') {
    const b = await body(req);
    const r = await checkPin(env, req, b.pin);
    if (r !== 'ok') return pinError(r);
    if (parts[2] === 'sessions') {
      const { results } = await env.DB.prepare(
        `SELECT s.id, s.name, s.created_at, s.expires_at, s.closed_at,
                (SELECT COUNT(*) FROM files f WHERE f.session_id = s.id) AS files,
                (SELECT COALESCE(SUM(size + extra), 0) FROM files f WHERE f.session_id = s.id) AS bytes,
                (SELECT COUNT(*) FROM members m WHERE m.session_id = s.id) AS members
           FROM sessions s WHERE s.closed_at IS NULL AND s.expires_at > ? ORDER BY s.created_at DESC`,
      ).bind(Date.now()).all();
      return json({ sessions: results, usage: await usage(env) });
    }
    if (parts[2] === 'close' && b.id) {
      await purgeSession(env, b.id);
      await env.DB.prepare(`UPDATE sessions SET closed_at = ?, version = version + 1 WHERE id = ? AND closed_at IS NULL`)
        .bind(Date.now(), b.id).run();
      return json({ ok: true, usage: await usage(env) });
    }
    return fail(404, 'Không có.');
  }

  // GET /api/t/:token — danh sách link file (mỗi dòng một link) cho Phím tắt "PhotoTrip"
  // GET /api/t/:token/:fid — file gốc, tên và loại file đúng để app Ảnh nhận
  if (parts[1] === 't' && parts[2] && method === 'GET') return ticketRoute(env, url, parts);

  // /api/s/:sid/...
  if (parts[1] !== 's' || !parts[2]) return fail(404, 'Không có.');
  const sid = parts[2];
  const rest = parts.slice(3);

  // POST /api/s/:sid/join { key, label }
  if (rest[0] === 'join' && method === 'POST') {
    const b = await body(req);
    const s = await env.DB.prepare(`SELECT * FROM sessions WHERE id = ?`).bind(sid).first();
    if (!s || !sameText(await sha(String(b.key || '')), s.join_hash)) return fail(404, 'Link không đúng hoặc phiên không còn.');
    if (!alive(s)) return ended(s);
    const me = await auth(env, req, sid);
    if (me) return json({ token: me.token, role: me.role }, 200, { 'set-cookie': setCookie(sid, me.token, req) });
    const token = randomId(24);
    // Chỉ thêm khi phiên còn chỗ (một câu lệnh nên không vượt quá số người dù nhiều người vào cùng lúc).
    const r = await env.DB.prepare(
      `INSERT INTO members (session_id, token_hash, mid, role, label, joined_at)
       SELECT ?1, ?2, ?3, 'guest', ?4, ?5
        WHERE (SELECT COUNT(*) FROM members WHERE session_id = ?1)
            < (SELECT max_members FROM sessions WHERE id = ?1)`,
    ).bind(sid, await sha(token), randomId(6), clean(b.label, 40) || null, Date.now()).run();
    if (r.meta.changes !== 1) {
      return fail(409, `Phiên này đã đủ ${s.max_members || 2} người. Nhờ người tạo phiên cho một người rời phiên nếu bạn cần vào.`, { code: 'full' });
    }
    await bump(env, sid);
    return json({ token, role: 'guest' }, 200, { 'set-cookie': setCookie(sid, token, req) });
  }

  const me = await auth(env, req, sid);
  if (!me) return fail(401, 'Bạn chưa tham gia phiên này.', { code: 'not_member' });

  // GET /api/s/:sid?v=N — trạng thái phiên (chỉ trả danh sách file khi có thay đổi)
  if (rest.length === 0 && method === 'GET') {
    const headers = { 'set-cookie': setCookie(sid, me.token, req) };
    if (!alive(me)) return json({ ended: true, reason: me.closed_at ? 'closed' : 'expired', usage: await usage(env) }, 200, headers);
    if (Number(url.searchParams.get('v')) === me.version) {
      return json({ same: true, version: me.version, usage: await usage(env) }, 200, headers);
    }
    const [members, files] = await env.DB.batch([
      env.DB.prepare(`SELECT mid, role, label, joined_at FROM members WHERE session_id = ? ORDER BY joined_at`).bind(sid),
      env.DB.prepare(
        `SELECT id, owner, name, type, kind, size, taken_at, width, height, duration, has_thumb, has_preview, done_at
           FROM files WHERE session_id = ? AND status = 'done' ORDER BY COALESCE(taken_at, done_at), name`,
      ).bind(sid),
    ]);
    return json({
      version: me.version,
      session: { id: sid, name: me.name, createdAt: me.created_at, expiresAt: me.expires_at, maxMembers: me.max_members || 2 },
      me: { mid: me.mid, role: me.role },
      members: members.results,
      files: files.results,
      usage: await usage(env),
    }, 200, headers);
  }

  if (!alive(me)) return ended(me);

  // POST /api/s/:sid/close — người tạo đóng phiên sớm, xoá mọi file
  if (rest[0] === 'close' && method === 'POST') {
    if (me.role !== 'owner') return fail(403, 'Chỉ người tạo phiên mới đóng được.');
    await purgeSession(env, sid);
    await env.DB.prepare(`UPDATE sessions SET closed_at = ?, version = version + 1 WHERE id = ?`).bind(Date.now(), sid).run();
    return json({ ok: true, usage: await usage(env) });
  }

  // POST /api/s/:sid/ticket { fids } — tạo link cho Phím tắt iPhone lưu các file này vào app Ảnh
  if (rest[0] === 'ticket' && method === 'POST') {
    const b = await body(req);
    const want = new Set((Array.isArray(b.fids) ? b.fids : []).slice(0, 3000).map(String));
    const { results } = await env.DB.prepare(
      `SELECT id, name, kind FROM files WHERE session_id = ? AND status = 'done' ORDER BY COALESCE(taken_at, done_at), name`,
    ).bind(sid).all();
    const ok = [], skipped = [];
    for (const f of results) {
      if (!want.has(f.id)) continue;
      const g = photosGroup(f);
      if (g < 0) skipped.push(f.name); else ok.push({ g, id: f.id });
    }
    // Ảnh trước, rồi video, RAW sau cùng: nếu máy không nhận một file RAW thì ảnh và video đã lưu xong.
    ok.sort((a, c) => a.g - c.g);
    if (!ok.length) return fail(400, 'Không có file nào lưu được vào app Ảnh.', { skipped });
    const token = randomId(24);
    const now = Date.now();
    await env.DB.prepare(`INSERT INTO tickets (token_hash, session_id, fids, created_at, expires_at) VALUES (?, ?, ?, ?, ?)`)
      .bind(await sha(token), sid, JSON.stringify(ok.map(x => x.id)), now, now + TICKET_MS).run();
    return json({ url: `${url.origin}/api/t/${token}`, count: ok.length, fids: ok.map(x => x.id), skipped });
  }

  // DELETE /api/s/:sid/members/:mid — người tạo cho một người rời phiên, hoặc tự rời phiên (mid = 'me')
  if (rest[0] === 'members' && rest[1] && method === 'DELETE') {
    const target = rest[1] === 'me' ? me.mid : rest[1];
    if (target === me.mid && me.role === 'owner') return fail(400, 'Người tạo phiên không rời được, hãy đóng phiên.');
    if (target !== me.mid && me.role !== 'owner') return fail(403, 'Chỉ người tạo phiên mới làm được.');
    const r = await env.DB.prepare(`DELETE FROM members WHERE session_id = ? AND mid = ? AND role = 'guest'`).bind(sid, target).run();
    if (!r.meta.changes) return fail(404, 'Không tìm thấy người này trong phiên.');
    await bump(env, sid);
    return json({ ok: true });
  }

  // POST /api/s/:sid/files — giữ chỗ cho một file sắp tải lên
  if (rest[0] === 'files' && rest.length === 1 && method === 'POST') {
    const b = await body(req);
    const size = Math.floor(Number(b.size));
    const extra = Math.max(0, Math.floor(Number(b.extra) || 0));
    const name = clean(b.name, 200);
    if (!name || !(size > 0)) return fail(400, 'Thiếu tên hoặc dung lượng file.');
    if (extra > MAX_EXTRA) return fail(400, 'Ảnh xem trước quá lớn.');
    const total = size + extra;
    if (!(await reserve(env, total))) {
      return fail(507, 'Hết chỗ trống chung. Hãy tải ảnh về rồi xoá bớt, hoặc đóng phiên cũ.', { code: 'quota', usage: await usage(env) });
    }
    const fid = randomId(12);
    try {
      let uploadId = null;
      if (size > SINGLE_MAX) {
        const mpu = await env.FILES.createMultipartUpload(key(sid, fid, 'o'), {
          httpMetadata: { contentType: clean(b.type, 100) || 'application/octet-stream' },
        });
        uploadId = mpu.uploadId;
      }
      const num = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : null);
      await env.DB.prepare(
        `INSERT INTO files (id, session_id, owner, name, type, kind, size, extra, taken_at, width, height, duration, status, upload_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?)`,
      ).bind(fid, sid, me.mid, name, clean(b.type, 100) || null, clean(b.kind, 10) || null, size, extra,
        num(b.takenAt), num(b.width), num(b.height), num(b.duration), uploadId, Date.now()).run();
      return json({ fid, multipart: !!uploadId, partSize: PART_SIZE, usage: await usage(env) });
    } catch (e) {
      await release(env, total);
      throw e;
    }
  }

  // /api/s/:sid/f/:fid/...
  if (rest[0] === 'f' && rest[1]) {
    const fid = rest[1];
    const f = await env.DB.prepare(`SELECT * FROM files WHERE id = ? AND session_id = ?`).bind(fid, sid).first();
    if (!f) return fail(404, 'Không tìm thấy file.');
    const action = rest[2];

    // GET .../t | p | o — ảnh thu nhỏ, xem trước, file gốc
    if (method === 'GET' && ['t', 'p', 'o'].includes(action)) {
      if (f.status !== 'done') return fail(404, 'File chưa tải lên xong.');
      return serve(env, req, url, f, action);
    }

    const mine = f.owner === me.mid;

    if (method === 'DELETE' && !action) {
      if (!mine && me.role !== 'owner') return fail(403, 'Bạn chỉ xoá được file của mình.');
      if (f.status === 'uploading') await abortUpload(env, f);
      await deletePrefix(env, `s/${sid}/${fid}/`);
      const r = await env.DB.prepare(`DELETE FROM files WHERE id = ?`).bind(fid).run();
      if (r.meta.changes) await release(env, f.size + f.extra);
      await bump(env, sid);
      return json({ ok: true, usage: await usage(env) });
    }

    if (!mine) return fail(403, 'Không phải file của bạn.');
    if (f.status !== 'uploading') return fail(409, 'File đã tải lên xong.');
    const len = Number(req.headers.get('content-length') || -1);

    // PUT .../t và .../p — ảnh thu nhỏ / xem trước (JPEG do trình duyệt tạo)
    if (method === 'PUT' && (action === 't' || action === 'p')) {
      if (!(len > 0) || len > f.extra) return fail(400, 'Ảnh xem trước sai dung lượng đã báo.');
      await env.FILES.put(key(sid, fid, action), req.body, { httpMetadata: { contentType: 'image/jpeg' } });
      await env.DB.prepare(`UPDATE files SET ${action === 't' ? 'has_thumb' : 'has_preview'} = 1 WHERE id = ?`).bind(fid).run();
      return json({ ok: true });
    }

    // PUT .../o — file nhỏ: tải lên một lần
    if (method === 'PUT' && action === 'o') {
      if (f.upload_id) return fail(400, 'File lớn phải tải theo từng phần.');
      if (len !== f.size) return fail(400, 'Dung lượng không khớp.');
      const obj = await env.FILES.put(key(sid, fid, 'o'), req.body, {
        httpMetadata: { contentType: f.type || 'application/octet-stream' },
      });
      if (!obj || obj.size !== f.size) {
        await env.FILES.delete(key(sid, fid, 'o'));
        return fail(400, 'File tải lên bị thiếu dữ liệu, hãy thử lại.');
      }
      await env.DB.prepare(`UPDATE files SET status = 'done', done_at = ? WHERE id = ?`).bind(Date.now(), fid).run();
      await bump(env, sid);
      return json({ ok: true });
    }

    // PUT .../part/:n — một phần của file lớn
    if (method === 'PUT' && action === 'part') {
      const n = Number(rest[3]);
      const count = Math.ceil(f.size / PART_SIZE);
      if (!f.upload_id || !(n >= 1 && n <= count)) return fail(400, 'Số phần không hợp lệ.');
      const expect = n < count ? PART_SIZE : f.size - PART_SIZE * (count - 1);
      if (len !== expect) return fail(400, 'Dung lượng phần không khớp.');
      const mpu = env.FILES.resumeMultipartUpload(key(sid, fid, 'o'), f.upload_id);
      const part = await mpu.uploadPart(n, req.body);
      return json({ partNumber: part.partNumber, etag: part.etag });
    }

    // POST .../complete { parts: [{partNumber, etag}] }
    if (method === 'POST' && action === 'complete') {
      if (!f.upload_id) return fail(400, 'Không phải file nhiều phần.');
      const b = await body(req);
      const list = (Array.isArray(b.parts) ? b.parts : [])
        .map(p => ({ partNumber: Number(p.partNumber), etag: String(p.etag) }))
        .sort((a, c) => a.partNumber - c.partNumber);
      const mpu = env.FILES.resumeMultipartUpload(key(sid, fid, 'o'), f.upload_id);
      let obj;
      try {
        obj = await mpu.complete(list);
      } catch (e) {
        return fail(400, 'Chưa ghép được file, hãy thử lại: ' + (e.message || e));
      }
      if (obj.size !== f.size) {
        await env.FILES.delete(key(sid, fid, 'o'));
        await env.DB.prepare(`DELETE FROM files WHERE id = ?`).bind(fid).run();
        await release(env, f.size + f.extra);
        return fail(400, 'File ghép xong bị sai dung lượng, hãy tải lại.');
      }
      await env.DB.prepare(`UPDATE files SET status = 'done', done_at = ?, upload_id = NULL WHERE id = ?`).bind(Date.now(), fid).run();
      await bump(env, sid);
      return json({ ok: true });
    }
  }

  return fail(404, 'Không có.');
}

/* ---------------- Phím tắt iPhone: lưu thẳng vào app Ảnh ---------------- */

const extOf = name => (String(name).match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
const PHOTO_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'heic', 'heif', 'hif', 'tif', 'tiff']);
const RAW_EXT = new Set(['raf', 'dng', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'rw2', 'orf', 'pef', 'srw', 'x3f', '3fr', 'iiq', 'rwl', 'erf', 'mef', 'mos', 'kdc', 'dcr']);
const VIDEO_OK = new Set(['mov', 'mp4', 'm4v', '3gp']); // app Ảnh không nhận .MTS, .WEBM, .MKV…
const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  heic: 'image/heic', heif: 'image/heif', hif: 'image/heif', tif: 'image/tiff', tiff: 'image/tiff',
  raf: 'image/x-fuji-raf', dng: 'image/x-adobe-dng', cr2: 'image/x-canon-cr2', cr3: 'image/x-canon-cr3',
  nef: 'image/x-nikon-nef', arw: 'image/x-sony-arw', rw2: 'image/x-panasonic-rw2', orf: 'image/x-olympus-orf',
  pef: 'image/x-pentax-pef', mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v', '3gp': 'video/3gpp',
};

/** 0 = ảnh, 1 = video, 2 = RAW, -1 = app Ảnh không nhận. */
function photosGroup(f) {
  const e = extOf(f.name);
  if (f.kind === 'raw') return 2;
  if (f.kind === 'jpeg' || f.kind === 'heif') return 0;
  if (f.kind === 'video') return VIDEO_OK.has(e) ? 1 : -1;
  if (PHOTO_EXT.has(e)) return 0;
  if (RAW_EXT.has(e)) return 2;
  if (VIDEO_OK.has(e)) return 1;
  return -1;
}

/**
 * Tên file khi lưu. iPhone đôi khi gửi file RAW / HEIC với đuôi .jpeg; khi đó đọc vài byte đầu
 * để đặt lại đuôi đúng, nếu không app Ảnh sẽ không nhận.
 */
async function saveName(env, f) {
  const e = extOf(f.name);
  const wrong = (f.kind === 'raw' && !RAW_EXT.has(e))
    || (f.kind === 'heif' && !['heic', 'heif', 'hif'].includes(e))
    || (f.kind === 'jpeg' && !PHOTO_EXT.has(e))
    || (f.kind === 'video' && !VIDEO_OK.has(e) && !['mts', 'm2ts', 'webm', 'mkv', 'avi'].includes(e));
  if (!wrong) return f.name;
  const o = await getObject(env, key(f.session_id, f.id, 'o'), { range: { offset: 0, length: 16 } });
  if (!o) return f.name;
  const b = new Uint8Array(await o.arrayBuffer());
  const str = (a, n) => String.fromCharCode(...b.subarray(a, a + n));
  let ext = null;
  if (b[0] === 0xFF && b[1] === 0xD8) ext = 'JPG';
  else if (str(0, 15) === 'FUJIFILMCCD-RAW') ext = 'RAF';
  else if (str(0, 2) === 'II' || str(0, 2) === 'MM') ext = 'DNG';
  else if (str(4, 4) === 'ftyp') {
    const brand = str(8, 4);
    ext = brand === 'crx ' ? 'CR3' : /^(heic|heix|hevc|mif1|msf1)$/.test(brand) ? 'HEIC' : brand === 'qt  ' ? 'MOV' : 'MP4';
  }
  if (!ext) return f.name;
  return (f.name.replace(/\.[^.]*$/, '') || 'file') + '.' + ext;
}

async function ticketRoute(env, url, parts) {
  const text = (t, status = 200) => new Response(t, {
    status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
  const token = parts[2];
  const t = await env.DB.prepare(
    `SELECT t.session_id, t.fids, t.expires_at, s.closed_at, s.expires_at AS session_expires
       FROM tickets t JOIN sessions s ON s.id = t.session_id WHERE t.token_hash = ?`,
  ).bind(await sha(token)).first();
  const now = Date.now();
  if (!t || t.expires_at < now) return text('Link lưu ảnh đã hết hạn. Hãy bấm Lưu vào máy lại trên trang PhotoTrip Share.', 410);
  if (t.closed_at || t.session_expires <= now) return text('Phiên chia sẻ đã kết thúc.', 410);
  const fids = JSON.parse(t.fids);
  // Không có dòng trống ở cuối, để Phím tắt không gặp một link rỗng.
  if (parts.length === 3) return text(fids.map(id => `${url.origin}/api/t/${token}/${id}`).join('\n'));
  const fid = parts[3];
  if (parts.length !== 4 || !fids.includes(fid)) return text('Không có file này.', 404);
  const f = await env.DB.prepare(`SELECT * FROM files WHERE id = ? AND session_id = ? AND status = 'done'`)
    .bind(fid, t.session_id).first();
  if (!f) return text('File không còn.', 404);
  const [obj, name] = await Promise.all([getObject(env, key(f.session_id, f.id, 'o')), saveName(env, f)]);
  if (!obj) return text('File không còn.', 404);
  const safe = name.replace(/["\\\r\n]/g, '_');
  const h = new Headers({
    'content-type': MIME[extOf(name)] || f.type || 'application/octet-stream',
    'content-length': String(obj.size),
    'content-disposition': `attachment; filename="${safe.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(safe)}`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  return new Response(obj.body, { headers: h });
}

/** Gửi file từ R2 (hỗ trợ tải từng đoạn để xem video). */
async function serve(env, req, url, f, v) {
  if (v === 't' && !f.has_thumb) return embeddedThumb(env, f);
  if (v === 'p' && !f.has_preview) return fail(404, 'Không có ảnh xem trước.');
  const k = key(f.session_id, f.id, v);
  const range = v === 'o' ? parseRange(req.headers.get('range'), f.size) : null;
  if (range === false) {
    return new Response('Range Not Satisfiable', { status: 416, headers: { 'content-range': `bytes */${f.size}` } });
  }
  const obj = await getObject(env, k, range ? { range: { offset: range.start, length: range.end - range.start + 1 } } : undefined);
  if (!obj) return fail(404, 'File không còn.');
  const h = new Headers();
  h.set('content-type', v === 'o' ? (f.type || 'application/octet-stream') : 'image/jpeg');
  h.set('cache-control', 'private, max-age=86400, immutable');
  h.set('accept-ranges', 'bytes');
  h.set('x-content-type-options', 'nosniff');
  if (v === 'o') {
    const name = f.name.replace(/["\\\r\n]/g, '_');
    const ascii = name.replace(/[^\x20-\x7e]/g, '_');
    const how = url.searchParams.get('dl') ? 'attachment' : 'inline';
    h.set('content-disposition', `${how}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  }
  if (range) {
    h.set('content-range', `bytes ${range.start}-${range.end}/${f.size}`);
    h.set('content-length', String(range.end - range.start + 1));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set('content-length', String(obj.size));
  return new Response(obj.body, { headers: h });
}
/**
 * Ảnh thu nhỏ dự phòng khi người gửi không tạo được: lấy ảnh thu nhỏ có sẵn trong EXIF của JPEG
 * (hoặc trong ảnh JPEG nhúng của file RAF). Chỉ đọc vài chục KB đầu file.
 */
async function embeddedThumb(env, f) {
  const k = key(f.session_id, f.id, 'o');
  const head = async (offset, length) => {
    const o = await getObject(env, k, { range: { offset, length } });
    return o ? new Uint8Array(await o.arrayBuffer()) : null;
  };
  const none = () => fail(404, 'Không có ảnh xem trước.');
  const send = bytes => new Response(bytes, {
    headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' },
  });
  let b = await head(0, 131072);
  if (!b || b.length < 16) return none();
  // RAF: ảnh JPEG nhúng nằm ở vị trí ghi trong header.
  if (String.fromCharCode(...b.subarray(0, 15)) === 'FUJIFILMCCD-RAW' && b.length >= 92) {
    b = await head(new DataView(b.buffer, b.byteOffset).getUint32(84), 131072);
    if (!b) return none();
  }
  if (b[0] === 0xFF && b[1] === 0xD8) {
    const t = exifThumbRange(b);
    return t ? send(b.slice(t[0], t[0] + t[1])) : none();
  }
  // RAW dạng TIFF (DNG, NEF, CR2, ARW, RW2…): chọn ảnh JPEG nhúng nhỏ nhất (nhưng đủ lớn để xem).
  const cands = tiffJpegs(b).filter(c => c[1] >= 2048 && c[1] <= 1_500_000 && c[0] + c[1] <= f.size).sort((x, y) => x[1] - y[1]);
  for (const [off, len] of cands.slice(0, 3)) {
    const j = await head(off, len);
    if (j && j.length === len && j[0] === 0xFF && j[1] === 0xD8) return send(j);
  }
  return none();
}
/** Vị trí các ảnh JPEG nhúng trong cấu trúc TIFF (chỉ đọc phần đầu file). */
function tiffJpegs(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const bo = dv.getUint16(0);
  if (bo !== 0x4949 && bo !== 0x4D4D) return [];
  const le = bo === 0x4949, out = [], seen = new Set();
  const ifd = (off, depth) => {
    if (!off || off + 2 > b.length || seen.has(off) || depth > 4) return;
    seen.add(off);
    const n = dv.getUint16(off, le);
    let jo = 0, jl = 0, so = 0, sl = 0, comp = 0;
    for (let i = 0; i < n; i++) {
      const e = off + 2 + i * 12;
      if (e + 12 > b.length) break;
      const tag = dv.getUint16(e, le), type = dv.getUint16(e + 2, le), cnt = dv.getUint32(e + 4, le);
      const val = type === 3 && cnt === 1 ? dv.getUint16(e + 8, le) : dv.getUint32(e + 8, le);
      if (tag === 0x0201) jo = val; else if (tag === 0x0202) jl = val;
      else if (tag === 0x0103) comp = val;
      else if (tag === 0x0111 && cnt === 1) so = val; else if (tag === 0x0117 && cnt === 1) sl = val;
      else if (tag === 0x002E && cnt > 1024) out.push([val, cnt]);
      else if (tag === 0x014A) {
        if (cnt === 1) ifd(val, depth + 1);
        else for (let k = 0; k < cnt && val + k * 4 + 4 <= b.length; k++) ifd(dv.getUint32(val + k * 4, le), depth + 1);
      }
    }
    if (jo && jl) out.push([jo, jl]);
    if ((comp === 6 || comp === 7) && so && sl) out.push([so, sl]);
    const next = off + 2 + n * 12;
    if (next + 4 <= b.length) ifd(dv.getUint32(next, le), depth);
  };
  ifd(dv.getUint32(4, le), 0);
  return out;
}
function exifThumbRange(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 4 || dv.getUint16(0) !== 0xFFD8) return null;
  for (let p = 2; p + 10 < b.length;) {
    const m = dv.getUint16(p), len = dv.getUint16(p + 2);
    if (m === 0xFFE1 && dv.getUint32(p + 4) === 0x45786966) {
      const t = p + 10, le = dv.getUint16(t) === 0x4949;
      const u16 = o => dv.getUint16(t + o, le), u32 = o => dv.getUint32(t + o, le);
      try {
        const ifd0 = u32(4), ifd1 = u32(ifd0 + 2 + u16(ifd0) * 12);
        if (!ifd1) return null;
        let off = 0, size = 0;
        for (let i = 0, n = u16(ifd1); i < n; i++) {
          const e = ifd1 + 2 + i * 12, tag = u16(e);
          if (tag === 0x0201) off = u32(e + 8);
          if (tag === 0x0202) size = u32(e + 8);
        }
        return off && size && t + off + size <= b.length ? [t + off, size] : null;
      } catch { return null; }
    }
    if ((m & 0xFF00) !== 0xFF00) return null;
    p += 2 + len;
  }
  return null;
}

function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  let start;
  let end;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (!(n > 0)) return false;
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return false;
  return { start, end };
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      await init(env);
      return await api(req, env, ctx, url);
    } catch (e) {
      return fail(500, 'Lỗi máy chủ: ' + (e && e.message ? e.message : String(e)));
    }
  },
  async scheduled(event, env, ctx) {
    await init(env);
    ctx.waitUntil(cleanup(env));
  },
};
