package vn.phototrip.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import vn.phototrip.core.Shot
import vn.phototrip.importer.DestMode
import vn.phototrip.importer.DestSettings
import vn.phototrip.source.Loader

/** Ảnh thu nhỏ, tải dần khi cuộn tới. */
@Composable
fun Thumb(shot: Shot, loader: Loader, modifier: Modifier = Modifier, scale: ContentScale = ContentScale.Crop) {
    val img by produceState(loader.cached(shot), shot.id, loader) {
        if (value == null) value = loader.thumb(shot)
    }
    val bmp = img
    if (bmp != null) {
        Image(bitmap = bmp, contentDescription = null, contentScale = scale, modifier = modifier)
    } else {
        Box(modifier.background(MaterialTheme.colorScheme.surfaceVariant))
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ShotTile(
    shot: Shot,
    selected: Boolean,
    imported: Boolean,
    loader: Loader,
    onToggle: () -> Unit,
    onOpen: () -> Unit,
) {
    val shape = RoundedCornerShape(6.dp)
    val primary = MaterialTheme.colorScheme.primary
    Box(
        Modifier
            .aspectRatio(1f)
            .clip(shape)
            .combinedClickable(onClick = onToggle, onLongClick = onOpen)
            .then(if (selected) Modifier.border(3.dp, primary, shape) else Modifier),
    ) {
        Thumb(shot, loader, Modifier.fillMaxSize())
        if (selected) Box(Modifier.fillMaxSize().background(primary.copy(alpha = 0.18f)))
        if (shot.isVideo) {
            Icon(
                Icons.Filled.PlayArrow, null, tint = Color.White,
                modifier = Modifier.align(Alignment.Center).size(36.dp),
            )
        }
        // Nút xem lớn
        Box(
            Modifier
                .align(Alignment.TopStart)
                .padding(4.dp)
                .size(30.dp)
                .clip(CircleShape)
                .background(Color.Black.copy(alpha = 0.45f))
                .clickable(onClick = onOpen),
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Filled.Search, "Xem lớn", tint = Color.White, modifier = Modifier.size(18.dp))
        }
        // Ô chọn
        Box(
            Modifier
                .align(Alignment.TopEnd)
                .padding(6.dp)
                .size(24.dp)
                .clip(CircleShape)
                .background(if (selected) primary else Color.Black.copy(alpha = 0.25f))
                .border(2.dp, Color.White, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            if (selected) {
                Icon(Icons.Filled.Check, null, tint = MaterialTheme.colorScheme.onPrimary, modifier = Modifier.size(16.dp))
            }
        }
        Row(
            Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.65f))))
                .padding(horizontal = 6.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                if (imported) "✓ Đã tải" else Fmt.clock(shot.time),
                color = if (imported) Color(0xFF9BE89F) else Color.White,
                fontSize = 11.sp,
                maxLines = 1,
            )
            Spacer(Modifier.weight(1f))
            Text(shot.label, color = Color.White, fontSize = 10.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun DayHeader(group: DayGroup, onSelect: (Boolean) -> Unit) {
    val all = group.selected == group.shots.size && group.shots.isNotEmpty()
    Row(Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(Fmt.day(group.day), style = MaterialTheme.typography.titleMedium)
            Text(
                buildString {
                    append("${group.shots.size} ảnh · ${Fmt.bytes(group.bytes)}")
                    if (group.selected > 0) append(" · đã chọn ${group.selected}")
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        TextButton(onClick = { onSelect(!all) }) { Text(if (all) "Bỏ chọn ngày này" else "Chọn cả ngày") }
    }
}

@Composable
fun ImportDialog(
    state: UiState,
    dest: DestSettings,
    onDismiss: () -> Unit,
    onConfirm: (String?) -> Unit,
    onChangeDest: () -> Unit,
) {
    var album by rememberSaveable { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Tải ${state.selShots} ảnh về tablet") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("${state.selFiles.size} tệp (${Fmt.kinds(state.selFiles)}) · ${Fmt.bytes(state.selBytes)}")
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Lưu vào: ${destLabel(dest)}", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                    TextButton(onClick = onChangeDest) { Text("Đổi") }
                }
                OutlinedTextField(
                    value = album,
                    onValueChange = { album = it },
                    label = { Text("Tên album (không bắt buộc)") },
                    placeholder = { Text("Ví dụ: Đà Lạt 12-2026") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Text(
                    when {
                        album.isNotBlank() -> "Tất cả ảnh lưu chung vào thư mục \"${album.trim()}\"."
                        dest.byDay -> "Để trống: ảnh được chia vào thư mục theo ngày chụp (ví dụ 2026-12-25)."
                        else -> "Để trống: lưu chung một thư mục."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = { Button(onClick = { onConfirm(album.trim().ifBlank { null }) }) { Text("Tải về") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Huỷ") } },
    )
}

fun destLabel(dest: DestSettings): String = when (dest.mode) {
    DestMode.GALLERY -> "Bộ sưu tập (DCIM/PhotoTrip)"
    DestMode.FOLDER -> dest.folderName ?: "Chưa chọn thư mục"
}

@Composable
fun DestDialog(
    dest: DestSettings,
    onChange: (DestSettings) -> Unit,
    onPickFolder: () -> Unit,
    onClearImported: () -> Unit,
    onClose: () -> Unit,
) {
    var confirmClear by rememberSaveable { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Nơi lưu ảnh") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                OptionRow(
                    selected = dest.mode == DestMode.GALLERY,
                    title = "Bộ sưu tập",
                    subtitle = "DCIM/PhotoTrip · xem ngay trong app Bộ sưu tập",
                    onClick = { onChange(dest.copy(mode = DestMode.GALLERY)) },
                )
                OptionRow(
                    selected = dest.mode == DestMode.FOLDER,
                    title = "Thư mục tự chọn",
                    subtitle = dest.folderName ?: "Chưa chọn thư mục",
                    onClick = { if (dest.folder == null) onPickFolder() else onChange(dest.copy(mode = DestMode.FOLDER)) },
                )
                TextButton(onClick = onPickFolder, modifier = Modifier.padding(start = 40.dp)) {
                    Text(if (dest.folder == null) "Chọn thư mục…" else "Đổi thư mục…")
                }
                HorizontalDivider()
                Row(Modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Chia thư mục theo ngày chụp")
                        Text(
                            "Ví dụ: PhotoTrip/2026-12-25. Khi đặt tên album thì dùng tên album.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Spacer(Modifier.width(12.dp))
                    Switch(checked = dest.byDay, onCheckedChange = { onChange(dest.copy(byDay = it)) })
                }
                HorizontalDivider()
                if (confirmClear) {
                    Text(
                        "Xoá dấu \"Đã tải\" của mọi ảnh? Ảnh đã lưu trên tablet không bị xoá.",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    Row {
                        TextButton(onClick = { confirmClear = false }) { Text("Không") }
                        TextButton(onClick = { onClearImported(); confirmClear = false }) { Text("Xoá dấu") }
                    }
                } else {
                    TextButton(onClick = { confirmClear = true }) { Text("Xoá dấu \"Đã tải\"…") }
                }
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text("Xong") } },
    )
}

@Composable
private fun OptionRow(selected: Boolean, title: String, subtitle: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick).padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = onClick)
        Column(Modifier.weight(1f)) {
            Text(title)
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
