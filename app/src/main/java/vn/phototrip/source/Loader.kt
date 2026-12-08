package vn.phototrip.source

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import vn.phototrip.core.Exif
import vn.phototrip.core.Kind
import vn.phototrip.core.Meta
import vn.phototrip.core.Shot
import vn.phototrip.core.SrcFile
import vn.phototrip.core.VideoInfo
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.max

data class Details(val exif: Exif?, val video: VideoInfo?)

/**
 * Tải ảnh thu nhỏ, ảnh xem lớn và thông số chụp của từng tấm.
 * Chỉ đọc phần đầu file (EXIF chứa sẵn ảnh thu nhỏ), nên không phải chép cả file từ máy ảnh.
 */
class Loader(private val src: Source) {

    private val cache = object : LruCache<String, ImageBitmap>(64 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ImageBitmap): Int = value.width * value.height * 4
    }
    private val exifs = ConcurrentHashMap<String, Exif>()
    private val failed: MutableSet<String> = ConcurrentHashMap.newKeySet()

    fun cached(shot: Shot): ImageBitmap? = cache.get(shot.id)

    suspend fun thumb(shot: Shot): ImageBitmap? {
        cache.get(shot.id)?.let { return it }
        if (shot.id in failed) return null
        val bmp = try {
            loadThumb(shot.main)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            null
        }
        if (bmp == null) {
            failed += shot.id
            return null
        }
        return bmp.asImageBitmap().also { cache.put(shot.id, it) }
    }

    /** Ảnh lớn để xem trước. Video trả về null (dùng ảnh thu nhỏ). */
    suspend fun preview(shot: Shot, maxSide: Int = PREVIEW): ImageBitmap? {
        val f = shot.main
        return try {
            when (f.kind) {
                Kind.JPEG, Kind.HEIF -> {
                    val bytes = withContext(src.io) { src.readAll(f) } ?: return null
                    withContext(Dispatchers.Default) { Images.decodeAuto(bytes, maxSide) }
                }
                Kind.RAW -> {
                    val raw = withContext(src.io) { rawInfo(f) } ?: return null
                    val best = raw.previews.maxByOrNull { it.second } ?: return null
                    if (best.second > MAX_PREVIEW_BYTES) return null
                    val bytes = withContext(src.io) { src.read(f, best.first, best.second.toInt()) } ?: return null
                    withContext(Dispatchers.Default) {
                        val bmp = Images.decodeAuto(bytes, maxSide)
                        // Ảnh JPEG nhúng trong RAW (Nikon, Canon…) thường không có EXIF xoay ảnh riêng.
                        if (bmp != null && Meta.jpegExif(bytes) == null) {
                            Images.rotate(bmp, raw.container?.orientation ?: 1)
                        } else {
                            bmp
                        }
                    }
                }
                Kind.VIDEO -> null
            }?.asImageBitmap()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            null
        }
    }

    /** Thông số chụp (ảnh) hoặc thời lượng (video). */
    suspend fun details(shot: Shot): Details {
        val f = shot.main
        return try {
            if (f.kind == Kind.VIDEO) {
                val info = withContext(src.io) {
                    if (src is SafSource) {
                        VideoInfo(src.videoDuration(f), null)
                    } else {
                        Meta.mp4Info(f.size) { o, l -> src.read(f, o, l) }
                    }
                }
                Details(null, info)
            } else {
                exifs[f.id] ?: withContext(src.io) { headThumb(f) }
                Details(exifs[f.id], null)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            Details(exifs[f.id], null)
        }
    }

    // ---------------------------------------------------------------

    private suspend fun loadThumb(f: SrcFile): Bitmap? {
        val head = withContext(src.io) { headThumb(f) }
        val orientation = head?.second ?: exifs[f.id]?.orientation ?: 1
        if (head?.first != null) {
            withContext(Dispatchers.Default) { Images.decodeSampled(head.first!!, THUMB, orientation) }?.let { return it }
        }
        withContext(src.io) { src.cameraThumb(f) }?.let { bytes ->
            withContext(Dispatchers.Default) { Images.decodeSampled(bytes, THUMB, orientation) }?.let { return it }
        }
        if (f.kind == Kind.VIDEO) return withContext(src.io) { src.videoFrame(f, THUMB) }
        // Thẻ nhớ trên máy: đọc cả file khi không có ảnh thu nhỏ.
        if (src is SafSource && f.kind != Kind.RAW && f.size in 1..MAX_THUMB_FULL) {
            val bytes = withContext(src.io) { src.readAll(f) } ?: return null
            return withContext(Dispatchers.Default) { Images.decodeAuto(bytes, THUMB) }
        }
        return null
    }

    /** Ảnh thu nhỏ trong phần đầu file và hướng xoay ảnh. Đồng thời lưu lại EXIF. Gọi trên src.io. */
    private fun headThumb(f: SrcFile): Pair<ByteArray?, Int>? {
        when (f.kind) {
            Kind.JPEG -> {
                val head = src.read(f, 0, Meta.JPEG_HEAD) ?: return null
                val ex = Meta.jpegExif(head) ?: return null
                exifs[f.id] = ex
                return Meta.thumbBytes(head, ex) to ex.orientation
            }
            Kind.RAW -> {
                val raw = rawInfo(f) ?: return null
                raw.container?.let { exifs[f.id] = it }
                val small = raw.previews.minByOrNull { it.second } ?: return null
                if (small.second <= MAX_THUMB_PREVIEW) {
                    // Ảnh nhúng nhỏ: đọc cả ảnh làm ảnh thu nhỏ.
                    val bytes = src.read(f, small.first, small.second.toInt()) ?: return null
                    val inner = Meta.jpegExif(bytes)
                    if (raw.container == null && inner != null) exifs[f.id] = inner
                    return bytes to (raw.container?.orientation ?: inner?.orientation ?: 1)
                }
                // Ảnh nhúng lớn (RAF): lấy ảnh thu nhỏ trong EXIF của nó.
                val head = src.read(f, small.first, Meta.JPEG_HEAD) ?: return null
                val inner = Meta.jpegExif(head) ?: return null
                if (raw.container == null) exifs[f.id] = inner
                val orientation = raw.container?.orientation?.takeIf { it != 1 } ?: inner.orientation
                return Meta.thumbBytes(head, inner) to orientation
            }
            else -> return null
        }
    }

    private class RawInfo(val previews: List<Pair<Long, Long>>, val container: Exif?)

    private fun rawInfo(f: SrcFile): RawInfo? {
        val head = src.read(f, 0, Meta.RAW_HEAD) ?: return null
        if (Meta.isRaf(head)) {
            val jpeg = Meta.rafJpeg(head) ?: return null
            return RawInfo(listOf(jpeg), null)
        }
        val ex = Meta.parseTiff(head, 0) ?: return null
        val previews = ex.previews.filter { it.second > 2048 }
        return if (previews.isEmpty()) null else RawInfo(previews, ex)
    }

    companion object {
        const val THUMB = 360
        const val PREVIEW = 2048
        private const val MAX_THUMB_PREVIEW = 512L * 1024
        private const val MAX_THUMB_FULL = 40L shl 20
        private const val MAX_PREVIEW_BYTES = 64L shl 20
    }
}

object Images {
    /** Giải mã nhanh có thu nhỏ, rồi xoay theo [orientation] (EXIF). */
    fun decodeSampled(bytes: ByteArray, maxSide: Int, orientation: Int): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val bmp = BitmapFactory.decodeByteArray(
            bytes, 0, bytes.size,
            BitmapFactory.Options().apply { inSampleSize = sample(max(bounds.outWidth, bounds.outHeight), maxSide) },
        ) ?: return null
        return rotate(bmp, orientation)
    }

    /** Giải mã ảnh đầy đủ (tự xoay theo EXIF bên trong ảnh). */
    fun decodeAuto(bytes: ByteArray, maxSide: Int): Bitmap? = try {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { decoder, info, _ ->
            decoder.setTargetSampleSize(sample(max(info.size.width, info.size.height), maxSide))
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }
    } catch (e: Exception) {
        decodeSampled(bytes, maxSide, 1)
    }

    fun rotate(bmp: Bitmap, orientation: Int): Bitmap {
        val degrees = when (orientation) {
            3 -> 180f
            6 -> 90f
            8 -> 270f
            else -> return bmp
        }
        val m = Matrix().apply { postRotate(degrees) }
        return Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, m, true)
    }

    private fun sample(side: Int, maxSide: Int): Int {
        var s = 1
        while (side / (s * 2) >= maxSide) s *= 2
        return s
    }
}
