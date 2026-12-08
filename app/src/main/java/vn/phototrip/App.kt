package vn.phototrip

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import vn.phototrip.importer.Imported
import vn.phototrip.importer.Settings

class App : Application() {
    /** Phạm vi chạy việc dài (chép ảnh), sống cùng tiến trình app. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    lateinit var settings: Settings
        private set
    lateinit var imported: Imported
        private set

    override fun onCreate() {
        super.onCreate()
        settings = Settings(this)
        imported = Imported(this)
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Tải ảnh", NotificationManager.IMPORTANCE_LOW),
        )
    }

    companion object {
        const val CHANNEL_ID = "import"
    }
}
