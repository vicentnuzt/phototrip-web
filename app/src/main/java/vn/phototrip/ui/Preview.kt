package vn.phototrip.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import vn.phototrip.core.Shot
import vn.phototrip.source.Details
import vn.phototrip.source.Loader

private class Big(val done: Boolean, val img: ImageBitmap?)

/** Xem ảnh lớn, vuốt trái/phải để chuyển ảnh, kèm thông số chụp. */
@Composable
fun PreviewDialog(
    shots: List<Shot>,
    start: Int,
    loader: Loader,
    selected: Set<String>,
    onToggle: (Shot) -> Unit,
    onClose: () -> Unit,
) {
    if (shots.isEmpty()) return
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val pager = rememberPagerState(initialPage = start.coerceIn(0, shots.lastIndex)) { shots.size }
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            HorizontalPager(
                state = pager,
                modifier = Modifier.fillMaxSize(),
                key = { shots[it].id },
            ) { page ->
                PreviewPage(shots[page], loader)
            }
            val shot = shots.getOrNull(pager.currentPage) ?: return@Box
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(Color.Black.copy(alpha = 0.5f))
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onClose) { Icon(Icons.Filled.Close, "Đóng", tint = Color.White) }
                Text(
                    "${shot.name} · ${shot.label}",
                    color = Color.White,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text("${pager.currentPage + 1}/${shots.size}", color = Color.White.copy(alpha = 0.7f))
                Spacer(Modifier.size(12.dp))
            }
            Column(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .background(Color.Black.copy(alpha = 0.6f))
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                DetailsText(shot, loader)
                Spacer(Modifier.height(8.dp))
                val isSel = shot.id in selected
                if (isSel) {
                    Button(onClick = { onToggle(shot) }) {
                        Icon(Icons.Filled.Check, null, Modifier.size(18.dp))
                        Spacer(Modifier.size(8.dp))
                        Text("Đã chọn · bấm để bỏ")
                    }
                } else {
                    OutlinedButton(onClick = { onToggle(shot) }) { Text("Chọn ảnh này", color = Color.White) }
                }
            }
        }
    }
}

@Composable
private fun PreviewPage(shot: Shot, loader: Loader) {
    val thumb by produceState(loader.cached(shot), shot.id) {
        if (value == null) value = loader.thumb(shot)
    }
    val big by produceState(Big(done = shot.isVideo, img = null), shot.id) {
        if (!shot.isVideo) value = Big(done = true, img = loader.preview(shot))
    }
    val img = big.img ?: thumb
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        if (img != null) {
            Image(bitmap = img, contentDescription = null, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
        }
        if (!big.done) CircularProgressIndicator(color = Color.White)
        if (shot.isVideo) Icon(Icons.Filled.PlayArrow, null, tint = Color.White, modifier = Modifier.size(72.dp))
    }
}

@Composable
private fun DetailsText(shot: Shot, loader: Loader) {
    val d by produceState<Details?>(null, shot.id) { value = loader.details(shot) }
    val ex = d?.exif
    val date = ex?.date?.let { Fmt.exifDate(it) } ?: Fmt.dateTime(shot.time)
    DetailLine(date, true)
    DetailLine(listOfNotNull(ex?.model, ex?.lens).joinToString(" · "), false)
    DetailLine(
        listOfNotNull(
            ex?.focal?.let { Fmt.mm(it) },
            ex?.fNumber?.let { Fmt.fNumber(it) },
            ex?.exposure?.let { Fmt.exposure(it) },
            ex?.iso?.let { "ISO $it" },
            ex?.takeIf { it.width > 0 && it.height > 0 }?.let { "${it.width}×${it.height}" },
        ).joinToString(" · "),
        false,
    )
    d?.video?.durationMs?.let { DetailLine("Thời lượng ${Fmt.duration(it)}", false) }
    DetailLine(shot.files.joinToString("   ") { "${it.name} (${Fmt.bytes(it.size)})" }, false)
}

@Composable
private fun DetailLine(s: String, big: Boolean) {
    if (s.isBlank()) return
    Text(s, color = if (big) Color.White else Color.White.copy(alpha = 0.8f), fontSize = if (big) 16.sp else 13.sp)
}
