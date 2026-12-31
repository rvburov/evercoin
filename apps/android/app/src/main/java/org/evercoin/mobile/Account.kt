package org.evercoin.mobile

import java.time.LocalDate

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
import org.json.JSONArray
import org.json.JSONObject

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
    // Код-пароль: у демо и аккаунта свой; при выходе из аккаунта стирается
    val lock = Lock(application)
    var locked by mutableStateOf(false)
        private set
    private var leftAt = 0L
    val lockScope get() = if (book?.demo == false) "account" else "demo"
    // Демо хранит настройки, память помощника, порядок плиток и переписку на устройстве
    private val demoStore = application.getSharedPreferences("demo-v1", android.content.Context.MODE_PRIVATE)

    init {
        if (vault.present()) run {
            val success = withContext(Dispatchers.IO) {
                runCatching { api.resume(vault.read()) }.onFailure { vault.remove() }.isSuccess
            }
            if (success) {
                step = AuthStep.ready
                rememberLogin = true
                locked = lock.has("account")
                book = withContext(Dispatchers.IO) { api.load() }
            } else message = S.ec_mobile_session_error
        }
    }

    private fun forget() {
        lock.remove("account")
        locked = false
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
                ended(e)
                message = apiMessage(e.code)
            } catch (_: java.io.IOException) { message = S.ec_app_no_server }
            catch (_: Exception) { message = S.ec_auth_generic_error }
            finally { downloaded = null; busy = false }
        }
    }

    // Вход больше не действует: на экран входа
    private fun ended(e: ApiFailure): Boolean {
        if (e.code !in listOf("app.sessionEnded", "errors.auth.login_token_invalid")) return false
        book = null
        forget()
        select(AuthStep.login)
        return true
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
        val order = demoStore.getString("order", null)?.split(',').orEmpty()
        val items = demoItems.sortedBy { item -> order.indexOf(item.id).let { if (it < 0) order.size + demoItems.indexOf(item) else it } }
        val memories = demoStore.getString("memories", null)?.let { saved -> JSONArray(saved).let { List(it.length()) { i -> memoryOf(it.getJSONObject(i)) } } }
        book = Book(items, entries, memories = memories ?: demoMemories(::text)).withSettings(demoSettings())
        chat = ChatPage(demoStore.getString("chat", null)?.let { saved -> JSONArray(saved).records().map(::ChatRow) }.orEmpty())
        locked = lock.has("demo")
    }

    private fun demoSettings() = JSONObject(demoStore.getString("settings", null) ?: "{\"memoryCards\":true}")

    // Свернули приложение — запомнить время; вернулись позже трех минут или без «3 минуты без кода» — спросить код
    fun away() { if (book != null) leftAt = maxOf(1L, android.os.SystemClock.elapsedRealtime()) }
    fun back() {
        val scope = lockScope
        if (book == null || leftAt == 0L || !lock.has(scope)) return
        if (!lock.grace(scope) || android.os.SystemClock.elapsedRealtime() - leftAt > Lock.GRACE_MS) locked = true
        leftAt = 0L
    }
    fun unlock() { locked = false }
    // «Забыли код?»: в демо код сбрасывается, в аккаунте — выход
    fun forgotPin() {
        lock.remove(lockScope)
        locked = false
        if (book?.demo == false) logout()
    }

    // Настройка: на сервере или в демо на устройстве
    fun preference(key: String, value: Any, done: () -> Unit = {}) {
        val current = book ?: return
        if (current.demo) {
            val settings = demoSettings().put(key, value)
            demoStore.edit().putString("settings", settings.toString()).apply()
            book = current.withSettings(settings)
            done()
        } else update({ api, _ -> api.request("/me/settings", "PATCH", JSONObject().put(key, value)) }, done)
    }

    // Память помощника: сохранить и забыть; в демо — на устройстве
    fun memories(save: List<MemoryEntry>, forget: List<String> = emptyList(), done: () -> Unit = {}) {
        val current = book ?: return
        if (!current.demo) return update({ api, value -> api.memories(value, save, forget) }, done)
        val next = applyMemories(current.memories, save, forget)
        demoStore.edit().putString("memories", JSONArray(next.map { memoryJson(it) }).toString()).apply()
        book = current.copy(memories = next)
        done()
    }

    // Новый порядок плиток одного вида: на сервер уходят только сдвинутые
    fun reorder(kind: Kind, ids: List<String>) {
        val current = book ?: return
        val moved = current.items.filter { it.kind == kind }.associateBy { it.id }
        val ordered = ids.mapNotNull { moved[it] } + moved.values.filter { it.id !in ids }
        val positions = ordered.mapIndexedNotNull { index, item -> if (item.position != index) item.id to index else null }.toMap()
        val placed = ordered.mapIndexed { index, item -> item.copy(position = index) }
        val items = Kind.entries.flatMap { k -> if (k == kind) placed else current.items.filter { it.kind == k } }
        if (current.demo) {
            demoStore.edit().putString("order", items.joinToString(",") { it.id }).apply()
            book = current.copy(items = items)
        } else if (positions.isNotEmpty()) {
            book = current.copy(items = items)
            update({ api, value -> api.reorder(value, positions) }) {}
        }
    }

    // Помощник в демо: ответ правилами на устройстве, операция — в журнал демо, магазин — в память
    fun demoTalk(phrase: String, names: Map<String, String>, saveDemo: (List<Entry>) -> Unit) {
        val current = book ?: return
        if (!current.demo || phrase.isBlank()) return
        val result = demoReply(current, names, chat.rows, phrase.trim(), java.time.LocalDate.now(), DemoWords(::text, ::plural, text(S.ec_mobile_lang)))
        var next = current
        result.entry?.let { entry -> next = next.copy(entries = next.entries + entry); saveDemo(next.entries) }
        book = next
        result.learned?.let { learned -> saveMemory(next.memories, learned).let { (save, forget) -> memories(save, forget) } }
        demoChat(chat.rows + chatRow("me", JSONObject().put("text", phrase.trim())) + chatRow("bot", result.body))
    }

    // «Восстановить демо»: настройки, память, порядок плиток и переписка — как в начале
    fun clearDemo() {
        demoStore.edit().remove("settings").remove("memories").remove("order").remove("chat").apply()
    }

    // Переписка демо: на устройстве, последние 200 сообщений
    fun demoChat(rows: List<ChatRow>) {
        val kept = rows.takeLast(200)
        chat = ChatPage(kept)
        demoStore.edit().putString("chat", JSONArray(kept.map { it.raw }).toString()).apply()
    }

    fun logout() = run {
        if (step == AuthStep.ready) forget()
        chat = ChatPage()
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

    // Администратор ли вошедший — для строки «Доступ» в настройках; без связи строки просто нет
    suspend fun isAdmin(): Boolean = book?.demo == false && try {
        withContext(Dispatchers.IO) { JSONObject(api.request("/me").body).optString("role") == "admin" }
    } catch (e: CancellationException) { throw e } catch (_: Exception) { false }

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

    // Поиск по всей переписке на сервере. Не через run: не занимает экран, новый запрос отменяет прежний.
    // Сбой — null и сообщение
    suspend fun findChat(search: ChatSearch, before: ChatRow? = null): ChatPage? = try {
        withContext(Dispatchers.IO) { api.chatPage(before, search) }
    } catch (e: CancellationException) { throw e }
    catch (e: Exception) {
        message = if (e is ApiFailure && ended(e)) apiMessage(e.code) else S.ec_assistant_find_failed
        null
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

    // «Запланировано»: сохранить или удалить строку; record — сразу записать операцию сегодня с отметкой даты.
    // text — что показать после: «Запланировано. Запишется 22 декабря в 09:00», «Повтор удален»
    fun plan(change: PlanChange, text: String, done: () -> Unit) = run {
        val old = checkNotNull(book)
        require(!old.demo)
        withContext(Dispatchers.IO) {
            if (change.delete) api.deletePlan(old, change.plan) else api.savePlan(old, change.plan, change.old, change.tags)
            change.record?.let { api.write(old, it) }
        }
        done()
        toast = Toast(S.ec_common_saved, plain = text)
        reloadAfterWrite(old.id)
    }

    // «Пропустить» у напоминания: ближайшей становится следующая дата, разовое уходит из списка
    // «Отменить» возвращает прежнюю дату; разовое напоминание ушло из списка — вернется новой строкой
    fun skipPlan(plan: Plan) = update({ api, current -> api.skip(current, plan.entry()) }) {
        toast = Toast(S.ec_plans_skipped) {
            update({ api, current ->
                val now = current.planned.firstOrNull { it.id == plan.id }
                if (now != null) api.savePlan(current, plan, now, emptyList())
                else api.savePlan(current, plan.copy(id = java.util.UUID.randomUUID().toString(), op = null), null, emptyList())
            }) {}
        }
    }

    // Платеж по кредиту или займу: проценты и долг одной записью вместе с отметкой даты.
    // Один платеж в конце срока: вернули часть — напоминание остается до остатка
    fun payInterest(row: InterestPlan, parts: List<Pair<Entry, String?>>, done: () -> Unit) = update({ api, current ->
        val closes = row.terms?.method != "end" || row.date <= LocalDate.now().toString()
        api.settleAll(current, parts, Settle(if (closes) "interest" else "partial", row.account.id, row.date))
    }) {
        done()
        toast = Toast(if (row.scheduled) S.ec_acc_pay_saved else S.ec_plans_payment_saved)
    }

    // «Пропустить» у процентов и платежа из карточки счета: следующее — со следующего дня платежа
    fun skipInterest(row: InterestPlan, done: () -> Unit = {}) = update({ api, current -> api.interestDone(current, row.account.id, row.date) }) {
        done()
        toast = Toast(S.ec_plans_skipped)
    }

    // Экран счета, как AccountScreen.tsx. Операция сегодня не по графику: дату напоминания не закрывает (withMove)
    fun accountMove(entry: Entry, text: Int, done: () -> Unit = {}) = update({ api, current ->
        api.write(current, Change(entry, false, settled = true))
    }) {
        done()
        toast = Toast(text)
    }

    // Досрочно: сумма сверх платежа гасит долг; payment — новый платеж, если уменьшают его, а не срок
    fun prepaid(account: Item, entry: Entry, payment: Long?, done: () -> Unit) = update({ api, current ->
        api.write(current, Change(entry, false, settled = true))
        if (payment != null) api.patchItem(current, account.id, JSONObject().put("interest", JSONObject(account.interest!!).put("payment", payment)))
    }) {
        done()
        toast = Toast(S.ec_acc_early_done)
    }

    // Новая стоимость вложений: разница — доход или расход «Вложения», дата обновления — сегодня (withValue)
    fun updateValue(account: Item, now: Long, papers: List<Paper>?, id: String, done: () -> Unit) = update({ api, current ->
        val today = LocalDate.now().toString()
        val diff = now - balanceOn(current, account, today)
        val terms = termsJson(account).put("valued", today)
        if (papers != null) terms.put("papers", org.json.JSONArray(papers.map {
            JSONObject().put("id", it.id).put("name", it.name).put("icon", it.icon).put("put", it.put).put("now", it.now)
        }))
        api.patchItem(current, account.id, JSONObject().put("terms", terms))
        if (diff != 0L) {
            val tile = api.systemItem(current, if (diff > 0) "growth" else "loss", text(S.ec_interest_growth))
            val entry = Entry(if (diff > 0) tile.id else account.id, if (diff > 0) account.id else tile.id, kotlin.math.abs(diff), today,
                id = id, forId = account.id)
            api.write(current.copy(items = current.items.filterNot { it.id == tile.id } + tile), Change(entry, false, settled = true))
        }
    }) {
        done()
        toast = Toast(S.ec_acc_invest_updated_toast)
    }

    // Не вернут: остаток — расход за этот счет, счет — в архив (withLoss и withArchived)
    fun writeOff(account: Item, tileId: String, sum: Long, id: String, done: () -> Unit) = update({ api, current ->
        if (sum > 0) api.write(current, Change(Entry(account.id, tileId, sum, LocalDate.now().toString(), id = id, forId = account.id), false, settled = true))
        api.patchItem(current, account.id, JSONObject().put("archived", true).put("interest", JSONObject.NULL))
    }) {
        done()
        toast = Toast(S.ec_acc_screen_done)
    }

    // Вклад закрыли раньше срока: потеря процентов — расход, остаток — на счет, вклад — в архив с «Отменить»
    fun closeEarly(account: Item, target: Item, tileId: String?, lost: Long, id: String, name: String, done: () -> Unit) = run {
        val current = checkNotNull(book)
        require(!current.demo)
        if (lost > 0 && tileId != null) {
            withContext(Dispatchers.IO) {
                api.write(current, Change(Entry(account.id, tileId, lost, LocalDate.now().toString(), id = id, forId = account.id), false, settled = true))
            }
            reloadAfterWrite(current.id)
        }
        closeNow(account, target, name, done)
    }

    // Вклад закончился, а деньги остались на нем: проценты больше не начисляются (withoutInterest)
    fun dropInterest(account: Item, done: () -> Unit) = update({ api, current ->
        api.patchItem(current, account.id, JSONObject().put("interest", JSONObject.NULL).put("terms", JSONObject.NULL))
    }) {
        done()
        toast = Toast(S.ec_acc_end_kept)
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

    // Тексты на языке, выбранном в приложении
    private fun text(id: Int): String = getApplication<android.app.Application>().localized().getString(id)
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
    fun closeAccount(account: Item, target: Item, name: String, done: () -> Unit) = run { closeNow(account, target, name, done) }

    private suspend fun closeNow(account: Item, target: Item, name: String, done: () -> Unit) {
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
    val tags: List<NewTag> = emptyList(), val dropRepeat: String? = null,
    // Записана по напоминанию или «Записать сейчас»: вместе с ней отмечается дата строки «Запланировано»
    val settle: Settle? = null,
    // Не платеж по графику, а операция с экрана счета: дату напоминания не закрывает
    val settled: Boolean = false,
)

// Что отметить вместе с операцией: kind — repeat (дата повтора) или future (разовая операция на потом)
data class Settle(val kind: String, val id: String, val date: String)

// Запись из окна «Запланировано»: новая строка, правка, удаление или «Записать сейчас» (record — операция сегодня)
data class PlanChange(val plan: Plan, val old: Plan?, val delete: Boolean = false, val tags: List<NewTag> = emptyList(),
                      val record: Change? = null)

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
