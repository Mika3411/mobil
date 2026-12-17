package app.mobil.companion

import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.SystemClock
import android.util.Base64
import android.util.DisplayMetrics
import android.util.Log
import android.view.WindowManager
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import kotlin.concurrent.thread

/**
 * Écran du téléphone sur le PC sans débogage : partage d'écran Android (MediaProjection),
 * envoyé en images JPEG sur la liaison chiffrée avec le PC.
 *
 * Android demande l'accord « Commencer le partage d'écran ? ». Cet accord est donné une seule fois
 * pour toutes par le PC pendant le réglage par câble (appops PROJECT_MEDIA) ; Ma Voix Compagnon
 * ne valide jamais cette fenêtre lui-même. Sans ce réglage, la fenêtre d'Android s'affiche normalement.
 */
object ScreenState {
    @Volatile var running = false
    @Volatile var denied = false
    @Volatile var width = 0
    @Volatile var height = 0
    @Volatile var maxSize = 1080
    @Volatile var fps = 8
    @Volatile var quality = 55
    @Volatile var lastError: String? = null

    fun status(): JSONObject = JSONObject()
        .put("access", ScreenAccess.enabled)
        .put("capturing", running)
        .put("width", width)
        .put("height", height)
        .put("error", lastError ?: JSONObject.NULL)
}

/** Dernière image prête, envoyée au PC dès que la précédente est partie (jamais d'embouteillage). */
object ScreenStream {
    private val lock = Object()
    private var frame: JSONObject? = null
    @Volatile private var sender: Thread? = null

    fun offer(jpeg: ByteArray, w: Int, h: Int) {
        val msg = JSONObject()
            .put("w", w).put("h", h)
            .put("jpeg", Base64.encodeToString(jpeg, Base64.NO_WRAP))
        synchronized(lock) { frame = msg; lock.notifyAll() }
        ensureSender()
    }

    private fun ensureSender() {
        if (sender?.isAlive == true) return
        synchronized(this) {
            if (sender?.isAlive == true) return
            sender = thread(name = "mobil-screen-send", isDaemon = true) {
                while (ScreenState.running) {
                    val f = synchronized(lock) {
                        while (frame == null && ScreenState.running) lock.wait(1000)
                        frame.also { frame = null }
                    } ?: continue
                    Hub.broadcastScreen(f)
                }
            }
        }
    }

    fun clear() = synchronized(lock) { frame = null; lock.notifyAll() }
}

/**
 * Activité invisible : allume l'écran et, si demandé, demande le partage d'écran à Android.
 * Elle se ferme aussitôt.
 */
class ScreenActivity : Activity() {

    companion object {
        const val EXTRA_PROJECT = "project"
        private const val REQ = 4242

        fun start(ctx: Context, project: Boolean) {
            ctx.startActivity(Intent(ctx, ScreenActivity::class.java)
                .putExtra(EXTRA_PROJECT, project)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION
                    or Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS))
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        // Écran verrouillé : affiche le code (à taper depuis le PC), sans rien valider.
        getSystemService(KeyguardManager::class.java)?.let { km ->
            if (km.isKeyguardLocked && Build.VERSION.SDK_INT >= 26) km.requestDismissKeyguard(this, null)
        }
        if (!intent.getBooleanExtra(EXTRA_PROJECT, false) || ScreenState.running) { finish(); return }
        val mpm = getSystemService(MediaProjectionManager::class.java)!!
        val ask = if (Build.VERSION.SDK_INT >= 34) {
            mpm.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        } else {
            mpm.createScreenCaptureIntent()
        }
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(ask, REQ)
        } catch (e: Exception) {
            ScreenState.denied = true
            ScreenState.lastError = "Partage d'écran indisponible : ${e.message}"
            finish()
        }
    }

    @Deprecated("API Activity")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ) {
            if (resultCode == RESULT_OK && data != null) {
                val i = Intent(this, ScreenService::class.java)
                    .putExtra("code", resultCode)
                    .putExtra("data", data)
                startForegroundService(i)
            } else {
                ScreenState.denied = true
                ScreenState.lastError = "Partage d'écran refusé sur le téléphone."
            }
        }
        finish()
    }
}

/** Service au premier plan (exigé par Android) qui tient le partage d'écran. */
class ScreenService : Service() {

    companion object {
        private const val TAG = "MobilScreen"
        private const val CHANNEL = "screen"

        fun stop(ctx: Context) {
            if (!ScreenState.running) return
            ctx.stopService(Intent(ctx, ScreenService::class.java))
        }
    }

    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var reader: ImageReader? = null
    private var worker: HandlerThread? = null
    private var handler: Handler? = null
    private var lastFrameAt = 0L
    private var rotationCheck: Runnable? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        goForeground()
        if (projection != null) return START_NOT_STICKY
        val code = intent?.getIntExtra("code", 0) ?: 0
        @Suppress("DEPRECATION")
        val data: Intent? = intent?.getParcelableExtra("data")
        if (data == null) { stopSelf(); return START_NOT_STICKY }
        try {
            val mpm = getSystemService(MediaProjectionManager::class.java)!!
            val mp = mpm.getMediaProjection(code, data) ?: throw IllegalStateException("Partage refusé")
            projection = mp
            val t = HandlerThread("mobil-screen").also { it.start() }
            worker = t
            val h = Handler(t.looper)
            handler = h
            mp.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() { h.post { stopSelf() } }
            }, h)
            ScreenState.running = true
            ScreenState.denied = false
            ScreenState.lastError = null
            h.post { createDisplay() }
            watchRotation(h)
        } catch (e: Exception) {
            Log.e(TAG, "Partage d'écran impossible", e)
            ScreenState.lastError = "Partage d'écran impossible : ${e.message}"
            stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        ScreenState.running = false
        ScreenStream.clear()
        rotationCheck?.let { handler?.removeCallbacks(it) }
        try { display?.release() } catch (_: Exception) {}
        try { reader?.close() } catch (_: Exception) {}
        try { projection?.stop() } catch (_: Exception) {}
        display = null; reader = null; projection = null
        worker?.quitSafely()
        Hub.broadcast("screen.state", ScreenState.status())
        super.onDestroy()
    }

    private fun goForeground() {
        val nm = getSystemService(NotificationManager::class.java)!!
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Écran sur le PC", NotificationManager.IMPORTANCE_LOW))
        val n = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Ma Voix Mobile")
            .setContentText("L'écran est affiché sur ton PC")
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(2, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(2, n)
        }
    }

    /** Taille envoyée au PC : celle de l'écran, réduite à maxSize pour le plus grand côté, en nombres pairs. */
    private fun targetSize(): Triple<Int, Int, Int> {
        val wm = getSystemService(WindowManager::class.java)!!
        val (rw, rh) = if (Build.VERSION.SDK_INT >= 30) {
            val b = wm.maximumWindowMetrics.bounds; Pair(b.width(), b.height())
        } else {
            val m = DisplayMetrics(); @Suppress("DEPRECATION") wm.defaultDisplay.getRealMetrics(m); Pair(m.widthPixels, m.heightPixels)
        }
        val scale = minOf(1.0, ScreenState.maxSize.toDouble() / maxOf(rw, rh))
        val w = (rw * scale).toInt() and 1.inv()
        val h = (rh * scale).toInt() and 1.inv()
        return Triple(maxOf(w, 2), maxOf(h, 2), resources.displayMetrics.densityDpi)
    }

    private fun createDisplay() {
        val mp = projection ?: return
        val (w, h, dpi) = targetSize()
        val r = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
        r.setOnImageAvailableListener({ onImage(it) }, handler)
        val old = reader
        reader = r
        ScreenState.width = w
        ScreenState.height = h
        val d = display
        if (d == null) {
            display = mp.createVirtualDisplay("MaVoixMobile", w, h, dpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, r.surface, null, handler)
        } else {
            d.resize(w, h, dpi)
            d.surface = r.surface
        }
        try { old?.close() } catch (_: Exception) {}
        Hub.broadcast("screen.state", ScreenState.status())
    }

    /** L'écran a tourné : on refait l'image dans le bon sens. */
    private fun watchRotation(h: Handler) {
        val r = object : Runnable {
            override fun run() {
                if (!ScreenState.running) return
                val (w, hh, _) = targetSize()
                if (w != ScreenState.width || hh != ScreenState.height) createDisplay()
                h.postDelayed(this, 700)
            }
        }
        rotationCheck = r
        h.postDelayed(r, 700)
    }

    private fun onImage(r: ImageReader) {
        val img = try { r.acquireLatestImage() } catch (_: Exception) { null } ?: return
        try {
            val now = SystemClock.uptimeMillis()
            if (now - lastFrameAt < 1000L / ScreenState.fps.coerceIn(1, 30)) return
            if (r !== reader) return
            lastFrameAt = now
            val plane = img.planes[0]
            val pixelStride = plane.pixelStride
            val rowPadding = plane.rowStride - pixelStride * img.width
            val wide = Bitmap.createBitmap(img.width + rowPadding / pixelStride, img.height, Bitmap.Config.ARGB_8888)
            wide.copyPixelsFromBuffer(plane.buffer)
            val bmp = if (rowPadding == 0) wide else Bitmap.createBitmap(wide, 0, 0, img.width, img.height).also { wide.recycle() }
            val out = ByteArrayOutputStream(64 * 1024)
            bmp.compress(Bitmap.CompressFormat.JPEG, ScreenState.quality.coerceIn(20, 90), out)
            val w = bmp.width; val h = bmp.height
            bmp.recycle()
            ScreenStream.offer(out.toByteArray(), w, h)
        } catch (e: Exception) {
            Log.w(TAG, "Image ignorée", e)
        } finally {
            img.close()
        }
    }
}
