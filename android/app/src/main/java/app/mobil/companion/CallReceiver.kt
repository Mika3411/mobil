package app.mobil.companion

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.telephony.TelephonyManager
import org.json.JSONObject

/** Prévient le PC d'un appel entrant, décroché ou terminé. */
class CallReceiver : BroadcastReceiver() {
    companion object {
        @Volatile private var lastNumber: String? = null
    }

    @Suppress("DEPRECATION")
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != TelephonyManager.ACTION_PHONE_STATE_CHANGED || !Hub.hasClients) return
        val state = when (intent.getStringExtra(TelephonyManager.EXTRA_STATE)) {
            TelephonyManager.EXTRA_STATE_RINGING -> "ringing"
            TelephonyManager.EXTRA_STATE_OFFHOOK -> "active"
            TelephonyManager.EXTRA_STATE_IDLE -> "idle"
            else -> return
        }
        // Android envoie ce message deux fois : sans puis avec le numéro.
        val number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER)
        val canSeeNumber = context.checkSelfPermission(android.Manifest.permission.READ_CALL_LOG) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED
        if (number == null && state == "ringing" && canSeeNumber) return
        if (number != null) lastNumber = number
        val n = number ?: lastNumber
        Hub.broadcast("call.state", JSONObject()
            .put("state", state)
            .put("number", n ?: JSONObject.NULL)
            .put("name", Commands(context).contactName(n) ?: JSONObject.NULL))
        if (state == "idle") lastNumber = null
    }
}
