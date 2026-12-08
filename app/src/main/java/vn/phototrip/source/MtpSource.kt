package vn.phototrip.source

import android.content.Context
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbManager
import android.mtp.MtpConstants
import android.mtp.MtpDevice
import android.os.ParcelFileDescriptor
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext
import vn.phototrip.core.Kind
import vn.phototrip.core.SrcFile
import java.util.concurrent.Executors

/**
 * Đọc ảnh thẳng từ máy ảnh qua giao thức PTP/MTP (chế độ mặc định khi cắm cáp USB),
 * không cần chọn thư mục. Máy ảnh lấy ảnh thu nhỏ có sẵn nên danh sách hiện rất nhanh.
 */
class MtpSource private constructor(
    private val device: MtpDevice,
    override val title: String,
    /** Tên thiết bị USB, dùng để biết khi nào máy ảnh bị rút ra. */
    val deviceName: String,
) : Source {

    private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "mtp").apply { isDaemon = true } }
    override val io: CoroutineDispatcher = executor.asCoroutineDispatcher()

    private val canPartial: Boolean =
        device.deviceInfo?.isOperationSupported(MtpConstants.OPERATION_GET_PARTIAL_OBJECT) ?: false
    private val canThumb: Boolean =
        device.deviceInfo?.isOperationSupported(MtpConstants.OPERATION_GET_THUMB) ?: true

    @Volatile
    private var closed = false

    override val isOpen: Boolean get() = !closed

    override suspend fun list(progress: (List<SrcFile>) -> Unit): List<SrcFile> {
        val out = ArrayList<SrcFile>()
        val seen = HashSet<Int>()
        val storages = withContext(io) { device.storageIds } ?: return out

        suspend fun walk(storage: Int, parent: Int, dirName: String, depth: Int) {
            if (depth > 6 || closed) return
            val handles = withContext(io) { device.getObjectHandles(storage, 0, parent) } ?: return
            // Đọc từng nhóm nhỏ để ảnh thu nhỏ vẫn tải xen kẽ trong lúc quét.
            for (chunk in handles.toList().chunked(40)) {
                val infos = withContext(io) {
                    chunk.mapNotNull { h -> if (seen.add(h) && !closed) device.getObjectInfo(h) else null }
                }
                val folders = ArrayList<Pair<Int, String>>()
                for (info in infos) {
                    val name = info.name ?: continue
                    if (name.startsWith(".")) continue
                    if (info.format == MtpConstants.FORMAT_ASSOCIATION) {
                        folders += info.objectHandle to name
                        continue
                    }
                    val kind = Kind.of(name) ?: continue
                    val created = info.dateCreated
                    out += SrcFile(
                        id = "m${info.objectHandle}",
                        name = name,
                        dir = dirName,
                        size = info.compressedSizeLong,
                        time = if (created > 0) created else info.dateModified,
                        kind = kind,
                        handle = info.objectHandle,
                    )
                }
                if (infos.isNotEmpty()) progress(out.toList())
                for ((h, name) in folders) walk(storage, h, name, depth + 1)
            }
        }

        for (storage in storages) walk(storage, ROOT, "", 0)
        return out
    }

    override fun read(f: SrcFile, offset: Long, len: Int): ByteArray? {
        if (!canPartial || closed || offset < 0 || offset > MAX_U32) return null
        val avail = if (f.size in 1 until MAX_U32) f.size - offset else len.toLong()
        val n = minOf(len.toLong(), avail, MAX_U32 - offset)
        if (n <= 0) return null
        val buf = ByteArray(n.toInt())
        return try {
            val got = device.getPartialObject(f.handle, offset, n, buf)
            when {
                got <= 0 -> null
                got < n -> buf.copyOf(got.toInt())
                else -> buf
            }
        } catch (e: Exception) {
            null
        }
    }

    override fun readAll(f: SrcFile): ByteArray? {
        if (closed || f.size !in 1..MAX_READ_ALL) return null
        return runCatching { device.getObject(f.handle, f.size.toInt()) }.getOrNull()
    }

    override fun cameraThumb(f: SrcFile): ByteArray? {
        if (!canThumb || closed) return null
        return runCatching { device.getThumbnail(f.handle) }.getOrNull()
    }

    override fun copyTo(f: SrcFile, out: ParcelFileDescriptor): Boolean =
        !closed && device.importFile(f.handle, out)

    override fun close() {
        if (closed) return
        closed = true
        executor.execute { runCatching { device.close() } }
        executor.shutdown()
    }

    companion object {
        private const val ROOT = -1 // 0xFFFFFFFF: các mục ở gốc bộ nhớ
        private const val MAX_U32 = 0xFFFFFFFFL
        private const val MAX_READ_ALL = 96L shl 20

        /** Thiết bị USB có phải máy ảnh (PTP/MTP) không. */
        fun isCamera(dev: UsbDevice): Boolean {
            for (i in 0 until dev.interfaceCount) {
                if (dev.getInterface(i).interfaceClass == UsbConstants.USB_CLASS_STILL_IMAGE) return true
            }
            return false
        }

        /** Thiết bị USB đang ở chế độ ổ đĩa (đọc thẻ). */
        fun isMassStorage(dev: UsbDevice): Boolean {
            for (i in 0 until dev.interfaceCount) {
                if (dev.getInterface(i).interfaceClass == UsbConstants.USB_CLASS_MASS_STORAGE) return true
            }
            return false
        }

        /** Mở máy ảnh. Trả về null nếu thiết bị đang bị app khác giữ hoặc không hỗ trợ MTP. */
        fun open(context: Context, dev: UsbDevice): MtpSource? {
            val um = context.getSystemService(UsbManager::class.java) ?: return null
            val conn = um.openDevice(dev) ?: return null
            val mtp = MtpDevice(dev)
            if (!mtp.open(conn)) {
                conn.close()
                return null
            }
            val info = mtp.deviceInfo
            val maker = info?.manufacturer?.trim().orEmpty()
            val model = info?.model?.trim().orEmpty()
            val title = when {
                model.isEmpty() -> maker.ifEmpty { dev.productName ?: "Máy ảnh" }
                maker.isEmpty() || model.startsWith(maker, ignoreCase = true) -> model
                else -> "$maker $model"
            }
            return MtpSource(mtp, title, dev.deviceName)
        }
    }
}
