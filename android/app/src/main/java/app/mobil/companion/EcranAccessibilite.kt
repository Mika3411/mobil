package app.mobil.companion

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Commande du téléphone depuis le PC, sans débogage : touchers, glissements, boutons Retour/Accueil
 * et écriture dans le champ de texte actif. Activé une seule fois à l'installation par câble.
 * Il n'agit que sur ordre du PC relié ; il ne lit ni n'envoie le contenu des écrans.
 */
class EcranAccessibilite : AccessibilityService() {
    companion object {
        @Volatile var instance: EcranAccessibilite? = null

        private fun svc(): EcranAccessibilite = instance ?: throw IllegalStateException(
            "La commande de l'écran n'est pas activée sur le téléphone : il faut refaire l'installation par câble une fois.")

        /** x, y entre 0 et 1 (part de la largeur/hauteur de l'écran). */
        fun tap(req: JSONObject): Boolean = svc().gesture(listOf(pt(req, "x", "y")), 0, if (req.optBoolean("long")) 700 else 60)

        fun swipe(req: JSONObject): Boolean =
            svc().gesture(listOf(pt(req, "x1", "y1"), pt(req, "x2", "y2")), 0, req.optLong("ms", 300).coerceIn(50, 3000))

        fun key(name: String): Boolean = svc().performGlobalAction(when (name) {
            "back" -> GLOBAL_ACTION_BACK
            "home" -> GLOBAL_ACTION_HOME
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            "quick" -> GLOBAL_ACTION_QUICK_SETTINGS
            "power" -> GLOBAL_ACTION_POWER_DIALOG
            "lock" -> if (Build.VERSION.SDK_INT >= 28) GLOBAL_ACTION_LOCK_SCREEN else throw IllegalArgumentException("Verrouillage indisponible")
            else -> throw IllegalArgumentException("Bouton inconnu : $name")
        })

        fun text(t: String): Boolean = svc().edit { cur, s, e -> Triple(cur.substring(0, s) + t + cur.substring(e), s + t.length, true) }

        fun erase(): Boolean = svc().edit { cur, s, e ->
            if (s != e) Triple(cur.substring(0, s) + cur.substring(e), s, true)
            else if (s == 0) Triple(cur, 0, false)
            else {
                // Un caractère, ou une paire de substitution (émoji) entière.
                val n = if (s >= 2 && Character.isSurrogatePair(cur[s - 2], cur[s - 1])) 2 else 1
                Triple(cur.substring(0, s - n) + cur.substring(s), s - n, true)
            }
        }

        fun enter(): Boolean {
            val node = svc().focused() ?: throw IllegalStateException("Aucune zone de texte n'est active sur le téléphone.")
            if (Build.VERSION.SDK_INT >= 30 &&
                node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)) return true
            return text("\n")
        }

        private fun pt(req: JSONObject, kx: String, ky: String): Pair<Float, Float> {
            val x = req.getDouble(kx).toFloat().coerceIn(0f, 1f)
            val y = req.getDouble(ky).toFloat().coerceIn(0f, 1f)
            return x to y
        }
    }

    override fun onServiceConnected() { instance = this }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}
    override fun onDestroy() { instance = null; super.onDestroy() }
    override fun onUnbind(intent: android.content.Intent?): Boolean { instance = null; return super.onUnbind(intent) }

    private fun screen(): Pair<Int, Int> {
        val wm = getSystemService(android.view.WindowManager::class.java)
        return if (Build.VERSION.SDK_INT >= 30) {
            val b = wm.maximumWindowMetrics.bounds; b.width() to b.height()
        } else {
            val m = android.util.DisplayMetrics()
            @Suppress("DEPRECATION") wm.defaultDisplay.getRealMetrics(m); m.widthPixels to m.heightPixels
        }
    }

    /** Toucher (un point) ou glissement (deux points), attend la fin du geste. */
    private fun gesture(points: List<Pair<Float, Float>>, start: Long, duration: Long): Boolean {
        val (w, h) = screen()
        val path = Path()
        points.forEachIndexed { i, (x, y) ->
            val px = (x * (w - 1)); val py = (y * (h - 1))
            if (i == 0) path.moveTo(px, py) else path.lineTo(px, py)
        }
        val g = GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, start, duration)).build()
        val done = CountDownLatch(1)
        var ok = false
        val sent = dispatchGesture(g, object : GestureResultCallback() {
            override fun onCompleted(d: GestureDescription?) { ok = true; done.countDown() }
            override fun onCancelled(d: GestureDescription?) { done.countDown() }
        }, null)
        if (!sent) return false
        done.await(duration + 2000, TimeUnit.MILLISECONDS)
        return ok
    }

    private fun focused(): AccessibilityNodeInfo? =
        rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable }

    /** Modifie le texte du champ actif au curseur (sans passer par le clavier du téléphone). */
    private fun edit(change: (String, Int, Int) -> Triple<String, Int, Boolean>): Boolean {
        val node = focused() ?: throw IllegalStateException(
            "Aucune zone de texte n'est active sur le téléphone : touchez d'abord la zone où écrire.")
        // Le texte d'un champ vide est souvent son indication (« Message… ») : on la remplace.
        val cur = if (Build.VERSION.SDK_INT >= 26 && node.isShowingHintText) "" else node.text?.toString() ?: ""
        var s = node.textSelectionStart; var e = node.textSelectionEnd
        if (s < 0 || e < 0 || s > cur.length || e > cur.length) { s = cur.length; e = cur.length }
        if (s > e) { val t = s; s = e; e = t }
        val (next, caret, changed) = change(cur, s, e)
        if (!changed) return true
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, next)
        }
        if (!node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) return false
        val sel = Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, caret)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, caret)
        }
        node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel)
        return true
    }
}
