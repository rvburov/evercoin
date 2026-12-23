package org.evercoin.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// Device-bound key and authenticated encryption. Neither file nor key is backed up.
internal class SessionVault(context: Context) {
    private val storage = AtomicFile(File(context.noBackupFilesDir, "account.v1"))
    private val alias = context.packageName + ".session.v1"
    private fun keys() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    fun present() = storage.baseFile.exists()
    fun remove() {
        storage.delete()
        runCatching { keys().deleteEntry(alias) }
    }

    fun store(value: String) {
        remove()
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, generator.generateKey())
        check(cipher.iv.size == 12)
        val bytes = cipher.iv + cipher.doFinal(value.toByteArray())
        val out = storage.startWrite()
        try { out.write(bytes); storage.finishWrite(out) }
        catch (e: Exception) { storage.failWrite(out); throw e }
    }

    fun read(): String {
        val bytes = storage.readFully()
        require(bytes.size in 29..4096)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, keys().getKey(alias, null) as SecretKey, GCMParameterSpec(128, bytes, 0, 12))
        return cipher.doFinal(bytes, 12, bytes.size - 12).toString(Charsets.UTF_8)
    }
}
