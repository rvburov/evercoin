@file:Suppress("DEPRECATION")
package org.evercoin.mobile

import android.app.PendingIntent
import android.content.*
import android.content.pm.*
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.core.content.FileProvider
import java.io.File
import org.evercoin.mobile.R.string as S

private fun Context.state() = getSharedPreferences("updates", Context.MODE_PRIVATE)
private fun PackageInfo.code() = if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong()
private fun PackageInfo.signer() = if (Build.VERSION.SDK_INT >= 28)
    checkNotNull(signingInfo).apkContentsSigners.single() else signatures!!.single()

private fun Context.verifyIdentity(file: File, item: Release) {
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    val current = packageManager.getPackageInfo(packageName, flags)
    val apk = checkNotNull(packageManager.getPackageArchiveInfo(file.path, flags))
    require(apk.packageName == packageName && apk.code() == item.code && apk.versionName == item.version)
    require(apk.code() > current.code() && apk.signer() == current.signer())
}

private fun Context.finishUpdate(status: String) {
    state().edit().remove("id").putString("status", status).commit()
}

private fun Context.installed(): Boolean {
    val target = state().getLong("target", Long.MAX_VALUE)
    if (packageManager.getPackageInfo(packageName, 0).code() < target) return false
    val hash = state().getString("hash", null)
    if (hash != null && hash.matches(Regex("[0-9a-f]{64}"))) {
        File(noBackupFilesDir, "updates/$hash.apk").delete()
        File(cacheDir, "install/$hash.apk").delete()
    }
    state().edit().remove("target").remove("hash").remove("id").putString("status", "installed").commit()
    return true
}

class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
        if (id < 0 || id != context.state().getInt("id", -1)) return
        val result = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (result > 0) android.util.Log.w("Updates", "PackageInstaller status=$result")
        when (result) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                try { context.startActivity(requireNotNull(confirm).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                catch (_: Exception) {
                    runCatching { context.packageManager.packageInstaller.abandonSession(id) }
                    context.finishUpdate("failed")
                }
            }
            PackageInstaller.STATUS_SUCCESS -> if (!context.installed()) context.finishUpdate("pending")
            PackageInstaller.STATUS_FAILURE_ABORTED -> context.finishUpdate("cancelled")
            else -> context.finishUpdate("failed")
        }
    }
}

internal fun recoverUpdate(context: Context) {
    if (BuildConfig.BUILD_TYPE == "release") runCatching { context.recover() }
}

private fun Context.recover() {
    if (installed()) return
    val id = state().getInt("id", -1)
    if (id >= 0 && packageManager.packageInstaller.getSessionInfo(id) == null) finishUpdate("failed")
}

private fun Context.install(file: File, item: Release, manual: Boolean): Intent? {
    verifyIdentity(file, item)
    val installer = packageManager.packageInstaller
    recover()
    check(state().getInt("id", -1) < 0)
    check(state().edit().putLong("target", item.code).putString("hash", item.hash).putString("status", "pending").commit())
    if (manual) {
        val copy = File(cacheDir, "install/" + item.hash + ".apk")
        copy.parentFile!!.mkdirs()
        copy.copyFromVerified(file, item)
        val uri = FileProvider.getUriForFile(this, packageName + ".updates", copy)
        return Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
        setAppPackageName(packageName)
        setSize(item.size)
        if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
    }
    val id = installer.createSession(params)
    try {
        check(state().edit().putInt("id", id).commit())
        installer.openSession(id).use { session ->
            session.openWrite("base.apk", 0, item.size).use { out ->
                file.inputStream().use { it.copyTo(out, 65536) }
                session.fsync(out)
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val callback = PendingIntent.getBroadcast(this, id, Intent(this, UpdateReceiver::class.java), flags)
            session.commit(callback.intentSender)
        }
    } catch (e: Exception) {
        runCatching { installer.abandonSession(id) }
        finishUpdate("failed")
        throw e
    }
    return null
}

private fun File.copyFromVerified(file: File, item: Release) {
    file.copyTo(this, overwrite = true)
    if (!valid(item)) { delete(); error("Invalid APK copy") }
}

private inline fun <T> updateAction(block: () -> T): T = try { block() }
catch (e: ApiFailure) { if (e.code == "app.sessionEnded") throw e else throw ApiFailure("mobile.updateError") }
catch (e: java.io.IOException) { throw ApiFailure("app.noServer") }
catch (_: Exception) { throw ApiFailure("mobile.updateError") }

@Composable
internal fun UpdatePanel(session: MobileSession) {
    if (BuildConfig.BUILD_TYPE != "release") return
    val context = LocalContext.current
    val app = context.applicationContext
    val state = remember { app.state() }
    var offer by remember { mutableStateOf<Release?>(null) }
    var status by remember { mutableStateOf(state.getString("status", "")) }
    var active by remember { mutableStateOf(state.getInt("id", -1)) }
    DisposableEffect(app) {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { prefs, _ ->
            status = prefs.getString("status", "")
            active = prefs.getInt("id", -1)
        }
        state.registerOnSharedPreferenceChangeListener(listener)
        recoverUpdate(app)
        onDispose { state.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    val label = when (status) {
        "failed" -> S.ec_mobile_update_error
        "cancelled" -> S.ec_mobile_update_cancelled
        "installed" -> S.ec_mobile_update_installed
        "pending" -> S.ec_mobile_update_pending
        else -> null
    }
    if (label != null) Text(stringResource(label))
    if (active >= 0) {
        TextButton({
            runCatching { app.packageManager.packageInstaller.abandonSession(active) }
            recoverUpdate(app)
        }) { Text(stringResource(S.ec_common_cancel)) }
        return
    }
    TextButton({
        offer = null
        session.fetch({ api -> updateAction { Updates(app, api).checkRelease()?.first } }) {
            offer = it
            if (it == null) session.message = S.ec_mobile_update_none
        }
    }) { Text(stringResource(S.ec_mobile_update_check)) }
    val item = offer ?: return
    Text("Evercoin " + item.version + " · " + (item.size / 1024) + " KiB")
    fun launch(intent: Intent) {
        try { context.startActivity(intent) }
        catch (_: Exception) { app.finishUpdate("failed"); session.message = S.ec_mobile_update_error }
    }
    fun start(manual: Boolean) {
        if (!app.packageManager.canRequestPackageInstalls()) {
            launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + app.packageName)))
            return
        }
        session.fetch({ api -> updateAction {
            val file = Updates(app, api).download(item) { session.downloaded = (100 * it / item.size).toInt() }
            app.install(file, item, manual)
        } }) { intent -> if (intent != null) launch(intent) }
    }
    Button({ start(false) }) { Text(stringResource(S.ec_mobile_update_start)) }
    TextButton({ start(true) }) { Text(stringResource(S.ec_mobile_update_manual)) }
}
