package app.mobil.companion

import android.content.Context
import org.json.JSONObject
import java.io.BufferedWriter
import java.io.Closeable
import java.io.OutputStream
import java.security.SecureRandom
import java.util.concurrent.CopyOnWriteArrayList

/** Connexion d'un PC (tunnel adb ou Bluetooth). Les messages sont des lignes JSON. */
class Client(output: OutputStream, private val closer: Closeable, val transport: String) {
    private val writer: BufferedWriter = output.bufferedWriter(Charsets.UTF_8)
    @Volatile var authenticated = false

    fun send(json: JSONObject) {
        synchronized(this) {
            try {
                writer.write(json.toString())
                writer.write("\n")
                writer.flush()
            } catch (_: Exception) {
                close()
            }
        }
    }

    fun close() {
        try { closer.close() } catch (_: Exception) {}
        Hub.clients.remove(this)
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

    fun bluetoothEnabled(ctx: Context) = sp(ctx).getBoolean("bluetooth", false)
    fun setBluetoothEnabled(ctx: Context, on: Boolean) = sp(ctx).edit().putBoolean("bluetooth", on).apply()
}
