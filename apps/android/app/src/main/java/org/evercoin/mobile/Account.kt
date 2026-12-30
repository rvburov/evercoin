package org.evercoin.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.*
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import org.evercoin.mobile.R.string as S

class MobileSession(application: android.app.Application) : androidx.lifecycle.AndroidViewModel(application) {
    private val vault = SessionVault(application)
    var rememberLogin by mutableStateOf(false)
    var chat by mutableStateOf(ChatPage())
        private set
    private var pending = emptyList<ChatRow>()
    private val api = Api()
    var step by mutableStateOf(AuthStep.login)
        private set
    var book by mutableStateOf<Book?>(null)
        private set
    var downloaded by mutableStateOf<Int?>(null)
    var busy by mutableStateOf(false)
        private set
    var message by mutableStateOf<Int?>(null)
    // Островок снизу: «Операция удалена · Отменить» и другие короткие сообщения
    var toast by mutableStateOf<Toast?>(null)
    val setupKey get() = api.setupKey

    init {
        if (vault.present()) run {
            val success = withContext(Dispatchers.IO) {
                runCatching { api.resume(vault.read()) }.onFailure { vault.remove() }.isSuccess
            }
            if (success) {
                step = AuthStep.ready
                rememberLogin = true
                book = withContext(Dispatchers.IO) { api.load() }
            } else message = S.ec_mobile_session_error
        }
    }

    private fun forget() {
        chat = ChatPage()
        pending = emptyList()
        rememberLogin = false
        vault.remove()
    }

    internal fun run(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        message = null
        viewModelScope.launch {
            try { action() }
            catch (e: CancellationException) { throw e }
            catch (e: ApiFailure) {
                if (e.code in listOf("app.sessionEnded", "errors.auth.login_token_invalid")) {
                    book = null
                    forget()
                    select(AuthStep.login)
                }
                message = apiMessage(e.code)
            } catch (_: java.io.IOException) { message = S.ec_app_no_server }
            catch (_: Exception) { message = S.ec_auth_generic_error }
            finally { downloaded = null; busy = false }
        }
    }

    fun select(next: AuthStep) {
        api.clear()
        step = next
        message = null
    }

    fun signIn(login: String, password: String, code: String) = run {
        val previous = step
        step = withContext(Dispatchers.IO) { api.authenticate(previous, login, password, code) }
        if (previous == AuthStep.reset) message = S.ec_auth_password_changed
        if (step == AuthStep.ready) {
            if (rememberLogin && !withContext(Dispatchers.IO) { runCatching { vault.store(api.credentials()) }.isSuccess })
                message = S.ec_mobile_session_error
            book = withContext(Dispatchers.IO) { api.load() }
        }
    }

    fun demo(entries: List<Entry>) {
        select(AuthStep.login)
        book = Book(demoItems, entries)
    }

    fun logout() = run {
        if (step == AuthStep.ready) forget()
        book = null
        step = AuthStep.login
        withContext(Dispatchers.IO) { api.logout() }
    }

    fun refresh() = run {
        val id = book?.id
        book = withContext(Dispatchers.IO) { api.load(id) }
        message = S.ec_app_updated
    }

    private suspend fun reloadAfterWrite(id: String) {
        try { book = withContext(Dispatchers.IO) { api.load(id) } }
        catch (e: Exception) { book = null; throw e }
    }

    fun applyBase() = update({ service, current -> service.applyBase(current) }) {}

    fun update(action: (Api, Book) -> Unit, done: () -> Unit) = run {
        val current = checkNotNull(book)
        require(!current.demo)
        withContext(Dispatchers.IO) { action(api, current) }
        done()
        reloadAfterWrite(current.id)
    }

    internal fun <T> fetch(load: (Api) -> T, receive: (T) -> Unit) = run {
        require(book?.demo == false)
        receive(withContext(Dispatchers.IO) { load(api) })
    }

    fun loadChat(older: Boolean = false) = run {
        require(book?.demo == false)
        if (pending.isNotEmpty()) {
            withContext(Dispatchers.IO) { api.saveChat(pending) }
            pending = emptyList()
            chat = chat.copy(pending = false)
        }
        val first = if (older) chat.rows.firstOrNull() else null
        val page = withContext(Dispatchers.IO) { api.chatPage(first) }
        chat = if (first == null) page else ChatPage((page.rows + chat.rows).distinctBy { it.id }, page.more)
    }

    fun talk(command: ChatCommand, accepted: () -> Unit = {}) = run {
        val current = checkNotNull(book)
        if (pending.isNotEmpty()) { message = S.ec_mobile_chat_pending; return@run }
        val rows = chat.rows
        val changes = withContext(Dispatchers.IO) { api.talk(current, rows, command) }
        val merged = rows.associateBy { it.id }.toMutableMap()
        changes.forEach { merged[it.id] = it }
        chat = chat.copy(rows = merged.values.toList(), pending = true)
        pending = changes
        accepted()
        try {
            withContext(Dispatchers.IO) { api.saveChat(changes) }
            pending = emptyList()
            chat = chat.copy(pending = false)
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            if (e is ApiFailure && e.code == "app.sessionEnded") throw e
            message = S.ec_mobile_chat_pending
        }
        reloadAfterWrite(current.id)
    }

    fun mutate(change: Change, saveDemo: (List<Entry>) -> Unit, done: () -> Unit) = run {
        val old = checkNotNull(book)
        val entry = change.entry
        if (!change.delete && change.dropRepeat == null) require(validEntry(entry, old.active))
        // В демо повторов нет: удалить повтор можно только в рабочей книге
        if (old.demo && change.dropRepeat == null) {
            val rows = when {
                change.delete -> old.entries.filterNot { it.id == entry.id }
                change.edit -> old.entries.map { if (it.id == entry.id) entry else it }
                else -> old.entries + entry
            }
            saveDemo(rows)
            book = old.copy(entries = rows)
        } else {
            withContext(Dispatchers.IO) {
                when {
                    change.dropRepeat != null -> api.deleteRepeat(old, change.dropRepeat)
                    change.delete -> api.delete(old, entry)
                    else -> api.write(old, change)
                }
            }
        }
        // A confirmed write must never be submitted again if the subsequent read fails.
        done()
        when {
            change.dropRepeat != null -> toast = Toast(S.ec_app_repeat_deleted)
            change.delete -> toast = Toast(S.ec_app_operation_deleted)
        }
        if (!old.demo) reloadAfterWrite(old.id)
    }

    // Свайп в ленте: удалить сразу, «Отменить» возвращает ту же операцию с ее повтором
    fun remove(entry: Entry, saveDemo: (List<Entry>) -> Unit) = run {
        val old = checkNotNull(book)
        if (old.demo) {
            val index = old.entries.indexOfFirst { it.id == entry.id }
            if (index < 0) return@run
            val rows = old.entries.filterNot { it.id == entry.id }
            saveDemo(rows)
            book = old.copy(entries = rows)
            toast = Toast(S.ec_app_operation_deleted) {
                val current = book ?: return@Toast
                if (current.demo && current.entries.none { it.id == entry.id }) {
                    val back = current.entries.toMutableList().apply { add(minOf(index, size), entry) }
                    saveDemo(back)
                    book = current.copy(entries = back)
                    toast = Toast(S.ec_app_operation_restored)
                }
            }
            return@run
        }
        val rev = withContext(Dispatchers.IO) { api.delete(old, entry) }
        toast = Toast(S.ec_app_operation_deleted) { restore(entry.id, rev) }
        reloadAfterWrite(old.id)
    }

    private fun restore(id: String, rev: Long) = run {
        val current = checkNotNull(book)
        withContext(Dispatchers.IO) { api.restore(current, id, rev) }
        toast = Toast(S.ec_app_operation_restored)
        reloadAfterWrite(current.id)
    }

    // «Удалить только повтор» из ленты: операция остается
    fun dropRepeat(entry: Entry) {
        val id = entry.repeatRuleId ?: return
        update({ api, current -> api.deleteRepeat(current, id) }) { toast = Toast(S.ec_app_repeat_deleted) }
    }

    private fun text(id: Int): String = getApplication<android.app.Application>().getString(id)
    private fun plural(key: String, count: Int): String {
        val form = pluralForm(count, text(S.ec_mobile_lang))
        return text(pluralKeys.getValue(key)[listOf("one", "few", "many", "other").indexOf(form)]).replace("{{count}}", count.toString())
    }

    // «Удалить» статью: она уходит с главной в архив, история операций остается. Возврат — из архива
    fun archive(item: Item, name: String, done: () -> Unit) = update({ api, current -> api.archive(current, item) }) {
        done()
        toast = if (item.archived) Toast(0, plain = text(S.ec_archive_restored).replace("{{name}}", name)) else Toast(S.ec_app_removed_from_home)
    }

    // Повтор после обрыва связи — с тем же идентификатором операции, сервер не запишет перенос дважды
    private var closing: Triple<String, String, String>? = null

    // Непустой счет: остаток или долг сегодня уходит на target, счет — в архив; уже в архиве — только остаток.
    // «Отменить» возвращает счет и остаток
    fun closeAccount(account: Item, target: Item, name: String, done: () -> Unit) = run {
        val current = checkNotNull(book)
        require(!current.demo)
        val rest = restOf(current, account)
        val previous = closing
        val operation = if (previous != null && previous.first == account.id && previous.second == target.id) previous.third
            else java.util.UUID.randomUUID().toString()
        closing = Triple(account.id, target.id, operation)
        val note = text(if (account.archived) S.ec_archive_note else S.ec_remainder_note).replace("{{name}}", name)
        val rev = withContext(Dispatchers.IO) {
            api.close(current, account.id, target.id, operation, rest, java.time.LocalDate.now().toString(), note)
        }
        closing = null
        done()
        toast = Toast(if (account.archived) S.ec_archive_zeroed else if (rest > 0) S.ec_remainder_done else S.ec_remainder_done_debt) {
            run {
                val now = checkNotNull(book)
                withContext(Dispatchers.IO) { api.undoClose(now, account.id, operation, rev) }
                toast = Toast(S.ec_remainder_undone)
                reloadAfterWrite(now.id)
            }
        }
        reloadAfterWrite(current.id)
    }

    // Метка снимается с операций; «Отменить» возвращает ее на те же операции и повторы
    fun removeTag(id: String, count: Int, done: () -> Unit) = run {
        val current = checkNotNull(book)
        require(!current.demo)
        val rev = withContext(Dispatchers.IO) { api.deleteTag(current, id) }
        done()
        toast = Toast(0, plain = plural("tags.deleted", count)) {
            run {
                val now = checkNotNull(book)
                withContext(Dispatchers.IO) { api.restoreTag(now, id, rev) }
                toast = Toast(S.ec_tags_restored)
                reloadAfterWrite(now.id)
            }
        }
        reloadAfterWrite(current.id)
    }
}

// text — строка ресурсов; plain — уже готовый текст с именем или числом
class Toast(val text: Int, val plain: String? = null, val undo: (() -> Unit)? = null)

// Запись из окна операции. before — операция до правки: уходят только измененные поля.
// repeat — расписание новой операции или новое у правки (repeatChanged, null — остановить).
// dropRepeat — удалить только повтор с этим id. tags — новые метки, созданные в окне
data class Change(
    val entry: Entry, val edit: Boolean, val delete: Boolean = false, val repeat: Schedule? = null,
    val before: Entry? = null, val repeatChanged: Boolean = false, val scope: String = "one",
    val tags: List<NewTag> = emptyList(), val dropRepeat: String? = null
)

@Composable
fun SignIn(session: MobileSession, demo: () -> Unit) {
    val step = session.step
    var login by remember { mutableStateOf("") }
    var password by remember(step) { mutableStateOf("") }
    var confirmation by remember(step) { mutableStateOf("") }
    var code by remember(step) { mutableStateOf("") }
    val creating = step == AuthStep.reset || step == AuthStep.register
    val busy = session.busy
    Column(Modifier.fillMaxSize().background(Ink.accent).safeDrawingPadding().imePadding()) {
        Text("Evercoin", Modifier.padding(24.dp), color = Ink.accentFg, fontSize = 28.sp)
        Column(Modifier.fillMaxSize().background(Ink.surface, RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp))
            .verticalScroll(rememberScrollState()).padding(22.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (step == AuthStep.ready) {
                Button(session::refresh, enabled = !busy) { Text(stringResource(S.ec_settings_sync)) }
                TextButton(session::logout, enabled = !busy) { Text(stringResource(S.ec_lock_sign_out)) }
                return@Column
            }
            if (step != AuthStep.totp) {
                OutlinedTextField(login, { login = it }, Modifier.fillMaxWidth(), enabled = !busy,
                    singleLine = true, label = { Text(stringResource(S.ec_auth_login)) })
                Secret(password, { password = it }, if (creating) S.ec_auth_new_password else S.ec_auth_password, busy)
                if (creating) Secret(confirmation, { confirmation = it }, S.ec_password_repeat, busy)
            }
            session.setupKey?.let {
                Text(stringResource(S.ec_auth_connect_totp))
                Text(it, fontSize = 15.sp)
            }
            if (step != AuthStep.login) {
                val title = when (step) {
                    AuthStep.register -> S.ec_auth_invite_code
                    AuthStep.reset -> S.ec_auth_reset_code
                    else -> S.ec_auth_totp_code
                }
                OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth(), enabled = !busy, singleLine = true,
                    visualTransformation = if (step == AuthStep.totp) PasswordVisualTransformation() else VisualTransformation.None,
                    label = { Text(stringResource(title)) })
            }
            if (step == AuthStep.login || step == AuthStep.register) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(session.rememberLogin, { session.rememberLogin = it }, enabled = !busy)
                    Text(stringResource(S.ec_mobile_session))
                }
            }
            val submit = when (step) {
                AuthStep.register -> S.ec_auth_create_account
                AuthStep.reset -> S.ec_auth_change_password
                AuthStep.totp -> S.ec_auth_confirm_and_sign_in
                else -> S.ec_auth_sign_in
            }
            val valid = (step == AuthStep.totp || (login.isNotBlank() && password.isNotEmpty())) &&
                (step == AuthStep.login || code.isNotBlank())
            Button({
                if (creating && confirmation != password) session.message = S.ec_password_mismatch
                else session.signIn(login, password, code)
            }, Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = valid && !busy) { Text(stringResource(submit)) }
            if (step == AuthStep.login) {
                TextButton({ session.select(AuthStep.register) }, enabled = !busy) { Text(stringResource(S.ec_auth_have_invite)) }
                TextButton({ session.select(AuthStep.reset) }, enabled = !busy) { Text(stringResource(S.ec_auth_forgot)) }
                OutlinedButton(demo, Modifier.fillMaxWidth(), enabled = !busy) { Text(stringResource(S.ec_auth_view_demo)) }
            } else TextButton({ session.select(AuthStep.login) }, enabled = !busy) { Text(stringResource(S.ec_common_back)) }
        }
    }
}

@Composable internal fun Secret(value: String, update: (String) -> Unit, title: Int, busy: Boolean) {
    OutlinedTextField(value, update, Modifier.fillMaxWidth(), enabled = !busy, singleLine = true,
        visualTransformation = PasswordVisualTransformation(), label = { Text(stringResource(title)) })
}
