package vn.phototrip.importer

import android.content.Context
import android.net.Uri
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.File

enum class DestMode { GALLERY, FOLDER }

data class DestSettings(
    val mode: DestMode = DestMode.GALLERY,
    /** Thư mục tự chọn (tree uri của SAF). */
    val folder: Uri? = null,
    val folderName: String? = null,
    /** Tạo thư mục con theo ngày chụp (2026-12-25). */
    val byDay: Boolean = true,
)

/** Cài đặt nơi lưu ảnh. */
class Settings(context: Context) {
    private val sp = context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val _dest = MutableStateFlow(load())
    val dest: StateFlow<DestSettings> = _dest.asStateFlow()

    private fun load() = DestSettings(
        mode = if (sp.getString("mode", null) == "folder") DestMode.FOLDER else DestMode.GALLERY,
        folder = sp.getString("folder", null)?.let { Uri.parse(it) },
        folderName = sp.getString("folder_name", null),
        byDay = sp.getBoolean("by_day", true),
    )

    fun update(s: DestSettings) {
        sp.edit()
            .putString("mode", if (s.mode == DestMode.FOLDER) "folder" else "gallery")
            .putString("folder", s.folder?.toString())
            .putString("folder_name", s.folderName)
            .putBoolean("by_day", s.byDay)
            .apply()
        _dest.value = s
    }

    /** Thẻ nhớ đã chọn làm nguồn (để lần sau mở lại không phải chọn). */
    var lastSource: Uri?
        get() = sp.getString("last_source", null)?.let { Uri.parse(it) }
        set(value) {
            sp.edit().putString("last_source", value?.toString()).apply()
        }
}

/** Nhớ những file đã tải về (tên + dung lượng) để đánh dấu "Đã tải" và lọc ảnh mới. */
class Imported(context: Context) {
    private val file = File(context.filesDir, "imported.txt")
    private val _keys = MutableStateFlow<Set<String>>(emptySet())
    val keys: StateFlow<Set<String>> = _keys.asStateFlow()

    init {
        _keys.value = runCatching { file.readLines().filter { it.isNotBlank() }.toHashSet() }.getOrDefault(HashSet())
    }

    @Synchronized
    fun add(key: String) {
        if (key in _keys.value) return
        runCatching { file.appendText(key + "\n") }
        _keys.value = HashSet(_keys.value).apply { add(key) }
    }

    @Synchronized
    fun clear() {
        runCatching { file.delete() }
        _keys.value = emptySet()
    }
}
