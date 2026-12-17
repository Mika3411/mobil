package app.mobil.companion

import android.annotation.SuppressLint
import android.content.ContentProviderOperation
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.CallLog
import android.provider.ContactsContract
import android.provider.MediaStore
import android.provider.Telephony
import android.telecom.TelecomManager
import android.telephony.SmsManager
import android.util.Base64
import android.util.Size
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/** Toutes les commandes que le PC peut envoyer. */
class Commands(private val ctx: Context) {

    fun run(cmd: String, req: JSONObject): Any? = when (cmd) {
        "ping" -> "pong"
        "link.key" -> JSONObject().put("key", Prefs.linkKey(ctx)).put("deviceId", deviceId())
        "status" -> JSONObject().put("battery", battery()).put("model", Build.MODEL)
            .put("manufacturer", Build.MANUFACTURER).put("android", Build.VERSION.RELEASE)
        "permissions" -> permissions()
        "sms.threads" -> smsThreads(req.optInt("limit", 60))
        "sms.messages" -> smsMessages(req.getLong("threadId"), req.optInt("limit", 200))
        "sms.send" -> smsSend(req.getString("to"), req.getString("body"))
        "calls.log" -> callLog(req.optInt("limit", 100))
        "call.dial" -> dial(req.getString("number"))
        "call.answer" -> answer()
        "call.end" -> endCall()
        "notif.list" -> NotifListener.list()
        "notif.dismiss" -> NotifListener.dismiss(req.getString("key"))
        "notif.reply" -> NotifListener.reply(req.getString("key"), req.getString("text"))
        "notif.action" -> NotifListener.action(req.getString("key"), req.getInt("index"))
        "contacts.list" -> contacts()
        "contacts.debug" -> contactsDebug(req.getLong("contactId"), req.optLong("raw", -1))
        "contacts.add" -> contactAdd(req.getString("name"), strings(req.optJSONArray("numbers")))
        "contacts.update" -> contactUpdate(req.getLong("contactId"), req.getString("expectName"), longs(req.optJSONArray("raws")),
            req.getString("name"), strings(req.optJSONArray("numbers")))
        "contacts.delete" -> contactDelete(req.getLong("contactId"), req.getString("expectName"), longs(req.optJSONArray("raws")))
        "clipboard.set" -> clipboardSet(req.getString("text"))
        "apps.labels" -> appLabels(strings(req.optJSONArray("packages")))
        "apps.icons" -> appIcons(strings(req.optJSONArray("packages") ?: req.optJSONArray("pkgs")), req.optInt("size", 96))
        "photos.list" -> photos(req.optInt("limit", 60), req.optInt("offset", 0))
        "photos.thumb" -> thumb(req.getLong("photoId"), req.optInt("size", 256))
        "screen.status" -> ScreenState.status()
        "screen.start" -> screenStart(req.optInt("maxSize", 1080), req.optInt("fps", 8), req.optInt("quality", 55))
        "screen.stop" -> { ScreenService.stop(ctx); ScreenState.status() }
        "screen.wake" -> { ScreenActivity.start(ctx, false); true }
        "screen.tap" -> ScreenAccess.need().tap(req.getDouble("x"), req.getDouble("y"))
        "screen.long" -> ScreenAccess.need().tap(req.getDouble("x"), req.getDouble("y"), 800)
        "screen.swipe" -> ScreenAccess.need().swipe(req.getDouble("x1"), req.getDouble("y1"),
            req.getDouble("x2"), req.getDouble("y2"), req.optLong("ms", 300))
        "screen.key" -> ScreenAccess.need().key(req.getString("key"))
        "screen.text" -> ScreenAccess.need().type(req.getString("text"))
        "screen.erase" -> ScreenAccess.need().erase()
        "screen.enter" -> ScreenAccess.need().enter()
        "phone.ring" -> ring(true)
        "phone.stopRing" -> ring(false)
        else -> throw IllegalArgumentException("Commande inconnue : $cmd")
    }

    fun hello(): JSONObject = JSONObject()
        .put("app", "Mobil Compagnon")
        .put("version", appVersion())
        .put("android", Build.VERSION.RELEASE)
        .put("model", Build.MODEL)
        .put("manufacturer", Build.MANUFACTURER)
        .put("deviceId", deviceId())
        .put("permissions", permissions())

    @SuppressLint("HardwareIds")
    fun deviceId(): String = android.provider.Settings.Secure.getString(ctx.contentResolver,
        android.provider.Settings.Secure.ANDROID_ID) ?: "inconnu"

    private fun appVersion(): String = try {
        ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName ?: "?"
    } catch (_: Exception) { "?" }

    // ---------- permissions ----------

    private fun granted(p: String) = ctx.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    fun permissions(): JSONObject {
        val photos = if (Build.VERSION.SDK_INT >= 33) "android.permission.READ_MEDIA_IMAGES"
        else "android.permission.READ_EXTERNAL_STORAGE"
        return JSONObject()
            .put("notifications", NotifListener.isEnabled(ctx))
            .put("sms", granted("android.permission.READ_SMS") && granted("android.permission.SEND_SMS"))
            .put("contacts", granted("android.permission.READ_CONTACTS"))
            .put("calls", granted("android.permission.READ_PHONE_STATE") &&
                    granted("android.permission.READ_CALL_LOG") &&
                    granted("android.permission.CALL_PHONE") &&
                    granted("android.permission.ANSWER_PHONE_CALLS"))
            .put("photos", granted(photos))
    }

    // ---------- contacts ----------

    private val nameCache = HashMap<String, String?>()

    fun contactName(number: String?): String? {
        if (number.isNullOrBlank() || !granted("android.permission.READ_CONTACTS")) return null
        synchronized(nameCache) { if (nameCache.containsKey(number)) return nameCache[number] }
        var name: String? = null
        try {
            val uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(number))
            ctx.contentResolver.query(uri, arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) name = it.getString(0)
            }
        } catch (_: Exception) {}
        synchronized(nameCache) { nameCache[number] = name }
        return name
    }

    /** Tous les contacts qui ont un numéro, triés par nom (favoris d'abord). */
    fun contacts(): JSONArray {
        val out = JSONArray()
        if (!granted("android.permission.READ_CONTACTS")) throw IllegalStateException("Autorise l'accès aux contacts dans Ma Voix Compagnon")
        val byId = LinkedHashMap<Long, JSONObject>()
        ctx.contentResolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            arrayOf(
                ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                ContactsContract.CommonDataKinds.Phone.NUMBER,
                ContactsContract.CommonDataKinds.Phone.STARRED,
                ContactsContract.CommonDataKinds.Phone.RAW_CONTACT_ID,
            ),
            null, null,
            ContactsContract.CommonDataKinds.Phone.STARRED + " DESC, " +
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " COLLATE LOCALIZED ASC",
        )?.use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                val number = c.getString(2)?.trim().orEmpty()
                if (number.isEmpty()) continue
                val o = byId.getOrPut(id) {
                    JSONObject().put("id", id).put("name", c.getString(1) ?: number)
                        .put("starred", c.getInt(3) == 1).put("numbers", JSONArray()).put("raws", JSONArray())
                }
                val raws = o.getJSONArray("raws")
                val raw = c.getLong(4)
                var known = false
                for (i in 0 until raws.length()) if (raws.getLong(i) == raw) known = true
                if (!known) raws.put(raw)
                val nums = o.getJSONArray("numbers")
                val norm = number.replace(Regex("[\\s.-]"), "")
                var dup = false
                for (i in 0 until nums.length()) if (nums.getString(i).replace(Regex("[\\s.-]"), "") == norm) dup = true
                if (!dup) nums.put(number)
            }
        }
        for (o in byId.values) out.put(o)
        return out
    }

    private fun strings(a: JSONArray?): List<String> {
        if (a == null) return emptyList()
        return (0 until a.length()).map { a.getString(it).trim() }.filter { it.isNotEmpty() }
    }

    private fun longs(a: JSONArray?): List<Long> {
        if (a == null) return emptyList()
        return (0 until a.length()).map { a.getLong(it) }
    }

    /**
     * Sécurité : avant toute modification, on relit chaque fiche brute une par une et on vérifie
     * qu'elle appartient bien au contact attendu (même identifiant, même nom, pas déjà supprimée).
     * Si quoi que ce soit ne correspond pas, on ne touche à rien.
     */
    private fun verifiedRaws(contactId: Long, expectName: String, raws: List<Long>): List<Long> {
        require(raws.isNotEmpty() && raws.size <= 5) { "Contact à vérifier : liste de fiches invalide" }
        // Sur Samsung, une sélection sur contact_id renvoie un autre contact : on ne s'en sert jamais.
        // Chaque fiche est relue par son seul _id, et on vérifie dans la ligne même contact, nom et état.
        require(raws.toSet().size == raws.size) { "Contact à vérifier : fiches en double" }
        for (raw in raws) {
            var why = "fiche introuvable"
            // Jamais d'identifiant collé à l'URI : sur Samsung il peut être ignoré (et viser la 1re fiche).
            ctx.contentResolver.query(
                ContactsContract.RawContacts.CONTENT_URI,
                arrayOf(ContactsContract.RawContacts._ID, ContactsContract.RawContacts.CONTACT_ID,
                    ContactsContract.RawContacts.DISPLAY_NAME_PRIMARY, ContactsContract.RawContacts.DELETED),
                ContactsContract.RawContacts._ID + "=?", arrayOf(raw.toString()), null,
            )?.use { c ->
                why = when {
                    c.count != 1 -> "${c.count} fiches trouvées"
                    !c.moveToFirst() -> "lecture impossible"
                    c.getLong(0) != raw -> "fiche ${c.getLong(0)} au lieu de $raw"
                    c.getLong(1) != contactId -> "contact ${c.getLong(1)} au lieu de $contactId"
                    c.getInt(3) != 0 -> "fiche déjà supprimée"
                    !sameName(c.getString(2), expectName) -> "nom « ${c.getString(2)} » au lieu de « $expectName »"
                    else -> ""
                }
            }
            require(why.isEmpty()) { "Sécurité : la fiche $raw ne correspond pas ($why), rien n'a été changé" }
        }
        return raws
    }

    /** Compare deux noms sans tenir compte des espaces (insécables compris) ni de la forme Unicode. */
    private fun sameName(a: String?, b: String): Boolean {
        fun norm(x: String) = java.text.Normalizer.normalize(x, java.text.Normalizer.Form.NFC)
            .replace(Regex("[\\s\\u00A0\\u202F]+"), " ").trim()
        return a != null && norm(a) == norm(b)
    }

    /** Diagnostic en lecture seule : ce que voit vraiment le carnet d'adresses pour un contact. */
    fun contactsDebug(id: Long, raw: Long): JSONObject {
        val out = JSONObject()
        fun dump(uri: Uri, proj: Array<String>, sel: String?, args: Array<String>?, limit: Int = 10): JSONArray {
            val a = JSONArray()
            try {
                ctx.contentResolver.query(uri, proj, sel, args, null)?.use { c ->
                    a.put(JSONObject().put("count", c.count))
                    var n = 0
                    while (c.moveToNext() && n++ < limit) {
                        val row = JSONObject()
                        for (i in proj.indices) row.put(proj[i], c.getString(i) ?: JSONObject.NULL)
                        a.put(row)
                    }
                } ?: a.put("null cursor")
            } catch (e: Exception) { a.put("error: " + e.message) }
            return a
        }
        val rc = ContactsContract.RawContacts.CONTENT_URI
        val rcProj = arrayOf(ContactsContract.RawContacts._ID, ContactsContract.RawContacts.CONTACT_ID,
            ContactsContract.RawContacts.DELETED, ContactsContract.RawContacts.ACCOUNT_TYPE,
            ContactsContract.RawContacts.DISPLAY_NAME_PRIMARY)
        out.put("rawUri", rc.toString())
        out.put("byContactId", dump(rc, rcProj, ContactsContract.RawContacts.CONTACT_ID + "=?", arrayOf(id.toString())))
        out.put("byContactIdNotDeleted", dump(rc, rcProj,
            ContactsContract.RawContacts.CONTACT_ID + "=? AND " + ContactsContract.RawContacts.DELETED + "=0", arrayOf(id.toString())))
        if (raw >= 0) {
            out.put("byRawId", dump(rc, rcProj, ContactsContract.RawContacts._ID + "=?", arrayOf(raw.toString())))
            out.put("byRawUri", dump(ContentUris.withAppendedId(rc, raw), rcProj, null, null))
        }
        out.put("noSelectionFirstRows", dump(rc, rcProj, null, null, 3))
        out.put("entity", dump(ContactsContract.RawContactsEntity.CONTENT_URI,
            arrayOf(ContactsContract.RawContactsEntity._ID, ContactsContract.RawContactsEntity.CONTACT_ID,
                ContactsContract.RawContactsEntity.DELETED, ContactsContract.RawContactsEntity.MIMETYPE),
            ContactsContract.RawContactsEntity.CONTACT_ID + "=?", arrayOf(id.toString())))
        return out
    }

    private fun needWrite() {
        if (!granted("android.permission.WRITE_CONTACTS")) {
            throw IllegalStateException("Autorise la modification des contacts dans Ma Voix Compagnon")
        }
    }

    private fun phoneInsert(rawIndex: Int?, rawId: Long?, number: String): ContentProviderOperation {
        val b = ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
        if (rawIndex != null) b.withValueBackReference(ContactsContract.Data.RAW_CONTACT_ID, rawIndex)
        else b.withValue(ContactsContract.Data.RAW_CONTACT_ID, rawId)
        return b.withValue(ContactsContract.Data.MIMETYPE, ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE)
            .withValue(ContactsContract.CommonDataKinds.Phone.NUMBER, number)
            .withValue(ContactsContract.CommonDataKinds.Phone.TYPE, ContactsContract.CommonDataKinds.Phone.TYPE_MOBILE)
            .build()
    }

    /** Crée un contact sur le téléphone (compte local). Renvoie son identifiant. */
    fun contactAdd(name: String, numbers: List<String>): JSONObject {
        needWrite()
        require(name.isNotBlank() || numbers.isNotEmpty()) { "Il faut un nom ou un numéro" }
        val ops = ArrayList<ContentProviderOperation>()
        ops.add(ContentProviderOperation.newInsert(ContactsContract.RawContacts.CONTENT_URI)
            .withValue(ContactsContract.RawContacts.ACCOUNT_TYPE, null)
            .withValue(ContactsContract.RawContacts.ACCOUNT_NAME, null)
            .build())
        ops.add(ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
            .withValueBackReference(ContactsContract.Data.RAW_CONTACT_ID, 0)
            .withValue(ContactsContract.Data.MIMETYPE, ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE)
            .withValue(ContactsContract.CommonDataKinds.StructuredName.DISPLAY_NAME, name.trim())
            .build())
        for (n in numbers) ops.add(phoneInsert(0, null, n))
        val res = ctx.contentResolver.applyBatch(ContactsContract.AUTHORITY, ops)
        val rawId = res[0].uri?.let { ContentUris.parseId(it) } ?: -1L
        var contactId = -1L
        ctx.contentResolver.query(ContactsContract.RawContacts.CONTENT_URI, arrayOf(ContactsContract.RawContacts.CONTACT_ID),
            ContactsContract.RawContacts._ID + "=?", arrayOf(rawId.toString()), null)?.use { if (it.moveToFirst()) contactId = it.getLong(0) }
        synchronized(nameCache) { nameCache.clear() }
        return JSONObject().put("id", contactId).put("raw", rawId)
    }

    /**
     * Lignes « nom » et « numéro » d'une fiche brute. Chaque ligne renvoyée est vérifiée :
     * si l'une n'appartient pas à cette fiche, on arrête tout (la requête a été mal comprise).
     * Ensuite on ne supprime que par Data._ID, une ligne à la fois.
     */
    private fun dataRowsOf(raw: Long): List<Long> {
        val ids = ArrayList<Long>()
        val name = ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE
        val phone = ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE
        ctx.contentResolver.query(ContactsContract.Data.CONTENT_URI,
            arrayOf(ContactsContract.Data._ID, ContactsContract.Data.RAW_CONTACT_ID, ContactsContract.Data.MIMETYPE),
            ContactsContract.Data.RAW_CONTACT_ID + "=? AND " + ContactsContract.Data.MIMETYPE + " IN (?,?)",
            arrayOf(raw.toString(), name, phone), null)?.use { c ->
            while (c.moveToNext()) {
                val mime = c.getString(2)
                require(c.getLong(1) == raw && (mime == name || mime == phone)) {
                    "Sécurité : réponse inattendue du carnet d'adresses, rien n'a été changé"
                }
                ids.add(c.getLong(0))
            }
        }
        require(ids.size <= 30) { "Sécurité : trop de lignes pour un seul contact, rien n'a été changé" }
        return ids
    }

    /** Change le nom et remplace la liste des numéros d'un contact. */
    fun contactUpdate(id: Long, expectName: String, expectRaws: List<Long>, name: String, numbers: List<String>): Boolean {
        needWrite()
        val raws = verifiedRaws(id, expectName, expectRaws)
        val ops = ArrayList<ContentProviderOperation>()
        for (raw in raws) for (dataId in dataRowsOf(raw)) {
            ops.add(ContentProviderOperation.newDelete(ContactsContract.Data.CONTENT_URI)
                .withSelection(ContactsContract.Data._ID + "=?", arrayOf(dataId.toString())).build())
        }
        val first = raws[0]
        ops.add(ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
            .withValue(ContactsContract.Data.RAW_CONTACT_ID, first)
            .withValue(ContactsContract.Data.MIMETYPE, ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE)
            .withValue(ContactsContract.CommonDataKinds.StructuredName.DISPLAY_NAME, name.trim())
            .build())
        for (n in numbers) ops.add(phoneInsert(null, first, n))
        ctx.contentResolver.applyBatch(ContactsContract.AUTHORITY, ops)
        synchronized(nameCache) { nameCache.clear() }
        return true
    }

    /** Supprime un contact du téléphone. */
    fun contactDelete(id: Long, expectName: String, expectRaws: List<Long>): Boolean {
        needWrite()
        val raws = verifiedRaws(id, expectName, expectRaws)
        var n = 0
        val sel = ContactsContract.RawContacts._ID + "=?"
        for (raw in raws) {
            val args = arrayOf(raw.toString())
            // La même sélection doit viser exactement cette fiche (relue) avant qu'on l'utilise pour supprimer.
            var count = 0; var same = false
            ctx.contentResolver.query(ContactsContract.RawContacts.CONTENT_URI,
                arrayOf(ContactsContract.RawContacts._ID, ContactsContract.RawContacts.CONTACT_ID), sel, args, null)?.use {
                count = it.count
                if (count == 1 && it.moveToFirst()) same = it.getLong(0) == raw && it.getLong(1) == id
            }
            require(count == 1 && same) { "Sécurité : sélection ambiguë ($count fiches), rien n'a été supprimé" }
            n += ctx.contentResolver.delete(ContactsContract.RawContacts.CONTENT_URI, sel, args)
        }
        synchronized(nameCache) { nameCache.clear() }
        return n > 0
    }

    // ---------- Presse-papiers ----------

    /** Met du texte dans le presse-papiers du téléphone (pour coller accents et emojis). */
    fun clipboardSet(text: String): Boolean {
        require(text.length <= 5000) { "Texte trop long (5000 caractères au plus)" }
        val done = java.util.concurrent.CountDownLatch(1)
        var error: Exception? = null
        Handler(Looper.getMainLooper()).post {
            try {
                val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
                cm.setPrimaryClip(android.content.ClipData.newPlainText("Mobil", text))
            } catch (e: Exception) { error = e } finally { done.countDown() }
        }
        check(done.await(3, java.util.concurrent.TimeUnit.SECONDS)) { "Le presse-papiers du téléphone ne répond pas" }
        error?.let { throw IllegalStateException("Presse-papiers refusé : ${it.message}") }
        return true
    }

    // ---------- Applications ----------

    /** Noms affichés des applications, par nom de paquet (lecture seule). Paquets inconnus ignorés. */
    fun appLabels(pkgs: List<String>): JSONObject {
        val out = JSONObject()
        val pm = ctx.packageManager
        for (pkg in pkgs.take(400)) {
            try {
                val info = pm.getApplicationInfo(pkg, 0)
                out.put(pkg, pm.getApplicationLabel(info).toString().replace(Regex("\\s+"), " ").trim())
            } catch (_: Exception) {
            }
        }
        return out
    }

    /** Logos des applications (PNG en base64), par nom de paquet. Les paquets inconnus sont ignorés. */
    fun appIcons(pkgs: List<String>, size: Int): JSONObject {
        val out = JSONObject()
        val px = size.coerceIn(32, 192)
        val pm = ctx.packageManager
        for (pkg in pkgs.take(400)) {
            try {
                val d = pm.getApplicationIcon(pkg)
                val bmp = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
                val canvas = android.graphics.Canvas(bmp)
                d.setBounds(0, 0, px, px)
                d.draw(canvas)
                val bo = ByteArrayOutputStream()
                bmp.compress(Bitmap.CompressFormat.PNG, 100, bo)
                bmp.recycle()
                out.put(pkg, Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP))
            } catch (_: Exception) {
            }
        }
        return out
    }

    // ---------- SMS ----------

    private fun smsJson(c: android.database.Cursor): JSONObject {
        val address = c.getString(c.getColumnIndexOrThrow(Telephony.Sms.ADDRESS))
        return JSONObject()
            .put("id", c.getLong(c.getColumnIndexOrThrow(Telephony.Sms._ID)))
            .put("threadId", c.getLong(c.getColumnIndexOrThrow(Telephony.Sms.THREAD_ID)))
            .put("address", address ?: "")
            .put("body", c.getString(c.getColumnIndexOrThrow(Telephony.Sms.BODY)) ?: "")
            .put("date", c.getLong(c.getColumnIndexOrThrow(Telephony.Sms.DATE)))
            .put("outgoing", c.getInt(c.getColumnIndexOrThrow(Telephony.Sms.TYPE)) != Telephony.Sms.MESSAGE_TYPE_INBOX)
            .put("read", c.getInt(c.getColumnIndexOrThrow(Telephony.Sms.READ)) == 1)
    }

    private val smsProjection = arrayOf(
        Telephony.Sms._ID, Telephony.Sms.THREAD_ID, Telephony.Sms.ADDRESS,
        Telephony.Sms.BODY, Telephony.Sms.DATE, Telephony.Sms.TYPE, Telephony.Sms.READ
    )

    fun smsThreads(limit: Int): JSONArray {
        val seen = LinkedHashMap<Long, JSONObject>()
        val unread = HashMap<Long, Int>()
        ctx.contentResolver.query(
            Telephony.Sms.CONTENT_URI, smsProjection, null, null, "${Telephony.Sms.DATE} DESC"
        )?.use { c ->
            var scanned = 0
            while (c.moveToNext() && scanned < 5000) {
                scanned++
                val m = smsJson(c)
                val t = m.getLong("threadId")
                if (!m.getBoolean("outgoing") && !m.getBoolean("read")) unread[t] = (unread[t] ?: 0) + 1
                if (!seen.containsKey(t) && seen.size < limit) seen[t] = m
            }
        }
        val out = JSONArray()
        for ((t, m) in seen) {
            out.put(JSONObject()
                .put("threadId", t)
                .put("address", m.getString("address"))
                .put("name", contactName(m.getString("address")) ?: JSONObject.NULL)
                .put("snippet", m.getString("body"))
                .put("date", m.getLong("date"))
                .put("unread", unread[t] ?: 0))
        }
        return out
    }

    fun smsMessages(threadId: Long, limit: Int): JSONArray {
        val list = ArrayList<JSONObject>()
        ctx.contentResolver.query(
            Telephony.Sms.CONTENT_URI, smsProjection,
            "${Telephony.Sms.THREAD_ID} = ?", arrayOf(threadId.toString()),
            "${Telephony.Sms.DATE} DESC"
        )?.use { c ->
            while (c.moveToNext() && list.size < limit) list.add(smsJson(c))
        }
        return JSONArray(list.reversed())
    }

    @Suppress("DEPRECATION")
    fun smsSend(to: String, body: String): Boolean {
        require(to.isNotBlank() && body.isNotBlank()) { "Destinataire ou message vide" }
        val sms: SmsManager = if (Build.VERSION.SDK_INT >= 31) ctx.getSystemService(SmsManager::class.java)!!
        else SmsManager.getDefault()
        val parts = sms.divideMessage(body)
        if (parts.size > 1) sms.sendMultipartTextMessage(to, null, parts, null, null)
        else sms.sendTextMessage(to, null, body, null, null)
        return true
    }

    // ---------- appels ----------

    fun callLog(limit: Int): JSONArray {
        val out = JSONArray()
        ctx.contentResolver.query(
            CallLog.Calls.CONTENT_URI,
            arrayOf(CallLog.Calls.NUMBER, CallLog.Calls.CACHED_NAME, CallLog.Calls.TYPE, CallLog.Calls.DATE, CallLog.Calls.DURATION),
            null, null, "${CallLog.Calls.DATE} DESC"
        )?.use { c ->
            while (c.moveToNext() && out.length() < limit) {
                val type = when (c.getInt(2)) {
                    CallLog.Calls.INCOMING_TYPE -> "incoming"
                    CallLog.Calls.OUTGOING_TYPE -> "outgoing"
                    CallLog.Calls.MISSED_TYPE -> "missed"
                    CallLog.Calls.REJECTED_TYPE -> "rejected"
                    else -> "other"
                }
                val number = c.getString(0) ?: ""
                out.put(JSONObject()
                    .put("number", number)
                    .put("name", c.getString(1) ?: contactName(number) ?: JSONObject.NULL)
                    .put("type", type)
                    .put("date", c.getLong(3))
                    .put("duration", c.getLong(4)))
            }
        }
        return out
    }

    @SuppressLint("MissingPermission")
    fun dial(number: String): Boolean {
        require(number.matches(Regex("^[+0-9*#() .-]{2,32}$"))) { "Numéro invalide" }
        val tm = ctx.getSystemService(TelecomManager::class.java)!!
        tm.placeCall(Uri.fromParts("tel", number, null), null)
        return true
    }

    @SuppressLint("MissingPermission")
    fun answer(): Boolean {
        ctx.getSystemService(TelecomManager::class.java)!!.acceptRingingCall()
        return true
    }

    @Suppress("DEPRECATION")
    @SuppressLint("MissingPermission")
    fun endCall(): Boolean {
        require(Build.VERSION.SDK_INT >= 28) { "Raccrocher depuis le PC demande Android 9 ou plus" }
        return ctx.getSystemService(TelecomManager::class.java)!!.endCall()
    }

    // ---------- photos ----------

    fun photos(limit: Int, offset: Int): JSONArray {
        val out = JSONArray()
        val cols = mutableListOf(
            MediaStore.Images.Media._ID, MediaStore.Images.Media.DISPLAY_NAME,
            MediaStore.Images.Media.DATE_ADDED, MediaStore.Images.Media.SIZE,
            MediaStore.Images.Media.WIDTH, MediaStore.Images.Media.HEIGHT
        )
        @Suppress("DEPRECATION")
        val pathCol = if (Build.VERSION.SDK_INT >= 29) MediaStore.Images.Media.RELATIVE_PATH else MediaStore.Images.Media.DATA
        cols.add(pathCol)
        ctx.contentResolver.query(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cols.toTypedArray(), null, null,
            "${MediaStore.Images.Media.DATE_ADDED} DESC"
        )?.use { c ->
            if (offset > 0 && !c.moveToPosition(offset - 1)) return out
            while (c.moveToNext() && out.length() < limit) {
                val name = c.getString(1) ?: ""
                val raw = c.getString(6) ?: ""
                val path = if (Build.VERSION.SDK_INT >= 29) "/sdcard/$raw$name" else raw
                out.put(JSONObject()
                    .put("id", c.getLong(0))
                    .put("name", name)
                    .put("date", c.getLong(2) * 1000)
                    .put("size", c.getLong(3))
                    .put("width", c.getInt(4))
                    .put("height", c.getInt(5))
                    .put("path", path))
            }
        }
        return out
    }

    @Suppress("DEPRECATION")
    fun thumb(id: Long, size: Int): String {
        val s = size.coerceIn(64, 1024)
        val uri = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id)
        val bmp: Bitmap = if (Build.VERSION.SDK_INT >= 29) {
            ctx.contentResolver.loadThumbnail(uri, Size(s, s), null)
        } else {
            MediaStore.Images.Thumbnails.getThumbnail(ctx.contentResolver, id, MediaStore.Images.Thumbnails.MINI_KIND, null)
                ?: ctx.contentResolver.openInputStream(uri).use { BitmapFactory.decodeStream(it) }
        }
        val bos = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, 75, bos)
        return Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP)
    }

    // ---------- faire sonner le téléphone ----------

    private var player: MediaPlayer? = null
    private val main = Handler(Looper.getMainLooper())

    fun ring(on: Boolean): Boolean {
        main.removeCallbacksAndMessages(null)
        main.post {
            player?.let { try { it.stop(); it.release() } catch (_: Exception) {} }
            player = null
            if (on) try {
                val am = ctx.getSystemService(AudioManager::class.java)!!
                am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0)
                val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                    ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                player = MediaPlayer().apply {
                    setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
                    setDataSource(ctx, uri)
                    isLooping = true
                    prepare()
                    start()
                }
                main.postDelayed({ ring(false) }, 30_000)
            } catch (_: Exception) {
                player = null
            }
        }
        return true
    }

    fun battery(): JSONObject {
        val bm = ctx.getSystemService(BatteryManager::class.java)!!
        return JSONObject()
            .put("level", bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY))
            .put("charging", bm.isCharging)
    }

    // ---------- Écran sans débogage ----------

    /**
     * Démarre le partage d'écran (allume l'écran au passage). Si Android affiche sa demande d'accord
     * (réglage par câble pas encore fait), on le signale au PC sans jamais la valider soi-même.
     */
    private fun screenStart(maxSize: Int, fps: Int, quality: Int): JSONObject {
        ScreenState.maxSize = maxSize.coerceIn(480, 2400)
        ScreenState.fps = fps.coerceIn(1, 30)
        ScreenState.quality = quality.coerceIn(20, 90)
        if (ScreenState.running) { ScreenActivity.start(ctx, false); return ScreenState.status() }
        ScreenState.denied = false
        ScreenState.lastError = null
        ScreenActivity.start(ctx, true)
        val until = System.currentTimeMillis() + 6000
        while (System.currentTimeMillis() < until && !ScreenState.running && !ScreenState.denied) Thread.sleep(100)
        if (!ScreenState.running && !ScreenState.denied) {
            ScreenState.lastError = "Android demande l'accord pour partager l'écran : fais une fois le réglage « Écran sans débogage » depuis le PC, par câble."
        }
        return ScreenState.status()
    }
}
