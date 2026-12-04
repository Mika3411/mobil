package app.mobil.companion

import android.annotation.SuppressLint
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
        "photos.list" -> photos(req.optInt("limit", 60), req.optInt("offset", 0))
        "photos.thumb" -> thumb(req.getLong("photoId"), req.optInt("size", 256))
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
        if (!granted("android.permission.READ_CONTACTS")) throw IllegalStateException("Autorise l'accès aux contacts dans Mobil Compagnon")
        val byId = LinkedHashMap<Long, JSONObject>()
        ctx.contentResolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            arrayOf(
                ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                ContactsContract.CommonDataKinds.Phone.NUMBER,
                ContactsContract.CommonDataKinds.Phone.STARRED,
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
                        .put("starred", c.getInt(3) == 1).put("numbers", JSONArray())
                }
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
}
