package app.mobil.companion

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Au démarrage du téléphone, le rend de nouveau visible par le PC (Wi‑Fi, Bluetooth). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        if (!Prefs.bluetoothEnabled(context) && !Prefs.lanEnabled(context)) return
        try {
            context.startForegroundService(Intent(context, BridgeService::class.java))
        } catch (_: Exception) {
        }
    }
}
