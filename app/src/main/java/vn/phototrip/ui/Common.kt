package vn.phototrip.ui

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import vn.phototrip.core.SrcFile
import vn.phototrip.core.Kind
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

@Composable
fun AppTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val ctx = LocalContext.current
    val scheme = if (Build.VERSION.SDK_INT >= 31) {
        if (dark) dynamicDarkColorScheme(ctx) else dynamicLightColorScheme(ctx)
    } else {
        if (dark) darkColorScheme() else lightColorScheme()
    }
    MaterialTheme(colorScheme = scheme, content = content)
}

object Fmt {
    private val vi: Locale = Locale.forLanguageTag("vi")
    private val dayFormat = DateTimeFormatter.ofPattern("EEEE, dd/MM/yyyy", vi)
    private val shortDayFormat = DateTimeFormatter.ofPattern("dd/MM/yyyy", vi)
    private val exifIn = DateTimeFormatter.ofPattern("yyyy:MM:dd HH:mm:ss")
    private val exifOut = DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm:ss")

    fun bytes(b: Long): String = when {
        b >= 1_000_000_000L -> String.format(vi, "%.1f GB", b / 1e9)
        b >= 1_000_000L -> String.format(vi, "%.0f MB", b / 1e6)
        else -> String.format(vi, "%.0f KB", b / 1e3)
    }

    fun day(d: LocalDate?): String =
        d?.format(dayFormat)?.replaceFirstChar { it.uppercase() } ?: "Không rõ ngày"

    fun shortDay(d: LocalDate?): String = d?.format(shortDayFormat) ?: "Không rõ ngày"

    fun clock(ms: Long): String = if (ms <= 0) "" else SimpleDateFormat("HH:mm", vi).format(Date(ms))

    fun dateTime(ms: Long): String = if (ms <= 0) "" else SimpleDateFormat("dd/MM/yyyy HH:mm:ss", vi).format(Date(ms))

    fun exifDate(s: String): String? =
        runCatching { LocalDateTime.parse(s.take(19), exifIn).format(exifOut) }.getOrNull()

    fun exposure(sec: Double): String =
        if (sec >= 1.0) String.format(vi, "%.1f s", sec) else "1/${(1 / sec).roundToInt()} s"

    fun fNumber(f: Double): String =
        if (f % 1.0 == 0.0) "f/${f.toInt()}" else String.format(Locale.US, "f/%.1f", f)

    fun mm(f: Double): String =
        if (f % 1.0 == 0.0) "${f.toInt()} mm" else String.format(Locale.US, "%.1f mm", f)

    fun duration(ms: Long): String {
        val s = ms / 1000
        return if (s >= 3600) {
            String.format(Locale.US, "%d:%02d:%02d", s / 3600, (s / 60) % 60, s % 60)
        } else {
            String.format(Locale.US, "%d:%02d", s / 60, s % 60)
        }
    }

    /** "120 JPEG · 110 RAW · 2 Video". */
    fun kinds(files: List<SrcFile>): String =
        Kind.entries.mapNotNull { k ->
            val n = files.count { it.kind == k }
            if (n > 0) "$n ${k.label}" else null
        }.joinToString(" · ")
}
