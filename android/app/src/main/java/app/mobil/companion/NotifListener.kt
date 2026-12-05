package app.mobil.companion

import android.app.Notification
import android.app.NotificationManager
import android.app.RemoteInput
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Bundle
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/** Lit les notifications du téléphone et les transmet au PC. */
class NotifListener : NotificationListenerService() {

    companion object {
        @Volatile private var instance: NotifListener? = null
        private val iconCache = HashMap<String, String?>()

        fun isEnabled(ctx: Context): Boolean {
            val flat = Settings.Secure.getString(ctx.contentResolver, "enabled_notification_listeners") ?: return false
            val me = ComponentName(ctx, NotifListener::class.java).flattenToString()
            return flat.split(":").any { it == me }
        }

        private fun svc(): NotifListener =
            instance ?: throw IllegalStateException("Accès aux notifications non accordé sur le téléphone")

        fun list(): JSONArray {
            val s = svc()
            val out = JSONArray()
            s.activeNotifications?.sortedByDescending { it.postTime }?.forEach { sbn ->
                s.toJson(sbn)?.let { out.put(it) }
            }
            return out
        }

        fun dismiss(key: String): Boolean {
            svc().cancelNotification(key)
            return true
        }

        private fun find(key: String): StatusBarNotification =
            svc().activeNotifications?.firstOrNull { it.key == key }
                ?: throw IllegalArgumentException("Notification introuvable (déjà fermée ?)")

        fun reply(key: String, text: String): Boolean {
            val s = svc()
            val sbn = find(key)
            val action = sbn.notification.actions?.firstOrNull { a -> a.remoteInputs?.isNotEmpty() == true }
                ?: throw IllegalArgumentException("Cette notification ne permet pas de répondre")
            val intent = Intent()
            val results = Bundle()
            for (ri in action.remoteInputs) results.putCharSequence(ri.resultKey, text)
            RemoteInput.addResultsToIntent(action.remoteInputs, intent, results)
            action.actionIntent.send(s, 0, intent)
            return true
        }

        fun action(key: String, index: Int): Boolean {
            val s = svc()
            val a = find(key).notification.actions?.getOrNull(index)
                ?: throw IllegalArgumentException("Action introuvable")
            a.actionIntent.send(s, 0, Intent())
            return true
        }
    }

    override fun onListenerConnected() { instance = this }
    override fun onListenerDisconnected() { if (instance === this) instance = null }
    override fun onDestroy() { if (instance === this) instance = null; super.onDestroy() }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (!Hub.hasClients) return
        toJson(sbn)?.let { Hub.broadcast("notification.posted", it) }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        if (!Hub.hasClients) return
        Hub.broadcast("notification.removed", JSONObject().put("key", sbn.key))
    }

    /** Ignore nos propres notifications, les résumés de groupe et les notifications permanentes. */
    fun toJson(sbn: StatusBarNotification): JSONObject? {
        val n = sbn.notification
        if (sbn.packageName == packageName) return null
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return null
        if (sbn.isOngoing && n.category != Notification.CATEGORY_CALL) return null
        val ex = n.extras
        val title = ex.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
        val text = (ex.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: ex.getCharSequence(Notification.EXTRA_TEXT))?.toString() ?: ""
        if (title.isBlank() && text.isBlank()) return null

        val actions = JSONArray()
        n.actions?.forEach { a ->
            actions.put(JSONObject()
                .put("title", a.title?.toString() ?: "")
                .put("reply", a.remoteInputs?.isNotEmpty() == true))
        }
        return JSONObject()
            .put("key", sbn.key)
            .put("package", sbn.packageName)
            .put("app", appLabel(sbn.packageName))
            .put("icon", appIcon(sbn.packageName) ?: JSONObject.NULL)
            .put("title", title)
            .put("text", text)
            .put("time", sbn.postTime)
            .put("clearable", sbn.isClearable)
            .put("category", n.category ?: JSONObject.NULL)
            .put("actions", actions)
            // Pour Windows : appel qui sonne (plein écran, CallStyle), notification silencieuse ou mise à jour.
            .put("ongoing", sbn.isOngoing)
            .put("fullScreen", n.fullScreenIntent != null)
            .put("callType", ex.getInt("android.callType", 0))
            .put("silent", isSilent(sbn))
            .put("alertOnce", n.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0)
    }

    /** Notification rangée par Android parmi les silencieuses (importance basse ou minimale). */
    private fun isSilent(sbn: StatusBarNotification): Boolean = try {
        val r = NotificationListenerService.Ranking()
        currentRanking?.getRanking(sbn.key, r) == true && r.importance in 1..NotificationManager.IMPORTANCE_LOW
    } catch (_: Exception) { false }

    private fun appLabel(pkg: String): String = try {
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
    } catch (_: Exception) { pkg }

    private fun appIcon(pkg: String): String? = synchronized(iconCache) {
        iconCache.getOrPut(pkg) {
            try {
                val d = packageManager.getApplicationIcon(pkg)
                val bmp = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888)
                val c = Canvas(bmp)
                d.setBounds(0, 0, 64, 64)
                d.draw(c)
                val bos = ByteArrayOutputStream()
                bmp.compress(Bitmap.CompressFormat.PNG, 100, bos)
                Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP)
            } catch (_: Exception) { null }
        }
    }
}
