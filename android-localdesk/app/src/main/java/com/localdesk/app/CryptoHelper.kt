package com.localdesk.app

import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Shared AES-256-GCM cipher matching WebCrypto SubtleCrypto in the LocalDesk desktop browser.
 * Key = SHA-256(UTF8(roomCode + ":" + sessionToken)).
 * Wire format = [12-byte IV][GCM(typeByte || payload) + 16-byte tag].
 */
object CryptoHelper {
    const val TYPE_JPEG: Byte = 0x01
    const val TYPE_H264: Byte = 0x02
    const val TYPE_JSON: Byte = 0x04

    private val random = SecureRandom()

    fun deriveKey(roomCode: String, sessionToken: String): SecretKey? {
        val cleanCode = roomCode.trim().uppercase()
        val cleanTok = sessionToken.trim()
        if (cleanCode.isEmpty() || cleanTok.isEmpty()) return null
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("$cleanCode:$cleanTok".toByteArray(Charsets.UTF_8))
        return SecretKeySpec(digest, "AES")
    }

    fun tokenAuthHash(roomCode: String, sessionToken: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("auth:${roomCode.trim().uppercase()}:${sessionToken.trim()}".toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun encrypt(key: SecretKey, typeByte: Byte, payload: ByteArray): ByteArray {
        val iv = ByteArray(12)
        random.nextBytes(iv)
        val plain = ByteArray(1 + payload.size)
        plain[0] = typeByte
        System.arraycopy(payload, 0, plain, 1, payload.size)

        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        val ciphertext = cipher.doFinal(plain)

        val out = ByteArray(12 + ciphertext.size)
        System.arraycopy(iv, 0, out, 0, 12)
        System.arraycopy(ciphertext, 0, out, 12, ciphertext.size)
        return out
    }

    fun decrypt(key: SecretKey, packet: ByteArray): Pair<Byte, ByteArray>? {
        if (packet.size <= 13 + 16) return null
        val iv = packet.copyOfRange(0, 12)
        val ciphertext = packet.copyOfRange(12, packet.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        val plain = cipher.doFinal(ciphertext)
        if (plain.isEmpty()) return null
        return plain[0] to plain.copyOfRange(1, plain.size)
    }
}
