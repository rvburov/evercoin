package org.evercoin.mobile

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaRecorder
import android.net.Uri
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import org.json.JSONObject
import org.evercoin.mobile.R.string as S

private fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)
private fun jpeg(image: Bitmap, limit: Int, maxBytes: Int): Pair<Bitmap, String> {
    val ratio = minOf(1.0, limit.toDouble() / maxOf(image.width, image.height))
    val reduced = Bitmap.createScaledBitmap(image, maxOf(1, (image.width * ratio).toInt()), maxOf(1, (image.height * ratio).toInt()), true)
    for (quality in listOf(88, 74, 60, 46)) {
        val out = ByteArrayOutputStream()
        if (reduced.compress(Bitmap.CompressFormat.JPEG, quality, out) && out.size() <= maxBytes)
            return reduced to encode(out.toByteArray())
    }
    throw IllegalArgumentException()
}

private fun attachment(context: Context, uri: Uri): JSONObject {
    val resolver = context.contentResolver
    require(uri.scheme == "content")
    val bytes = checkNotNull(resolver.openInputStream(uri)).use { stream ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(65536)
        while (true) {
            val count = stream.read(buffer)
            if (count < 0) break
            if (out.size() + count > 10 * 1024 * 1024) throw ApiFailure("assistant.file.big")
            out.write(buffer, 0, count)
        }
        out.toByteArray()
    }
    val file = JSONObject().put("id", UUID.randomUUID().toString())
    if (resolver.getType(uri) == "application/pdf") {
        require(String(bytes, 0, minOf(bytes.size, 1024), Charsets.ISO_8859_1).contains("%PDF-"))
        return file.put("kind", "pdf").put("name", "Evercoin.pdf").put("data", encode(bytes))
    }
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    require(options.outWidth > 0 && options.outHeight > 0)
    options.inJustDecodeBounds = false
    while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize.coerceAtLeast(1) > 2400)
        options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
    val bitmap = checkNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options))
    val (image, data) = jpeg(bitmap, 1800, 1500000)
    val thumb = jpeg(image, 280, 80000).second
    return file.put("kind", "photo").put("name", "Evercoin.jpg").put("data", data).put("thumb", thumb)
        .put("w", image.width).put("h", image.height)
}

@Suppress("DEPRECATION")
private class Voice(context: Context) {
    private val file = File.createTempFile("voice-", ".m4a", context.cacheDir)
    private val recorder = if (android.os.Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
    init {
        try {
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.setAudioEncodingBitRate(64000)
            recorder.setAudioSamplingRate(44100)
            recorder.setOutputFile(file.absolutePath)
            recorder.prepare()
            recorder.start()
        } catch (error: Exception) { close(); throw error }
    }
    fun stop(): ByteArray = try { recorder.stop(); file.readBytes() } finally { close() }
    fun close() { runCatching { recorder.release() }; file.delete() }
}

@Composable
internal fun MediaButtons(session: MobileSession, attach: (JSONObject) -> Unit, heard: (String, String?) -> Unit, listenAtOnce: Boolean = false) {
    val context = LocalContext.current
    var voice by remember { mutableStateOf<Voice?>(null) }
    fun stop() {
        val recording = voice ?: return
        voice = null
        val data = runCatching { recording.stop() }.getOrNull()
        if (data == null || data.size !in 100..5242880) { session.message = S.ec_assistant_no_mic; return }
        session.fetch({ api -> JSONObject(api.request("/ai/transcribe", "POST", audio = data).body) }) {
            heard(it.getString("text"), it.text("second").ifBlank { null })
        }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted && voice == null)
            voice = runCatching { Voice(context) }.onFailure { session.message = S.ec_assistant_no_mic }.getOrNull()
        else if (!granted) session.message = S.ec_assistant_no_mic
    }
    val select = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) session.fetch({ runCatching { attachment(context, uri) } }) { result ->
            result.onSuccess(attach).onFailure {
                session.message = if (it is ApiFailure) S.ec_assistant_file_big else S.ec_assistant_file_unreadable
            }
        }
    }
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_STOP) { voice?.close(); voice = null }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); voice?.close() }
    }
    LaunchedEffect(voice) { if (voice != null) { kotlinx.coroutines.delay(175000); stop() } }
    // «Запись с первого нажатия»: чат открылся — запись уже идет
    LaunchedEffect(Unit) { if (listenAtOnce) permission.launch(android.Manifest.permission.RECORD_AUDIO) }
    if (voice != null) {
        TextButton({ stop() }) { Text(stringResource(S.ec_mobile_record_stop)) }
        TextButton({ voice?.close(); voice = null }) { Text(stringResource(S.ec_common_cancel)) }
    } else {
        TextButton({ select.launch(arrayOf("image/*", "application/pdf")) }) { Text(stringResource(S.ec_assistant_file_attach)) }
        TextButton({ permission.launch(android.Manifest.permission.RECORD_AUDIO) }) { Text(stringResource(S.ec_assistant_by_voice)) }
    }
}

@Composable
internal fun ExportButton(session: MobileSession, book: Book, format: String, label: Int, action: String? = null) {
    val resolver = LocalContext.current.contentResolver
    val mime = if (format == "csv") "text/csv" else "application/json"
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(mime)) { uri ->
        if (uri != null && uri.scheme == "content") session.fetch({ api ->
            val data = api.export(book, format, action)
            runCatching { checkNotNull(resolver.openOutputStream(uri, "wt")).use { it.write(data) } }.isSuccess
        }) { session.message = if (it) S.ec_app_exported else S.ec_mobile_export_failure }
    }
    TextButton({ save.launch("Evercoin.$format") }) { Text(stringResource(label)) }
}
