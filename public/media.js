/* PhotoTrip Share — xử lý ảnh/video ngay trong trình duyệt: ảnh thu nhỏ, ảnh xem trước, ngày chụp.
   File gốc không bị thay đổi; chỉ tạo thêm bản nhỏ để xem nhanh. */
'use strict';

const RAW_EXT = new Set(['raf', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'rw2', 'rwl', 'orf', 'ori', 'dng', 'pef', 'srw', 'x3f', '3fr', 'iiq']);

function extOf(name) { return (String(name || '').split('.').pop() || '').toLowerCase(); }

function kindOf(f) {
  const e = extOf(f.name);
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'].includes(e)) return 'jpeg';
  if (['heic', 'heif', 'hif'].includes(e)) return 'heif';
  if (RAW_EXT.has(e)) return 'raw';
  if (['mov', 'mp4', 'm4v', 'mts', 'm2ts', '3gp', 'webm'].includes(e)) return 'video';
  const t = f.type || '';
  if (t.startsWith('image/')) return /hei[cf]/.test(t) ? 'heif' : 'jpeg';
  if (t.startsWith('video/')) return 'video';
  return 'other';
}

/* ---------- RAW: lấy ảnh JPEG nhúng bên trong ---------- */
async function rafPreview(file) {
  try {
    const h = new DataView(await file.slice(0, 92).arrayBuffer());
    if (new TextDecoder().decode(new Uint8Array(h.buffer, 0, 15)) !== 'FUJIFILMCCD-RAW') return null;
    const off = h.getUint32(84), len = h.getUint32(88);
    return file.slice(off, off + len, 'image/jpeg');
  } catch { return null; }
}
/* RAW dạng TIFF (CR2, NEF, ARW, RW2, DNG, PEF, SRW…): chọn ảnh JPEG nhúng lớn nhất. */
async function tiffPreview(file) {
  try {
    const v = new DataView(await file.slice(0, 524288).arrayBuffer());
    const bo = v.getUint16(0); if (bo !== 0x4949 && bo !== 0x4D4D) return null;
    const le = bo === 0x4949, best = { off: 0, len: 0 }, seen = new Set();
    const cand = (o, l) => { if (l > best.len && o > 0 && o + l <= file.size) { best.off = o; best.len = l; } };
    const ifd = (off, depth) => {
      if (!off || off + 2 > v.byteLength || seen.has(off) || depth > 4) return; seen.add(off);
      const n = v.getUint16(off, le); let jo = 0, jl = 0, so = 0, sl = 0, comp = 0;
      for (let i = 0; i < n; i++) {
        const e = off + 2 + i * 12; if (e + 12 > v.byteLength) break;
        const tag = v.getUint16(e, le), type = v.getUint16(e + 2, le), cnt = v.getUint32(e + 4, le);
        const val = type === 3 && cnt === 1 ? v.getUint16(e + 8, le) : v.getUint32(e + 8, le);
        if (tag === 0x0201) jo = val; else if (tag === 0x0202) jl = val;
        else if (tag === 0x0103) comp = val; else if (tag === 0x0111 && cnt === 1) so = val; else if (tag === 0x0117 && cnt === 1) sl = val;
        else if (tag === 0x002E && cnt > 1024) cand(val, cnt);
        else if (tag === 0x014A) {
          if (cnt === 1) ifd(val, depth + 1);
          else for (let k = 0; k < cnt && val + k * 4 + 4 <= v.byteLength; k++) ifd(v.getUint32(val + k * 4, le), depth + 1);
        }
      }
      if (jo && jl) cand(jo, jl);
      if ((comp === 6 || comp === 7) && so && sl) cand(so, sl);
      const next = off + 2 + n * 12; if (next + 4 <= v.byteLength) ifd(v.getUint32(next, le), depth);
    };
    ifd(v.getUint32(4, le), 0);
    if (!best.len) return null;
    const head = new DataView(await file.slice(best.off, best.off + 2).arrayBuffer());
    return head.getUint16(0) === 0xFFD8 ? file.slice(best.off, best.off + best.len, 'image/jpeg') : null;
  } catch { return null; }
}
const rawPreview = file => (extOf(file.name) === 'raf' ? rafPreview(file) : tiffPreview(file));

/* ---------- EXIF: ngày chụp ---------- */
function exifDate(v, t, le) {
  const u16 = o => v.getUint16(t + o, le), u32 = o => v.getUint32(t + o, le);
  const find = (ifd, want) => {
    if (!ifd || t + ifd + 2 > v.byteLength) return null;
    for (let i = 0, n = u16(ifd); i < n; i++) {
      const e = ifd + 2 + i * 12; if (t + e + 12 > v.byteLength) break;
      if (u16(e) === want) return e;
    }
    return null;
  };
  const p = find(u32(4), 0x8769); if (p == null) return 0;
  const d = find(u32(p + 8), 0x9003); if (d == null) return 0;
  const off = u32(d + 8); if (t + off + 19 > v.byteLength) return 0;
  let s = ''; for (let i = 0; i < 19; i++) s += String.fromCharCode(v.getUint8(t + off + i));
  const m = /(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(s);
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
}
async function takenAt(blob) {
  try {
    const v = new DataView(await blob.slice(0, 262144).arrayBuffer());
    if (v.getUint16(0) === 0xFFD8) {
      for (let p = 2; p + 10 < v.byteLength;) {
        const m = v.getUint16(p), len = v.getUint16(p + 2);
        if (m === 0xFFE1 && v.getUint32(p + 4) === 0x45786966) return exifDate(v, p + 10, v.getUint16(p + 10) === 0x4949);
        if ((m & 0xFF00) !== 0xFF00) break;
        p += 2 + len;
      }
    } else if (v.getUint16(0) === 0x4949 || v.getUint16(0) === 0x4D4D) {
      return exifDate(v, 0, v.getUint16(0) === 0x4949);
    }
  } catch {}
  return 0;
}
/* Ngày quay MP4/MOV (hộp mvhd, giây tính từ 1904). */
async function mp4Time(file) {
  try {
    let off = 0;
    for (let n = 0; n < 64 && off + 8 <= file.size; n++) {
      const h = new DataView(await file.slice(off, off + 16).arrayBuffer());
      let size = h.getUint32(0), hdr = 8;
      const type = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
      if (size === 1) { size = Number(h.getBigUint64(8)); hdr = 16; } else if (size === 0) size = file.size - off;
      if (size < hdr) return 0;
      if (type === 'moov') {
        const m = new DataView(await file.slice(off + hdr, off + Math.min(size, hdr + 4194304)).arrayBuffer());
        for (let q = 0; q + 8 <= m.byteLength;) {
          const sz = m.getUint32(q), ty = String.fromCharCode(m.getUint8(q + 4), m.getUint8(q + 5), m.getUint8(q + 6), m.getUint8(q + 7));
          if (ty === 'mvhd') {
            const secs = m.getUint8(q + 8) === 1 ? Number(m.getBigUint64(q + 12)) : m.getUint32(q + 12);
            return secs > 2082844800 ? (secs - 2082844800) * 1000 : 0;
          }
          if (sz < 8) break; q += sz;
        }
        return 0;
      }
      off += size;
    }
  } catch {}
  return 0;
}

/* ---------- Giải mã và thu nhỏ ---------- */
function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob), img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}
function drawScaled(img, max, quality) {
  const w0 = img.naturalWidth, h0 = img.naturalHeight;
  const r = Math.min(1, max / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w0 * r)); c.height = Math.max(1, Math.round(h0 * r));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(b => { c.width = c.height = 0; res(b); }, 'image/jpeg', quality));
}
function videoThumb(file) {
  return new Promise(res => {
    const u = URL.createObjectURL(file), v = document.createElement('video');
    let finished = false;
    const done = r => { if (finished) return; finished = true; clearTimeout(to); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(u); res(r); };
    const to = setTimeout(() => done(null), 10000);
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.onloadeddata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 2); };
    v.onseeked = () => {
      try {
        const vw = v.videoWidth || 16, vh = v.videoHeight || 9, r = Math.min(1, 640 / Math.max(vw, vh));
        const c = document.createElement('canvas'); c.width = Math.round(vw * r); c.height = Math.round(vh * r);
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        c.toBlob(b => done(b ? { blob: b, durationMs: Math.round((v.duration || 0) * 1000), width: vw, height: vh } : null), 'image/jpeg', 0.8);
      } catch { done(null); }
    };
    v.onerror = () => done(null);
    v.src = u;
  });
}

/** Chuẩn bị thông tin cho một file trước khi gửi: loại, ngày chụp, kích thước, ảnh thu nhỏ và ảnh xem trước. */
async function prepareMedia(file) {
  const kind = kindOf(file);
  const out = { kind, takenAt: 0, width: 0, height: 0, duration: 0, thumb: null, preview: null };
  try {
    if (kind === 'video') {
      const v = await videoThumb(file);
      if (v) Object.assign(out, { thumb: v.blob, duration: v.durationMs, width: v.width, height: v.height });
      out.takenAt = (await mp4Time(file)) || file.lastModified || 0;
      return out;
    }
    if (kind === 'other') { out.takenAt = file.lastModified || 0; return out; }
    const src = kind === 'raw' ? await rawPreview(file) : file;
    out.takenAt = (await takenAt(file)) || (src && src !== file ? await takenAt(src) : 0) || file.lastModified || 0;
    if (!src) return out;
    let loaded;
    try { loaded = await loadImage(src); } catch { return out; } // ví dụ HEIC trên Chrome: không xem trước được
    const { img, url } = loaded;
    try {
      out.width = img.naturalWidth; out.height = img.naturalHeight;
      out.thumb = await drawScaled(img, 480, 0.8);
      // JPEG nhỏ thì xem thẳng file gốc, không cần bản xem trước.
      const small = kind === 'jpeg' && file.size <= 3e6 && Math.max(out.width, out.height) <= 2560;
      if (!small) out.preview = await drawScaled(img, 2048, 0.85);
    } finally { URL.revokeObjectURL(url); }
  } catch {}
  return out;
}
