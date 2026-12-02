package app.mobil.companion

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** Écran unique : explique l'app et permet d'accorder les autorisations. */
class MainActivity : Activity() {

    private lateinit var list: LinearLayout
    private val commands by lazy { Commands(applicationContext) }

    private data class Perm(val key: String, val title: String, val desc: String, val perms: Array<String>)

    private val perms: List<Perm> by lazy {
        val photo = if (Build.VERSION.SDK_INT >= 33) "android.permission.READ_MEDIA_IMAGES"
        else "android.permission.READ_EXTERNAL_STORAGE"
        listOf(
            Perm("notifications", "Notifications", "Voir et répondre à tes notifications depuis le PC.", emptyArray()),
            Perm("sms", "SMS", "Lire tes conversations et envoyer des SMS depuis le PC.",
                arrayOf("android.permission.READ_SMS", "android.permission.SEND_SMS", "android.permission.RECEIVE_SMS")),
            Perm("calls", "Appels", "Voir qui appelle, décrocher, raccrocher et appeler depuis le PC.",
                arrayOf("android.permission.READ_PHONE_STATE", "android.permission.READ_CALL_LOG",
                    "android.permission.CALL_PHONE", "android.permission.ANSWER_PHONE_CALLS")),
            Perm("contacts", "Contacts", "Afficher les noms au lieu des numéros.", arrayOf("android.permission.READ_CONTACTS")),
            Perm("photos", "Photos", "Parcourir tes photos récentes depuis le PC.", arrayOf(photo)),
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = dp(20)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad * 2, pad, pad)
        }
        root.addView(TextView(this).apply {
            text = "Mobil Compagnon"
            textSize = 26f
            setTypeface(typeface, Typeface.BOLD)
        })
        root.addView(TextView(this).apply {
            text = "Relie ce téléphone à l'app Mobil sur ton PC. Branche-le en USB (ou connecte-le en Wi‑Fi) : " +
                    "le PC démarre la liaison tout seul. Accorde ci-dessous ce que tu veux utiliser."
            textSize = 15f
            setPadding(0, dp(8), 0, dp(16))
        })
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(list)
        root.addView(TextView(this).apply {
            text = "Tout passe par le câble USB ou par la connexion ADB : rien n'est envoyé sur Internet."
            textSize = 13f
            alpha = 0.7f
            setPadding(0, dp(16), 0, 0)
        })
        setContentView(ScrollView(this).apply { addView(root) })
    }

    override fun onResume() {
        super.onResume()
        render()
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf("android.permission.POST_NOTIFICATIONS"), 1)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        render()
        // Après deux refus, Android n'affiche plus la demande : on ouvre les réglages de l'app.
        if (requestCode >= 100 && grantResults.any { it != android.content.pm.PackageManager.PERMISSION_GRANTED } &&
            permissions.any { !shouldShowRequestPermissionRationale(it) }) {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        }
    }

    private fun render() {
        list.removeAllViews()
        val state = commands.permissions()
        perms.forEachIndexed { i, p ->
            val ok = state.optBoolean(p.key)
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(10), 0, dp(10))
            }
            val texts = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            }
            texts.addView(TextView(this).apply { text = p.title; textSize = 17f; setTypeface(typeface, Typeface.BOLD) })
            texts.addView(TextView(this).apply { text = p.desc; textSize = 13f; alpha = 0.75f })
            row.addView(texts)
            if (ok) {
                row.addView(TextView(this).apply { text = "✓ Activé"; setTextColor(Color.rgb(46, 160, 100)); textSize = 15f })
            } else {
                row.addView(Button(this).apply {
                    text = "Autoriser"
                    setOnClickListener { grant(p, 100 + i) }
                })
            }
            list.addView(row)
            list.addView(View(this).apply {
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 1)
                setBackgroundColor(Color.argb(40, 128, 128, 128))
            })
        }
    }

    private fun grant(p: Perm, code: Int) {
        if (p.key == "notifications") {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        } else {
            requestPermissions(p.perms, code)
        }
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
}
