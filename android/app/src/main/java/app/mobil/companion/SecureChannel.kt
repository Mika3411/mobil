package app.mobil.companion

import java.io.BufferedReader
import java.io.OutputStream
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

/**
 * Canal chiffré avec le PC sur le Wi‑Fi (même calcul que src/secure.js côté PC).
 * ECDH P‑256, puis AES‑256‑GCM ligne par ligne avec un compteur comme nonce.
 * Le code à 6 chiffres permet à l'utilisateur de vérifier qu'il parle bien à son PC.
 */
class SecureChannel private constructor(
    private val reader: BufferedReader,
    private val output: OutputStream,
    val k: ByteArray,
    private val sendKey: ByteArray,
    private val recvKey: ByteArray,
    val code: String,
) {
    private var sendCounter = 0L
    private var recvCounter = 0L

    /** Ligne suivante déchiffrée, ou null en fin de flux. Lève une exception si elle a été altérée. */
    fun readLine(): String? {
        while (true) {
            val line = reader.readLine() ?: return null
            if (line.isBlank()) continue
            if (line.length > MAX_LINE) throw IllegalStateException("Message trop long")
            return open(recvKey, recvCounter++, line.trim())
        }
    }

    fun writeLine(text: String) = synchronized(this) {
        output.write((seal(sendKey, sendCounter++, text) + "\n").toByteArray(Charsets.UTF_8))
        output.flush()
    }

    /** Preuve de connaissance de la clé de liaison, liée à cette session. */
    fun proof(linkKey: String, who: String): String = hmacHex(linkKey, who, k)

    companion object {
        const val VERSION = 1
        private const val MAX_LINE = 8 * 1024 * 1024

        /** Échange de clés côté téléphone : lit la clé du PC puis envoie la sienne. */
        fun accept(reader: BufferedReader, output: OutputStream, name: String, id: String): SecureChannel {
            val first = reader.readLine() ?: throw IllegalStateException("Connexion fermée")
            if (first.length > 4096) throw IllegalStateException("Message invalide")
            val hello = JSONObject(first)
            if (hello.optInt("mobil") != VERSION) throw IllegalStateException("Version incompatible")
            val pcPub = Base64.getDecoder().decode(hello.getString("pub"))

            val gen = KeyPairGenerator.getInstance("EC")
            gen.initialize(ECGenParameterSpec("secp256r1"))
            val me = gen.generateKeyPair()
            val myPub = me.public.encoded

            val pcKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(pcPub))
            val ka = KeyAgreement.getInstance("ECDH")
            ka.init(me.private)
            ka.doPhase(pcKey, true)
            val shared = ka.generateSecret()

            output.write((JSONObject()
                .put("mobil", VERSION)
                .put("pub", Base64.getEncoder().encodeToString(myPub))
                .put("name", name)
                .put("id", id)
                .toString() + "\n").toByteArray(Charsets.UTF_8))
            output.flush()

            val s = derive(shared, pcPub, myPub)
            return SecureChannel(reader, output, s.k, sendKey = s.p2c, recvKey = s.c2p, code = s.code)
        }

        class Session(val k: ByteArray, val c2p: ByteArray, val p2c: ByteArray, val code: String)

        fun derive(shared: ByteArray, pcPub: ByteArray, phonePub: ByteArray): Session {
            val th = sha256("mobil-v1".toByteArray(), pcPub, phonePub)
            val k = sha256(shared, th)
            val c = sha256(k, "code".toByteArray())
            val n = ((c[0].toLong() and 0xff) shl 24) or ((c[1].toLong() and 0xff) shl 16) or
                    ((c[2].toLong() and 0xff) shl 8) or (c[3].toLong() and 0xff)
            val code = (n % 1_000_000).toString().padStart(6, '0')
            return Session(k, sha256(k, "c2p".toByteArray()), sha256(k, "p2c".toByteArray()), code)
        }

        fun sha256(vararg parts: ByteArray): ByteArray {
            val md = MessageDigest.getInstance("SHA-256")
            for (p in parts) md.update(p)
            return md.digest()
        }

        private fun nonce(counter: Long): ByteArray {
            val n = ByteArray(12)
            for (i in 0 until 8) n[11 - i] = (counter ushr (8 * i)).toByte()
            return n
        }

        fun seal(key: ByteArray, counter: Long, text: String): String {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce(counter)))
            return Base64.getEncoder().encodeToString(c.doFinal(text.toByteArray(Charsets.UTF_8)))
        }

        fun open(key: ByteArray, counter: Long, b64: String): String {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce(counter)))
            return String(c.doFinal(Base64.getDecoder().decode(b64)), Charsets.UTF_8)
        }

        fun hmacHex(linkKey: String, who: String, k: ByteArray): String {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(linkKey.toByteArray(Charsets.UTF_8), "HmacSHA256"))
            mac.update(who.toByteArray(Charsets.UTF_8))
            return mac.doFinal(k).joinToString("") { "%02x".format(it) }
        }

        fun sameProof(a: String, b: String) = MessageDigest.isEqual(a.toByteArray(), b.toByteArray())
    }
}
