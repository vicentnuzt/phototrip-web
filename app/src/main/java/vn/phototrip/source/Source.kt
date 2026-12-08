package vn.phototrip.source

import android.graphics.Bitmap
import android.os.ParcelFileDescriptor
import kotlinx.coroutines.CoroutineDispatcher
import vn.phototrip.core.SrcFile

/** Nơi chứa ảnh cần tải về: máy ảnh cắm qua USB (MTP/PTP) hoặc thẻ nhớ / đầu đọc thẻ. */
interface Source {
    /** Tên hiển thị, ví dụ "FUJIFILM X-T5" hoặc "Thẻ nhớ". */
    val title: String

    /** Còn kết nối không (máy ảnh bị rút ra thì false). */
    val isOpen: Boolean

    /** Mọi lệnh đọc phải chạy trên dispatcher này (máy ảnh chỉ xử lý một lệnh mỗi lúc). */
    val io: CoroutineDispatcher

    /** Liệt kê ảnh/video. [progress] nhận danh sách tạm trong lúc quét. */
    suspend fun list(progress: (List<SrcFile>) -> Unit): List<SrcFile>

    /** Đọc [len] byte từ vị trí [offset]. Gọi trên [io]. */
    fun read(f: SrcFile, offset: Long, len: Int): ByteArray?

    /** Đọc cả file (chỉ dùng cho file nhỏ, ví dụ JPEG để xem lớn). Gọi trên [io]. */
    fun readAll(f: SrcFile): ByteArray?

    /** Ảnh thu nhỏ do máy ảnh cung cấp (chỉ có với MTP/PTP). */
    fun cameraThumb(f: SrcFile): ByteArray? = null

    /** Khung hình đầu của video (chỉ với thẻ nhớ). */
    fun videoFrame(f: SrcFile, maxSide: Int): Bitmap? = null

    /** Chép cả file vào [out]. Gọi trên [io]. */
    fun copyTo(f: SrcFile, out: ParcelFileDescriptor): Boolean

    fun close()
}
