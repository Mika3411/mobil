package app.mobil.companion

import android.content.Context
import org.json.JSONObject
import java.io.BufferedWriter
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList

/** Connexion d'un PC (via « adb forward »). Les messages sont des lignes JSON. */
class Client(val socket: Socket) {
    private val writer: BufferedWriter = socket.getOutputStream().bufferedWriter(Charsets.UTF_8)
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
        try { socket.close() } catch (_: Exception) {}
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
