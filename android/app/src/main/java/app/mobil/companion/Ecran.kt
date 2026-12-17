package app.mobil.companion

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.SystemClock
import android.util.Base64
import android.util.DisplayMetrics
import android.view.WindowManager
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.zip.CRC32

/**
 * Écran du téléphone sur le PC, sans débogage : capture par MediaProjection (images JPEG envoyées
 * par la liaison chiffrée de Mobil Compagnon) et commande par le service d'accessibilité.
 *
 * L'autorisation de capture est donnée une seule fois, à l'installation par câble
 * (« appops set … PROJECT_MEDIA allow ») : Android ne redemande plus à chaque affichage.
 * Les fenêtres protégées (FLAG_SECURE : banques, mots de passe) restent noires, comme Android le veut.
 */
object Ecran {
    @Volatile var maxSize = 1280
    @Volatile var fps = 8
    @Volatile var quality = 60
    @Volatile var running = false
    @Volatile var lastError: String? = null
    @Volatile var lastFrameAt = 0L
    /** Dernier signe de la fenêtre du PC (elle redemande l'état toutes les 5 s). */
    @Volatile var lastPing = 0L
    fun ping() { lastPing = SystemClock.uptimeMillis() }

    fun start(ctx: Context, req: JSONObject): JSONObject {
        ping()
        maxSize = req.optInt("maxSize", 1280).coerceIn(320, 2400)
        fps = req.optInt("fps", 8).coerceIn(1, 20)
        quality = req.optInt("quality", 60).coerceIn(20, 90)
        if (running) {
            EcranService.instance?.forceNextFrame()
            return state(ctx)
        }
        lastError = null
        val i = Intent(ctx, EcranActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION or Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS)
        ctx.startActivity(i)
        // La capture démarre dans le service ; on attend un peu pour donner une réponse claire.
        val until = SystemClock.uptimeMillis() + 6000
        while (!running && lastError == null && SystemClock.uptimeMillis() < until) Thread.sleep(100)
        if (lastError != null) throw IllegalStateException(lastError)
        if (!running) throw IllegalStateException(
            "Le téléphone n'a pas autorisé l'affichage de l'écran. Il faut refaire l'installation par câble une fois.")
        return state(ctx)
    }

    fun stop(ctx: Context): JSONObject {
        ctx.stopService(Intent(ctx, EcranService::class.java))
        running = false
        return state(ctx)
    }

    fun state(ctx: Context): JSONObject = ping().let { JSONObject() }
        .put("running", running)
        .put("control", EcranAccessibilite.instance != null)
        .put("error", lastError ?: JSONObject.NULL)
}

/** Activité invisible : obtient le jeton de capture (sans question si l'autorisation a été donnée par câble). */
class EcranActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Téléphone en veille : l'écran se rallume pour être affiché sur le PC.
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        val mpm = getSystemService(MediaProjectionManager::class.java)
        @Suppress("DEPRECATION")
        startActivityForResult(mpm.createScreenCaptureIntent(), 1)
    }

    @Deprecated("API Activity")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (resultCode == RESULT_OK && data != null) {
            val i = Intent(this, EcranService::class.java).putExtra("code", resultCode).putExtra("data", data)
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i) else startService(i)
        } else {
            Ecran.lastError = "L'affichage de l'écran a été refusé sur le téléphone."
        }
        finish()
        overridePendingTransition(0, 0)
    }
}

class EcranService : Service() {
    companion object { @Volatile var instance: EcranService? = null }

    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var reader: ImageReader? = null
    private val thread = HandlerThread("ecran").apply { start() }
    private val handler = Handler(thread.looper)
    private var lastSent = 0L
    private var lastCrc = -1L
    private var noClientSince = 0L
    private var frame = 0L
    @Volatile private var force = true
    private var realW = 0
    private var realH = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        instance = this
        goForeground()
        val code = intent?.getIntExtra("code", 0) ?: 0
        @Suppress("DEPRECATION")
        val data: Intent? = intent?.getParcelableExtra("data")
        if (projection == null && data != null) {
            try {
                val mpm = getSystemService(MediaProjectionManager::class.java)
                projection = mpm.getMediaProjection(code, data)
                projection?.registerCallback(object : MediaProjection.Callback() {
                    override fun onStop() { handler.post { release(); stopSelf() } }
                }, handler)
                createDisplay()
                Ecran.running = true
                handler.postDelayed(watchdog, 5000)
            } catch (e: Exception) {
                Ecran.lastError = "Capture impossible : ${e.message}"
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    fun forceNextFrame() { force = true }

    // Même écran immobile (aucune image nouvelle) : sans PC relié pendant 10 s, la capture s'arrête.
    private val watchdog = object : Runnable {
        override fun run() {
            val now = SystemClock.uptimeMillis()
            // Fenêtre fermée (ou PC parti) : plus de signe depuis 15 s, la capture s'arrête.
            if (!Hub.hasClients || now - Ecran.lastPing > 15_000) { stopSelf(); return }
            handler.postDelayed(this, 5000)
        }
    }

    private fun goForeground() {
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(NotificationChannel("ecran", "Écran sur le PC", NotificationManager.IMPORTANCE_LOW))
        }
        val n: Notification = (if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "ecran") else @Suppress("DEPRECATION") Notification.Builder(this))
            .setContentTitle("Écran affiché sur le PC")
            .setContentText("Ma Voix Mobile montre et commande l'écran")
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= 29) startForeground(42, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        else startForeground(42, n)
    }

    private fun screenSize(): Pair<Int, Int> {
        val wm = getSystemService(WindowManager::class.java)
        return if (Build.VERSION.SDK_INT >= 30) {
            val b = wm.maximumWindowMetrics.bounds
            b.width() to b.height()
        } else {
            val m = DisplayMetrics()
            @Suppress("DEPRECATION") wm.defaultDisplay.getRealMetrics(m)
            m.widthPixels to m.heightPixels
        }
    }

    private fun createDisplay() {
        val (w, h) = screenSize()
        realW = w; realH = h
        val scale = minOf(1f, Ecran.maxSize.toFloat() / maxOf(w, h))
        val cw = (w * scale).toInt() and 1.inv()
        val ch = (h * scale).toInt() and 1.inv()
        val r = ImageReader.newInstance(cw, ch, PixelFormat.RGBA_8888, 2)
        r.setOnImageAvailableListener({ onImage(it) }, handler)
        val density = resources.displayMetrics.densityDpi
        val old = display
        if (old == null) {
            display = projection?.createVirtualDisplay("ma-voix-ecran", cw, ch, density,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, r.surface, null, handler)
        } else {
            old.resize(cw, ch, density)
            old.surface = r.surface
        }
        reader?.close()
        reader = r
        force = true
    }

    // La rotation change la taille de l'écran : l'image suit.
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        handler.post {
            val (w, h) = screenSize()
            if (w != realW || h != realH) try { createDisplay() } catch (_: Exception) {}
        }
    }

    private fun onImage(r: ImageReader) {
        val image = try { r.acquireLatestImage() } catch (_: Exception) { null } ?: return
        try {
            val now = SystemClock.uptimeMillis()
            // Plus aucun PC relié depuis 10 s (fenêtre fermée brutalement, Wi‑Fi coupé) : la capture s'arrête.
            if (!Hub.hasClients) {
                if (noClientSince == 0L) noClientSince = now
                else if (now - noClientSince > 10_000) { noClientSince = 0L; stopSelf() }
                return
            }
            noClientSince = 0L
            if (!force && now - lastSent < 1000L / Ecran.fps) return
            val plane = image.planes[0]
            val rowPadding = plane.rowStride - plane.pixelStride * image.width
            val full = Bitmap.createBitmap(image.width + rowPadding / plane.pixelStride, image.height, Bitmap.Config.ARGB_8888)
            full.copyPixelsFromBuffer(plane.buffer)
            val bmp = if (rowPadding == 0) full else Bitmap.createBitmap(full, 0, 0, image.width, image.height).also { full.recycle() }
            val out = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, Ecran.quality, out)
            val w = bmp.width; val h = bmp.height
            bmp.recycle()
            val bytes = out.toByteArray()
            val crc = CRC32().apply { update(bytes) }.value
            // Image identique à la précédente : rien à envoyer (sauf une fois par seconde, pour une nouvelle fenêtre).
            if (!force && crc == lastCrc && now - lastSent < 1000) return
            lastCrc = crc; lastSent = now; force = false
            Ecran.lastFrameAt = System.currentTimeMillis()
            Hub.broadcast("ecran.image", JSONObject()
                .put("n", ++frame).put("w", w).put("h", h).put("sw", realW).put("sh", realH)
                .put("jpeg", Base64.encodeToString(bytes, Base64.NO_WRAP)))
        } catch (_: Exception) {
        } finally {
            image.close()
        }
    }

    private fun release() {
        Ecran.running = false
        try { display?.release() } catch (_: Exception) {}
        try { reader?.close() } catch (_: Exception) {}
        try { projection?.stop() } catch (_: Exception) {}
        display = null; reader = null; projection = null
    }

    override fun onDestroy() {
        handler.removeCallbacks(watchdog)
        handler.post { release() }
        thread.quitSafely()
        instance = null
        Ecran.running = false
        Hub.broadcast("ecran.fin", null)
        super.onDestroy()
    }
}
