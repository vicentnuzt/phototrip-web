/* PhotoTrip Share — giao diện. */
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_MOBILE = IS_IOS || /Android|Mobi/i.test(navigator.userAgent);
const app = $('#app');

/* ---------------- định dạng ---------------- */
function fmtBytes(b) {
  if (b >= 1e9) return (b / 1e9).toFixed(b >= 1e10 ? 0 : 1).replace('.', ',') + ' GB';
  if (b >= 1e6) return Math.round(b / 1e6) + ' MB';
  if (b <= 0) return '0 MB';
  return Math.max(1, Math.round(b / 1e3)) + ' KB';
}
const p2 = n => String(n).padStart(2, '0');
function fmtTime(ms) { const d = new Date(ms); return `${p2(d.getHours())}:${p2(d.getMinutes())}, ${p2(d.getDate())}/${p2(d.getMonth() + 1)}`; }
function fmtDay(ms) { const d = new Date(ms); return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`; }
function fmtLeft(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d) return `${d} ngày ${h} giờ`;
  if (h) return `${h} giờ ${mm} phút`;
  return `${mm} phút`;
}
function fmtDur(ms) { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${p2(s % 60)}`; }
const extLabel = name => (String(name).split('.').pop() || '').toUpperCase().slice(0, 5);

/* ---------------- lưu trên thiết bị ---------------- */
const store = {
  get pin() { return localStorage.getItem('pts:pin') || ''; },
  set pin(v) { v ? localStorage.setItem('pts:pin', v) : localStorage.removeItem('pts:pin'); },
  sessions() { try { return JSON.parse(localStorage.getItem('pts:sessions') || '[]'); } catch { return []; } },
  save(list) { localStorage.setItem('pts:sessions', JSON.stringify(list)); },
  get(id) { return this.sessions().find(s => s.id === id); },
  put(s) { const l = this.sessions().filter(x => x.id !== s.id); l.unshift(s); this.save(l); },
  patch(id, p) { const l = this.sessions(); const s = l.find(x => x.id === id); if (s) { Object.assign(s, p); this.save(l); } },
  remove(id) { this.save(this.sessions().filter(s => s.id !== id)); localStorage.removeItem('pts:dl:' + id); },
  downloaded(id) { try { return new Set(JSON.parse(localStorage.getItem('pts:dl:' + id) || '[]')); } catch { return new Set(); } },
  markDownloaded(id, fid) { const s = this.downloaded(id); s.add(fid); localStorage.setItem('pts:dl:' + id, JSON.stringify([...s])); },
};

/* ---------------- gọi API ---------------- */
async function api(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (token) headers.authorization = 'Bearer ' + token;
  if (body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(body); }
  const r = await fetch('/api' + path, { method, headers, body });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(data.error || 'Lỗi ' + r.status);
    Object.assign(e, { status: r.status, code: data.code, data });
    throw e;
  }
  return data;
}

function toast(msg, ms = 3500) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, ms);
}

function renderUsage(u) {
  if (!u) return;
  const pct = Math.min(100, (u.used / u.limit) * 100);
  $('#usage').innerHTML = `<span>Trạm chung: <b>${fmtBytes(u.used)}</b> / ${fmtBytes(u.limit)}</span>
    <span class="bar"><i style="width:${pct.toFixed(1)}%" class="${pct > 90 ? 'hot' : ''}"></i></span>`;
}

const NOTICE = `<div class="notice">
  <b>Đây chỉ là trạm trung chuyển, không phải nơi lưu trữ.</b>
  Ảnh gốc của bạn vẫn nằm trên điện thoại, máy ảnh hay máy tính của bạn. Trang này chỉ giúp chuyển ảnh giữa các thiết bị
  trong một nhóm nhỏ (tối đa 4 người) cho nhanh và không giảm chất lượng. Mỗi phiên tự xoá toàn bộ ảnh sau tối đa 7 ngày, hoặc ngay khi người tạo đóng phiên.
</div>`;

/* ================= Trang chủ ================= */
async function homePage() {
  document.title = 'PhotoTrip Share';
  app.innerHTML = `
    <section class="hero">
      <h1>Chuyển ảnh gốc giữa các thiết bị</h1>
      <p>Không nén, không giảm chất lượng: JPEG, HEIC, RAW, video đều giữ nguyên file gốc.
         Tạo một phiên cho 2–4 người, gửi link cho mọi người, rồi cùng gửi ảnh và tải ảnh của nhau về.</p>
    </section>
    ${NOTICE}
    <ol class="steps"><li><b>Tạo phiên</b> (tối đa 7 ngày)</li><li><b>Gửi link hoặc mã QR</b> cho mọi người (tối đa 4 người)</li><li><b>Cùng gửi và tải về</b> ảnh gốc, rồi đóng phiên</li></ol>
    <section class="card" id="create"><p class="muted">Đang tải…</p></section>
    <section class="card" id="mine"></section>
    <section class="card"><details id="admin"><summary>Quản lý mọi phiên đang mở (cần mã PIN)</summary><div class="admin-body"></div></details></section>
    <p class="foot muted">Tổng dung lượng của mọi phiên được giới hạn để luôn nằm trong mức miễn phí của Cloudflare.
      Khi trạm đầy, hãy đóng các phiên đã chuyển xong.</p>`;
  renderMine();
  $('#admin').addEventListener('toggle', e => { if (e.target.open) renderAdmin(); });
  let st;
  try { st = await api('/status'); } catch (e) { $('#create').innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  renderUsage(st);
  if (!st.pinSet) return renderSetup();
  renderCreate(st);
}

function renderSetup() {
  $('#create').innerHTML = `
    <h2>Đặt mã PIN cho trang</h2>
    <p class="muted">Chỉ làm một lần. Mã PIN dùng để tạo phiên mới, để người lạ không dùng hết dung lượng của bạn.
      Người được mời không cần mã PIN.</p>
    <form class="form" id="setupForm">
      <label>Mã PIN mới (ít nhất 6 ký tự)<input name="pin" type="password" minlength="6" required autocomplete="new-password"></label>
      <label>Nhập lại<input name="pin2" type="password" minlength="6" required autocomplete="new-password"></label>
      <button class="btn primary">Lưu mã PIN</button>
    </form>`;
  $('#setupForm').onsubmit = async e => {
    e.preventDefault();
    const f = e.target;
    if (f.pin.value !== f.pin2.value) return toast('Hai lần nhập không giống nhau.');
    try { await api('/setup', { method: 'POST', body: { pin: f.pin.value } }); store.pin = f.pin.value; toast('Đã lưu mã PIN.'); homePage(); }
    catch (err) { toast(err.message); }
  };
}

function renderCreate(st) {
  const days = [1, 3, 7].filter(d => d <= st.maxDays);
  $('#create').innerHTML = `
    <h2>Tạo phiên mới</h2>
    <form class="form" id="createForm">
      <label>Tên phiên<input name="name" maxlength="80" placeholder="Ví dụ: Ảnh Đà Lạt" required></label>
      <label>Tên của bạn (để mọi người biết)<input name="label" maxlength="40" placeholder="Không bắt buộc"></label>
      <fieldset class="chips"><legend>Số người trong phiên (kể cả bạn)</legend>
        ${[2, 3, 4].map(n => `<label><input type="radio" name="members" value="${n}" ${n === 2 ? 'checked' : ''}><span>${n} người</span></label>`).join('')}
      </fieldset>
      <fieldset class="chips"><legend>Phiên tự xoá sau</legend>
        ${days.map(d => `<label><input type="radio" name="days" value="${d}" ${d === Math.min(3, st.maxDays) ? 'checked' : ''}><span>${d} ngày</span></label>`).join('')}
      </fieldset>
      <label class="${store.pin ? 'hidden' : ''}" id="pinRow">Mã PIN<input name="pin" type="password" autocomplete="current-password" value="${esc(store.pin)}"></label>
      ${store.pin ? '<button type="button" class="link" id="forgetPin">Nhập mã PIN khác</button>' : ''}
      <button class="btn primary">Tạo phiên</button>
      <p class="muted small">Còn trống ${fmtBytes(st.free)} chung cho mọi phiên.</p>
    </form>`;
  $('#forgetPin')?.addEventListener('click', () => { store.pin = ''; $('#pinRow').classList.remove('hidden'); $('#pinRow input').value = ''; $('#forgetPin').remove(); });
  $('#createForm').onsubmit = async e => {
    e.preventDefault();
    const f = e.target, btn = f.querySelector('button.primary');
    btn.disabled = true;
    try {
      const r = await api('/sessions', { method: 'POST', body: { name: f.name.value, label: f.label.value, days: Number(f.days.value), members: Number(f.members.value), pin: f.pin.value } });
      store.pin = f.pin.value;
      store.put({ id: r.id, token: r.token, role: 'owner', name: r.name, expiresAt: r.expiresAt, joinKey: r.joinKey });
      go('/s/' + r.id);
    } catch (err) {
      if (err.code === 'pin_wrong') { store.pin = ''; $('#pinRow').classList.remove('hidden'); }
      toast(err.message);
    } finally { btn.disabled = false; }
  };
}

function renderMine() {
  const list = store.sessions();
  const box = $('#mine');
  if (!list.length) { box.innerHTML = '<h2>Phiên trên thiết bị này</h2><p class="muted">Chưa có phiên nào.</p>'; return; }
  const now = Date.now();
  box.innerHTML = `<h2>Phiên trên thiết bị này</h2><ul class="list">${list.map(s => {
    const over = s.expiresAt && s.expiresAt <= now || s.ended;
    return `<li><a href="/s/${esc(s.id)}" data-go>${esc(s.name || 'Phiên chia sẻ')}</a>
      <span class="muted small">${s.role === 'owner' ? 'Bạn tạo' : 'Được mời'} · ${over ? 'đã kết thúc' : 'còn ' + fmtLeft(s.expiresAt - now)}</span>
      ${over ? `<button class="link" data-forget="${esc(s.id)}">Xoá khỏi danh sách</button>` : ''}</li>`;
  }).join('')}</ul>`;
  box.onclick = e => {
    const id = e.target.dataset.forget;
    if (id) { store.remove(id); renderMine(); }
  };
}

async function renderAdmin() {
  const box = $('#admin .admin-body');
  if (!store.pin) {
    box.innerHTML = `<form class="form inline" id="adminPin"><input name="pin" type="password" placeholder="Mã PIN"><button class="btn">Xem</button></form>`;
    $('#adminPin').onsubmit = e => { e.preventDefault(); store.pin = e.target.pin.value; renderAdmin(); };
    return;
  }
  box.innerHTML = '<p class="muted">Đang tải…</p>';
  try {
    const r = await api('/admin/sessions', { method: 'POST', body: { pin: store.pin } });
    renderUsage(r.usage);
    const now = Date.now();
    box.innerHTML = r.sessions.length ? `<ul class="list">${r.sessions.map(s => `<li>
        <b>${esc(s.name)}</b> <span class="muted small">${s.files} file · ${fmtBytes(s.bytes)} · ${s.members} người · còn ${fmtLeft(s.expires_at - now)}</span>
        <button class="btn danger small" data-close="${esc(s.id)}">Đóng và xoá</button></li>`).join('')}</ul>`
      : '<p class="muted">Không có phiên nào đang mở.</p>';
    box.onclick = async e => {
      const id = e.target.dataset.close;
      if (!id || !confirm('Đóng phiên này và xoá mọi file của nó trên trạm?')) return;
      const r2 = await api('/admin/close', { method: 'POST', body: { pin: store.pin, id } });
      renderUsage(r2.usage); toast('Đã đóng phiên.'); renderAdmin();
    };
  } catch (err) {
    if (err.code === 'pin_wrong') store.pin = '';
    box.innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
}

/* ================= Trang phiên ================= */
const S = { sid: null, token: null, state: null, version: 0, tab: 'in', from: null, selected: new Set(), timer: null, busy: false };

async function sessionPage(sid) {
  Object.assign(S, { sid, state: null, version: 0, tab: 'in', from: null, selected: new Set() });
  const key = new URLSearchParams(location.hash.slice(1)).get('k');
  const saved = store.get(sid);
  if (!saved && key) return joinPage(sid, key);
  if (!saved) {
    app.innerHTML = `<section class="card center"><h2>Bạn chưa vào phiên này</h2>
      <p>Hãy mở đúng link (hoặc quét mã QR) mà người tạo phiên gửi cho bạn.</p><a class="btn" href="/" data-go>Về trang chủ</a></section>`;
    return;
  }
  if (key && saved.role === 'owner') history.replaceState(null, '', '/s/' + sid);
  S.token = saved.token;
  app.innerHTML = '<p class="muted center">Đang mở phiên…</p>';
  await poll(true);
}

function joinPage(sid, key) {
  document.title = 'Được mời chia sẻ ảnh · PhotoTrip Share';
  app.innerHTML = `
    <section class="card center">
      <h1>Bạn được mời vào một phiên chia sẻ ảnh</h1>
      <p>Mọi người trong phiên (tối đa 4 người) cùng gửi ảnh gốc cho nhau. Không cần cài app hay đăng nhập.</p>
    </section>
    ${NOTICE}
    <section class="card">
      <form class="form" id="joinForm">
        <label>Tên của bạn (để mọi người biết)<input name="label" maxlength="40" placeholder="Nên điền, ví dụ: Lan"></label>
        <button class="btn primary">Vào phiên</button>
      </form>
    </section>`;
  $('#joinForm').onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try {
      const r = await api(`/s/${sid}/join`, { method: 'POST', body: { key, label: e.target.label.value } });
      store.put({ id: sid, token: r.token, role: r.role, name: '', expiresAt: 0 });
      history.replaceState(null, '', '/s/' + sid);
      sessionPage(sid);
    } catch (err) {
      btn.disabled = false;
      toast(err.message, 6000);
      if (err.code === 'ended' || err.status === 404) app.innerHTML = `<section class="card center"><h2>${esc(err.message)}</h2><a class="btn" href="/" data-go>Về trang chủ</a></section>`;
    }
  };
}

async function poll(first = false) {
  clearTimeout(S.timer);
  const sid = S.sid;
  if (!sid || location.pathname !== '/s/' + sid) return;
  try {
    const r = await api(`/s/${sid}?v=${first ? 0 : S.version}`, { token: S.token });
    if (sid !== S.sid) return;
    renderUsage(r.usage);
    if (r.ended) return endedPage(r.reason);
    if (!r.same) {
      S.version = r.version;
      S.state = r;
      store.patch(sid, { name: r.session.name, expiresAt: r.session.expiresAt });
      renderSession();
    } else if (first) renderSession();
  } catch (err) {
    if (err.code === 'not_member') {
      app.innerHTML = `<section class="card center"><h2>Bạn không còn trong phiên này</h2>
        <p>Có thể người tạo phiên đã mời lại người khác. Hãy xin link mới.</p><a class="btn" href="/" data-go>Về trang chủ</a></section>`;
      store.remove(sid);
      return;
    }
    if (first) { app.innerHTML = `<section class="card center"><p class="err">${esc(err.message)}</p></section>`; }
  }
  const quiet = Date.now() - (S.lastChange || 0) > 60000 && !Up.running();
  if (!document.hidden) S.timer = setTimeout(poll, quiet ? 8000 : 3000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.sid) poll(); });

function endedPage(reason) {
  store.patch(S.sid, { ended: true });
  app.innerHTML = `<section class="card center">
    <h2>Phiên đã ${reason === 'closed' ? 'được đóng' : 'hết hạn'}</h2>
    <p>Mọi ảnh của phiên đã được xoá khỏi trạm. Ảnh bạn đã tải về máy vẫn còn nguyên.</p>
    <a class="btn" href="/" data-go>Về trang chủ</a></section>`;
}

function renderSession() {
  const st = S.state; if (!st) return;
  S.lastChange = Date.now();
  const me = st.me, isOwner = me.role === 'owner';
  const max = st.session.maxMembers || 2;
  const others = st.members.filter(m => m.mid !== me.mid);
  const names = memberNames(st.members);
  const nameOf = mid => names.get(mid) || 'Người đã rời phiên';
  const mineFiles = st.files.filter(f => f.owner === me.mid);
  const allIn = st.files.filter(f => f.owner !== me.mid);
  const senders = [...new Set(allIn.map(f => f.owner))];
  if (S.from && !senders.includes(S.from)) S.from = null;
  const inFiles = S.from ? allIn.filter(f => f.owner === S.from) : allIn;
  const left = st.session.expiresAt - Date.now();
  const saved = store.get(S.sid) || {};
  const othersText = others.map(m => nameOf(m.mid)).join(', ');
  document.title = st.session.name + ' · PhotoTrip Share';

  // Giữ nguyên khung trang nếu đã có, chỉ vẽ lại các phần thay đổi.
  if (!$('#sess')) {
    app.innerHTML = `
      <div id="sess">
        <div class="sess-head">
          <div><h1 id="sName"></h1><p class="muted" id="sMeta"></p></div>
          <div id="sActions"></div>
        </div>
        <div class="notice small">Phiên này chỉ để chuyển ảnh. <b>Hãy tải ảnh về máy của bạn trước khi phiên tự xoá.</b>
          Ảnh gốc của bạn vẫn ở trên máy của bạn.</div>
        <section class="card" id="peer"></section>
        <section class="card" id="send">
          <label class="drop"><input type="file" id="pick" multiple hidden>
            <b>Chọn ảnh / video để gửi</b><span class="muted small">Gửi nguyên file gốc · có thể kéo thả vào đây</span></label>
          <div id="queue"></div>
        </section>
        <div class="tabs"><button data-tab="in"></button><button data-tab="out"></button></div>
        <section id="gallery"></section>
      </div>`;
    const pick = $('#pick');
    pick.onchange = () => { Up.add([...pick.files]); pick.value = ''; };
    const drop = $('.drop');
    drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); Up.add([...e.dataTransfer.files]); };
    $('.tabs').onclick = e => { const t = e.target.dataset.tab; if (t) { S.tab = t; S.from = null; S.selected.clear(); renderSession(); } };
    $('#gallery').onclick = onGalleryClick;
  }
  $('#sName').textContent = st.session.name;
  $('#sMeta').innerHTML = `Tự xoá sau <b>${fmtLeft(left)}</b> (lúc ${fmtTime(st.session.expiresAt)}) · ${isOwner ? 'Bạn tạo phiên' : 'Bạn được mời'}`;
  $('#sActions').innerHTML = isOwner
    ? '<button class="btn danger" id="closeBtn">Đóng phiên ngay</button>'
    : '<button class="btn" id="leaveBtn">Rời phiên</button>';
  $('#closeBtn')?.addEventListener('click', closeSession);
  $('#leaveBtn')?.addEventListener('click', async () => {
    if (!confirm('Rời phiên? Bạn sẽ không vào lại được nếu không có link mới. Ảnh bạn đã gửi vẫn ở lại trong phiên.')) return;
    try { await api(`/s/${S.sid}/members/me`, { method: 'DELETE', token: S.token }); } catch {}
    store.remove(S.sid); go('/');
  });

  // Thành viên và lời mời
  const peer = $('#peer');
  const full = st.members.length >= max;
  const list = st.members.map(m => `<li><b>${esc(nameOf(m.mid))}</b>${m.mid === me.mid ? ' (bạn)' : ''}${m.role === 'owner' ? ' · người tạo' : ''}
      ${isOwner && m.role !== 'owner' ? `<button class="link small" data-kick="${esc(m.mid)}">Cho rời phiên</button>` : ''}</li>`).join('');
  let invite = '';
  if (isOwner && !full) {
    const link = `${location.origin}/s/${S.sid}#k=${saved.joinKey || ''}`;
    invite = `<div class="invite"><div class="qr" id="qr"></div>
        <div class="grow"><p>Gửi link này hoặc cho mọi người quét mã QR. Còn <b>${max - st.members.length}</b> chỗ trong phiên.</p>
        <input class="link-box" readonly value="${esc(link)}">
        <div class="row"><button class="btn primary" id="copyBtn">Sao chép link</button>
        ${navigator.share ? '<button class="btn" id="shareBtn">Chia sẻ…</button>' : ''}</div></div></div>`;
    peer.dataset.link = link;
  }
  peer.innerHTML = `<h2>${isOwner && !full ? 'Mời mọi người' : 'Thành viên'} <span class="muted small">${st.members.length}/${max} người</span></h2>
    ${invite}<ul class="members">${list}</ul>`;
  if (invite) {
    const link = peer.dataset.link;
    drawQr($('#qr'), link);
    $('#copyBtn').onclick = async () => { try { await navigator.clipboard.writeText(link); toast('Đã sao chép link.'); } catch { $('.link-box').select(); } };
    $('#shareBtn')?.addEventListener('click', () => navigator.share({ title: st.session.name, text: 'Vào phiên chia sẻ ảnh gốc với mình:', url: link }).catch(() => {}));
  }
  peer.onclick = async e => {
    const mid = e.target.dataset.kick; if (!mid) return;
    if (!confirm(`Cho ${nameOf(mid)} rời phiên? Ảnh họ đã gửi vẫn được giữ, và chỗ trống có thể mời người khác (hoặc chính họ bằng thiết bị khác).`)) return;
    try { await api(`/s/${S.sid}/members/${mid}`, { method: 'DELETE', token: S.token }); poll(); } catch (err) { toast(err.message); }
  };

  // Tab
  const dl = store.downloaded(S.sid);
  const inGot = inFiles.filter(f => dl.has(f.id)).length;
  $('[data-tab="in"]').textContent = `Nhận được (${allIn.length})`;
  $('[data-tab="out"]').textContent = `Bạn đã gửi (${mineFiles.length})`;
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));

  const files = S.tab === 'in' ? inFiles : mineFiles;
  for (const id of [...S.selected]) if (!files.some(f => f.id === id)) S.selected.delete(id);
  const g = $('#gallery');
  // Lọc theo người gửi khi nhận ảnh từ nhiều người.
  const fromBar = S.tab === 'in' && senders.length > 1
    ? `<div class="chips from">${[null, ...senders].map(mid => {
        const n = mid ? allIn.filter(f => f.owner === mid).length : allIn.length;
        return `<button class="chip ${S.from === mid ? 'on' : ''}" data-from="${mid || ''}">${esc(mid ? nameOf(mid) : 'Tất cả')} (${n})</button>`;
      }).join('')}</div>` : '';
  if (!files.length) {
    g.innerHTML = fromBar + `<p class="muted center pad">${S.tab === 'in'
      ? (others.length ? `Chưa nhận được ảnh nào. Khi ${esc(othersText)} gửi, ảnh sẽ tự hiện ở đây.` : 'Chưa có ai vào phiên.')
      : 'Bạn chưa gửi ảnh nào.'}</p>`;
    return;
  }
  const total = files.reduce((a, f) => a + f.size, 0);
  const selCount = S.selected.size;
  const canShare = IS_IOS;
  g.innerHTML = fromBar + `
    <div class="toolbar">
      <span class="muted small">${files.length} file · ${fmtBytes(total)}${S.tab === 'in' ? ` · đã tải về máy này ${inGot}/${files.length}` : ''}</span>
      <span class="grow"></span>
      <button class="btn small" data-act="all">${selCount === files.length ? 'Bỏ chọn' : 'Chọn tất cả'}</button>
      ${S.tab === 'in' ? `
        <button class="btn primary small" data-act="get" ${selCount ? '' : 'disabled'}>${canShare ? 'Lưu vào máy' : 'Tải về'}${selCount ? ` (${selCount})` : ''}</button>
        ${selCount ? '' : `<button class="btn small" data-act="new">Chọn ảnh chưa tải</button>`}`
      : `<button class="btn danger small" data-act="del" ${selCount ? '' : 'disabled'}>Xoá khỏi trạm${selCount ? ` (${selCount})` : ''}</button>`}
    </div>
    <div class="grid">${files.map(f => tileHtml(f, dl.has(f.id), S.tab === 'in' && senders.length > 1 ? nameOf(f.owner) : '')).join('')}</div>`;
}

function mediaUrl(f, v) { return `/api/s/${S.sid}/f/${f.id}/${v}`; }
function memberNames(members) {
  const map = new Map();
  let k = 0;
  for (const m of members) {
    if (m.role === 'owner') map.set(m.mid, m.label || 'Người tạo phiên');
    else { k++; map.set(m.mid, m.label || 'Khách ' + k); }
  }
  return map;
}
function tileHtml(f, got, from = '') {
  const sel = S.selected.has(f.id);
  const badge = f.kind === 'video' ? (f.duration ? '▶ ' + fmtDur(f.duration) : '▶ ' + extLabel(f.name))
    : (f.kind === 'jpeg' ? '' : extLabel(f.name));
  return `<div class="tile ${sel ? 'sel' : ''}" data-fid="${esc(f.id)}">
    ${f.has_thumb || ['jpeg', 'raw'].includes(f.kind)
      ? `<img loading="lazy" src="${mediaUrl(f, 't')}" alt="" onerror="this.outerHTML='<div class=ph>${esc(extLabel(f.name))}</div>'">`
      : `<div class="ph">${esc(extLabel(f.name))}</div>`}
    ${badge ? `<span class="badge">${esc(badge)}</span>` : ''}
    ${got ? '<span class="badge got">✓ Đã tải</span>' : ''}
    <button class="check" data-check aria-label="Chọn">${sel ? '✓' : ''}</button>
    <div class="cap">${from ? esc(from) + ' · ' : ''}${esc(f.name)} · ${fmtBytes(f.size)}</div></div>`;
}

function onGalleryClick(e) {
  const fromBtn = e.target.closest('[data-from]');
  if (fromBtn) { S.from = fromBtn.dataset.from || null; S.selected.clear(); return renderSession(); }
  const act = e.target.closest('[data-act]')?.dataset.act;
  const st = S.state; if (!st) return;
  const files = S.tab === 'in'
    ? st.files.filter(f => f.owner !== st.me.mid && (!S.from || f.owner === S.from))
    : st.files.filter(f => f.owner === st.me.mid);
  if (act === 'all') {
    if (S.selected.size === files.length) S.selected.clear(); else files.forEach(f => S.selected.add(f.id));
    return renderSession();
  }
  if (act === 'new') {
    const dl = store.downloaded(S.sid);
    files.filter(f => !dl.has(f.id)).forEach(f => S.selected.add(f.id));
    return renderSession();
  }
  if (act === 'get') return saveFiles(files.filter(f => S.selected.has(f.id)));
  if (act === 'del') return deleteFiles(files.filter(f => S.selected.has(f.id)));
  const tile = e.target.closest('.tile'); if (!tile) return;
  const fid = tile.dataset.fid;
  if (e.target.closest('[data-check]')) {
    S.selected.has(fid) ? S.selected.delete(fid) : S.selected.add(fid);
    return renderSession();
  }
  openViewer(files, files.findIndex(f => f.id === fid));
}

async function closeSession() {
  if (!confirm('Đóng phiên ngay?\n\nMọi ảnh của mọi người trong phiên sẽ bị xoá khỏi trạm. Ảnh trên máy của bạn không bị ảnh hưởng.')) return;
  try {
    const r = await api(`/s/${S.sid}/close`, { method: 'POST', token: S.token });
    renderUsage(r.usage); endedPage('closed');
  } catch (err) { toast(err.message); }
}

async function deleteFiles(list) {
  if (!list.length || !confirm(`Xoá ${list.length} file khỏi trạm? File trên máy của bạn không bị ảnh hưởng.`)) return;
  for (const f of list) {
    try { const r = await api(`/s/${S.sid}/f/${f.id}`, { method: 'DELETE', token: S.token }); renderUsage(r.usage); } catch (err) { toast(err.message); }
  }
  S.selected.clear(); poll();
}

function drawQr(el, text) {
  try {
    const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
    el.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  } catch { el.textContent = ''; }
}

/* ---------------- Tải về / lưu vào máy ---------------- */
function triggerDownload(f) {
  const a = document.createElement('a');
  a.href = mediaUrl(f, 'o') + '?dl=1'; a.download = f.name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
}

async function saveFiles(list) {
  if (!list.length) return;
  if (IS_IOS) return iosSave(list);
  if (window.showDirectoryPicker && list.length > 1) {
    let dir;
    try { dir = await showDirectoryPicker({ mode: 'readwrite', id: 'pts' }); } catch { return; }
    return saveToFolder(dir, list);
  }
  for (const f of list) { triggerDownload(f); store.markDownloaded(S.sid, f.id); await sleep(800); }
  S.selected.clear(); renderSession();
  toast('Trình duyệt có thể hỏi cho phép tải nhiều file, hãy bấm Cho phép.', 6000);
}

/* Tải file gốc về bộ nhớ, file lớn thì tải nhiều đoạn song song cho nhanh. */
async function fetchOriginal(f, onProgress) {
  const url = mediaUrl(f, 'o'), headers = { authorization: 'Bearer ' + S.token };
  const CHUNK = 8 * 1024 * 1024;
  if (f.size <= 2 * CHUNK) {
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error('Lỗi ' + r.status);
    const b = await r.blob(); onProgress?.(f.size); return b;
  }
  const count = Math.ceil(f.size / CHUNK), parts = new Array(count), got = new Array(count).fill(0);
  let next = 0;
  const worker = async () => {
    while (next < count) {
      const i = next++;
      const start = i * CHUNK, end = Math.min(f.size, start + CHUNK) - 1;
      parts[i] = await withRetry(async () => {
        const r = await fetch(url, { headers: { ...headers, range: `bytes=${start}-${end}` } });
        if (r.status !== 206 && r.status !== 200) throw Object.assign(new Error('Lỗi ' + r.status), { status: r.status });
        const b = await r.blob();
        if (b.size !== end - start + 1) throw Object.assign(new Error('Thiếu dữ liệu'), { retry: true });
        return b;
      });
      got[i] = parts[i].size; onProgress?.(got.reduce((a, x) => a + x, 0));
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return new Blob(parts, { type: f.type || 'application/octet-stream' });
}

async function saveToFolder(dir, list) {
  const panel = modal(`<h2>Đang lưu vào thư mục</h2><p id="svText"></p><div class="bar big"><i id="svBar"></i></div>`, false);
  const done = new Set();
  for (const [i, f] of list.entries()) {
    $('#svText').textContent = `${i + 1}/${list.length}: ${f.name}`;
    try {
      let name = f.name;
      for (let n = 1; ; n++) { try { await dir.getFileHandle(name); name = f.name.replace(/(\.[^.]*)?$/, ` (${n})$1`); } catch { break; } }
      const fh = await dir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      if (f.size > 1e9) {
        const r = await fetch(mediaUrl(f, 'o'), { headers: { authorization: 'Bearer ' + S.token } });
        if (!r.ok) throw new Error('Lỗi ' + r.status);
        await r.body.pipeTo(w);
      } else {
        await w.write(await fetchOriginal(f)); await w.close();
      }
      store.markDownloaded(S.sid, f.id); done.add(f.id);
    } catch (err) { toast(`${f.name}: ${err.message}`); }
    $('#svBar').style.width = ((i + 1) / list.length * 100) + '%';
  }
  panel.close();
  toast(`Đã lưu ${done.size}/${list.length} file.`);
  S.selected.clear(); renderSession();
}

/*
 * iPhone/iPad: trang web không tự lưu vào app Ảnh được, nên dùng một Phím tắt tên "PhotoTrip"
 * (người dùng tạo 1 lần). Trang tạo một link chứa danh sách file, Phím tắt tải từng file gốc
 * và lưu vào app Ảnh — chỉ cần bấm 1 lần, không giới hạn số file.
 */
const SHORTCUT = 'PhotoTrip';
const shortcutReady = {
  get() { try { return localStorage.getItem('pts:sc') === '1'; } catch { return false; } },
  set(v) { try { v ? localStorage.setItem('pts:sc', '1') : localStorage.removeItem('pts:sc'); } catch {} },
};
function shortcutGuide() {
  return `<ol class="guide">
    <li>Mở app <b>Phím tắt</b> (Shortcuts), bấm <b>+</b> để tạo phím tắt mới. Đặt tên đúng là <b>${SHORTCUT}</b>.</li>
    <li>Thêm tác vụ <b>Lấy nội dung của URL</b> (Get Contents of URL). Bấm vào chữ <i>URL</i>, chọn <b>Đầu vào phím tắt</b> (Shortcut Input).</li>
    <li>Thêm <b>Tách văn bản</b> (Split Text), tách theo <b>Dòng mới</b> (New Lines).</li>
    <li>Thêm <b>Lặp lại với từng mục</b> (Repeat with Each). 3 tác vụ tiếp theo phải nằm <b>bên trong</b> vòng lặp.</li>
    <li>Trong vòng lặp, thêm <b>Lấy nội dung của URL</b>, bấm chữ <i>URL</i>, chọn <b>Mục lặp lại</b> (Repeat Item).</li>
    <li>Tiếp theo thêm <b>Lưu vào album ảnh</b> (Save to Photo Album), album <b>Gần đây</b> (Recents).</li>
    <li>Cuối vòng lặp thêm <b>Không có gì</b> (Nothing), để máy không giữ các ảnh đã lưu trong bộ nhớ.</li>
    <li>Bấm <b>Xong</b>. Lần chạy đầu, iPhone hỏi quyền kết nối tới trang này và quyền thêm ảnh: chọn <b>Luôn cho phép</b>.</li>
  </ol>
  <p class="muted small">Tên tác vụ trên máy bạn có thể hơi khác, gõ tên tiếng Anh vào ô tìm kiếm cũng được.
  Nếu Phím tắt báo không có URL: mở ⓘ của Phím tắt, bật <b>Hiển thị trong bảng chia sẻ</b>, chọn nhận <b>Văn bản</b>.</p>`;
}
function iosSave(list) {
  const canBatch = !!navigator.canShare;
  const m = modal(`<h2>Lưu ${list.length} file vào app Ảnh</h2><div id="svBody"></div>`);
  let ticket = null, err = null, guide = !shortcutReady.get();
  const draw = () => {
    const box = $('#svBody', m.el);
    if (!box) return;
    const batchBtn = canBatch ? '<button class="btn" data-v="batch">Lưu từng đợt</button>' : '';
    if (guide) {
      box.innerHTML = `<p>Lưu hết bằng <b>1 lần bấm</b>, không chia đợt, nhờ một Phím tắt tên <b>${SHORTCUT}</b>. Chỉ cần tạo 1 lần:</p>
        ${shortcutGuide()}
        <div class="row"><button class="btn primary" data-v="ready">Mình đã tạo xong</button>${batchBtn}</div>`;
      return;
    }
    const skipped = ticket?.skipped?.length
      ? `<p class="muted small">${ticket.skipped.length} file app Ảnh không nhận (ví dụ ${esc(ticket.skipped[0])}), hãy tải về bằng máy tính.</p>` : '';
    box.innerHTML = `<p class="muted small">Phím tắt <b>${SHORTCUT}</b> sẽ tải từng file gốc và lưu vào app Ảnh. Cứ để máy chạy, không cần bấm thêm.</p>
      ${err ? `<p class="err">${esc(err.message)}</p>` : ''}${skipped}
      <div class="row"><button class="btn primary" data-v="run" ${ticket ? '' : 'disabled'}>${ticket ? `Lưu ${ticket.count} file bằng Phím tắt` : err ? 'Không chuẩn bị được' : 'Đang chuẩn bị…'}</button>${batchBtn}</div>
      <p class="small"><a href="#" data-v="guide">Cách tạo Phím tắt ${SHORTCUT}</a></p>`;
  };
  draw();
  api(`/s/${S.sid}/ticket`, { method: 'POST', token: S.token, body: { fids: list.map(f => f.id) } })
    .then(r => { ticket = r; draw(); }, e => { err = e; draw(); });
  m.el.addEventListener('click', e => {
    const v = e.target.closest('[data-v]')?.dataset.v;
    if (!v) return;
    e.preventDefault();
    if (v === 'ready') { shortcutReady.set(true); guide = false; draw(); }
    if (v === 'guide') { guide = true; draw(); }
    if (v === 'batch') { m.close(); shareFiles(list); }
    if (v === 'run' && ticket) {
      ticket.fids.forEach(id => store.markDownloaded(S.sid, id));
      m.close(); S.selected.clear(); renderSession();
      // Mở ngay trong lúc bấm (iPhone chỉ cho mở app khác khi người dùng vừa bấm).
      location.href = `shortcuts://run-shortcut?name=${encodeURIComponent(SHORTCUT)}&input=text&text=${encodeURIComponent(ticket.url)}`;
    }
  });
}

/* iPhone/iPad (cách cũ, không cần Phím tắt): tải từng đợt rồi mở bảng Chia sẻ để "Lưu hình ảnh" vào app Ảnh (giữ nguyên file gốc). */
async function shareFiles(list) {
  const batches = [];
  let cur = [], bytes = 0;
  for (const f of list) {
    if (cur.length && (cur.length >= 10 || bytes + f.size > 300e6)) { batches.push(cur); cur = []; bytes = 0; }
    cur.push(f); bytes += f.size;
  }
  if (cur.length) batches.push(cur);
  const panel = modal(`<h2>Lưu vào máy</h2><p id="shText"></p><div class="bar big"><i id="shBar"></i></div>
    <div class="row"><button class="btn primary" id="shGo" disabled>Đang tải…</button><button class="btn" id="shStop">Dừng</button></div>
    <p class="muted small">Trong bảng Chia sẻ, chọn <b>Lưu hình ảnh</b> (hoặc <b>Lưu video</b>) để đưa vào app Ảnh, hoặc <b>Lưu vào Tệp</b> cho file RAW.</p>`, false);
  let stop = false;
  $('#shStop').onclick = () => { stop = true; panel.close(); };
  for (const [bi, batch] of batches.entries()) {
    if (stop) break;
    const files = [];
    for (const [i, f] of batch.entries()) {
      $('#shText').textContent = `Đợt ${bi + 1}/${batches.length}: đang tải ${i + 1}/${batch.length} – ${f.name}`;
      try {
        const blob = await fetchOriginal(f);
        files.push(new File([blob], f.name, { type: f.type || blob.type || 'application/octet-stream', lastModified: f.taken_at || Date.now() }));
      } catch (err) { toast(`${f.name}: ${err.message}`); }
      $('#shBar').style.width = (((bi + (i + 1) / batch.length) / batches.length) * 100) + '%';
      if (stop) break;
    }
    if (stop || !files.length) continue;
    const go = $('#shGo');
    go.disabled = false; go.textContent = `Lưu ${files.length} file (đợt ${bi + 1}/${batches.length})`;
    $('#shText').textContent = 'Đã tải xong đợt này. Bấm nút để lưu.';
    const ok = await new Promise(res => {
      go.onclick = async () => {
        go.disabled = true;
        try {
          if (navigator.canShare && !navigator.canShare({ files })) throw new Error('Thiết bị không hỗ trợ chia sẻ các file này.');
          await navigator.share({ files });
          res(true);
        } catch (err) {
          if (err.name === 'AbortError') res(false); else { toast(err.message); res(false); }
        }
      };
    });
    if (ok) batch.forEach(f => store.markDownloaded(S.sid, f.id));
    else { stop = true; }
    go.textContent = 'Đang tải…';
  }
  panel.close();
  S.selected.clear(); renderSession();
}

/* ---------------- Xem lớn ---------------- */
function openViewer(list, index) {
  if (index < 0) return;
  let i = index;
  const m = modal('<div class="viewer"></div>', true, 'wide');
  const box = $('.viewer', m.el);
  const show = () => {
    const f = list[i];
    const mine = f.owner === S.state.me.mid;
    const isOwner = S.state.me.role === 'owner';
    const viewable = f.kind === 'jpeg' || (f.kind === 'heif' && IS_IOS);
    const src = f.has_preview ? mediaUrl(f, 'p') : viewable ? mediaUrl(f, 'o') : mediaUrl(f, 't');
    box.innerHTML = `
      <div class="stage">
        ${f.kind === 'video'
          ? `<video src="${mediaUrl(f, 'o')}" controls playsinline preload="metadata" ${f.has_thumb ? `poster="${mediaUrl(f, 't')}"` : ''}></video>`
          : src ? `<img src="${src}" alt="" onerror="if(!this.dataset.t){this.dataset.t=1;this.src='${mediaUrl(f, 't')}'}else{this.outerHTML='<div class=&quot;ph big&quot;>${esc(extLabel(f.name))}<small>Không xem trước được, vẫn tải được file gốc</small></div>'}">` : `<div class="ph big">${esc(extLabel(f.name))}<small>Không xem trước được, vẫn tải được file gốc</small></div>`}
        <button class="nav prev" ${i ? '' : 'hidden'}>‹</button><button class="nav next" ${i < list.length - 1 ? '' : 'hidden'}>›</button>
      </div>
      <div class="info">
        <div><b>${esc(f.name)}</b><br><span class="muted small">${fmtBytes(f.size)}${f.width ? ` · ${f.width}×${f.height}` : ''}${f.taken_at ? ' · ' + fmtDay(f.taken_at) : ''}${f.duration ? ' · ' + fmtDur(f.duration) : ''} · ${i + 1}/${list.length}</span></div>
        <div class="row">
          ${IS_IOS && navigator.canShare ? '<button class="btn primary" data-v="share">Lưu vào máy</button>' : ''}
          <button class="btn ${IS_IOS ? '' : 'primary'}" data-v="dl">Tải file gốc</button>
          ${mine || isOwner ? '<button class="btn danger" data-v="del">Xoá</button>' : ''}
          <button class="btn" data-v="close">Đóng</button>
        </div>
      </div>`;
  };
  box.onclick = async e => {
    const v = e.target.dataset.v, f = list[i];
    if (e.target.classList.contains('prev') && i > 0) { i--; return show(); }
    if (e.target.classList.contains('next') && i < list.length - 1) { i++; return show(); }
    if (v === 'close') return m.close();
    if (v === 'dl') { triggerDownload(f); store.markDownloaded(S.sid, f.id); renderSession(); }
    if (v === 'share') { m.close(); shareFiles([f]); }
    if (v === 'del') { m.close(); deleteFiles([f]); }
  };
  const key = e => {
    if (e.key === 'ArrowLeft' && i > 0) { i--; show(); }
    if (e.key === 'ArrowRight' && i < list.length - 1) { i++; show(); }
  };
  document.addEventListener('keydown', key);
  m.onclose = () => document.removeEventListener('keydown', key);
  // Vuốt trái/phải trên điện thoại.
  let x0 = null;
  box.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
  box.addEventListener('touchend', e => {
    if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (Math.abs(dx) > 60) { if (dx < 0 && i < list.length - 1) i++; else if (dx > 0 && i > 0) i--; show(); }
  });
  show();
}

function modal(html, closable = true, cls = '') {
  const el = document.createElement('div');
  el.className = 'modal ' + cls;
  el.innerHTML = `<div class="sheet">${html}</div>`;
  document.body.appendChild(el);
  const m = { el, onclose: null, close() { el.remove(); m.onclose?.(); document.removeEventListener('keydown', esc1); } };
  const esc1 = e => { if (e.key === 'Escape' && closable) m.close(); };
  document.addEventListener('keydown', esc1);
  if (closable) el.addEventListener('click', e => { if (e.target === el) m.close(); });
  return m;
}

/* ---------------- Gửi ảnh (tải lên) ---------------- */
/* Tạo ảnh xem trước lần lượt từng file: giải mã nhiều ảnh lớn cùng lúc dễ làm Safari trên iPhone bị lỗi bộ nhớ. */
const Prep = {
  max: IS_MOBILE ? 1 : 2, active: 0, waiting: [],
  async run(fn) {
    if (this.active >= this.max) await new Promise(r => this.waiting.push(r));
    this.active++;
    try { return await fn(); } finally { this.active--; this.waiting.shift()?.(); }
  },
};
const Up = {
  items: [],
  active: 0,
  max: IS_MOBILE ? 2 : 3,
  stopped: false,
  wake: null,
  running() { return this.items.some(it => it.state === 'prep' || it.state === 'up' || it.state === 'wait'); },
  add(files) {
    if (!files.length || !S.sid) return;
    const free = S.state?.usage ? S.state.usage.free : Infinity;
    const total = files.reduce((a, f) => a + f.size, 0);
    if (total > free) toast(`Trạm chỉ còn ${fmtBytes(free)} trống, một số file có thể không gửi được.`, 6000);
    this.stopped = false;
    for (const file of files) this.items.push({ file, state: 'wait', loaded: 0, sid: S.sid, token: S.token });
    this.render(); this.pump(); this.lock();
  },
  pump() {
    while (this.active < this.max && !this.stopped) {
      const it = this.items.find(x => x.state === 'wait'); if (!it) break;
      this.active++;
      this.run(it).finally(() => { this.active--; this.render(); this.pump(); if (!this.running()) this.unlock(); });
    }
  },
  async run(it) {
    const { file, sid, token } = it;
    try {
      it.state = 'prep'; this.render();
      const meta = await Prep.run(() => prepareMedia(file));
      const extra = (meta.thumb?.size || 0) + (meta.preview?.size || 0);
      const r = await api(`/s/${sid}/files`, {
        method: 'POST', token,
        body: { name: file.name, size: file.size, type: file.type, kind: meta.kind, takenAt: meta.takenAt, width: meta.width, height: meta.height, duration: meta.duration, extra },
      });
      if (r.usage && S.state) { S.state.usage = r.usage; renderUsage(r.usage); }
      it.fid = r.fid; it.state = 'up'; this.render();
      const base = `/s/${sid}/f/${r.fid}`;
      if (meta.thumb) await xhrPut(base + '/t', meta.thumb, token);
      if (meta.preview) await xhrPut(base + '/p', meta.preview, token);
      if (!r.multipart) {
        await withRetry(() => xhrPut(base + '/o', file, token, n => { it.loaded = n; this.renderSoon(); }));
      } else {
        const count = Math.ceil(file.size / r.partSize);
        const loaded = new Array(count).fill(0), parts = [];
        let next = 1;
        const worker = async () => {
          while (next <= count) {
            const n = next++;
            const blob = file.slice((n - 1) * r.partSize, Math.min(file.size, n * r.partSize));
            const p = await withRetry(() => xhrPut(`${base}/part/${n}`, blob, token, x => {
              loaded[n - 1] = x; it.loaded = loaded.reduce((a, b) => a + b, 0); this.renderSoon();
            }));
            loaded[n - 1] = blob.size;
            parts.push({ partNumber: p.partNumber, etag: p.etag });
          }
        };
        await Promise.all([worker(), worker(), worker()]);
        await withRetry(() => api(`${base}/complete`, { method: 'POST', token, body: { parts } }));
      }
      it.loaded = file.size; it.state = 'done';
      if (sid === S.sid) poll();
    } catch (err) {
      it.state = 'err'; it.error = err.message;
      if (it.fid) api(`/s/${sid}/f/${it.fid}`, { method: 'DELETE', token }).catch(() => {});
      if (err.code === 'quota') {
        this.stopped = true;
        this.items.filter(x => x.state === 'wait').forEach(x => { x.state = 'err'; x.error = 'Trạm hết chỗ'; });
        toast(err.message, 8000);
      } else if (err.code === 'ended') {
        this.stopped = true;
      }
    }
  },
  renderSoon() { if (!this.t) this.t = setTimeout(() => { this.t = null; this.render(); }, 250); },
  render() {
    const q = $('#queue'); if (!q) return;
    const items = this.items.filter(it => it.sid === S.sid);
    if (!items.length) { q.innerHTML = ''; return; }
    const done = items.filter(it => it.state === 'done').length;
    const errs = items.filter(it => it.state === 'err');
    const total = items.reduce((a, it) => a + it.file.size, 0);
    const loaded = items.reduce((a, it) => a + (it.state === 'done' ? it.file.size : it.loaded || 0), 0);
    const active = items.filter(it => it.state === 'prep' || it.state === 'up');
    q.innerHTML = `
      <div class="q-head"><b>${this.running() ? 'Đang gửi' : 'Đã gửi xong'} ${done}/${items.length}</b>
        <span class="muted small">${fmtBytes(loaded)} / ${fmtBytes(total)}</span>
        ${this.running() ? '' : '<button class="link" id="qClear">Ẩn</button>'}</div>
      <div class="bar big"><i style="width:${total ? (loaded / total * 100).toFixed(1) : 0}%"></i></div>
      ${active.map(it => `<div class="q-item"><span>${esc(it.file.name)}</span><span class="muted small">${it.state === 'prep' ? 'đang chuẩn bị…' : Math.round((it.loaded || 0) / it.file.size * 100) + '%'}</span></div>`).join('')}
      ${errs.length ? `<div class="err small">${errs.length} file chưa gửi được: ${errs.slice(0, 3).map(it => esc(it.file.name) + ' (' + esc(it.error) + ')').join(', ')}${errs.length > 3 ? '…' : ''}
        <button class="link" id="qRetry">Thử lại</button></div>` : ''}`;
    $('#qClear')?.addEventListener('click', () => { this.items = this.items.filter(it => it.sid !== S.sid || it.state === 'err'); if (!errs.length) this.items = this.items.filter(it => it.sid !== S.sid); this.render(); });
    $('#qRetry')?.addEventListener('click', () => {
      this.stopped = false;
      items.filter(it => it.state === 'err').forEach(it => Object.assign(it, { state: 'wait', loaded: 0, fid: null, error: null }));
      this.render(); this.pump(); this.lock();
    });
  },
  async lock() { try { if (!this.wake && navigator.wakeLock) this.wake = await navigator.wakeLock.request('screen'); } catch {} },
  unlock() { try { this.wake?.release(); } catch {} this.wake = null; },
};
window.addEventListener('beforeunload', e => { if (Up.running()) { e.preventDefault(); e.returnValue = ''; } });

function xhrPut(path, blob, token, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', '/api' + path);
    x.setRequestHeader('authorization', 'Bearer ' + token);
    if (onProgress) x.upload.onprogress = e => onProgress(e.loaded);
    x.onload = () => {
      let d = {}; try { d = JSON.parse(x.responseText); } catch {}
      if (x.status >= 200 && x.status < 300) return resolve(d);
      const e = new Error(d.error || 'Lỗi ' + x.status); Object.assign(e, { status: x.status, code: d.code }); reject(e);
    };
    x.onerror = () => reject(Object.assign(new Error('Mất kết nối mạng'), { retry: true }));
    x.send(blob);
  });
}
async function withRetry(fn, tries = 3) {
  for (let k = 1; ; k++) {
    try { return await fn(); } catch (e) {
      const transient = e.retry || e.status >= 500 || !e.status;
      if (k >= tries || !transient || e.code === 'quota') throw e;
      await sleep(1500 * k);
    }
  }
}

/* ================= Điều hướng ================= */
function go(path) { history.pushState(null, '', path); route(); }
function route() {
  clearTimeout(S.timer);
  const m = location.pathname.match(/^\/s\/([A-Za-z0-9_-]{8,})\/?$/);
  if (m) sessionPage(m[1]); else { S.sid = null; homePage(); }
  window.scrollTo(0, 0);
}
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-go]');
  if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); go(a.getAttribute('href')); }
});
window.addEventListener('popstate', route);
setInterval(() => { if (S.sid && S.state && $('#sMeta')) { const l = S.state.session.expiresAt - Date.now(); if (l <= 0) poll(); else $('#sMeta b').textContent = fmtLeft(l); } }, 30000);
route();
