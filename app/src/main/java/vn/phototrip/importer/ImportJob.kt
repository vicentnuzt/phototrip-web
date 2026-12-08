package vn.phototrip.importer

import android.content.Intent
import android.net.Uri
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import vn.phototrip.App
import vn.phototrip.core.Shot
import vn.phototrip.core.SrcFile
import vn.phototrip.source.Source

data class Progress(
    val running: Boolean = false,
    val stopping: Boolean = false,
    val finished: Boolean = false,
    val total: Int = 0,
    val done: Int = 0,
    val skipped: Int = 0,
    val failed: Int = 0,
    val bytesTotal: Long = 0,
    val bytesDone: Long = 0,
    val current: String? = null,
    val error: String? = null,
    /** Nơi lưu, ví dụ "Bộ sưu tập › DCIM/PhotoTrip/Đà Lạt". */
    val where: String = "",
    val gallery: Boolean = true,
    /** File đầu tiên đã lưu (để mở bằng Bộ sưu tập). */
    val firstUri: Uri? = null,
    val firstMime: String? = null,
) {
    val handled: Int get() = done + skipped + failed
    val fraction: Float
        get() = when {
            bytesTotal > 0 -> (bytesDone.toFloat() / bytesTotal).coerceIn(0f, 1f)
            total > 0 -> handled.toFloat() / total
            else -> 0f
        }
}

/** Chép ảnh từ máy ảnh về tablet. Chạy trong phạm vi của App nên vẫn tiếp tục khi tắt màn hình. */
object ImportJob {
    private val _state = MutableStateFlow(Progress())
    val state: StateFlow<Progress> = _state.asStateFlow()

    private var job: Job? = null

    @Volatile
    private var stopRequested = false

    /** Đóng nguồn ảnh khi chép xong (màn hình đã đóng trong lúc chép). */
    @Volatile
    var closeSourceWhenDone: Source? = null

    val isRunning: Boolean get() = job?.isActive == true

    fun usesSource(s: Source?): Boolean = isRunning && s != null && current === s

    private var current: Source? = null

    /** Bắt đầu chép. Trả về thông báo lỗi nếu không bắt đầu được. */
    fun start(app: App, source: Source, files: List<SrcFile>, album: String?): String? {
        if (isRunning) return "Đang tải ảnh, vui lòng đợi."
        if (files.isEmpty()) return "Chưa chọn ảnh nào."
        val settings = app.settings.dest.value
        if (settings.mode == DestMode.FOLDER && settings.folder == null) return "Chưa chọn thư mục lưu ảnh."
        val dest = runCatching { Destination.create(app.contentResolver, settings) }.getOrElse {
            return "Không mở được nơi lưu: ${it.message}"
        }
        val albumName = album?.let { Destination.safeName(it) }?.ifBlank { null }
        val sorted = files.sortedBy { it.time }
        val firstSub = albumName ?: if (settings.byDay) Shot.dayOf(sorted.first().time)?.toString() else null
        val lastSub = albumName ?: if (settings.byDay) Shot.dayOf(sorted.last().time)?.toString() else null
        val where = dest.describe(firstSub) + if (firstSub != lastSub && lastSub != null) " … $lastSub" else ""

        stopRequested = false
        current = source
        _state.value = Progress(
            running = true,
            total = sorted.size,
            bytesTotal = sorted.sumOf { it.size.coerceIn(0, 0xFFFFFFFFL) },
            where = where,
            gallery = dest is GalleryDest,
        )
        ContextCompat.startForegroundService(app, Intent(app, ImportService::class.java))
        job = app.scope.launch(Dispatchers.Default) {
            run(app, source, dest, sorted, albumName, settings.byDay)
        }
        return null
    }

    /** Dừng sau khi chép xong file hiện tại. */
    fun stop() {
        if (!isRunning) return
        stopRequested = true
        _state.update { it.copy(stopping = true) }
    }

    /** Ẩn kết quả lần tải trước. */
    fun dismiss() {
        if (!isRunning) _state.value = Progress()
    }

    private suspend fun run(
        app: App,
        source: Source,
        dest: Destination,
        files: List<SrcFile>,
        album: String?,
        byDay: Boolean,
    ) {
        var base = 0L
        var failsInRow = 0
        try {
            for (f in files) {
                if (stopRequested) break
                if (!source.isOpen) {
                    _state.update { it.copy(error = "Mất kết nối với máy ảnh.") }
                    break
                }
                val sub = album ?: if (byDay) Shot.dayOf(f.time)?.toString() else null
                _state.update { it.copy(current = f.name) }
                try {
                    if (withContext(Dispatchers.IO) { dest.exists(sub, f) }) {
                        app.imported.add(f.key)
                        _state.update { it.copy(skipped = it.skipped + 1) }
                    } else {
                        copyOne(app, source, dest, sub, f, base)
                    }
                    failsInRow = 0
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    failsInRow++
                    _state.update {
                        it.copy(failed = it.failed + 1, error = "${f.name}: ${e.message ?: e.javaClass.simpleName}")
                    }
                    if (failsInRow >= 3) {
                        _state.update { it.copy(error = "Dừng vì lỗi liên tiếp. ${it.error ?: ""}".trim()) }
                        break
                    }
                }
                base += f.size.coerceIn(0, 0xFFFFFFFFL)
                _state.update { it.copy(bytesDone = base) }
            }
        } finally {
            _state.update { it.copy(running = false, stopping = false, finished = true, current = null) }
            current = null
            closeSourceWhenDone?.let { s ->
                closeSourceWhenDone = null
                s.close()
            }
        }
    }

    private suspend fun copyOne(app: App, source: Source, dest: Destination, sub: String?, f: SrcFile, base: Long) {
        val t = withContext(Dispatchers.IO) { dest.create(sub, f) }
        try {
            val ok = coroutineScope {
                // Cập nhật tiến độ theo dung lượng đã ghi (file video có thể rất lớn).
                val ticker = launch {
                    while (isActive) {
                        delay(500)
                        val written = runCatching { t.pfd.statSize }.getOrDefault(0L).coerceAtLeast(0L)
                        _state.update { it.copy(bytesDone = base + written) }
                    }
                }
                try {
                    withContext(source.io) { source.copyTo(f, t.pfd) }
                } finally {
                    ticker.cancel()
                }
            }
            val written = runCatching { t.pfd.statSize }.getOrDefault(-1L)
            if (!ok) error("Máy ảnh không gửi được file")
            if (written <= 0 || !Destination.sameSize(f.size, written)) error("File chép về bị thiếu dữ liệu")
            withContext(Dispatchers.IO) { dest.finish(t) }
        } catch (e: Throwable) {
            withContext(NonCancellable + Dispatchers.IO) { dest.abort(t) }
            throw e
        }
        app.imported.add(f.key)
        _state.update {
            it.copy(
                done = it.done + 1,
                firstUri = it.firstUri ?: t.uri,
                firstMime = it.firstMime ?: t.mime,
            )
        }
    }
}
