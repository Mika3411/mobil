package app.mobil.companion

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Context
import android.content.Intent
import android.graphics.Path
import android.graphics.Point
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Commande de l'écran sans débogage : toucher, glisser, touches Retour/Accueil, écriture.
 * Le service d'accessibilité est activé une seule fois (par le PC, pendant le réglage par câble).
 * Il n'agit que sur ordre du PC relié ; il ne lit ni n'envoie rien de lui-même.
 */
class ScreenAccess : AccessibilityService() {

    companion object {
        @Volatile var instance: ScreenAccess? = null
        val enabled: Boolean get() = instance != null

        fun need(): ScreenAccess = instance ?: throw IllegalStateException(
            "Commande de l'écran inactive : fais une fois le réglage « Écran sans débogage » depuis le PC, par câble.")
    }

    private val main = Handler(Looper.getMainLooper())

    override fun onServiceConnected() { instance = this }
    override fun onUnbind(intent: Intent?): Boolean { instance = null; return super.onUnbind(intent) }
    override fun onDestroy() { instance = null; super.onDestroy() }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}

    /** Taille réelle de l'écran, en pixels, dans l'orientation actuelle. */
    fun screenSize(): Point {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        return if (Build.VERSION.SDK_INT >= 30) {
            val b = wm.maximumWindowMetrics.bounds
            Point(b.width(), b.height())
        } else {
            val p = Point()
            @Suppress("DEPRECATION") wm.defaultDisplay.getRealSize(p)
            p
        }
    }

    /** Coordonnées 0..1 (fraction de l'écran) vers des pixels, bornées à l'écran. */
    private fun px(x: Double, y: Double): Pair<Float, Float> {
        val s = screenSize()
        val cx = x.coerceIn(0.0, 1.0) * (s.x - 1)
        val cy = y.coerceIn(0.0, 1.0) * (s.y - 1)
        return Pair(cx.toFloat(), cy.toFloat())
    }

    private fun dispatch(path: Path, durationMs: Long): Boolean {
        val g = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, durationMs.coerceIn(1, 10000)))
            .build()
        val done = CountDownLatch(1)
        var ok = false
        main.post {
            val started = dispatchGesture(g, object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) { ok = true; done.countDown() }
                override fun onCancelled(gestureDescription: GestureDescription?) { done.countDown() }
            }, main)
            if (!started) done.countDown()
        }
        done.await(durationMs + 3000, TimeUnit.MILLISECONDS)
        return ok
    }

    fun tap(x: Double, y: Double, durationMs: Long = 60): Boolean {
        val (a, b) = px(x, y)
        return dispatch(Path().apply { moveTo(a, b) }, durationMs)
    }

    fun swipe(x1: Double, y1: Double, x2: Double, y2: Double, durationMs: Long): Boolean {
        val (a, b) = px(x1, y1)
        val (c, d) = px(x2, y2)
        return dispatch(Path().apply { moveTo(a, b); lineTo(c, d) }, durationMs)
    }

    fun key(name: String): Boolean {
        val action = when (name) {
            "back" -> GLOBAL_ACTION_BACK
            "home" -> GLOBAL_ACTION_HOME
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            "quick" -> GLOBAL_ACTION_QUICK_SETTINGS
            "power" -> GLOBAL_ACTION_POWER_DIALOG
            "lock" -> if (Build.VERSION.SDK_INT >= 28) GLOBAL_ACTION_LOCK_SCREEN else return false
            "shot" -> if (Build.VERSION.SDK_INT >= 28) GLOBAL_ACTION_TAKE_SCREENSHOT else return false
            else -> throw IllegalArgumentException("Touche inconnue : $name")
        }
        return performGlobalAction(action)
    }

    /** Champ de saisie qui a le curseur, s'il y en a un. */
    private fun focusedField(): AccessibilityNodeInfo? =
        findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable }

    /** Texte réellement tapé dans le champ (sans le texte d'aide grisé). */
    private fun currentText(node: AccessibilityNodeInfo): String {
        val t = node.text?.toString() ?: return ""
        if (Build.VERSION.SDK_INT >= 26 && node.isShowingHintText) return ""
        return t
    }

    private fun setText(node: AccessibilityNodeInfo, text: String): Boolean {
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        if (!node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) return false
        val sel = Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, text.length)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, text.length)
        }
        node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel)
        return true
    }

    /** Ajoute le texte à la fin du champ qui a le curseur (accents et emojis compris). */
    fun type(text: String): Boolean {
        require(text.length <= 5000) { "Texte trop long (5000 caractères au plus)" }
        val node = focusedField() ?: throw IllegalStateException(
            "Aucun champ de saisie : touche d'abord la zone où écrire.")
        return setText(node, currentText(node) + text)
    }

    /** Efface le dernier caractère (ou le dernier emoji) du champ qui a le curseur. */
    fun erase(): Boolean {
        val node = focusedField() ?: return false
        val t = currentText(node)
        if (t.isEmpty()) return true
        val cut = t.offsetByCodePoints(t.length, -1)
        return setText(node, t.substring(0, cut))
    }

    /** Touche « Entrée » du clavier (envoyer, rechercher, aller à la ligne selon le champ). */
    fun enter(): Boolean {
        val node = focusedField() ?: return false
        if (Build.VERSION.SDK_INT >= 30) {
            return node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
        }
        return setText(node, currentText(node) + "\n")
    }
}
