package app.mobil.companion

import android.content.Context
import org.json.JSONObject
import java.io.Closeable
import java.security.SecureRandom
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Connexion d'un PC (tunnel adb, Bluetooth ou Wi‑Fi chiffré). Les messages sont des lignes JSON ;
 * writeLine se charge de l'envoi (et du chiffrement en Wi‑Fi).
 */
class Client(private val writeLine: (String) -> Unit, private val closer: Closeable, val transport: String) {
    @Volatile var authenticated = false
    /** Ce PC affiche l'écran du téléphone (commande « screen.start »). */
    @Volatile var wantsScreen = false

    fun send(json: JSONObject) {
        synchronized(this) {
            try {
                writeLine(json.toString())
            } catch (_: Exception) {
                close()
            }
        }
    }

    fun close() {
        try { closer.close() } catch (_: Exception) {}
        Hub.clients.remove(this)
        // Plus aucun PC ne regarde l'écran : on arrête le partage aussitôt.
        if (wantsScreen && Hub.clients.none { it.wantsScreen }) Hub.appContext?.let { ScreenService.stop(it) }
    }
}

/** Point central : clients connectés et diffusion des événements vers le PC. */
object Hub {
    val clients = CopyOnWriteArrayList<Client>()
    @Volatile var appContext: Context? = null

    fun broadcast(event: String, data: Any?) {
        val msg = JSONObject().put("event", event).put("data", data ?: JSONObject.NULL)
        for (c in clients) if (c.authenticated) c.send(msg)
    }

    /** Images de l'écran : seulement aux PC qui les ont demandées, jamais en Bluetooth (trop lent). */
    fun broadcastScreen(frame: JSONObject) {
        val msg = JSONObject().put("event", "screen.frame").put("data", frame)
        for (c in clients) if (c.authenticated && c.wantsScreen && c.transport != "bluetooth") c.send(msg)
    }

    val hasClients: Boolean get() = clients.any { it.authenticated }
}

/** Réglages persistants : clé de liaison partagée avec le PC et liaison Bluetooth activée. */
object Prefs {
    private fun sp(ctx: Context) = ctx.getSharedPreferences("mobil", Context.MODE_PRIVATE)

    /** Clé secrète remise au PC lors d'une liaison par câble/Wi‑Fi, réutilisée ensuite en Bluetooth. */
    fun linkKey(ctx: Context): String = synchronized(this) {
        sp(ctx).getString("linkKey", null) ?: run {
            val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
            val key = bytes.joinToString("") { "%02x".format(it) }
            sp(ctx).edit().putString("linkKey", key).apply()
            key
        }
    }

    fun resetLinkKey(ctx: Context) = sp(ctx).edit().remove("linkKey").apply()

    /** Visible sur le Wi‑Fi : le PC trouve le téléphone tout seul (activé par défaut). */
    fun lanEnabled(ctx: Context) = sp(ctx).getBoolean("lan", true)
    fun setLanEnabled(ctx: Context, on: Boolean) = sp(ctx).edit().putBoolean("lan", on).apply()

    fun bluetoothEnabled(ctx: Context) = sp(ctx).getBoolean("bluetooth", false)
    fun setBluetoothEnabled(ctx: Context, on: Boolean) = sp(ctx).edit().putBoolean("bluetooth", on).apply()
}
