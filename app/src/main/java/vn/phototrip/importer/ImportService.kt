package vn.phototrip.importer

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import vn.phototrip.App
import vn.phototrip.MainActivity
import vn.phototrip.R
import vn.phototrip.ui.Fmt

/** Giữ app chạy khi tắt màn hình trong lúc chép ảnh, kèm thông báo tiến độ. */
class ImportService : Service() {
    private var scope: CoroutineScope? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ServiceCompat.startForeground(
            this, NOTIFY_PROGRESS, build(ImportJob.state.value),
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
        )
        if (scope == null) {
            val s = MainScope()
            scope = s
            s.launch {
                var last = 0L
                ImportJob.state.collect { p ->
                    if (!p.running) {
                        finishUp(p)
                        return@collect
                    }
                    val now = SystemClock.elapsedRealtime()
                    if (now - last > 900) {
                        last = now
                        notify(NOTIFY_PROGRESS, build(p))
                    }
                }
            }
        }
        return START_NOT_STICKY
    }

    private fun finishUp(p: Progress) {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        if (p.finished) {
            val text = buildString {
                append("Đã tải ${p.done} tệp")
                if (p.skipped > 0) append(", bỏ qua ${p.skipped} tệp đã có")
                if (p.failed > 0) append(", lỗi ${p.failed}")
            }
            val n = NotificationCompat.Builder(this, App.CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(if (p.failed > 0) "Tải ảnh xong (có lỗi)" else "Tải ảnh xong")
                .setContentText(text)
                .setContentIntent(openApp())
                .setAutoCancel(true)
                .build()
            notify(NOTIFY_DONE, n)
        }
        stopSelf()
        scope?.cancel()
        scope = null
    }

    private fun build(p: Progress): Notification {
        val text = if (p.total == 0) {
            "Đang chuẩn bị…"
        } else {
            "${p.handled + 1}/${p.total} · ${Fmt.bytes(p.bytesDone)} / ${Fmt.bytes(p.bytesTotal)}"
        }
        return NotificationCompat.Builder(this, App.CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(if (p.stopping) "Đang dừng…" else "Đang tải ảnh về tablet")
            .setContentText(text)
            .setProgress(1000, (p.fraction * 1000).toInt(), p.total == 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openApp())
            .build()
    }

    private fun openApp(): PendingIntent = PendingIntent.getActivity(
        this, 0,
        Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun notify(id: Int, n: Notification) {
        val allowed = Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (allowed) getSystemService(NotificationManager::class.java)?.notify(id, n)
    }

    override fun onDestroy() {
        scope?.cancel()
        scope = null
        super.onDestroy()
    }

    private companion object {
        const val NOTIFY_PROGRESS = 1
        const val NOTIFY_DONE = 2
    }
}
