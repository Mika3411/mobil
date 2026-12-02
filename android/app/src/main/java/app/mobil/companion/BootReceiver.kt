package app.mobil.companion

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Relance l'écoute Bluetooth au démarrage du téléphone si elle est activée. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        if (!Prefs.bluetoothEnabled(context)) return
        try {
            context.startForegroundService(Intent(context, BridgeService::class.java))
        } catch (_: Exception) {
        }
    }
}
