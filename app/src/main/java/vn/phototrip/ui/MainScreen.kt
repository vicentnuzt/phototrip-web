package vn.phototrip.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import vn.phototrip.core.Kind
import vn.phototrip.importer.DestMode
import vn.phototrip.importer.Progress
import vn.phototrip.source.Loader

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainScreen(vm: MainViewModel) {
    val context = LocalContext.current
    val conn by vm.conn.collectAsStateWithLifecycle()
    val state by vm.ui.collectAsStateWithLifecycle()
    val filter by vm.filter.collectAsStateWithLifecycle()
    val dest by vm.dest.collectAsStateWithLifecycle()
    val progress by vm.progress.collectAsStateWithLifecycle()
    val loader by vm.loader.collectAsStateWithLifecycle()
    val message by vm.message.collectAsStateWithLifecycle()

    var showImport by rememberSaveable { mutableStateOf(false) }
    var showDest by rememberSaveable { mutableStateOf(false) }
    var previewId by rememberSaveable { mutableStateOf<String?>(null) }
    val snackbar = remember { SnackbarHostState() }

    val cardPicker = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        r.data?.data?.let { vm.openCard(it) }
    }
    val folderPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        uri?.let { vm.chooseFolder(it) }
    }
    val notifPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }

    LaunchedEffect(message) {
        val m = message ?: return@LaunchedEffect
        snackbar.showSnackbar(m)
        vm.showMessage(null)
    }

    // Giữ màn hình sáng trong lúc chép ảnh.
    val view = LocalView.current
    DisposableEffect(progress.running) {
        view.keepScreenOn = progress.running
        onDispose { view.keepScreenOn = false }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text("PhotoTrip")
                        val c = conn
                        if (c is Conn.Connected) {
                            Text(
                                c.title + " · " + if (c.scanning) "đang đọc ${c.count} tệp…" else "${state.totalShots} ảnh/video",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                },
                actions = {
                    if (conn is Conn.Connected) {
                        IconButton(onClick = { vm.reload() }) { Icon(Icons.Filled.Refresh, "Đọc lại") }
                    }
                    TextButton(onClick = { cardPicker.launch(vm.cardPickerIntent()) }) { Text("Mở thẻ nhớ") }
                    IconButton(onClick = { showDest = true }) { Icon(Icons.Filled.Settings, "Nơi lưu ảnh") }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
        bottomBar = {
            when {
                progress.running || progress.finished -> ProgressBar(
                    progress,
                    onStop = { vm.stopImport() },
                    onDismiss = { vm.dismissProgress() },
                    onOpen = {
                        progress.firstUri?.let { uri ->
                            val intent = Intent(Intent.ACTION_VIEW)
                                .setDataAndType(uri, progress.firstMime ?: "image/*")
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            runCatching { context.startActivity(intent) }
                                .onFailure { vm.showMessage("Không mở được Bộ sưu tập.") }
                        }
                    },
                )
                state.selShots > 0 -> SelectionBar(
                    state,
                    onClear = { vm.clearSelection() },
                    onImport = { showImport = true },
                )
            }
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            val c = conn
            val l = loader
            when {
                c is Conn.Connected && l != null -> Browser(
                    vm, state, filter, c.scanning, l,
                    onOpen = { previewId = it },
                )
                c is Conn.Connecting -> Busy(c.text)
                else -> ConnectGuide(
                    failed = c as? Conn.Failed,
                    onRetry = { vm.retry() },
                    onOpenCard = { cardPicker.launch(vm.cardPickerIntent()) },
                )
            }
        }
    }

    val l = loader
    val pid = previewId
    if (pid != null && l != null) {
        val list = state.visible
        val start = list.indexOfFirst { it.id == pid }
        if (start >= 0) {
            PreviewDialog(
                shots = list,
                start = start,
                loader = l,
                selected = state.selected,
                onToggle = { vm.toggle(it) },
                onClose = { previewId = null },
            )
        }
    }

    if (showImport && state.selShots > 0) {
        ImportDialog(
            state = state,
            dest = dest,
            onDismiss = { showImport = false },
            onChangeDest = { showDest = true },
            onConfirm = { album ->
                showImport = false
                if (Build.VERSION.SDK_INT >= 33 &&
                    ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
                    PackageManager.PERMISSION_GRANTED
                ) {
                    notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
                if (dest.mode == DestMode.FOLDER && dest.folder == null) {
                    vm.showMessage("Hãy chọn thư mục lưu ảnh trước.")
                    showDest = true
                } else {
                    vm.startImport(album)
                }
            },
        )
    }

    if (showDest) {
        DestDialog(
            dest = dest,
            onChange = { vm.setDest(it) },
            onPickFolder = { folderPicker.launch(null) },
            onClearImported = { vm.clearImported() },
            onClose = { showDest = false },
        )
    }
}

@Composable
private fun Browser(
    vm: MainViewModel,
    state: UiState,
    filter: Filter,
    scanning: Boolean,
    loader: Loader,
    onOpen: (String) -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        FilterRow(vm, state, filter)
        if (scanning) LinearProgressIndicator(Modifier.fillMaxWidth())
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                "${state.visible.size} ảnh/video" + if (state.selShots > 0) " · đã chọn ${state.selShots}" else "",
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = { vm.selectAll(!state.allSelected) }, enabled = state.visible.isNotEmpty()) {
                Text(if (state.allSelected) "Bỏ chọn tất cả" else "Chọn tất cả")
            }
        }
        if (state.visible.isEmpty()) {
            Box(Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
                Text(
                    when {
                        scanning -> "Đang đọc danh sách ảnh trên máy ảnh…"
                        state.totalShots == 0 -> "Không có ảnh hoặc video nào."
                        filter.onlyNew -> "Mọi ảnh khớp bộ lọc đều đã được tải về."
                        else -> "Không có ảnh nào khớp bộ lọc."
                    },
                    textAlign = TextAlign.Center,
                )
            }
            return@Column
        }
        LazyVerticalGrid(
            columns = GridCells.Adaptive(118.dp),
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 24.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            for (g in state.groups) {
                item(key = "day-${g.day}", span = { GridItemSpan(maxLineSpan) }) {
                    DayHeader(g) { on -> vm.selectDay(g, on) }
                }
                items(g.shots, key = { it.id }) { s ->
                    val files = s.files.filter { it.kind in filter.kinds }
                    ShotTile(
                        shot = s,
                        selected = s.id in state.selected,
                        imported = files.isNotEmpty() && files.all { it.key in state.imported },
                        loader = loader,
                        onToggle = { vm.toggle(s) },
                        onOpen = { onOpen(s.id) },
                    )
                }
            }
        }
    }
}

@Composable
private fun FilterRow(vm: MainViewModel, state: UiState, filter: Filter) {
    var dayMenu by remember { mutableStateOf(false) }
    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 12.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (k in Kind.entries) {
            val n = state.kindCounts[k] ?: continue
            val on = k in filter.kinds
            FilterChip(
                selected = on,
                onClick = { vm.toggleKind(k) },
                label = { Text("${k.label} · $n") },
                leadingIcon = if (on) {
                    { Icon(Icons.Filled.Check, null, Modifier.size(16.dp)) }
                } else {
                    null
                },
            )
        }
        FilterChip(
            selected = filter.onlyNew,
            onClick = { vm.setOnlyNew(!filter.onlyNew) },
            label = { Text("Chưa tải") },
        )
        Box {
            AssistChip(
                onClick = { dayMenu = true },
                label = { Text(if (filter.day == null) "Tất cả ngày" else Fmt.shortDay(filter.day)) },
                trailingIcon = { Icon(Icons.Filled.ArrowDropDown, null) },
            )
            DropdownMenu(expanded = dayMenu, onDismissRequest = { dayMenu = false }) {
                DropdownMenuItem(
                    text = { Text("Tất cả ngày") },
                    onClick = { vm.setDay(null); dayMenu = false },
                )
                for ((d, n) in state.days) {
                    if (d == null) continue
                    DropdownMenuItem(
                        text = { Text("${Fmt.day(d)} · $n") },
                        onClick = { vm.setDay(d); dayMenu = false },
                    )
                }
            }
        }
    }
}

@Composable
private fun SelectionBar(state: UiState, onClear: () -> Unit, onImport: () -> Unit) {
    Surface(tonalElevation = 3.dp, shadowElevation = 6.dp) {
        Row(
            Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(Modifier.weight(1f)) {
                Text("Đã chọn ${state.selShots} ảnh", style = MaterialTheme.typography.titleSmall)
                Text(
                    "${state.selFiles.size} tệp (${Fmt.kinds(state.selFiles)}) · ${Fmt.bytes(state.selBytes)}",
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            TextButton(onClick = onClear) { Text("Bỏ chọn") }
            Button(onClick = onImport, enabled = state.selFiles.isNotEmpty()) { Text("Tải về") }
        }
    }
}

@Composable
private fun ProgressBar(p: Progress, onStop: () -> Unit, onDismiss: () -> Unit, onOpen: () -> Unit) {
    Surface(tonalElevation = 3.dp, shadowElevation = 6.dp) {
        Column(
            Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (p.running) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            if (p.stopping) "Sẽ dừng sau tệp hiện tại…" else "Đang tải ${minOf(p.handled + 1, p.total)}/${p.total}",
                            style = MaterialTheme.typography.titleSmall,
                        )
                        Text(
                            listOfNotNull(p.current, "${Fmt.bytes(p.bytesDone)} / ${Fmt.bytes(p.bytesTotal)}").joinToString(" · "),
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    OutlinedButton(onClick = onStop, enabled = !p.stopping) { Text("Dừng") }
                }
                LinearProgressIndicator(progress = { p.fraction }, modifier = Modifier.fillMaxWidth())
                Text(
                    "Lưu vào ${p.where}. Có thể tắt màn hình, app vẫn tải tiếp.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            buildString {
                                append("Đã tải ${p.done} tệp")
                                if (p.skipped > 0) append(" · bỏ qua ${p.skipped} tệp đã có")
                                if (p.failed > 0) append(" · lỗi ${p.failed}")
                            },
                            style = MaterialTheme.typography.titleSmall,
                        )
                        Text(
                            p.where,
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (p.gallery && p.firstUri != null) TextButton(onClick = onOpen) { Text("Mở Bộ sưu tập") }
                    TextButton(onClick = onDismiss) { Text("Đóng") }
                }
                p.error?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
            }
        }
    }
}

@Composable
private fun Busy(text: String) {
    Column(
        Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        CircularProgressIndicator()
        Spacer(Modifier.size(16.dp))
        Text(text, textAlign = TextAlign.Center)
    }
}

@Composable
private fun ConnectGuide(failed: Conn.Failed?, onRetry: () -> Unit, onOpenCard: () -> Unit) {
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = 600.dp).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text("Cắm máy ảnh vào tablet", style = MaterialTheme.typography.headlineSmall)
            if (failed != null) {
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer)) {
                    Text(
                        failed.text,
                        Modifier.padding(16.dp),
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                }
            }
            Step("1", "Bật máy ảnh và cắm cáp USB-C vào tablet.")
            Step("2", "Fujifilm X-T5: MENU → Thiết lập kết nối → Chế độ kết nối PC → USB CARD READER. Máy hãng khác: chọn chế độ PTP/MTP hoặc PC.")
            Step("3", "Nếu tablet hỏi mở bằng app nào, chọn PhotoTrip (đánh dấu Luôn luôn). Nếu hỏi quyền truy cập, bấm Cho phép.")
            Step("4", "Ảnh trên máy ảnh hiện theo ngày. Chạm để chọn, bấm kính lúp (hoặc nhấn giữ) để xem lớn, rồi bấm Tải về.")
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Button(onClick = onRetry) { Text("Tìm máy ảnh") }
                OutlinedButton(onClick = onOpenCard) { Text("Mở thẻ nhớ / đầu đọc thẻ") }
            }
            Text(
                "Dùng đầu đọc thẻ hoặc máy ảnh ở chế độ ổ đĩa? Bấm \"Mở thẻ nhớ\" rồi chọn thẻ.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun Step(n: String, text: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Surface(
            shape = MaterialTheme.shapes.small,
            color = MaterialTheme.colorScheme.primaryContainer,
            modifier = Modifier.size(28.dp),
        ) {
            Box(contentAlignment = Alignment.Center) { Text(n, color = MaterialTheme.colorScheme.onPrimaryContainer) }
        }
        Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
    }
}
