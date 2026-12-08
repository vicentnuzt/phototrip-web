package vn.phototrip.core

/**
 * Đọc thông tin ảnh/video từ vài KB đầu file (không cần đọc cả file):
 * EXIF trong JPEG, cấu trúc TIFF của file RAW, header RAF của Fujifilm, và hộp mvhd của MP4/MOV.
 * Chỉ dùng Kotlin thuần để chạy được cả trên máy tính khi kiểm thử.
 */
class Exif {
    var orientation = 1
    var make: String? = null
    var model: String? = null
    var lens: String? = null
    var date: String? = null          // "2026:12:25 09:30:00"
    var exposure: Double? = null      // giây
    var fNumber: Double? = null
    var iso: Int? = null
    var focal: Double? = null         // mm
    var width = 0
    var height = 0

    /** Ảnh thu nhỏ trong IFD1, vị trí tính từ đầu mảng byte / đầu file. */
    var thumbOffset = -1L
    var thumbLength = 0L

    /** Các ảnh JPEG nhúng trong file RAW: (vị trí, độ dài) tính từ đầu file. */
    val previews = ArrayList<Pair<Long, Long>>()
}

data class VideoInfo(val durationMs: Long?, val createdMs: Long?)

object Meta {
    /** Số byte đầu file JPEG đủ chứa toàn bộ đoạn EXIF (APP1 tối đa 64 KB). */
    const val JPEG_HEAD = 72 * 1024
    const val RAW_HEAD = 256 * 1024

    private const val MAX_PREVIEWS = 16

    fun isRaf(b: ByteArray): Boolean = startsWith(b, "FUJIFILMCCD-RAW")

    /** Vị trí và độ dài ảnh JPEG nhúng trong file RAF (byte 84..91 của header). */
    fun rafJpeg(header: ByteArray): Pair<Long, Long>? {
        if (!isRaf(header) || header.size < 92) return null
        val off = u32(header, 84, false) ?: return null
        val len = u32(header, 88, false) ?: return null
        return if (off > 0 && len > 0) off to len else null
    }

    /** Tìm đoạn APP1 "Exif" trong JPEG rồi đọc. */
    fun jpegExif(b: ByteArray): Exif? {
        if (b.size < 4 || (b[0].toInt() and 0xFF) != 0xFF || (b[1].toInt() and 0xFF) != 0xD8) return null
        var i = 2
        while (i + 4 <= b.size) {
            if ((b[i].toInt() and 0xFF) != 0xFF) return null
            val marker = b[i + 1].toInt() and 0xFF
            when {
                marker == 0xFF -> { i++; continue }               // byte đệm
                marker == 0xD8 || marker == 0x01 || marker in 0xD0..0xD7 -> { i += 2; continue }
                marker == 0xDA || marker == 0xD9 -> return null    // tới phần dữ liệu ảnh
            }
            val len = u16(b, i + 2, false) ?: return null
            if (marker == 0xE1 && startsWith(b, "Exif\u0000\u0000", i + 4)) {
                return parseTiff(b, i + 10)
            }
            i += 2 + len
        }
        return null
    }

    /** Bytes ảnh thu nhỏ (JPEG) trong IFD1 nếu nằm trọn trong mảng. */
    fun thumbBytes(b: ByteArray, exif: Exif): ByteArray? {
        val off = exif.thumbOffset
        val len = exif.thumbLength
        if (off < 0 || len < 100 || off + len > b.size) return null
        val start = off.toInt()
        if ((b[start].toInt() and 0xFF) != 0xFF || (b[start + 1].toInt() and 0xFF) != 0xD8) return null
        return b.copyOfRange(start, (off + len).toInt())
    }

    /**
     * Đọc cấu trúc TIFF bắt đầu tại [start] (EXIF trong JPEG, hoặc cả file RAW khi start = 0).
     * Vị trí trong kết quả tính theo chỉ số của mảng [b].
     */
    fun parseTiff(b: ByteArray, start: Int): Exif? {
        if (start + 8 > b.size) return null
        val le = when {
            b[start] == 'I'.code.toByte() && b[start + 1] == 'I'.code.toByte() -> true
            b[start] == 'M'.code.toByte() && b[start + 1] == 'M'.code.toByte() -> false
            else -> return null
        }
        val ifd0 = u32(b, start + 4, le) ?: return null
        val r = TiffReader(b, start, le)
        val ex = Exif()
        val next = r.readIfd(ifd0, ex, Where.IFD0, depth = 0)
        if (next != null && next > 0) r.readIfd(next, ex, Where.IFD1, depth = 0)
        return ex
    }

    /** Đọc thời lượng và ngày quay của MP4/MOV bằng cách duyệt các hộp ở cấp ngoài cùng. */
    fun mp4Info(size: Long, read: (Long, Int) -> ByteArray?): VideoInfo? {
        var off = 0L
        var guard = 0
        while (off + 8 <= size && guard++ < 64) {
            val h = read(off, 16) ?: return null
            if (h.size < 8) return null
            var boxSize = u32(h, 0, false) ?: return null
            val type = String(h, 4, 4, Charsets.ISO_8859_1)
            var hdr = 8
            if (boxSize == 1L) {
                if (h.size < 16) return null
                boxSize = u64(h, 8, false) ?: return null
                hdr = 16
            } else if (boxSize == 0L) {
                boxSize = size - off
            }
            if (boxSize < hdr) return null
            if (type == "moov") {
                val m = read(off + hdr, minOf(boxSize - hdr, 256L * 1024).toInt()) ?: return null
                return mvhd(m)
            }
            off += boxSize
        }
        return null
    }

    private fun mvhd(m: ByteArray): VideoInfo? {
        var p = 0
        while (p + 8 <= m.size) {
            val size = u32(m, p, false) ?: return null
            val type = String(m, p + 4, 4, Charsets.ISO_8859_1)
            if (type == "mvhd") {
                val v = m.getOrNull(p + 8)?.toInt() ?: return null
                val created: Long?
                val scale: Long?
                val dur: Long?
                if (v == 1) {
                    created = u64(m, p + 12, false)
                    scale = u32(m, p + 28, false)
                    dur = u64(m, p + 32, false)
                } else {
                    created = u32(m, p + 12, false)
                    scale = u32(m, p + 20, false)
                    dur = u32(m, p + 24, false)
                }
                val durationMs = if (scale != null && scale > 0 && dur != null) dur * 1000 / scale else null
                // Giây tính từ 01/01/1904.
                val createdMs = created?.takeIf { it > 2_082_844_800L }?.let { (it - 2_082_844_800L) * 1000 }
                return VideoInfo(durationMs, createdMs)
            }
            if (size < 8) return null
            p += size.toInt()
        }
        return null
    }

    // ---------- đọc số ----------

    internal fun u16(b: ByteArray, i: Int, le: Boolean): Int? {
        if (i < 0 || i + 2 > b.size) return null
        val a = b[i].toInt() and 0xFF
        val c = b[i + 1].toInt() and 0xFF
        return if (le) a or (c shl 8) else (a shl 8) or c
    }

    internal fun u32(b: ByteArray, i: Int, le: Boolean): Long? {
        if (i < 0 || i + 4 > b.size) return null
        var v = 0L
        for (k in 0 until 4) {
            val byte = (b[if (le) i + 3 - k else i + k].toLong() and 0xFF)
            v = (v shl 8) or byte
        }
        return v
    }

    internal fun u64(b: ByteArray, i: Int, le: Boolean): Long? {
        if (i < 0 || i + 8 > b.size) return null
        var v = 0L
        for (k in 0 until 8) {
            val byte = (b[if (le) i + 7 - k else i + k].toLong() and 0xFF)
            v = (v shl 8) or byte
        }
        return v
    }

    private fun startsWith(b: ByteArray, s: String, at: Int = 0): Boolean {
        if (at + s.length > b.size) return false
        for (k in s.indices) if (b[at + k] != s[k].code.toByte()) return false
        return true
    }

    private enum class Where { IFD0, IFD1, EXIF, SUB }

    private class TiffReader(val b: ByteArray, val base: Int, val le: Boolean) {

        private fun typeSize(t: Int) = when (t) {
            1, 2, 6, 7 -> 1
            3, 8 -> 2
            4, 9, 11, 13 -> 4
            5, 10, 12 -> 8
            else -> 0
        }

        /** Đọc một IFD, trả về vị trí IFD kế tiếp (tương đối so với base). */
        fun readIfd(offset: Long, ex: Exif, where: Where, depth: Int): Long? {
            if (depth > 3) return null
            val at = base + offset
            if (offset <= 0 || at + 2 > b.size) return null
            val n = u16(b, at.toInt(), le) ?: return null
            if (n == 0 || n > 1000) return null
            var stripOffset: Long? = null
            var stripLength: Long? = null
            var jpegOffset: Long? = null
            var jpegLength: Long? = null
            var compression = 0
            for (k in 0 until n) {
                val e = at.toInt() + 2 + k * 12
                if (e + 12 > b.size) break
                val tag = u16(b, e, le) ?: break
                val type = u16(b, e + 2, le) ?: break
                val count = u32(b, e + 4, le) ?: break
                val size = typeSize(type) * count
                val valueAt: Int = if (size in 1..4) {
                    e + 8
                } else {
                    val p = (u32(b, e + 8, le) ?: continue) + base
                    if (p > Int.MAX_VALUE) continue
                    p.toInt()
                }
                when (tag) {
                    0x010F -> if (where == Where.IFD0) ex.make = ascii(valueAt, count)
                    0x0110 -> if (where == Where.IFD0) ex.model = ascii(valueAt, count)
                    0x0112 -> if (where == Where.IFD0) ex.orientation = int(valueAt, type) ?: 1
                    0x0103 -> compression = int(valueAt, type) ?: 0
                    0x0111 -> if (count == 1L) stripOffset = int(valueAt, type)?.toLong()
                    0x0117 -> if (count == 1L) stripLength = int(valueAt, type)?.toLong()
                    0x0201 -> jpegOffset = int(valueAt, type)?.toLong()
                    0x0202 -> jpegLength = int(valueAt, type)?.toLong()
                    0x002E -> if (where == Where.IFD0 && type == 7) addPreview(ex, (valueAt - base).toLong(), count)
                    0x8769 -> if (where == Where.IFD0) int(valueAt, type)?.let { readIfd(it.toLong(), ex, Where.EXIF, depth + 1) }
                    0x014A -> if (where == Where.IFD0) {
                        for (s in 0 until minOf(count, 8L).toInt()) {
                            val sub = u32(b, valueAt + s * 4, le) ?: break
                            readIfd(sub, ex, Where.SUB, depth + 1)
                        }
                    }
                    0x9003 -> if (where == Where.EXIF) ex.date = ascii(valueAt, count)
                    0x829A -> if (where == Where.EXIF) ex.exposure = rational(valueAt)
                    0x829D -> if (where == Where.EXIF) ex.fNumber = rational(valueAt)
                    0x8827 -> if (where == Where.EXIF) ex.iso = int(valueAt, type)
                    0x920A -> if (where == Where.EXIF) ex.focal = rational(valueAt)
                    0xA434 -> if (where == Where.EXIF) ex.lens = ascii(valueAt, count)
                    0xA002 -> if (where == Where.EXIF) ex.width = int(valueAt, type) ?: 0
                    0xA003 -> if (where == Where.EXIF) ex.height = int(valueAt, type) ?: 0
                }
            }
            val jo = jpegOffset
            val jl = jpegLength
            if (jo != null && jl != null && jo > 0 && jl > 0) {
                if (where == Where.IFD1) {
                    ex.thumbOffset = base + jo
                    ex.thumbLength = jl
                }
                addPreview(ex, jo, jl)
            }
            val so = stripOffset
            val sl = stripLength
            if ((compression == 6 || compression == 7) && so != null && sl != null && so > 0 && sl > 0) {
                addPreview(ex, so, sl)
            }
            val nextAt = at.toInt() + 2 + n * 12
            return u32(b, nextAt, le)
        }

        private fun addPreview(ex: Exif, offset: Long, length: Long) {
            if (ex.previews.size < MAX_PREVIEWS && offset > 0 && length > 0) ex.previews += (base + offset) to length
        }

        private fun int(at: Int, type: Int): Int? = when (type) {
            1, 7 -> b.getOrNull(at)?.toInt()?.and(0xFF)
            3, 8 -> u16(b, at, le)
            4, 9, 13 -> u32(b, at, le)?.toInt()
            else -> null
        }

        private fun rational(at: Int): Double? {
            val num = u32(b, at, le) ?: return null
            val den = u32(b, at + 4, le) ?: return null
            return if (den == 0L) null else num.toDouble() / den
        }

        private fun ascii(at: Int, count: Long): String? {
            if (at < 0 || count <= 0 || at >= b.size) return null
            val end = minOf(b.size.toLong(), at + count).toInt()
            return String(b, at, end - at, Charsets.ISO_8859_1).trim { it <= ' ' }.ifEmpty { null }
        }
    }
}
