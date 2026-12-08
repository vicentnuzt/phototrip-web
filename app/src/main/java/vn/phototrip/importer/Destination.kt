package vn.phototrip.importer

import android.content.ContentResolver
import android.content.ContentValues
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import vn.phototrip.core.Kind
import vn.phototrip.core.SrcFile

/** File đang được ghi. */
class Target(val uri: Uri, val pfd: ParcelFileDescriptor, val mime: String)

/** Nơi lưu ảnh tải về. */
interface Destination {
    /** Mô tả nơi lưu của thư mục con [sub], ví dụ "Bộ sưu tập › DCIM/PhotoTrip/2026-12-25". */
    fun describe(sub: String?): String

    /** Đã có file cùng tên và cùng dung lượng chưa. */
    fun exists(sub: String?, f: SrcFile): Boolean

    fun create(sub: String?, f: SrcFile): Target
    fun finish(t: Target)
    fun abort(t: Target)

    companion object {
        const val GALLERY_DIR = "DCIM/PhotoTrip"
        const val DOWNLOAD_DIR = "Download/PhotoTrip"

        fun create(cr: ContentResolver, s: DestSettings): Destination =
            if (s.mode == DestMode.FOLDER && s.folder != null) {
                FolderDest(cr, s.folder, s.folderName ?: "Thư mục đã chọn")
            } else {
                GalleryDest(cr)
            }

        fun mimeOf(f: SrcFile): String? = MimeTypeMap.getSingleton().getMimeTypeFromExtension(f.ext)

        fun sameSize(expected: Long, actual: Long): Boolean =
            expected <= 0 || expected >= 0xFFFFFFFFL || expected == actual

        /** Bỏ ký tự không hợp lệ trong tên thư mục. */
        fun safeName(s: String): String =
            s.replace(Regex("[\\\\/:*?\"<>|]"), "-").replace(Regex("\\s+"), " ").trim().trim('.')
    }
}

/** Lưu vào Bộ sưu tập (DCIM/PhotoTrip), ảnh hiện ngay trong app Bộ sưu tập / Google Photos. */
class GalleryDest(private val cr: ContentResolver) : Destination {

    private fun rel(base: String, sub: String?) = if (sub.isNullOrBlank()) "$base/" else "$base/$sub/"

    override fun describe(sub: String?) = "Bộ sưu tập › " + rel(Destination.GALLERY_DIR, sub).trimEnd('/')

    override fun exists(sub: String?, f: SrcFile): Boolean {
        val files = MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL)
        val sel = "${MediaStore.MediaColumns.RELATIVE_PATH} IN (?, ?) AND ${MediaStore.MediaColumns.DISPLAY_NAME} = ?"
        val args = arrayOf(rel(Destination.GALLERY_DIR, sub), rel(Destination.DOWNLOAD_DIR, sub), f.name)
        cr.query(files, arrayOf(MediaStore.MediaColumns.SIZE), sel, args, null)?.use { c ->
            while (c.moveToNext()) {
                if (Destination.sameSize(f.size, c.getLong(0))) return true
            }
        }
        return false
    }

    override fun create(sub: String?, f: SrcFile): Target {
        val mime = Destination.mimeOf(f)
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, f.name)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
            if (f.time > 0) put(MediaStore.MediaColumns.DATE_TAKEN, f.time)
        }
        val collection = when {
            mime == null -> null
            f.kind == Kind.VIDEO && mime.startsWith("video/") ->
                MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            mime.startsWith("image/") ->
                MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            else -> null
        }
        val usedMime = mime ?: "application/octet-stream"
        values.put(MediaStore.MediaColumns.MIME_TYPE, usedMime)
        val inserted: Uri? = if (collection != null) {
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, rel(Destination.GALLERY_DIR, sub))
            runCatching { cr.insert(collection, values) }.getOrNull()
        } else {
            null
        }
        // Định dạng Bộ sưu tập không nhận (một số file RAW): lưu vào Download/PhotoTrip.
        val uri: Uri = inserted ?: run {
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, rel(Destination.DOWNLOAD_DIR, sub))
            cr.insert(MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
        } ?: error("Không tạo được file ${f.name}")
        val pfd = runCatching { cr.openFileDescriptor(uri, "w") }.getOrNull()
        if (pfd == null) {
            runCatching { cr.delete(uri, null, null) }
            error("Không ghi được file ${f.name}")
        }
        return Target(uri, pfd, usedMime)
    }

    override fun finish(t: Target) {
        runCatching { t.pfd.close() }
        val values = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
        cr.update(t.uri, values, null, null)
    }

    override fun abort(t: Target) {
        runCatching { t.pfd.close() }
        runCatching { cr.delete(t.uri, null, null) }
    }
}

/** Lưu vào thư mục tự chọn (bộ nhớ tablet, thẻ nhớ, ổ USB…). */
class FolderDest(
    private val cr: ContentResolver,
    private val tree: Uri,
    private val name: String,
) : Destination {

    private val root = DocumentsContract.getTreeDocumentId(tree)
    private val dirs = HashMap<String, String>()
    private val listing = HashMap<String, MutableMap<String, Long>>()

    override fun describe(sub: String?) = if (sub.isNullOrBlank()) name else "$name › $sub"

    private fun docUri(id: String) = DocumentsContract.buildDocumentUriUsingTree(tree, id)

    private fun children(parent: String): List<Triple<String, String, Pair<String, Long>>> {
        val out = ArrayList<Triple<String, String, Pair<String, Long>>>()
        val uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
        val proj = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE)
        cr.query(uri, proj, null, null, null)?.use { c ->
            while (c.moveToNext()) {
                val id = c.getString(0) ?: continue
                out += Triple(id, c.getString(1) ?: "", (c.getString(2) ?: "") to (if (c.isNull(3)) 0L else c.getLong(3)))
            }
        }
        return out
    }

    private fun dirFor(sub: String?): String {
        if (sub.isNullOrBlank()) return root
        dirs[sub]?.let { return it }
        val found = children(root).firstOrNull { it.third.first == Document.MIME_TYPE_DIR && it.second == sub }?.first
        val id = found ?: DocumentsContract.createDocument(cr, docUri(root), Document.MIME_TYPE_DIR, sub)
            ?.let { DocumentsContract.getDocumentId(it) }
            ?: error("Không tạo được thư mục $sub")
        dirs[sub] = id
        return id
    }

    private fun filesIn(dir: String): MutableMap<String, Long> = listing.getOrPut(dir) {
        children(dir).filter { it.third.first != Document.MIME_TYPE_DIR }
            .associate { it.second to it.third.second }.toMutableMap()
    }

    override fun exists(sub: String?, f: SrcFile): Boolean {
        val size = filesIn(dirFor(sub))[f.name] ?: return false
        return Destination.sameSize(f.size, size)
    }

    override fun create(sub: String?, f: SrcFile): Target {
        val dir = dirFor(sub)
        // octet-stream để hệ thống giữ nguyên tên file (không tự thêm đuôi).
        val uri = DocumentsContract.createDocument(cr, docUri(dir), "application/octet-stream", f.name)
            ?: error("Không tạo được file ${f.name}")
        val pfd = runCatching { cr.openFileDescriptor(uri, "w") }.getOrNull()
        if (pfd == null) {
            runCatching { DocumentsContract.deleteDocument(cr, uri) }
            error("Không ghi được file ${f.name}")
        }
        filesIn(dir)[f.name] = f.size
        return Target(uri, pfd, "application/octet-stream")
    }

    override fun finish(t: Target) {
        runCatching { t.pfd.close() }
    }

    override fun abort(t: Target) {
        runCatching { t.pfd.close() }
        runCatching { DocumentsContract.deleteDocument(cr, t.uri) }
    }
}
