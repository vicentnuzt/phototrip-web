package vn.phototrip.source

import android.content.ContentResolver
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.system.Os
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import vn.phototrip.core.Kind
import vn.phototrip.core.Meta
import vn.phototrip.core.SrcFile
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executors

/** Thẻ nhớ, đầu đọc thẻ hoặc máy ảnh ở chế độ ổ đĩa, mở qua trình chọn thư mục của Android. */
class SafSource(
    private val cr: ContentResolver,
    val tree: Uri,
    override val title: String,
) : Source {

    /** Thẻ nhớ gắn trực tiếp đọc rất nhanh; nguồn khác (ví dụ máy ảnh qua MTP) chỉ đọc từng lệnh. */
    private val isLocal = tree.authority == "com.android.externalstorage.documents"
    private val executor = Executors.newFixedThreadPool(if (isLocal) 4 else 1) { r ->
        Thread(r, "saf").apply { isDaemon = true }
    }
    override val io: CoroutineDispatcher = executor.asCoroutineDispatcher()

    @Volatile
    private var opened = true
    override val isOpen: Boolean get() = opened

    override suspend fun list(progress: (List<SrcFile>) -> Unit): List<SrcFile> {
        val files = withContext(io) {
            val out = ArrayList<SrcFile>()
            walk(DocumentsContract.getTreeDocumentId(tree), "", 0, out)
            out
        }
        if (!isLocal || files.isEmpty()) return files
        // Giờ của file trên thẻ nhớ có thể lệch múi giờ, nên đọc lại ngày chụp trong EXIF.
        progress(files)
        return coroutineScope {
            files.chunked(64).map { chunk ->
                async(io) { chunk.map { f -> takenAt(f)?.let { f.copy(time = it) } ?: f } }
            }.awaitAll().flatten()
        }
    }

    private fun walk(docId: String, dirName: String, depth: Int, out: MutableList<SrcFile>) {
        if (depth > 6) return
        val uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId)
        val dirs = ArrayList<Pair<String, String>>()
        cr.query(uri, PROJECTION, null, null, null)?.use { c ->
            while (c.moveToNext()) {
                val id = c.getString(0) ?: continue
                val name = c.getString(1) ?: continue
                if (name.startsWith(".")) continue
                if (c.getString(2) == Document.MIME_TYPE_DIR) {
                    dirs += id to name
                    continue
                }
                val kind = Kind.of(name) ?: continue
                out += SrcFile(
                    id = id,
                    name = name,
                    dir = dirName,
                    size = if (c.isNull(3)) 0L else c.getLong(3),
                    time = if (c.isNull(4)) 0L else c.getLong(4),
                    kind = kind,
                    uri = DocumentsContract.buildDocumentUriUsingTree(tree, id).toString(),
                )
            }
        }
        for ((id, name) in dirs) walk(id, name, depth + 1, out)
    }

    /** Ngày chụp trong EXIF (ảnh) hoặc hộp mvhd (video). */
    private fun takenAt(f: SrcFile): Long? = runCatching {
        when (f.kind) {
            Kind.JPEG -> read(f, 0, DATE_HEAD)?.let { Meta.jpegExif(it)?.date }?.let { parseExifDate(it) }
            Kind.RAW -> {
                val head = read(f, 0, DATE_HEAD) ?: return null
                val date = if (Meta.isRaf(head)) {
                    val (off, _) = Meta.rafJpeg(head) ?: return null
                    read(f, off, DATE_HEAD)?.let { Meta.jpegExif(it)?.date }
                } else {
                    Meta.parseTiff(head, 0)?.date
                }
                date?.let { parseExifDate(it) }
            }
            Kind.VIDEO -> null // giờ trong video thường là giờ quốc tế, giữ giờ của file
            Kind.HEIF -> null
        }
    }.getOrNull()

    private fun uriOf(f: SrcFile): Uri = Uri.parse(f.uri)

    override fun read(f: SrcFile, offset: Long, len: Int): ByteArray? = runCatching {
        cr.openFileDescriptor(uriOf(f), "r")?.use { pfd ->
            val buf = ByteArray(len)
            var got = 0
            while (got < len) {
                val n = Os.pread(pfd.fileDescriptor, buf, got, len - got, offset + got)
                if (n <= 0) break
                got += n
            }
            if (got <= 0) null else if (got < len) buf.copyOf(got) else buf
        }
    }.getOrNull()

    override fun readAll(f: SrcFile): ByteArray? {
        if (f.size > MAX_READ_ALL) return null
        return runCatching { cr.openInputStream(uriOf(f))?.use { it.readBytes() } }.getOrNull()
    }

    override fun videoFrame(f: SrcFile, maxSide: Int): Bitmap? = runCatching {
        cr.openFileDescriptor(uriOf(f), "r")?.use { pfd ->
            val r = MediaMetadataRetriever()
            try {
                r.setDataSource(pfd.fileDescriptor)
                r.getScaledFrameAtTime(500_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, maxSide, maxSide)
            } finally {
                r.release()
            }
        }
    }.getOrNull()

    /** Thời lượng video (ms). */
    fun videoDuration(f: SrcFile): Long? = runCatching {
        cr.openFileDescriptor(uriOf(f), "r")?.use { pfd ->
            val r = MediaMetadataRetriever()
            try {
                r.setDataSource(pfd.fileDescriptor)
                r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
            } finally {
                r.release()
            }
        }
    }.getOrNull()

    override fun copyTo(f: SrcFile, out: ParcelFileDescriptor): Boolean {
        val input = cr.openFileDescriptor(uriOf(f), "r") ?: return false
        input.use {
            val buf = ByteArray(1 shl 20)
            while (true) {
                val n = Os.read(input.fileDescriptor, buf, 0, buf.size)
                if (n <= 0) break
                var w = 0
                while (w < n) w += Os.write(out.fileDescriptor, buf, w, n - w)
            }
        }
        return true
    }

    override fun close() {
        opened = false
        executor.shutdown()
    }

    companion object {
        private const val DATE_HEAD = 64 * 1024
        private const val MAX_READ_ALL = 96L shl 20

        private val PROJECTION = arrayOf(
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
            Document.COLUMN_SIZE,
            Document.COLUMN_LAST_MODIFIED,
        )

        private val EXIF_DATE = DateTimeFormatter.ofPattern("yyyy:MM:dd HH:mm:ss")

        fun parseExifDate(s: String): Long? = runCatching {
            LocalDateTime.parse(s.take(19), EXIF_DATE).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
        }.getOrNull()
    }
}
