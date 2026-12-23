package org.evercoin.mobile

import java.io.File
import java.io.EOFException
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class UpdateTest {
    private val release = Release("0.3.0", 30099, 3, 25, 3,
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "proof")

    @Test fun signedManifest() {
        val pair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        val key = Base64.getEncoder().encodeToString(pair.public.encoded)
        val data = JSONObject().put("version", "0.3.0").put("code", 30099).put("platform", "android")
            .put("package", "org.evercoin.mobile").put("channel", "stable").put("revision", 3)
            .put("rollout", 25).put("size", 3).put("sha256", release.hash).put("file", "Evercoin-0.3.0-android.apk")
        fun proof(): JSONObject {
            val bytes = data.toString().toByteArray()
            val signer = Signature.getInstance("SHA256withRSA")
            signer.initSign(pair.private)
            signer.update(bytes)
            return JSONObject().put("manifest", Base64.getEncoder().encodeToString(bytes))
                .put("signature", Base64.getEncoder().encodeToString(signer.sign()))
        }
        val envelope = proof()
        val item = verifyProof(envelope, key, "stable")
        assertEquals(release.copy(proof = item.proof), item)
        assertThrows(Exception::class.java) { verifyProof(envelope, key, "beta") }
        data.put("rollout", 0).put("revision", 4)
        val stopped = verifyProof(proof(), key, "stable")
        assertTrue(stopped.accepts(item))
        assertFalse(item.accepts(stopped))
        assertTrue(item.copy(code = 40099, revision = 1).accepts(stopped))
        assertFalse(item.copy(revision = 5, hash = "changed").accepts(stopped))
        assertFalse(stopped.eligible(1, 0))
        assertFalse(item.accepts(item.copy(proof = "different")))
        assertTrue(item.eligible(30098, 24))
        assertFalse(item.eligible(30099, 24))
        assertFalse(item.eligible(30098, 25))
        assertThrows(Exception::class.java) { verifyProof(envelope.put("manifest", proof().getString("manifest")), key, "stable") }
        data.put("code", 40099)
        assertThrows(Exception::class.java) { verifyProof(proof(), key, "stable") }
    }

    @Test fun resumeAfterInterruptionAndRecheckCompleteFile() {
        val temp = File.createTempFile("evercoin", ".apk")
        fun write(code: Int, range: String?, value: String) =
            receive(File(temp.path), release, code, range, -1, value.byteInputStream()) {}
        try {
            assertThrows(EOFException::class.java) { write(200, null, "a") }
            assertThrows(IllegalArgumentException::class.java) { write(206, "bytes 0-2/3", "abc") }
            assertEquals("a", temp.readText())
            write(206, "bytes 1-2/3", "bc")
            assertTrue(temp.valid(release))
            temp.writeText("abc".reversed())
            assertFalse(temp.valid(release))
            write(200, null, "abc")
            assertTrue(temp.valid(release))
            assertThrows(IllegalArgumentException::class.java) { write(200, null, "abcd") }
        } finally { temp.delete() }
    }
}
