package org.evercoin.mobile

import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.util.Base64
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import org.evercoin.mobile.R.string as S

// Код-пароль на устройстве, как apps/web/src/lock.ts: PBKDF2-SHA256, 100 000 раундов, соль 16 байт.
// Пять попыток без паузы, дальше пауза 30 с, она удваивается каждые пять ошибок.
// Код у демо и у аккаунта свой; при выходе из аккаунта код стирается
class Lock(context: Context, private val now: () -> Long = System::currentTimeMillis) {
    private val prefs = context.getSharedPreferences("lock-v1", Context.MODE_PRIVATE)

    data class Check(val ok: Boolean, val left: Int = 0, val pause: Long = 0)

    fun has(scope: String) = prefs.contains("$scope.hash")
    fun grace(scope: String) = prefs.getBoolean("$scope.grace", true)
    fun bio(scope: String) = prefs.getBoolean("$scope.bio", false)
    fun setGrace(scope: String, on: Boolean) = prefs.edit().putBoolean("$scope.grace", on).commit()
    fun setBio(scope: String, on: Boolean) = prefs.edit().putBoolean("$scope.bio", on).commit()

    fun set(scope: String, pin: String): Boolean {
        require(pin.matches(Regex("\\d{4}")))
        val salt = ByteArray(16).also(SecureRandom()::nextBytes)
        return prefs.edit().putString("$scope.salt", encode(salt)).putString("$scope.hash", encode(hash(pin, salt)))
            .remove("$scope.fails").remove("$scope.until").commit()
    }

    fun remove(scope: String) = prefs.edit().apply {
        for (key in listOf("hash", "salt", "fails", "until", "grace", "bio")) remove("$scope.$key")
    }.commit()

    fun pauseLeft(scope: String) = maxOf(0L, prefs.getLong("$scope.until", 0) - now())

    fun check(scope: String, pin: String): Check {
        val pause = pauseLeft(scope)
        if (pause > 0) return Check(false, 0, pause)
        val salt = prefs.getString("$scope.salt", null) ?: return Check(false)
        val saved = prefs.getString("$scope.hash", null) ?: return Check(false)
        if (MessageDigest.isEqual(hash(pin, decode(salt)), decode(saved))) {
            prefs.edit().remove("$scope.fails").remove("$scope.until").commit()
            return Check(true)
        }
        val failures = prefs.getInt("$scope.fails", 0) + 1
        val rounds = failures / FREE_TRIES
        val wait = if (failures % FREE_TRIES == 0) PAUSE_MS shl (rounds - 1).coerceAtMost(20) else 0L
        prefs.edit().putInt("$scope.fails", failures).apply { if (wait > 0) putLong("$scope.until", now() + wait) }.commit()
        return Check(false, FREE_TRIES - failures % FREE_TRIES, wait)
    }

    private fun hash(pin: String, salt: ByteArray): ByteArray =
        SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(PBEKeySpec(pin.toCharArray(), salt, 100_000, 256)).encoded
    private fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun decode(text: String) = Base64.decode(text, Base64.NO_WRAP)

    companion object {
        const val FREE_TRIES = 5
        const val PAUSE_MS = 30_000L
        // Вышли ненадолго — код не спрашивают
        const val GRACE_MS = 3 * 60_000L
    }
}

// Отпечаток или лицо: системное окно Android 11+, без своих данных
internal fun biometricReady(context: Context) = Build.VERSION.SDK_INT >= 30 &&
    context.getSystemService(BiometricManager::class.java)
        ?.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK) == BiometricManager.BIOMETRIC_SUCCESS

internal fun biometric(context: Context, title: String, cancel: String, done: (Boolean) -> Unit) {
    if (Build.VERSION.SDK_INT < 30 || !biometricReady(context)) return done(false)
    val prompt = BiometricPrompt.Builder(context).setTitle(title)
        .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK)
        .setNegativeButton(cancel, context.mainExecutor) { _, _ -> done(false) }.build()
    prompt.authenticate(CancellationSignal(), context.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult?) = done(true)
        override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) = done(false)
    })
}

// Четыре точки и цифры; слева внизу — отпечаток, справа — стереть
@Composable private fun Keypad(code: String, enabled: Boolean, bio: (() -> Unit)?, type: (String) -> Unit) {
    val entered = stringResource(S.ec_lock_entered).replace("{{count}}", code.length.toString())
    Row(Modifier.padding(18.dp).clearAndSetSemantics { contentDescription = entered; liveRegion = LiveRegionMode.Polite },
        Arrangement.spacedBy(16.dp)) {
        repeat(4) { i ->
            Box(Modifier.size(14.dp).background(if (i < code.length) Ink.accentFg else Ink.accentFg.copy(alpha = .3f), CircleShape))
        }
    }
    val keys = listOf("1", "2", "3", "4", "5", "6", "7", "8", "9", if (bio != null) "bio" else "", "0", "erase")
    keys.chunked(3).forEach { row ->
        Row(horizontalArrangement = Arrangement.spacedBy(18.dp), modifier = Modifier.padding(6.dp)) {
            row.forEach { key ->
                val label = when (key) { "bio" -> stringResource(S.ec_lock_face_id); "erase" -> stringResource(S.ec_common_erase); else -> key }
                Box(Modifier.size(72.dp).then(if (key.isEmpty()) Modifier else Modifier.background(Ink.accentFg.copy(alpha = .14f), CircleShape)
                    .clickable(enabled = enabled, role = Role.Button, onClickLabel = label) {
                        when (key) { "bio" -> bio?.invoke(); "erase" -> type(code.dropLast(1)); else -> if (code.length < 4) type(code + key) }
                    }), contentAlignment = Alignment.Center) {
                    when (key) {
                        "" -> {}
                        "bio" -> Text("◉", color = Ink.accentFg, fontSize = 22.sp)
                        "erase" -> Text("⌫", color = Ink.accentFg, fontSize = 22.sp)
                        else -> Text(key, color = Ink.accentFg, fontSize = 28.sp)
                    }
                }
            }
        }
    }
}

// Экран «Evercoin закрыт»: код, отпечаток, «Забыли код?» — в демо сбросить код, в аккаунте выйти
@Composable
internal fun LockScreen(session: MobileSession) {
    val lock = session.lock
    val scope = session.lockScope
    val context = LocalContext.current
    var code by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var pause by remember { mutableLongStateOf(lock.pauseLeft(scope)) }
    var checking by remember { mutableStateOf(false) }
    var forgot by remember { mutableStateOf(false) }
    val title = stringResource(S.ec_lock_face_id)
    val cancel = stringResource(S.ec_common_cancel)
    val wrong = (0..4).associateWith { plural("lock.wrong", it) }
    val pauseText = stringResource(S.ec_lock_pause)
    val bio = if (lock.bio(scope) && biometricReady(context)) {
        { biometric(context, title, cancel) { if (it) session.unlock() } }
    } else null
    LaunchedEffect(Unit) { bio?.invoke() }
    LaunchedEffect(pause > 0) {
        while (pause > 0) {
            note = pauseText.replace("{{seconds}}", ((pause + 999) / 1000).toString())
            delay(1000)
            pause = lock.pauseLeft(scope)
        }
        if (note.isNotEmpty() && note.startsWith(pauseText.substringBefore("{{"))) note = ""
    }
    LaunchedEffect(code) {
        if (code.length < 4) return@LaunchedEffect
        checking = true
        val result = withContext(Dispatchers.Default) { lock.check(scope, code) }
        checking = false
        code = ""
        if (result.ok) session.unlock()
        else if (result.pause > 0) pause = result.pause
        else note = wrong[result.left.coerceIn(0, 4)] ?: ""
    }
    Column(Modifier.fillMaxSize().background(Ink.accent).safeDrawingPadding().verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Text(stringResource(S.ec_lock_closed), color = Ink.accentFg.copy(alpha = .8f), textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = 24.dp))
        Text(stringResource(S.ec_lock_enter), color = Ink.accentFg, fontSize = 22.sp, modifier = Modifier.padding(top = 12.dp))
        Text(note, color = Ink.accentFg, textAlign = TextAlign.Center, modifier = Modifier.padding(8.dp).heightIn(min = 40.dp)
            .semantics { liveRegion = LiveRegionMode.Polite })
        Keypad(code, !checking && pause <= 0, bio) { code = it; if (pause <= 0 && it.isNotEmpty()) note = "" }
        TextButton({ forgot = true }) { Text(stringResource(S.ec_lock_forgot), color = Ink.accentFg) }
    }
    if (forgot) AlertDialog(onDismissRequest = { forgot = false }, title = { Text(stringResource(S.ec_lock_forgot)) },
        confirmButton = { TextButton({ forgot = false; session.forgotPin() }) {
            Text(stringResource(if (scope == "demo") S.ec_lock_reset_code else S.ec_lock_sign_out), color = Ink.expenseInk)
        } }, dismissButton = { TextButton({ forgot = false }) { Text(stringResource(S.ec_common_cancel)) } })
}

// «Придумайте код» → «Повторите код»; не совпали — заново
@Composable
internal fun PinPage(session: MobileSession, change: Boolean, done: () -> Unit) {
    var first by remember { mutableStateOf<String?>(null) }
    var code by remember { mutableStateOf("") }
    var mismatch by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    // Четвертая цифра: первый ввод запомнить, второй сверить и сохранить. Хеш считается вне главного потока
    fun type(value: String) {
        if (value.length < 4) { code = value; return }
        code = ""
        val previous = first
        when {
            previous == null -> { first = value; mismatch = false }
            previous != value -> { first = null; mismatch = true }
            else -> {
                saving = true
                scope.launch {
                    val saved = withContext(Dispatchers.Default) { session.lock.set(session.lockScope, value) }
                    session.toast = Toast(if (!saved) S.ec_passcode_save_failed else if (change) S.ec_passcode_changed else S.ec_passcode_set)
                    done()
                }
            }
        }
    }
    Column(Modifier.fillMaxWidth().background(Ink.accent).padding(vertical = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(stringResource(when { first != null -> S.ec_passcode_repeat; change -> S.ec_passcode_new; else -> S.ec_passcode_create }),
            color = Ink.accentFg, fontSize = 22.sp)
        Text(stringResource(when { mismatch -> S.ec_passcode_mismatch; first != null -> S.ec_passcode_repeat_hint; else -> S.ec_passcode_create_hint }),
            color = Ink.accentFg, textAlign = TextAlign.Center, modifier = Modifier.padding(12.dp).semantics { liveRegion = LiveRegionMode.Polite })
        Keypad(code, !saving, null, ::type)
    }
}

// Настройки → «Код-пароль»
@Composable
internal fun PasscodePage(session: MobileSession, open: (String) -> Unit) {
    val context = LocalContext.current
    val scope = session.lockScope
    val lock = session.lock
    var version by remember { mutableIntStateOf(0) }
    val set = remember(version, scope) { lock.has(scope) }
    val title = stringResource(S.ec_lock_face_id)
    val cancel = stringResource(S.ec_common_cancel)
    if (!set) {
        Text(stringResource(S.ec_passcode_not_set_title), Modifier.padding(16.dp), fontSize = 20.sp)
        Text(stringResource(S.ec_passcode_not_set_hint), Modifier.padding(horizontal = 16.dp), color = Ink.fg2)
        Button({ open("pin") }, Modifier.padding(16.dp)) { Text(stringResource(S.ec_passcode_set_button)) }
        return
    }
    Text(stringResource(S.ec_passcode_on), Modifier.padding(16.dp), fontSize = 20.sp)
    Text(stringResource(S.ec_passcode_on_hint), Modifier.padding(horizontal = 16.dp), color = Ink.fg2)
    Group {
        Line(stringResource(S.ec_passcode_change), click = { open("pin-change") })
        Toggle(stringResource(S.ec_passcode_grace), stringResource(S.ec_passcode_grace_hint), remember(version) { lock.grace(scope) }) {
            lock.setGrace(scope, it); version++
        }
        val ready = biometricReady(context)
        Toggle(stringResource(S.ec_passcode_bio), stringResource(if (ready) S.ec_passcode_bio_hint else S.ec_passcode_bio_unavailable),
            ready && remember(version) { lock.bio(scope) }, enabled = ready) { on ->
            if (!on) { lock.setBio(scope, false); version++ }
            else biometric(context, title, cancel) { ok ->
                if (ok) lock.setBio(scope, true)
                session.toast = Toast(if (ok) S.ec_passcode_bio_on else S.ec_passcode_bio_failed)
                version++
            }
        }
    }
    Group {
        Line(stringResource(S.ec_passcode_off), danger = true, click = {
            session.toast = Toast(if (lock.remove(scope)) S.ec_passcode_turned_off else S.ec_passcode_remove_failed)
            version++
        })
    }
}
