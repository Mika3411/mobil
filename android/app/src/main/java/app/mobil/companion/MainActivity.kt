package app.mobil.companion

import android.app.Activity
import android.app.AlertDialog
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
    private lateinit var btBox: LinearLayout
    private lateinit var lanBox: LinearLayout
    private var pairDialog: AlertDialog? = null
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
            Perm("contacts", "Contacts", "Afficher les noms, et ajouter, modifier ou supprimer des contacts depuis le PC.",
                arrayOf("android.permission.READ_CONTACTS", "android.permission.WRITE_CONTACTS")),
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
            text = "Ma Voix Compagnon"
            textSize = 26f
            setTypeface(typeface, Typeface.BOLD)
        })
        root.addView(TextView(this).apply {
            text = "Sur ton PC, ouvre Ma Voix Mobile et clique sur « Ajouter un téléphone » : ce téléphone apparaît " +
                    "tout seul s'il est sur le même Wi‑Fi. Accepte ensuite la demande qui s'affiche ici " +
                    "en vérifiant que le code est le même que sur le PC.\n\nAccorde ci-dessous ce que tu veux utiliser."
            textSize = 15f
            setPadding(0, dp(8), 0, dp(16))
        })
        lanBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, 0, 0, dp(16))
        }
        root.addView(lanBox)
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(list)
        btBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(24), 0, 0)
        }
        root.addView(btBox)
        root.addView(TextView(this).apply {
            text = "Tout reste chez toi : câble, Bluetooth ou Wi‑Fi local chiffré. Rien n'est envoyé sur Internet."
            textSize = 13f
            alpha = 0.7f
            setPadding(0, dp(16), 0, 0)
        })
        setContentView(ScrollView(this).apply { addView(root) })
    }

    override fun onResume() {
        super.onResume()
        if (Prefs.lanEnabled(this) && !BridgeService.running) {
            try { startForegroundService(Intent(this, BridgeService::class.java)) } catch (_: Exception) {}
        }
        Pairing.listener = { req -> runOnUiThread { showPairing(req) } }
        showPairing(Pairing.pending)
        render()
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf("android.permission.POST_NOTIFICATIONS"), 1)
        }
    }

    override fun onPause() {
        super.onPause()
        Pairing.listener = null
        pairDialog?.dismiss()
        pairDialog = null
    }

    /** Demande de liaison d'un PC, affichée en grand quand l'app est ouverte. */
    private fun showPairing(req: Pairing.Request?) {
        pairDialog?.dismiss()
        pairDialog = null
        if (req == null || isFinishing) return
        pairDialog = AlertDialog.Builder(this)
            .setTitle("Relier ce téléphone au PC ?")
            .setMessage("« ${req.pcName} » veut se relier à ce téléphone.\n\nCode : ${Pairing.formatCode(req.code)}\n\n" +
                    "Accepte seulement si ton PC affiche exactement le même code.")
            .setPositiveButton("Autoriser") { _, _ -> Pairing.answer(true) }
            .setNegativeButton("Refuser") { _, _ -> Pairing.answer(false) }
            .setCancelable(false)
            .show()
    }

    private fun renderLan() {
        lanBox.removeAllViews()
        val on = Prefs.lanEnabled(this)
        lanBox.addView(TextView(this).apply {
            text = if (on) "✓ Visible par ton PC sur le Wi‑Fi" else "Invisible sur le Wi‑Fi"
            textSize = 17f
            setTypeface(typeface, Typeface.BOLD)
            if (on) setTextColor(Color.rgb(46, 160, 100))
        })
        lanBox.addView(TextView(this).apply {
            text = if (on) "Messages, appels, notifications et photos sans câble. Seuls les PC que tu as acceptés peuvent s'y relier."
            else "Le PC ne pourra se relier que par câble ou Bluetooth."
            textSize = 13f
            alpha = 0.8f
            setPadding(0, dp(4), 0, dp(6))
        })
        lanBox.addView(Button(this).apply {
            text = if (on) "Rendre invisible" else "Rendre visible"
            setOnClickListener {
                Prefs.setLanEnabled(this@MainActivity, !on)
                val i = Intent(this@MainActivity, BridgeService::class.java).putExtra("lanChanged", true)
                try { if (!on) startForegroundService(i) else if (BridgeService.running) startService(i) } catch (_: Exception) {}
                renderLan()
            }
        })
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == BT_REQUEST && grantResults.firstOrNull() == android.content.pm.PackageManager.PERMISSION_GRANTED) {
            toggleBluetooth(true)
        }
        render()
        // Après deux refus, Android n'affiche plus la demande : on ouvre les réglages de l'app.
        if (requestCode >= 100 && grantResults.any { it != android.content.pm.PackageManager.PERMISSION_GRANTED } &&
            permissions.any { !shouldShowRequestPermissionRationale(it) }) {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        }
    }

    private fun renderBluetooth() {
        btBox.removeAllViews()
        val on = Prefs.bluetoothEnabled(this)
        btBox.addView(TextView(this).apply {
            text = "Liaison Bluetooth"
            textSize = 20f
            setTypeface(typeface, Typeface.BOLD)
        })
        btBox.addView(TextView(this).apply {
            text = "Sans câble ni Wi‑Fi : messages, appels, notifications et sonnerie passent par le Bluetooth. " +
                    "L'écran et les fichiers demandent le câble ou le Wi‑Fi.\n\n" +
                    "1. Relie d'abord le téléphone une fois au PC (Wi‑Fi ou câble) : Ma Voix Mobile reçoit alors sa clé de liaison.\n" +
                    "2. Appaire le téléphone avec ton PC dans les réglages Bluetooth de Windows.\n" +
                    "3. Active la liaison ci-dessous, puis choisis « Bluetooth » dans Ma Voix Mobile sur le PC."
            textSize = 13f
            alpha = 0.8f
            setPadding(0, dp(6), 0, dp(10))
        })
        btBox.addView(Button(this).apply {
            text = if (on) "Désactiver la liaison Bluetooth" else "Activer la liaison Bluetooth"
            setOnClickListener { toggleBluetooth(!on) }
        })
        if (on) btBox.addView(TextView(this).apply {
            text = "✓ Le téléphone attend la connexion du PC en Bluetooth."
            setTextColor(Color.rgb(46, 160, 100))
            setPadding(0, dp(6), 0, 0)
        })
    }

    private fun toggleBluetooth(on: Boolean) {
        if (on && Build.VERSION.SDK_INT >= 31 &&
            checkSelfPermission("android.permission.BLUETOOTH_CONNECT") != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf("android.permission.BLUETOOTH_CONNECT"), BT_REQUEST)
            return
        }
        Prefs.setBluetoothEnabled(this, on)
        val i = Intent(this, BridgeService::class.java).putExtra("bluetoothChanged", true)
        if (on) startForegroundService(i) else if (BridgeService.running) startService(i)
        renderBluetooth()
    }

    private fun render() {
        renderLan()
        renderBluetooth()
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

    companion object {
        private const val BT_REQUEST = 50
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
}
