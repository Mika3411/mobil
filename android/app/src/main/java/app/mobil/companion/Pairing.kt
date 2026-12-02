package app.mobil.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Demande d'un PC qui veut se relier en Wi‑Fi : le téléphone affiche son nom et le code,
 * l'utilisateur accepte ou refuse (notification, ou fenêtre si l'app est ouverte).
 */
object Pairing {
    private const val CHANNEL = "pairing"
    private const val NOTIF_ID = 7
    const val ACTION_ACCEPT = "app.mobil.companion.PAIR_ACCEPT"
    const val ACTION_REJECT = "app.mobil.companion.PAIR_REJECT"

    class Request(val pcName: String, val code: String) {
        internal val latch = CountDownLatch(1)
        @Volatile internal var accepted = false
    }

    @Volatile var pending: Request? = null
        private set

    /** Appelé par MainActivity pour afficher la demande quand l'app est au premier plan. */
    @Volatile var listener: ((Request?) -> Unit)? = null

    /** Bloque jusqu'à la réponse de l'utilisateur (ou 2 minutes). */
    fun ask(ctx: Context, pcName: String, code: String): Boolean {
        val req = Request(pcName, code)
        synchronized(this) {
            if (pending != null) throw IllegalStateException("Une autre demande de liaison est déjà affichée sur le téléphone.")
            pending = req
        }
        try {
            notify(ctx, req)
            listener?.invoke(req)
            req.latch.await(115, TimeUnit.SECONDS)
            return req.accepted
        } finally {
            synchronized(this) { if (pending === req) pending = null }
            ctx.getSystemService(NotificationManager::class.java)?.cancel(NOTIF_ID)
            listener?.invoke(null)
        }
    }

    fun answer(accept: Boolean) {
        val req = pending ?: return
        req.accepted = accept
        req.latch.countDown()
    }

    private fun notify(ctx: Context, req: Request) {
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL, "Demandes de liaison", NotificationManager.IMPORTANCE_HIGH)
        )
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        fun action(a: String, code: Int) = PendingIntent.getBroadcast(ctx, code,
            Intent(ctx, PairReceiver::class.java).setAction(a), flags)
        val open = PendingIntent.getActivity(ctx, 3,
            Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
        val text = "${req.pcName} veut se relier. Code : ${formatCode(req.code)}"
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Relier ce téléphone au PC ?")
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(
                "$text\n\nVérifie que ton PC affiche le même code avant d'accepter."))
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setContentIntent(open)
            .setAutoCancel(false)
            .setTimeoutAfter(120_000)
            .addAction(Notification.Action.Builder(null, "Autoriser", action(ACTION_ACCEPT, 1)).build())
            .addAction(Notification.Action.Builder(null, "Refuser", action(ACTION_REJECT, 2)).build())
        if (Build.VERSION.SDK_INT >= 31) n.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        try { nm.notify(NOTIF_ID, n.build()) } catch (_: SecurityException) {}
    }

    fun formatCode(code: String) = if (code.length == 6) code.substring(0, 3) + " " + code.substring(3) else code
}

class PairReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Pairing.ACTION_ACCEPT -> Pairing.answer(true)
            Pairing.ACTION_REJECT -> Pairing.answer(false)
        }
    }
}
