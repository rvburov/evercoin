package org.evercoin.mobile

import android.content.Context
import android.util.AtomicFile
import org.json.JSONObject
import java.io.*
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.net.ssl.HttpsURLConnection
import java.net.URL

internal data class Release(val version: String, val code: Long, val revision: Long, val rollout: Int,
    val size: Long, val hash: String, val proof: String) {
    fun eligible(installed: Long, bucket: Int) = code > installed && bucket in 0 until rollout
    fun accepts(previous: Release) = code > previous.code || this == previous ||
        (code == previous.code && hash == previous.hash && size == previous.size && revision > previous.revision)
}

private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

internal fun verifyProof(json: JSONObject, key: String, channel: String): Release {
    require(channel == "stable" || channel == "beta")
    val decoder = Base64.getDecoder()
    val publicKey = KeyFactory.getInstance("RSA")
        .generatePublic(X509EncodedKeySpec(decoder.decode(key))) as RSAPublicKey
    require(publicKey.modulus.bitLength() >= 2048)
    val bytes = decoder.decode(json.getString("manifest"))
    require(bytes.size in 1..65536)
    val verifier = Signature.getInstance("SHA256withRSA")
    verifier.initVerify(publicKey)
    verifier.update(bytes)
    require(verifier.verify(decoder.decode(json.getString("signature"))))
    val item = JSONObject(bytes.toString(Charsets.UTF_8))
    require(item.getString("platform") == "android" && item.getString("package") == "org.evercoin.mobile")
    val version = item.getString("version")
    val parts = requireNotNull(Regex("""(0|[1-9]\d{0,3})\.(0|[1-9]\d?)\.(0|[1-9]\d?)(?:-beta\.([1-9]\d?))?""")
        .matchEntire(version)).groupValues
    val beta = parts[4].isNotEmpty()
    require(item.getString("channel") == channel && (channel == "beta") == beta)
    val stage = if (beta) parts[4].toLong().also { require(it in 1..98) } else 99L
    val code = parts[1].toLong() * 1000000 + parts[2].toLong() * 10000 + parts[3].toLong() * 100 + stage
    require(code in 1..2100000000 && item.getLong("code") == code && item.getString("file") == "Evercoin-$version-android.apk")
    val hash = item.getString("sha256")
    val size = item.getLong("size")
    val revision = item.getLong("revision")
    val rollout = item.getLong("rollout")
    require(size in 1..268435456 && hash.matches(Regex("[0-9a-f]{64}")) && revision in 1..999999999 && rollout in 0..100)
    return Release(version, code, revision, rollout.toInt(), size, hash, MessageDigest.getInstance("SHA-256").digest(bytes).hex())
}

internal fun File.valid(release: Release): Boolean {
    if (length() != release.size) return false
    val digest = MessageDigest.getInstance("SHA-256")
    inputStream().buffered().use { input ->
        val buf = ByteArray(65536)
        while (true) {
            val n = input.read(buf)
            if (n == -1) break
            digest.update(buf, 0, n)
        }
    }
    return digest.digest().hex() == release.hash
}

internal fun receive(file: File, release: Release, status: Int, range: String?, length: Long,
                     input: InputStream, progress: (Long) -> Unit) {
    val size = release.size
    val start = if (status == 206) file.length() else 0L
    require(status == 200 || (status == 206 && start in 1 until size && range == "bytes $start-${size - 1}/$size"))
    require(length == -1L || length == size - start)
    var count = start
    FileOutputStream(file, start > 0).use { out ->
        val buf = ByteArray(65536)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            count += n
            require(count <= size)
            out.write(buf, 0, n)
            progress(count)
        }
        out.fd.sync()
    }
    if (count != size) throw EOFException()
}

private class Renew : IOException()

internal class Updates(private val context: Context, private val api: Api) {
    private val dir = File(context.noBackupFilesDir, "updates").apply { mkdirs() }
    private val channel = if (BuildConfig.VERSION_NAME.contains("-beta.")) "beta" else "stable"
    private val path = "/me/updates/android/$channel"
    private val state = AtomicFile(File(dir, "$channel.json"))
    private val prefs = context.getSharedPreferences("updates", Context.MODE_PRIVATE)
    private val bucket = prefs.getInt("bucket", -1).takeIf { it in 0..99 } ?: SecureRandom().nextInt(100).also {
        check(prefs.edit().putInt("bucket", it).commit())
    }

    fun checkRelease(): Pair<Release, String>? {
        check(BuildConfig.BUILD_TYPE == "release" && context.packageName == "org.evercoin.mobile")
        val response = try { JSONObject(api.request(path).body) } catch (e: ApiFailure) {
            if (e.code == "errors.common.not_found") return null
            throw e
        }
        val item = verifyProof(response, BuildConfig.UPDATE_KEY, channel)
        val previous = try { JSONObject(state.readFully().toString(Charsets.UTF_8)) }
        catch (e: FileNotFoundException) {
            if (state.baseFile.exists() || prefs.getBoolean("seen-$channel", false)) throw e
            null
        }
        if (previous != null) require(item.accepts(verifyProof(previous, BuildConfig.UPDATE_KEY, channel)))
        val ticket = response.remove("ticket")
        val out = state.startWrite()
        try {
            out.write(response.toString().toByteArray())
            state.finishWrite(out)
        } catch (e: Exception) { state.failWrite(out); throw e }
        check(state.readFully().contentEquals(response.toString().toByteArray()))
        check(prefs.edit().putBoolean("seen-$channel", true).commit())
        val available = item.eligible(BuildConfig.VERSION_CODE.toLong(), bucket)
        dir.listFiles()?.filter { it.extension == "apk" && (!available || it.name != item.hash + ".apk") }?.forEach { it.delete() }
        File(context.cacheDir, "install").listFiles()?.filter { it.extension == "apk" && (!available || it.name != item.hash + ".apk") }?.forEach { it.delete() }
        if (!available) return null
        require(ticket is String && ticket.length in 1..1024)
        return item to ticket
    }

    fun download(expected: Release, progress: (Long) -> Unit): File {
        val file = File(dir, expected.hash + ".apk")
        if (file.length() >= expected.size && !file.valid(expected)) check(file.delete())
        for (attempt in 0..5) {
            if (file.length() == expected.size) break
            try {
                val (release, ticket) = requireNotNull(checkRelease())
                require(release == expected)
                val connection = URL("https://evercoin.duckdns.org/api/v1$path/package").openConnection() as HttpsURLConnection
                try {
                    connection.useCaches = false
                    connection.instanceFollowRedirects = false
                    connection.connectTimeout = 10000
                    connection.readTimeout = 30000
                    api.sessionHeaders().forEach { (name, value) -> connection.setRequestProperty(name, value) }
                    connection.setRequestProperty("Accept-Encoding", "identity")
                    connection.setRequestProperty("x-evercoin-ticket", ticket)
                    if (file.length() > 0) connection.setRequestProperty("Range", "bytes=" + file.length() + "-")
                    when (connection.responseCode) {
                        401 -> { api.clear(); throw ApiFailure("app.sessionEnded") }
                        403, 408, 429, 500, 502, 503, 504 -> throw Renew()
                        200, 206 -> connection.inputStream.use { input ->
                            receive(file, release, connection.responseCode, connection.getHeaderField("Content-Range"),
                                connection.contentLengthLong, input, progress)
                        }
                        else -> error("Unexpected HTTP response")
                    }
                } finally { connection.disconnect() }
            } catch (e: IOException) {
                if (attempt == 5) throw e
                Thread.sleep(500L shl attempt)
            }
        }
        if (!file.valid(expected)) { file.delete(); error("Digest mismatch") }
        require(checkRelease()?.first == expected)
        return file
    }
}
