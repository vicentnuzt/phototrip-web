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
/* Nhận dạng file theo nội dung (không tin đuôi file: ví dụ iPhone có thể đặt tên ".jpeg" cho ảnh RAW). */
async function sniff(file) {
  try {
    const b = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const str = (a, n) => String.fromCharCode(...b.subarray(a, a + n));
    if (b[0] === 0xFF && b[1] === 0xD8) return 'jpeg';
    if (str(0, 15) === 'FUJIFILMCCD-RAW') return 'raf';
    if (str(0, 2) === 'II' || str(0, 2) === 'MM') return 'tiff'; // DNG, NEF, CR2, ARW, RW2, ORF, PEF…
    if (str(4, 4) === 'ftyp') {
      const brand = str(8, 4);
      if (brand === 'crx ') return 'cr3';
      if (/^(heic|heix|hevc|mif1|msf1|avif)$/.test(brand)) return 'heif';
      return 'video';
    }
  } catch {}
  return null;
}
async function rawPreview(file) {
  const t = await sniff(file);
  if (t === 'raf') return rafPreview(file);
  if (t === 'tiff') return tiffPreview(file);
  return null;
}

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
/* Kích thước và hướng xoay của JPEG, đọc từ phần đầu file (không giải mã ảnh). */
async function jpegInfo(blob, size = 393216) {
  try {
    const v = new DataView(await blob.slice(0, size).arrayBuffer());
    if (v.getUint16(0) !== 0xFFD8) return null;
    const out = { width: 0, height: 0, orientation: 1, embedded: [] };
    for (let p = 2; p + 4 <= v.byteLength;) {
      if (v.getUint8(p) !== 0xFF) { p++; continue; }
      const m = v.getUint8(p + 1);
      if (m === 0xFF) { p++; continue; }
      if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { p += 2; continue; }
      if (m === 0xDA || m === 0xD9) break;
      const len = v.getUint16(p + 2);
      if (m === 0xE1 && p + 10 < v.byteLength && v.getUint32(p + 4) === 0x45786966) readExifBits(v, p + 10, out);
      if (m === 0xE2 && p + 8 < v.byteLength && v.getUint32(p + 4) === 0x4D504600) readMpf(v, p + 8, out);
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC && p + 9 <= v.byteLength) {
        out.height = v.getUint16(p + 5); out.width = v.getUint16(p + 7);
        break;
      }
      p += 2 + len;
    }
    // Phần đầu file quá dài (nhiều dữ liệu kèm theo): đọc thêm một lần.
    if (!out.width && size < blob.size && size < 4194304) return jpegInfo(blob, 4194304);
    return out;
  } catch { return null; }
}
/* Hướng xoay (0x0112) và ảnh thu nhỏ IFD1 trong EXIF. */
function readExifBits(v, t, out) {
  try {
    const le = v.getUint16(t) === 0x4949;
    const u16 = o => v.getUint16(t + o, le), u32 = o => v.getUint32(t + o, le);
    const ifd0 = u32(4);
    const n0 = u16(ifd0);
    for (let i = 0; i < n0; i++) { const e = ifd0 + 2 + i * 12; if (u16(e) === 0x0112) out.orientation = u16(e + 8) || 1; }
    const ifd1 = u32(ifd0 + 2 + n0 * 12);
    if (!ifd1 || t + ifd1 + 2 > v.byteLength) return;
    let off = 0, size = 0;
    for (let i = 0, n = u16(ifd1); i < n; i++) {
      const e = ifd1 + 2 + i * 12; if (t + e + 12 > v.byteLength) break;
      const tag = u16(e); if (tag === 0x0201) off = u32(e + 8); if (tag === 0x0202) size = u32(e + 8);
    }
    if (off && size) out.embedded.push({ offset: t + off, size, rotate: true });
  } catch {}
}
/* Ảnh xem trước lớn trong khối MPF (nhiều máy ảnh Fujifilm, Canon… có sẵn). */
function readMpf(v, t, out) {
  try {
    const le = v.getUint16(t) === 0x4949;
    const u16 = o => v.getUint16(t + o, le), u32 = o => v.getUint32(t + o, le);
    const ifd = u32(4);
    for (let i = 0, n = u16(ifd); i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (u16(e) !== 0xB002) continue;
      const count = u32(e + 4) / 16, base = u32(e + 8);
      for (let k = 1; k < count; k++) {
        const size = u32(base + k * 16 + 4), off = u32(base + k * 16 + 8);
        if (size > 1000 && off) out.embedded.push({ offset: t + off, size, rotate: false });
      }
    }
  } catch {}
}
function rotateCanvas(src, orientation) {
  const turn = orientation === 6 || orientation === 8;
  const c = document.createElement('canvas');
  c.width = turn ? src.height : src.width; c.height = turn ? src.width : src.height;
  const g = c.getContext('2d');
  if (orientation === 3) { g.translate(c.width, c.height); g.rotate(Math.PI); }
  if (orientation === 6) { g.translate(c.width, 0); g.rotate(Math.PI / 2); }
  if (orientation === 8) { g.translate(0, c.height); g.rotate(-Math.PI / 2); }
  g.drawImage(src, 0, 0);
  return c;
}
function toJpeg(src, max, quality) {
  const w0 = src.width || src.naturalWidth, h0 = src.height || src.naturalHeight;
  const r = Math.min(1, max / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w0 * r)); c.height = Math.max(1, Math.round(h0 * r));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(b => { c.width = c.height = 0; res(b); }, 'image/jpeg', quality));
}
function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob), img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}
/**
 * Giải mã ảnh ở kích thước nhỏ (tối đa `max` px) để không tốn bộ nhớ — quan trọng trên iPhone với ảnh 40 MP.
 * Trả về một nguồn vẽ được (ImageBitmap / canvas / img) đã xoay đúng chiều, hoặc null.
 */
async function decodeSmall(blob, max, info) {
  // 1. createImageBitmap có thu nhỏ ngay khi giải mã (Chrome, Safari 15+).
  if (window.createImageBitmap && info && info.width && info.height) {
    try {
      const s = Math.min(1, max / Math.max(info.width, info.height));
      const bmp = await createImageBitmap(blob, { resizeWidth: Math.max(1, Math.round(info.width * s)), resizeQuality: 'high', imageOrientation: 'from-image' });
      if (bmp.width > 0) {
        // Trình duyệt chưa xoay theo EXIF (ảnh dọc vẫn nằm ngang) thì tự xoay.
        if (info.orientation >= 5 && (bmp.width > bmp.height) === (info.width > info.height)) {
          const c = rotateCanvas(bmp, info.orientation); bmp.close && bmp.close();
          return { src: c, w: c.width, h: c.height, close: () => { c.width = c.height = 0; } };
        }
        return { src: bmp, w: bmp.width, h: bmp.height, close: () => bmp.close && bmp.close() };
      }
    } catch {}
  }
  // 2. Thẻ <img> (trình duyệt tự xoay theo EXIF).
  try {
    const { img, url } = await loadImage(blob);
    return { src: img, w: img.naturalWidth, h: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch {}
  return null;
}
/* Ảnh nhúng sẵn trong JPEG (MPF hoặc ảnh thu nhỏ EXIF), dùng khi trình duyệt không giải mã nổi ảnh gốc. */
async function embeddedPreview(file, info) {
  if (!info) return null;
  const list = info.embedded.filter(e => e.offset + e.size <= file.size).sort((a, b) => b.size - a.size);
  for (const e of list) {
    try {
      const part = file.slice(e.offset, e.offset + e.size, 'image/jpeg');
      const { img, url } = await loadImage(part);
      try {
        const src = e.rotate && info.orientation > 1 ? rotateCanvas(img, info.orientation) : img;
        return { thumb: await toJpeg(src, 480, 0.8), preview: e.size > 100000 ? await toJpeg(src, 2048, 0.85) : null };
      } finally { URL.revokeObjectURL(url); }
    } catch {}
  }
  return null;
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
  let kind = kindOf(file);
  // Đuôi file nói là ảnh thường nhưng nội dung là RAW (hoặc ngược lại): làm theo nội dung.
  if (kind === 'jpeg' || kind === 'heif' || kind === 'raw') {
    const t = await sniff(file);
    if (t === 'raf' || t === 'tiff' || t === 'cr3') kind = 'raw';
    else if (t === 'jpeg') kind = 'jpeg';
    else if (t === 'heif') kind = 'heif';
  }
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
    const info = await jpegInfo(src);
    if (info && info.width) {
      const turn = info.orientation >= 5;
      out.width = turn ? info.height : info.width; out.height = turn ? info.width : info.height;
    }
    const small = kind === 'jpeg' && file.size <= 3e6 && info && Math.max(info.width, info.height) <= 2560;
    const d = await decodeSmall(src, small ? 480 : 2048, info);
    if (d) {
      try {
        if (!out.width) { out.width = d.w; out.height = d.h; }
        // JPEG nhỏ thì xem thẳng file gốc, không cần bản xem trước.
        if (!small) out.preview = await toJpeg(d.src, 2048, 0.85);
        out.thumb = await toJpeg(d.src, 480, 0.8);
      } finally { d.close(); }
    }
    if (!out.thumb) {
      const e = await embeddedPreview(src, info);
      if (e) { out.thumb = e.thumb; out.preview = out.preview || e.preview; }
    }
  } catch {}
  return out;
}
