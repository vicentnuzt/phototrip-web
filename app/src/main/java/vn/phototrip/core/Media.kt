package vn.phototrip.core

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

enum class Kind(val label: String) {
    JPEG("JPEG"),
    RAW("RAW"),
    HEIF("HEIF"),
    VIDEO("Video");

    companion object {
        fun of(name: String): Kind? = when (name.substringAfterLast('.', "").lowercase()) {
            "jpg", "jpeg" -> JPEG
            "raf", "cr2", "cr3", "crw", "nef", "nrw", "arw", "srf", "sr2", "rw2", "rwl",
            "orf", "ori", "dng", "pef", "srw", "x3f", "3fr", "iiq" -> RAW
            "hif", "heif", "heic" -> HEIF
            "mov", "mp4", "mts", "m2ts" -> VIDEO
            else -> null
        }
    }
}

/** Một file trên máy ảnh hoặc thẻ nhớ. */
data class SrcFile(
    /** Mã duy nhất trong nguồn: "m<handle>" (MTP) hoặc document id (thẻ nhớ). */
    val id: String,
    val name: String,
    /** Thư mục chứa file, ví dụ 100_FUJI. */
    val dir: String,
    val size: Long,
    /** Thời điểm chụp (ms), 0 nếu không rõ. */
    val time: Long,
    val kind: Kind,
    val handle: Int = 0,
    val uri: String? = null,
) {
    /** Khóa để nhớ file đã tải về. */
    val key: String get() = "$name|$size"
    val ext: String get() = name.substringAfterLast('.', "").lowercase()
}

/** Một tấm ảnh: gom các file cùng tên (DSCF0001.JPG + DSCF0001.RAF). Video luôn đứng riêng. */
class Shot(val id: String, val files: List<SrcFile>) {
    val time: Long = files.minOf { it.time }
    val main: SrcFile = files.firstOrNull { it.kind == Kind.JPEG }
        ?: files.firstOrNull { it.kind == Kind.HEIF }
        ?: files.firstOrNull { it.kind == Kind.RAW }
        ?: files.first()
    val isVideo: Boolean get() = main.kind == Kind.VIDEO
    val name: String get() = main.name.substringBeforeLast('.')
    val day: LocalDate? = dayOf(time)

    fun has(kind: Kind): Boolean = files.any { it.kind == kind }

    /** Nhãn ngắn trên ảnh thu nhỏ: JPG, RAF, JPG+RAF, MOV… */
    val label: String = files.map { it.ext.uppercase().replace("JPEG", "JPG") }.distinct().joinToString("+")

    companion object {
        fun dayOf(time: Long, zone: ZoneId = ZoneId.systemDefault()): LocalDate? =
            if (time <= 0L) null else Instant.ofEpochMilli(time).atZone(zone).toLocalDate()

        /** Gom file thành từng tấm, bỏ file trùng (cùng tên và dung lượng, ví dụ khi máy ghi 2 thẻ). */
        fun group(files: List<SrcFile>): List<Shot> {
            val seen = HashSet<String>()
            val map = LinkedHashMap<String, MutableList<SrcFile>>()
            for (f in files) {
                if (!seen.add(f.key)) continue
                val stem = f.name.substringBeforeLast('.').uppercase()
                val key = f.dir.uppercase() + "/" + stem + if (f.kind == Kind.VIDEO) ".v" else ""
                map.getOrPut(key) { ArrayList() }.add(f)
            }
            return map.map { (k, v) -> Shot(k, v.sortedBy { it.kind.ordinal }) }
                .sortedWith(compareBy<Shot> { it.time }.thenBy { it.name })
        }
    }
}
