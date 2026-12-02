package app.mobil.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import org.json.JSONObject
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import kotlin.concurrent.thread

/**
 * Service au premier plan qui écoute sur 127.0.0.1 du téléphone.
 * Le PC s'y connecte par « adb forward » : rien n'est exposé sur le réseau Wi‑Fi.
 * Un jeton, transmis par adb au démarrage, empêche les autres applis du téléphone de s'y connecter.
 */
class BridgeService : Service() {

    companion object {
        const val PORT = 28183
        private const val CHANNEL = "bridge"
        private const val TAG = "MobilBridge"
        @Volatile var token: String? = null
        @Volatile var running = false
    }

    private var server: ServerSocket? = null
    private lateinit var commands: Commands

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        Hub.appContext = applicationContext
        commands = Commands(applicationContext)
        goForeground()
        startServer()
        running = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        intent?.getStringExtra("token")?.takeIf { it.length >= 16 }?.let { token = it }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        try { server?.close() } catch (_: Exception) {}
        for (c in Hub.clients) c.close()
        super.onDestroy()
    }

    private fun goForeground() {
        val nm = getSystemService(NotificationManager::class.java)!!
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL, "Connexion au PC", NotificationManager.IMPORTANCE_MIN)
        )
        val n = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Mobil")
            .setContentText("Relié à ton PC")
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        } else {
            startForeground(1, n)
        }
    }

    private fun startServer() {
        thread(name = "mobil-server", isDaemon = true) {
            try {
                val s = ServerSocket(PORT, 8, InetAddress.getByName("127.0.0.1"))
                s.reuseAddress = true
                server = s
                while (!s.isClosed) {
                    val socket = s.accept()
                    thread(name = "mobil-client", isDaemon = true) { serve(socket) }
                }
            } catch (e: Exception) {
                if (running) Log.e(TAG, "Serveur arrêté", e)
            }
        }
    }

    private fun serve(socket: Socket) {
        val client = Client(socket)
        Hub.clients.add(client)
        try {
            socket.getInputStream().bufferedReader(Charsets.UTF_8).useLines { lines ->
                for (line in lines) {
                    if (line.isBlank()) continue
                    val req = try { JSONObject(line) } catch (_: Exception) { continue }
                    val id = req.opt("id")
                    val cmd = req.optString("cmd")
                    val reply = JSONObject().put("id", id)

                    if (!client.authenticated) {
                        if (cmd == "hello" && checkToken(req.optString("token"))) {
                            client.authenticated = true
                            client.send(reply.put("ok", true).put("data", commands.hello()))
                        } else {
                            client.send(reply.put("ok", false).put("error", "Jeton refusé"))
                            break
                        }
                        continue
                    }

                    // Chaque commande tourne à part pour ne pas bloquer les suivantes.
                    thread(isDaemon = true) {
                        try {
                            client.send(reply.put("ok", true).put("data", commands.run(cmd, req)))
                        } catch (e: SecurityException) {
                            client.send(reply.put("ok", false).put("error", "Permission manquante sur le téléphone : ouvre Mobil Compagnon pour l'accorder."))
                        } catch (e: Exception) {
                            client.send(reply.put("ok", false).put("error", e.message ?: e.toString()))
                        }
                    }
                }
            }
        } catch (_: Exception) {
        } finally {
            client.close()
        }
    }

    private fun checkToken(given: String): Boolean {
        val expected = token ?: return false
        return MessageDigest.isEqual(expected.toByteArray(), given.toByteArray())
    }
}
