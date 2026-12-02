package app.mobil.companion

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import org.json.JSONObject

/** Prévient le PC à l'arrivée d'un SMS. */
class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION || !Hub.hasClients) return
        val parts = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        if (parts.isEmpty()) return
        val address = parts[0].displayOriginatingAddress ?: ""
        val body = parts.joinToString("") { it.displayMessageBody ?: "" }
        Hub.broadcast("sms.received", JSONObject()
            .put("address", address)
            .put("name", Commands(context).contactName(address) ?: JSONObject.NULL)
            .put("body", body)
            .put("date", System.currentTimeMillis()))
    }
}
