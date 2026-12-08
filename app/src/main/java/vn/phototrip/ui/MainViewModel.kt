package vn.phototrip.ui

import android.app.Application
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.storage.StorageManager
import android.provider.DocumentsContract
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import vn.phototrip.App
import vn.phototrip.core.Kind
import vn.phototrip.core.Shot
import vn.phototrip.core.SrcFile
import vn.phototrip.importer.DestMode
import vn.phototrip.importer.DestSettings
import vn.phototrip.importer.ImportJob
import vn.phototrip.source.Loader
import vn.phototrip.source.MtpSource
import vn.phototrip.source.SafSource
import vn.phototrip.source.Source
import java.time.LocalDate

sealed interface Conn {
    data object Idle : Conn
    data class Connecting(val text: String) : Conn
    data class Connected(val title: String, val scanning: Boolean, val count: Int) : Conn
    data class Failed(val text: String, val massStorage: Boolean = false) : Conn
}

data class Filter(
    val kinds: Set<Kind> = Kind.entries.toSet(),
    val onlyNew: Boolean = false,
    /** null = mọi ngày. */
    val day: LocalDate? = null,
)

data class DayGroup(val day: LocalDate?, val shots: List<Shot>, val bytes: Long, val selected: Int)

data class UiState(
    val groups: List<DayGroup> = emptyList(),
    val visible: List<Shot> = emptyList(),
    /** Loại file có trên máy ảnh và số tấm của từng loại. */
    val kindCounts: Map<Kind, Int> = emptyMap(),
    /** Các ngày có ảnh (theo bộ lọc loại file) và số tấm. */
    val days: List<Pair<LocalDate?, Int>> = emptyList(),
    val totalShots: Int = 0,
    val selShots: Int = 0,
    val selFiles: List<SrcFile> = emptyList(),
    val selBytes: Long = 0,
    val allSelected: Boolean = false,
    val imported: Set<String> = emptySet(),
    val selected: Set<String> = emptySet(),
)

class MainViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as App
    private val usb = app.getSystemService(UsbManager::class.java)

    private val _conn = MutableStateFlow<Conn>(Conn.Idle)
    val conn: StateFlow<Conn> = _conn.asStateFlow()

    private val _message = MutableStateFlow<String?>(null)
    val message: StateFlow<String?> = _message.asStateFlow()

    private val shots = MutableStateFlow<List<Shot>>(emptyList())
    private val _filter = MutableStateFlow(Filter())
    val filter: StateFlow<Filter> = _filter.asStateFlow()
    private val selected = MutableStateFlow<Set<String>>(emptySet())

    val dest: StateFlow<DestSettings> = app.settings.dest
    val progress = ImportJob.state

    var source: Source? = null
        private set
    private val _loader = MutableStateFlow<Loader?>(null)
    val loader: StateFlow<Loader?> = _loader.asStateFlow()

    private var listJob: Job? = null
    private val asked = HashSet<String>()

    val ui: StateFlow<UiState> = combine(shots, _filter, app.imported.keys, selected) { all, f, imported, sel ->
        build(all, f, imported, sel)
    }.flowOn(Dispatchers.Default).stateIn(viewModelScope, SharingStarted.Eagerly, UiState())

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val dev = IntentCompat.getParcelableExtra(intent, UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
            when (intent.action) {
                ACTION_PERMISSION -> {
                    if (dev != null && intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)) connectUsb(dev)
                    else if (dev != null) _conn.value = Conn.Failed("Chưa cho phép PhotoTrip đọc máy ảnh. Bấm Thử lại để cho phép.")
                }
                UsbManager.ACTION_USB_DEVICE_ATTACHED -> dev?.let { onUsbAttached(it) }
                UsbManager.ACTION_USB_DEVICE_DETACHED -> dev?.let { onDetached(it) }
            }
        }
    }

    init {
        val filter = IntentFilter().apply {
            addAction(ACTION_PERMISSION)
            addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
            addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
        }
        ContextCompat.registerReceiver(app, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    // ================= Kết nối =================

    /** Gọi khi mở app: tìm máy ảnh đang cắm, hoặc mở lại thẻ nhớ lần trước. */
    fun onResume() {
        if (source != null || _conn.value is Conn.Connecting) return
        if (scanUsb()) return
        reopenLastCard()
    }

    fun onUsbAttached(dev: UsbDevice?) {
        if (dev == null) {
            scanUsb()
            return
        }
        if (!MtpSource.isCamera(dev) && !MtpSource.isMassStorage(dev)) return
        asked.remove(dev.deviceName)
        handleDevice(dev)
    }

    /** Tìm máy ảnh trong các thiết bị USB đang cắm. Trả về true nếu thấy. */
    fun scanUsb(): Boolean {
        val devices = usb?.deviceList?.values.orEmpty()
        val camera = devices.firstOrNull { MtpSource.isCamera(it) }
        if (camera != null) {
            handleDevice(camera)
            return true
        }
        val disk = devices.firstOrNull { MtpSource.isMassStorage(it) }
        if (disk != null && source == null) {
            _conn.value = Conn.Failed(
                "Máy ảnh hoặc đầu đọc thẻ đang ở chế độ ổ đĩa. Bấm \"Mở thẻ nhớ\" rồi chọn thẻ.",
                massStorage = true,
            )
            return true
        }
        return false
    }

    fun retry() {
        asked.clear()
        if (!scanUsb()) reopenLastCard(force = true)
    }

    private fun handleDevice(dev: UsbDevice) {
        if (!MtpSource.isCamera(dev)) {
            if (source == null) {
                _conn.value = Conn.Failed(
                    "Máy ảnh đang ở chế độ ổ đĩa. Bấm \"Mở thẻ nhớ\" rồi chọn thẻ.",
                    massStorage = true,
                )
            }
            return
        }
        val cur = source
        if (cur is MtpSource && cur.deviceName == dev.deviceName && cur.isOpen) return
        if (ImportJob.isRunning) return
        val um = usb ?: return
        if (um.hasPermission(dev)) {
            connectUsb(dev)
        } else if (asked.add(dev.deviceName)) {
            _conn.value = Conn.Connecting("Đang xin quyền đọc máy ảnh…")
            val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
            val pi = PendingIntent.getBroadcast(app, 0, Intent(ACTION_PERMISSION).setPackage(app.packageName), flags)
            um.requestPermission(dev, pi)
        }
    }

    private fun connectUsb(dev: UsbDevice) {
        val cur = source
        if (cur is MtpSource && cur.deviceName == dev.deviceName && cur.isOpen) return
        _conn.value = Conn.Connecting("Đang kết nối máy ảnh…")
        viewModelScope.launch {
            val src = withContext(Dispatchers.IO) { runCatching { MtpSource.open(app, dev) }.getOrNull() }
            if (src == null) {
                _conn.value = Conn.Failed(
                    "Không mở được máy ảnh. Nếu app Tệp của tôi (My Files) đang mở, hãy đóng nó, " +
                        "rút cáp ra rồi cắm lại. Hoặc bấm \"Mở thẻ nhớ\" và chọn máy ảnh trong danh sách.",
                )
            } else {
                setSource(src)
            }
        }
    }

    private fun onDetached(dev: UsbDevice) {
        val cur = source as? MtpSource ?: return
        if (cur.deviceName != dev.deviceName) return
        cur.close()
        source = null
        _loader.value = null
        listJob?.cancel()
        shots.value = emptyList()
        selected.value = emptySet()
        _conn.value = Conn.Idle
        _message.value = "Đã ngắt kết nối máy ảnh."
    }

    /** Intent mở trình chọn thẻ nhớ (ưu tiên thẻ nhớ / ổ USB đang cắm). */
    fun cardPickerIntent(): Intent {
        val sm = app.getSystemService(StorageManager::class.java)
        val volume = sm?.storageVolumes?.firstOrNull { it.isRemovable && it.state == Environment.MEDIA_MOUNTED }
        val intent = volume?.createOpenDocumentTreeIntent() ?: Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
        return intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
    }

    fun openCard(tree: Uri) {
        runCatching { app.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        app.settings.lastSource = tree
        viewModelScope.launch {
            val title = withContext(Dispatchers.IO) { treeTitle(tree) }
            setSource(SafSource(app.contentResolver, tree, title))
        }
    }

    private fun reopenLastCard(force: Boolean = false) {
        val last = app.settings.lastSource ?: return
        if (source != null && !force) return
        val granted = app.contentResolver.persistedUriPermissions.any { it.uri == last && it.isReadPermission }
        if (!granted) return
        viewModelScope.launch {
            val title = withContext(Dispatchers.IO) { runCatching { treeTitle(last, strict = true) }.getOrNull() }
            if (title != null && source == null) setSource(SafSource(app.contentResolver, last, title))
        }
    }

    /** Tên thẻ nhớ. Với strict = true sẽ báo lỗi nếu thẻ không còn cắm. */
    private fun treeTitle(tree: Uri, strict: Boolean = false): String {
        val doc = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        val name = app.contentResolver.query(
            doc, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null,
        )?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
        if (strict && name == null) error("Không đọc được thẻ nhớ")
        return name?.takeIf { it.isNotBlank() } ?: "Thẻ nhớ"
    }

    private fun setSource(src: Source) {
        val old = source
        if (old != null && old !== src) {
            if (ImportJob.usesSource(old)) ImportJob.closeSourceWhenDone = old else old.close()
        }
        source = src
        _loader.value = Loader(src)
        selected.value = emptySet()
        shots.value = emptyList()
        _filter.update { it.copy(day = null) }
        reload()
    }

    /** Đọc lại danh sách ảnh trên máy ảnh / thẻ nhớ. */
    fun reload() {
        val src = source ?: return
        listJob?.cancel()
        _conn.value = Conn.Connected(src.title, scanning = true, count = 0)
        listJob = viewModelScope.launch {
            try {
                val files = src.list { partial ->
                    shots.value = Shot.group(partial)
                    _conn.value = Conn.Connected(src.title, scanning = true, count = partial.size)
                }
                shots.value = Shot.group(files)
                _conn.value = Conn.Connected(src.title, scanning = false, count = files.size)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Throwable) {
                if (source === src) {
                    _conn.value = Conn.Failed("Không đọc được danh sách ảnh: ${e.message ?: e.javaClass.simpleName}")
                }
            }
        }
    }

    /** Đóng nguồn ảnh hiện tại (ví dụ để đổi sang thẻ nhớ khác). */
    fun closeSource() {
        val old = source ?: return
        if (ImportJob.usesSource(old)) return
        listJob?.cancel()
        old.close()
        source = null
        _loader.value = null
        shots.value = emptyList()
        selected.value = emptySet()
        app.settings.lastSource = null
        _conn.value = Conn.Idle
    }

    // ================= Lọc & chọn =================

    fun toggleKind(k: Kind) = _filter.update { f ->
        val next = if (k in f.kinds) f.kinds - k else f.kinds + k
        if (next.isEmpty()) f else f.copy(kinds = next)
    }

    fun setOnlyNew(on: Boolean) = _filter.update { it.copy(onlyNew = on) }

    fun setDay(day: LocalDate?) = _filter.update { it.copy(day = day) }

    fun toggle(shot: Shot) = selected.update { if (shot.id in it) it - shot.id else it + shot.id }

    fun isSelected(id: String) = id in selected.value

    fun selectAll(on: Boolean) {
        val ids = ui.value.visible.map { it.id }
        selected.update { if (on) it + ids else it - ids.toSet() }
    }

    fun selectDay(group: DayGroup, on: Boolean) {
        val ids = group.shots.map { it.id }
        selected.update { if (on) it + ids else it - ids.toSet() }
    }

    fun clearSelection() {
        selected.value = emptySet()
    }

    // ================= Tải về =================

    fun startImport(album: String?) {
        val src = source ?: return
        val err = ImportJob.start(app, src, ui.value.selFiles, album)
        if (err != null) _message.value = err else selected.value = emptySet()
    }

    fun stopImport() = ImportJob.stop()

    fun dismissProgress() = ImportJob.dismiss()

    fun setDest(s: DestSettings) = app.settings.update(s)

    fun chooseFolder(tree: Uri) {
        runCatching {
            app.contentResolver.takePersistableUriPermission(
                tree, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
        }
        viewModelScope.launch {
            val name = withContext(Dispatchers.IO) { runCatching { treeTitle(tree) }.getOrDefault("Thư mục đã chọn") }
            app.settings.update(app.settings.dest.value.copy(mode = DestMode.FOLDER, folder = tree, folderName = name))
        }
    }

    fun clearImported() = app.imported.clear()

    fun showMessage(text: String?) {
        _message.value = text
    }

    override fun onCleared() {
        runCatching { app.unregisterReceiver(receiver) }
        val src = source
        if (src != null) {
            if (ImportJob.usesSource(src)) ImportJob.closeSourceWhenDone = src else src.close()
        }
        super.onCleared()
    }

    companion object {
        private const val ACTION_PERMISSION = "vn.phototrip.USB_PERMISSION"

        fun filesFor(shot: Shot, f: Filter, imported: Set<String>): List<SrcFile> =
            shot.files.filter { it.kind in f.kinds && (!f.onlyNew || it.key !in imported) }

        private fun build(all: List<Shot>, f: Filter, imported: Set<String>, sel: Set<String>): UiState {
            val kindCounts = HashMap<Kind, Int>()
            for (s in all) for (k in s.files.map { it.kind }.distinct()) kindCounts[k] = (kindCounts[k] ?: 0) + 1

            // Ảnh khớp bộ lọc loại file và "chưa tải" (chưa tính ngày).
            val byKind = all.filter { filesFor(it, f, imported).isNotEmpty() }
            val days = byKind.groupingBy { it.day }.eachCount().toList()
                .sortedWith(compareByDescending<Pair<LocalDate?, Int>> { it.first ?: LocalDate.MIN })

            val visible = byKind.filter { f.day == null || it.day == f.day }
            val groups = visible.groupBy { it.day }
                .toList()
                .sortedWith(compareByDescending { it.first ?: LocalDate.MIN })
                .map { (day, list) ->
                    DayGroup(
                        day = day,
                        shots = list,
                        bytes = list.sumOf { s -> filesFor(s, f, imported).sumOf { it.size.coerceAtLeast(0) } },
                        selected = list.count { it.id in sel },
                    )
                }
            val chosen = visible.filter { it.id in sel }
            val files = chosen.flatMap { filesFor(it, f, imported) }
            return UiState(
                groups = groups,
                visible = groups.flatMap { it.shots },
                kindCounts = kindCounts,
                days = days,
                totalShots = all.size,
                selShots = chosen.size,
                selFiles = files,
                selBytes = files.sumOf { it.size.coerceAtLeast(0) },
                allSelected = visible.isNotEmpty() && chosen.size == visible.size,
                imported = imported,
                selected = sel,
            )
        }
    }
}
