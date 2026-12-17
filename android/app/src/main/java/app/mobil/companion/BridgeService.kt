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
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import android.net.wifi.WifiManager
import android.provider.Settings
import java.util.UUID
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import kotlin.concurrent.thread

/**
 * Service au premier plan qui attend le PC de trois façons :
 *  - sur 127.0.0.1, par « adb forward » (câble ou débogage sans fil), avec un jeton transmis par adb ;
 *  - en Bluetooth (port série), avec la clé de liaison ;
 *  - sur le Wi‑Fi : il répond aux recherches du PC et accepte un canal chiffré (SecureChannel),
 *    authentifié par la clé de liaison, ou une première liaison validée par l'utilisateur.
 */
class BridgeService : Service() {

    companion object {
        const val PORT = 28183
        const val LAN_PORT = 28184
        const val DISCOVERY_PORT = 28185
        /** Profil « port série » (SPP) : Windows le présente comme un port COM. */
        val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
        private const val CHANNEL = "bridge"
        private const val TAG = "MobilBridge"
        @Volatile var token: String? = null
        @Volatile var running = false
    }

    private var server: ServerSocket? = null
    @Volatile private var btServer: BluetoothServerSocket? = null
    @Volatile private var lanServer: ServerSocket? = null
    @Volatile private var lanUdp: DatagramSocket? = null
    private var multicastLock: WifiManager.MulticastLock? = null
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
        startLan()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        intent?.getStringExtra("token")?.takeIf { it.length >= 16 }?.let { token = it }
        if (intent?.getBooleanExtra("bluetoothChanged", false) == true) {
            stopBluetooth()
            startBluetooth()
        }
        if (intent?.getBooleanExtra("lanChanged", false) == true) {
            stopLan()
            startLan()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        try { server?.close() } catch (_: Exception) {}
        stopBluetooth()
        stopLan()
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
            .setContentTitle("Ma Voix Mobile")
            .setContentText("Prêt : ton PC peut trouver ce téléphone")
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
                        serveStreams(socket.getInputStream(), socket.getOutputStream(), socket, "adb")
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
                            serveStreams(sock.inputStream, sock.outputStream, sock, "bluetooth")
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

    // ---------- Wi‑Fi ----------

    private fun deviceName(): String =
        Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() }
            ?: listOf(Build.MANUFACTURER.replaceFirstChar { it.uppercase() }, Build.MODEL).joinToString(" ")

    /** Rend le téléphone visible sur le Wi‑Fi : réponse aux recherches du PC et connexions chiffrées. */
    private fun startLan() {
        if (!Prefs.lanEnabled(this)) return
        try {
            val wm = applicationContext.getSystemService(WifiManager::class.java)
            multicastLock = wm?.createMulticastLock("mobil")?.apply { setReferenceCounted(false); acquire() }
        } catch (_: Exception) {}

        thread(name = "mobil-lan", isDaemon = true) {
            try {
                val s = ServerSocket()
                s.reuseAddress = true
                s.bind(InetSocketAddress(LAN_PORT), 8)
                lanServer = s
                while (!s.isClosed) {
                    val socket = s.accept()
                    thread(name = "mobil-lan-client", isDaemon = true) {
                        try {
                            socket.tcpNoDelay = true
                            socket.keepAlive = true
                            socket.soTimeout = 15000 // échange de clés
                            val reader = socket.getInputStream().bufferedReader(Charsets.UTF_8)
                            val ch = SecureChannel.accept(reader, socket.getOutputStream(), deviceName(), commands.deviceId())
                            socket.soTimeout = 0
                            serve({ ch.readLine() }, { ch.writeLine(it) }, socket, "lan", ch)
                        } catch (e: Exception) {
                            Log.w(TAG, "Connexion Wi‑Fi refusée", e)
                            try { socket.close() } catch (_: Exception) {}
                        }
                    }
                }
            } catch (e: Exception) {
                if (running && lanServer != null) Log.e(TAG, "Serveur Wi‑Fi arrêté", e)
            }
        }

        thread(name = "mobil-discovery", isDaemon = true) {
            try {
                val udp = DatagramSocket(null)
                udp.reuseAddress = true
                udp.broadcast = true
                udp.bind(InetSocketAddress(DISCOVERY_PORT))
                lanUdp = udp
                val buf = ByteArray(2048)
                while (!udp.isClosed) {
                    val p = DatagramPacket(buf, buf.size)
                    udp.receive(p)
                    val msg = try { JSONObject(String(p.data, 0, p.length, Charsets.UTF_8)) } catch (_: Exception) { continue }
                    if (msg.optInt("mobil") != 1 || msg.optString("type") != "discover") continue
                    val reply = JSONObject()
                        .put("mobil", 1)
                        .put("type", "here")
                        .put("name", deviceName())
                        .put("id", commands.deviceId())
                        .put("port", LAN_PORT)
                        .toString().toByteArray(Charsets.UTF_8)
                    try { udp.send(DatagramPacket(reply, reply.size, p.address, p.port)) } catch (_: Exception) {}
                }
            } catch (e: Exception) {
                if (running && lanUdp != null) Log.e(TAG, "Découverte Wi‑Fi arrêtée", e)
            }
        }
    }

    private fun stopLan() {
        val s = lanServer; lanServer = null
        val u = lanUdp; lanUdp = null
        try { s?.close() } catch (_: Exception) {}
        try { u?.close() } catch (_: Exception) {}
        try { multicastLock?.release() } catch (_: Exception) {}
        multicastLock = null
        for (c in Hub.clients) if (c.transport == "lan") c.close()
    }

    // ---------- protocole commun ----------

    private fun serveStreams(input: InputStream, output: OutputStream, closer: Closeable, transport: String) {
        val reader = input.bufferedReader(Charsets.UTF_8)
        val writer = output.bufferedWriter(Charsets.UTF_8)
        serve({ reader.readLine() }, { line -> writer.write(line); writer.write("\n"); writer.flush() }, closer, transport, null)
    }

    private fun serve(
        readLine: () -> String?,
        writeLine: (String) -> Unit,
        closer: Closeable,
        transport: String,
        channel: SecureChannel?,
    ) {
        val client = Client(writeLine, closer, transport)
        Hub.clients.add(client)
        try {
            while (true) {
                val line = readLine() ?: break
                if (line.isBlank()) continue
                val req = try { JSONObject(line) } catch (_: Exception) { continue }
                val id = req.opt("id")
                val cmd = req.optString("cmd")
                val reply = JSONObject().put("id", id)

                if (!client.authenticated) {
                    if (channel != null) {
                        if (!authenticateLan(client, channel, cmd, req, reply)) break
                    } else if (cmd == "hello" && checkToken(req.optString("token"), transport)) {
                        client.authenticated = true
                        client.send(reply.put("ok", true).put("data", commands.hello()))
                    } else {
                        client.send(reply.put("ok", false).put("error", "Jeton refusé"))
                        break
                    }
                    continue
                }

                if (cmd == "screen.start") {
                    if (transport == "bluetooth") {
                        client.send(reply.put("ok", false).put("error", "L'écran ne passe pas par le Bluetooth : relie le téléphone en Wi‑Fi."))
                        continue
                    }
                    client.wantsScreen = true
                }
                if (cmd == "screen.stop") {
                    client.wantsScreen = false
                    if (Hub.clients.any { it.wantsScreen }) { client.send(reply.put("ok", true).put("data", ScreenState.status())); continue }
                }

                // Chaque commande tourne à part pour ne pas bloquer les suivantes.
                thread(isDaemon = true) {
                    try {
                        client.send(reply.put("ok", true).put("data", commands.run(cmd, req)))
                    } catch (e: SecurityException) {
                        client.send(reply.put("ok", false).put("error", "Permission manquante sur le téléphone : ouvre Ma Voix Compagnon pour l'accorder."))
                    } catch (e: Exception) {
                        client.send(reply.put("ok", false).put("error", e.message ?: e.toString()))
                    }
                }
            }
        } catch (_: Exception) {
        } finally {
            client.close()
        }
    }

    /**
     * Wi‑Fi : « hello » avec la preuve de la clé de liaison (PC déjà relié),
     * ou « pair » : l'utilisateur accepte le PC sur le téléphone après avoir comparé le code.
     */
    private fun authenticateLan(client: Client, ch: SecureChannel, cmd: String, req: JSONObject, reply: JSONObject): Boolean {
        val key = Prefs.linkKey(this)
        when (cmd) {
            "hello" -> {
                if (SecureChannel.sameProof(req.optString("proof"), ch.proof(key, "pc"))) {
                    client.authenticated = true
                    client.send(reply.put("ok", true).put("data", commands.hello().put("proof", ch.proof(key, "phone"))))
                    return true
                }
                client.send(reply.put("ok", false).put("error", "Jeton refusé"))
                return false
            }
            "pair" -> {
                val pc = req.optString("pc").replace(Regex("[\\p{Cntrl}]"), "").take(60).ifBlank { "Un PC" }
                val ok = try { Pairing.ask(this, pc, ch.code) } catch (e: IllegalStateException) {
                    client.send(reply.put("ok", false).put("error", e.message))
                    return false
                }
                if (!ok) {
                    client.send(reply.put("ok", false).put("error", "Liaison refusée sur le téléphone (ou sans réponse)."))
                    return false
                }
                client.authenticated = true
                client.send(reply.put("ok", true).put("data", JSONObject()
                    .put("key", key)
                    .put("deviceId", commands.deviceId())
                    .put("info", commands.hello())))
                return true
            }
            else -> {
                client.send(reply.put("ok", false).put("error", "Jeton refusé"))
                return false
            }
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
