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
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothServerSocket
import android.content.pm.PackageManager
import java.io.Closeable
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.util.UUID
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
        /** Profil « port série » (SPP) : Windows le présente comme un port COM. */
        val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
        private const val CHANNEL = "bridge"
        private const val TAG = "MobilBridge"
        @Volatile var token: String? = null
        @Volatile var running = false
    }

    private var server: ServerSocket? = null
    @Volatile private var btServer: BluetoothServerSocket? = null
    private lateinit var commands: Commands

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        Hub.appContext = applicationContext
        commands = Commands(applicationContext)
        goForeground()
        running = true
        startServer()
        startBluetooth()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        intent?.getStringExtra("token")?.takeIf { it.length >= 16 }?.let { token = it }
        if (intent?.getBooleanExtra("bluetoothChanged", false) == true) {
            stopBluetooth()
            startBluetooth()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        try { server?.close() } catch (_: Exception) {}
        stopBluetooth()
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
                    thread(name = "mobil-client", isDaemon = true) {
                        serve(socket.getInputStream(), socket.getOutputStream(), socket, "adb")
                    }
                }
            } catch (e: Exception) {
                if (running) Log.e(TAG, "Serveur arrêté", e)
            }
        }
    }

    /** Écoute Bluetooth (SPP) si l'utilisateur l'a activée dans l'app. */
    private fun startBluetooth() {
        if (!Prefs.bluetoothEnabled(this)) return
        if (Build.VERSION.SDK_INT >= 31 &&
            checkSelfPermission("android.permission.BLUETOOTH_CONNECT") != PackageManager.PERMISSION_GRANTED) return
        val adapter = getSystemService(BluetoothManager::class.java)?.adapter ?: return
        thread(name = "mobil-bt", isDaemon = true) {
            while (running && Prefs.bluetoothEnabled(this)) {
                try {
                    if (!adapter.isEnabled) { Thread.sleep(5000); continue }
                    val ss = adapter.listenUsingRfcommWithServiceRecord("Mobil", SPP_UUID)
                    btServer = ss
                    while (running) {
                        val sock = ss.accept()
                        thread(name = "mobil-bt-client", isDaemon = true) {
                            serve(sock.inputStream, sock.outputStream, sock, "bluetooth")
                        }
                    }
                } catch (e: SecurityException) {
                    Log.w(TAG, "Permission Bluetooth manquante", e)
                    return@thread
                } catch (e: Exception) {
                    if (!running || btServer == null) return@thread
                    Log.w(TAG, "Écoute Bluetooth interrompue, nouvel essai", e)
                    try { Thread.sleep(3000) } catch (_: InterruptedException) { return@thread }
                }
            }
        }
    }

    private fun stopBluetooth() {
        val s = btServer
        btServer = null
        try { s?.close() } catch (_: Exception) {}
    }

    private fun serve(input: InputStream, output: OutputStream, closer: Closeable, transport: String) {
        val client = Client(output, closer, transport)
        Hub.clients.add(client)
        try {
            input.bufferedReader(Charsets.UTF_8).useLines { lines ->
                for (line in lines) {
                    if (line.isBlank()) continue
                    val req = try { JSONObject(line) } catch (_: Exception) { continue }
                    val id = req.opt("id")
                    val cmd = req.optString("cmd")
                    val reply = JSONObject().put("id", id)

                    if (!client.authenticated) {
                        if (cmd == "hello" && checkToken(req.optString("token"), transport)) {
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

    /**
     * Par adb : jeton du démarrage ou clé de liaison.
     * Par Bluetooth : uniquement la clé de liaison, reçue auparavant par câble ou Wi‑Fi.
     */
    private fun checkToken(given: String, transport: String): Boolean {
        if (given.isEmpty()) return false
        val key = Prefs.linkKey(this)
        if (MessageDigest.isEqual(key.toByteArray(), given.toByteArray())) return true
        if (transport != "adb") return false
        val expected = token ?: return false
        return MessageDigest.isEqual(expected.toByteArray(), given.toByteArray())
    }
}
