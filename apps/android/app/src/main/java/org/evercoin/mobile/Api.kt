package org.evercoin.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.net.URL
import java.time.LocalDate
import java.util.UUID
import javax.net.ssl.HttpsURLConnection

data class Book(
    val items: List<Item>, val entries: List<Entry>, val id: String = "",
    val name: String = "Evercoin Demo", val currency: String = "RUB",
    val rates: List<Rate> = emptyList(), val tags: Map<String, String> = emptyMap(),
    val plans: List<Entry> = emptyList(), val rules: Set<String> = emptySet(),
    val plannedInFeed: Boolean = false, val useAssistant: Boolean = false,
    val colorOver: Boolean = true, val defaultStep: Step = Step.month,
    // Расписания живых повторов и статьи меток (метка без статьи — общая)
    val schedules: Map<String, Schedule> = emptyMap(), val tagOwners: Map<String, String> = emptyMap(),
    // Что запомнил помощник: магазины, отправители и карты; настройки человека с сервера
    val memories: List<MemoryEntry> = emptyList(), val prefs: Prefs = Prefs(),
    // «Запланировано»: повторы, разовые операции на потом и напоминания; время записи из настроек
    val planned: List<Plan> = emptyList(), val planTime: String = DEFAULT_PLAN_TIME
) {
    val active = items.filterNot { it.archived }
    val demo get() = id.isEmpty()
    // Повтор, начатый операцией: его показывают и меняют в ее окне
    fun ownRepeat(entry: Entry): Schedule? =
        entry.repeatRuleId?.takeIf { entry.origin != "repeat" }?.let { schedules[it] }?.takeIf { it.unit != "once" }
    // Операция из повтора или начавшая его: правка спрашивает «Только эту / Эту и следующие»
    fun inRepeat(entry: Entry) = ownRepeat(entry) != null || (entry.origin == "repeat" && entry.repeatRuleId in schedules)
    // Статья метки, если она еще есть и это доход или расход
    fun tagOwner(tag: String) = tagOwners[tag]?.takeIf { id -> items.any { it.id == id && it.kind != Kind.account } }
}

// Настройки с сервера или из демо: что показывает главная, лента и помощник
internal fun Book.withSettings(settings: JSONObject): Book {
    val confirm = settings.optJSONObject("confirm")
    return copy(plannedInFeed = settings.optBoolean("plannedInFeed"), useAssistant = settings.optString("center") == "assistant",
        colorOver = settings.optBoolean("colorOverspend", true), planTime = settings.optString("repeatTime", DEFAULT_PLAN_TIME),
        defaultStep = runCatching { Step.valueOf(settings.optString("period", "month")) }.getOrDefault(Step.month),
        prefs = Prefs(settings.optString("language", "ru"), settings.optString("startDate", "2025-01-01"),
            settings.optBoolean("voiceOnOpen"), settings.optBoolean("memoryCards", true), settings.optString("aiProvider"),
            confirm?.keys()?.asSequence()?.associateWith { confirm.optBoolean(it) }.orEmpty()))
}

internal fun memoryOf(json: JSONObject): MemoryEntry {
    val names = json.optJSONArray("names")
    return MemoryEntry(json.getString("id"), Kind.valueOf(json.getString("kind")), json.getString("name"),
        List(names?.length() ?: 0) { names!!.getString(it) }, if (json.isNull("itemId")) null else json.optString("itemId").ifEmpty { null },
        json.optBoolean("ask"), json.optBoolean("manual"), json.optString("createdAt"))
}

internal fun memoryJson(entry: MemoryEntry, id: (String) -> String = { it }): JSONObject =
    JSONObject().put("id", id(entry.id)).put("kind", entry.kind.name).put("name", entry.name)
        .put("names", JSONArray(entry.names)).put("itemId", entry.itemId?.let(id) ?: JSONObject.NULL)
        .put("ask", entry.ask).put("manual", entry.manual).put("createdAt", entry.createdAt)

// Настройки человека (/me/settings), которые телефон показывает и меняет
data class Prefs(
    val language: String = "ru", val startDate: String = "2025-01-01", val voiceOnOpen: Boolean = false,
    val memoryCards: Boolean = true, val aiProvider: String = "", val confirm: Map<String, Boolean> = emptyMap(),
)

// Что помощник делает только после «Подтвердить»: как CONFIRM_KEYS в apps/web/src/data.ts.
// Правка, удаление и объединение меток подтверждаются всегда
val CONFIRM_KEYS = listOf("record", "editOne", "editMany", "deleteOps", "itemNew", "itemEdit", "itemDelete", "tagEdit",
    "tagMerge", "repeat", "settings", "template")
val CONFIRM_REQUIRED = setOf("editOne", "editMany", "deleteOps", "itemDelete", "tagMerge", "template")

const val API_ROOT = "https://evercoin.duckdns.org/api/v1"
val AI_PROVIDERS = listOf("deepseek", "openai", "anthropic", "google")

data class NewTag(val id: String, val name: String, val itemId: String?)
// Проценты и условия счета для записи: null — убрать
data class AccountTerms(val interest: JSONObject?, val terms: JSONObject?)
class ApiFailure(val code: String) : Exception()
class Reply(val status: Int, val body: String, val cookie: String? = null)
fun interface Transport {
    fun send(path: String, method: String, body: String?, headers: Map<String, String>): Reply
    fun audio(path: String, bytes: ByteArray, headers: Map<String, String>): Reply = error("Audio unavailable")
}

// No browser cookie jar, disk cache, credential logging or cross-origin redirects.
private object Https : Transport {
    override fun send(path: String, method: String, body: String?, headers: Map<String, String>): Reply {
        return exchange(path, method, body?.toByteArray(), "application/json", headers)
    }

    override fun audio(path: String, bytes: ByteArray, headers: Map<String, String>) =
        exchange(path, "POST", bytes, "audio/mp4", headers)

    private fun exchange(path: String, method: String, bytes: ByteArray?, type: String, headers: Map<String, String>): Reply {
        val connection = URL(API_ROOT + path).openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 10000
            connection.readTimeout = if (path.endsWith("/assistant") || type == "audio/mp4") 150000 else 30000
            connection.requestMethod = method
            headers.forEach { (key, value) -> connection.setRequestProperty(key, value) }
            if (bytes != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", type)
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            return Reply(status, stream?.bufferedReader()?.use { it.readText() }.orEmpty(),
                connection.getHeaderField("Set-Cookie")?.substringBefore(';'))
        } finally { connection.disconnect() }
    }
}

private fun JSONArray.objects() = List(length()) { getJSONObject(it) }
private fun JSONObject.str(key: String) = if (isNull(key)) null else getString(key)
internal fun uuid(value: String): String = UUID.fromString(value).toString()

enum class AuthStep { login, register, reset, totp, ready }

class Api(private val transport: Transport = Https) {
    private var session: String? = null
    private var user: Long? = null
    private var challenge: String? = null
    var setupKey: String? = null
        private set

    fun credentials(): String = JSONObject().put("user", checkNotNull(user)).put("session", checkNotNull(session)).toString()

    fun resume(saved: String) {
        val identity = JSONObject(saved)
        val cookie = identity.getString("session")
        require(cookie.matches(Regex("evercoin_session=[a-zA-Z0-9_-]+")))
        val id = identity.getLong("user")
        require(id > 0)
        clear()
        session = cookie
        user = id
    }

    fun clear() {
        session = null
        user = null
        challenge = null
        setupKey = null
    }

    internal fun sessionHeaders() = mapOf("Cookie" to checkNotNull(session), "x-evercoin-user" to checkNotNull(user).toString())

    internal fun request(path: String, method: String = "GET", body: JSONObject? = null,
                        signed: Boolean = true, audio: ByteArray? = null): Reply {
        val headers = if (signed) sessionHeaders() else emptyMap()
        val response = if (audio != null) transport.audio(path, audio, headers)
            else transport.send(path, method, body?.toString(), headers)
        if (response.status !in 200..299) {
            if (signed && response.status == 401) {
                clear()
                throw ApiFailure("app.sessionEnded")
            }
            val code = runCatching { JSONObject(response.body).getString("error") }.getOrNull()
            throw ApiFailure(if (code == null) "auth.genericError" else "errors.$code")
        }
        return response
    }

    fun authenticate(step: AuthStep, login: String, password: String, code: String): AuthStep {
        require(step != AuthStep.ready)
        if (step != AuthStep.totp) clear()
        val values = if (step == AuthStep.totp) JSONObject().put("loginToken", checkNotNull(challenge))
            else JSONObject().put("login", login.trim()).put("password", password)
        if (step != AuthStep.login) values.put("code", code.trim())
        val route = if (step == AuthStep.totp && setupKey != null) "totp/enable" else step.name
        val response = request("/auth/$route", "POST", values, false)
        if (step == AuthStep.reset) return AuthStep.login
        val data = JSONObject(response.body)
        return when (data.getString("status")) {
            "ok" -> {
                val cookie = checkNotNull(response.cookie)
                require(cookie.matches(Regex("evercoin_session=[a-zA-Z0-9_-]+")))
                clear()
                user = data.getJSONObject("user").getLong("id")
                session = cookie
                AuthStep.ready
            }
            "totp_required", "totp_setup_required" -> {
                challenge = data.getString("loginToken")
                if (data.getString("status") == "totp_setup_required") {
                    val setup = request("/auth/totp/setup", "POST", JSONObject().put("loginToken", challenge), false)
                    setupKey = JSONObject(setup.body).getString("secret")
                }
                AuthStep.totp
            }
            else -> throw ApiFailure("auth.genericError")
        }
    }

    fun logout() {
        try { if (session != null) request("/auth/logout", "POST", JSONObject()) }
        finally { clear() }
    }

    fun load(expected: String? = null): Book {
        val id = expected ?: JSONArray(request("/books").body).getJSONObject(0).getString("id")
        val prefix = "/books/" + uuid(id)
        val snapshot = JSONObject(request("$prefix/changes?since=0").body)
        val book = snapshot.getJSONObject("book")
        require(book.getString("id") == id)
        val settings = JSONObject(request("/me/settings").body)
        val currency = settings.getString("currency")
        // Плитки по порядку, как в вебе: position внутри вида
        val items = snapshot.getJSONArray("items").objects().filterNot { it.getBoolean("deleted") }.map {
            Item(it.getString("id"), Kind.valueOf(it.getString("kind")), it.getLong("opening"),
                it.getLong("budget"), it.getBoolean("included"), it.str("currency") ?: "RUB",
                it.getString("name"), it.getBoolean("archived"), it.getString("icon"), it.str("color"),
                it.optString("accountType").ifEmpty { "current" }, it.optJSONObject("interest")?.toString(),
                it.optJSONObject("terms")?.toString(), it.optInt("position"), it.optString("hint"), !it.isNull("system"), it.str("system"))
        }.sortedBy { it.position }
        val ids = items.map { it.id }.toSet()
        require(ids.size == items.size)
        val today = LocalDate.now(java.time.ZoneId.of(book.optString("timezone", java.time.ZoneId.systemDefault().id))).toString()
        val operations = snapshot.getJSONArray("operations").objects().filterNot { it.getBoolean("deleted") }
            .sortedBy { it.getString("createdAt") }.map { it.entry("date") }
        require(operations.all { it.sourceId in ids && it.targetId in ids })
        val rules = snapshot.getJSONArray("repeats").objects().filterNot { it.getBoolean("deleted") }
        val schedules = rules.associate { rule ->
            val days = rule.optJSONArray("days")
            rule.getString("id") to Schedule(rule.getString("unit"), rule.optInt("every", 1),
                days?.let { List(it.length()) { i -> it.getInt(i) } }, rule.str("anchor"), rule.str("until"))
        }
        // Как plansOfSnap в вебе: будущая операция, с которой начнется повтор, — его ближайшая дата
        val future = operations.filter { it.date > today }
        val ahead = future.filter { it.repeatRuleId != null }.groupBy { it.repeatRuleId!! }.mapValues { (_, rows) -> rows.minBy { it.date } }
        val planned = rules.mapNotNull { rule ->
            val id = rule.getString("id")
            val op = ahead[id]
            val next = rule.str("nextDate")?.let { LocalDate.parse(it).toString() }
            val date = if (op != null && (next == null || op.date < next)) op.date else next ?: return@mapNotNull null
            val tags = rule.getJSONArray("tagIds")
            Plan(id, rule.getString("sourceId"), rule.getString("targetId"), rule.getLong("amount"),
                if (rule.isNull("targetAmount")) null else rule.getLong("targetAmount").takeIf { it > 0 }, rule.getString("note"),
                List(tags.length()) { tags.getString(it) }, rule.optString("mode", "operation"), rule.optInt("before"),
                schedules.getValue(id).takeIf { it.unit != "once" }, date, rule.optString("time", DEFAULT_PLAN_TIME),
                op?.id?.takeIf { op.date == date }, rule.str("who"), rule.str("whoKind"))
        } + future.filter { it.repeatRuleId == null }.map {
            // Разовая операция на потом, записанная до «Запланировано» или помощником
            Plan(it.id, it.sourceId, it.targetId, it.amount, it.targetAmount, it.note, it.tagIds, date = it.date, op = it.id,
                who = it.who, whoKind = it.whoKind)
        }
        val plans = planned.filter { it.sourceId in ids && it.targetId in ids }.sortedBy { it.date }
        val liveTags = snapshot.getJSONArray("tags").objects().filterNot { it.getBoolean("deleted") }
        val tags = liveTags.associate { it.getString("id") to it.getString("name") }
        val owners = liveTags.mapNotNull { tag -> tag.str("itemId")?.let { tag.getString("id") to it } }.toMap()
        val rates = if (items.any { it.kind == Kind.account && it.currency != currency }) {
            JSONObject(request("/rates").body).getJSONArray("rates").objects().map { row ->
                val values = row.getJSONObject("values")
                Rate(row.getString("date"), values.keys().asSequence().associateWith { values.getDouble(it) })
            }.sortedBy { it.date }
        } else emptyList()
        val memories = snapshot.optJSONArray("memories")?.objects().orEmpty().filterNot { it.optBoolean("deleted") }.map(::memoryOf)
        return Book(items, operations.filter { it.date <= today }, id, book.getString("name"), currency,
            // В ленте и карточках — только то, что запишется само: напоминания денег не меняют
            rates, tags, plans.filterNot { it.reminder }.map { it.entry() },
            rules.map { it.getString("id") }.toSet(), schedules = schedules, tagOwners = owners, memories = memories,
            planned = plans).withSettings(settings)
    }

    private fun JSONObject.entry(dateKey: String): Entry {
        val tags = getJSONArray("tagIds")
        return Entry(getString("sourceId"), getString("targetId"), getLong("amount"),
            LocalDate.parse(getString(dateKey)).toString(), if (isNull("targetAmount")) null else getLong("targetAmount"),
            getString("id"), getString("note"), List(tags.length()) { tags.getString(it) }, optString("origin", "manual"),
            str("repeatRuleId"), if (has("place")) str("place") else null, if (has("card")) str("card") else null,
            if (has("forId")) str("forId") else null, if (has("who")) str("who") else null, if (has("whoKind")) str("whoKind") else null)
    }

    // Новая операция или правка. В правке уходят только измененные поля: при «Эту и следующие»
    // в шаблон повтора попадает лишь то, что поменяли сейчас (как в вебе)
    fun write(book: Book, change: Change) {
        val entry = change.entry
        require(validEntry(entry, book.active))
        val path = "/books/" + uuid(book.id) + "/operations"
        for (tag in change.tags) if (tag.id in entry.tagIds) tag(book, tag.id, tag.name, true, tag.itemId)
        change.settle?.let { return settle(book, entry, it) }
        val before = change.before
        if (change.edit && before != null) {
            val body = JSONObject()
            if (entry.sourceId != before.sourceId) body.put("sourceId", entry.sourceId)
            if (entry.targetId != before.targetId) body.put("targetId", entry.targetId)
            if (entry.amount != before.amount) body.put("amount", entry.amount)
            if (entry.date != before.date) body.put("date", entry.date)
            if (entry.note != before.note) body.put("note", entry.note)
            if (entry.targetAmount != before.targetAmount) body.put("targetAmount", entry.targetAmount ?: JSONObject.NULL)
            if (entry.tagIds != before.tagIds) body.put("tagIds", JSONArray(entry.tagIds))
            if (entry.who != before.who || entry.whoKind != before.whoKind)
                body.put("who", entry.who ?: JSONObject.NULL).put("whoKind", entry.whoKind ?: JSONObject.NULL)
            if (entry.forId != before.forId) body.put("forId", entry.forId?.let(::uuid) ?: JSONObject.NULL)
            // Поменяли повтор — это про следующие: scope не нужен, сервер меняет и шаблон
            if (change.repeatChanged) body.put("repeat", change.repeat?.let(::repeatJson) ?: JSONObject.NULL)
            else if (book.inRepeat(before)) body.put("scope", change.scope)
            if (body.length() == 0 || body.keys().asSequence().toSet() == setOf("scope")) return
            request("$path/" + uuid(entry.id), "PATCH", body)
        } else {
            val body = JSONObject().put("sourceId", entry.sourceId).put("targetId", entry.targetId)
                .put("date", entry.date).put("amount", entry.amount).put("note", entry.note)
                .put("tagIds", JSONArray(entry.tagIds)).put("targetAmount", entry.targetAmount ?: JSONObject.NULL)
            entry.who?.let { body.put("who", it).put("whoKind", entry.whoKind ?: JSONObject.NULL) }
            entry.forId?.let { body.put("forId", uuid(it)) }
            // Не платеж по графику (досрочно, с экрана счета): дату напоминания не закрывает
            if (change.settled) body.put("keepReminders", true)
            change.repeat?.let { body.put("repeat", repeatJson(it)) }
            request(path, "POST", body.put("id", uuid(entry.id)))
        }
    }

    private fun repeatJson(rule: Schedule): JSONObject = scheduleJson(rule).put("mode", "operation").put("before", 0)

    // Расписание строки «Запланировано»; один раз — без повтора
    private fun scheduleJson(rule: Schedule?): JSONObject {
        if (rule == null) return JSONObject().put("unit", "once").put("every", 1).put("until", JSONObject.NULL)
        val json = JSONObject().put("unit", rule.unit).put("every", rule.every)
            .put("until", rule.until?.takeIf { it.isNotEmpty() } ?: JSONObject.NULL)
        if (rule.unit == "week" && !rule.days.isNullOrEmpty()) json.put("days", JSONArray(rule.days))
        if ((rule.unit == "month" || rule.unit == "year") && !rule.anchor.isNullOrEmpty()) json.put("anchor", rule.anchor)
        return json
    }

    // «Записать» по напоминанию и «Записать сейчас»: операция и отметка даты одной транзакцией
    private fun settle(book: Book, entry: Entry, target: Settle) = settleAll(book, listOf(entry to null), target)

    // Запись по расписанию одной транзакцией: одна или две операции и отметка даты.
    // Вторая в паре — счет, за который проценты (forId). kind interest — платеж закрыт, partial — вернули часть
    fun settleAll(book: Book, parts: List<Pair<Entry, String?>>, target: Settle) {
        require(parts.size in 1..2 && target.kind in setOf("interest", "partial", "repeat", "future"))
        val operations = JSONArray()
        for ((entry, forId) in parts) {
            require(entry.amount in 1..MAX_CENTS)
            operations.put(JSONObject().put("id", uuid(entry.id)).put("sourceId", entry.sourceId).put("targetId", entry.targetId)
                .put("amount", entry.amount).put("date", entry.date).put("note", entry.note).put("tagIds", JSONArray(entry.tagIds))
                .put("targetAmount", entry.targetAmount ?: JSONObject.NULL).apply { forId?.let { put("forId", uuid(it)) } })
        }
        request("/books/" + uuid(book.id) + "/settlements", "POST", JSONObject()
            .put("target", JSONObject().put("kind", target.kind).put("id", uuid(target.id)).put("date", target.date))
            .put("operations", operations))
    }

    // Напоминание о платеже из карточки счета пропустили: следующее — со следующего дня платежа
    fun interestDone(book: Book, account: String, date: String) {
        request("/books/" + uuid(book.id) + "/items/" + uuid(account) + "/interest/done", "POST", JSONObject().put("date", date))
    }

    // Новая строка «Запланировано» или правка, как server.ts в вебе: уходят только измененные поля,
    // date — новая ближайшая дата, расписание считается от нее
    fun savePlan(book: Book, plan: Plan, old: Plan?, tags: List<NewTag>) {
        require(plan.mode == "reminder" || plan.amount in 1..MAX_CENTS)
        for (tag in tags) if (tag.id in plan.tagIds) tag(book, tag.id, tag.name, true, tag.itemId)
        val path = "/books/" + uuid(book.id) + "/repeats"
        val schedule = scheduleJson(plan.repeat)
        // Разовая операция книги на потом становится новой строкой: сама операция уходит
        if (old == null || old.op == old.id) {
            if (old != null) request("/books/" + uuid(book.id) + "/operations/" + uuid(old.id), "DELETE")
            val body = JSONObject().put("id", uuid(if (old == null) plan.id else java.util.UUID.randomUUID().toString()))
                .put("sourceId", plan.sourceId).put("targetId", plan.targetId).put("amount", plan.amount)
                .put("targetAmount", plan.targetAmount ?: JSONObject.NULL).put("note", plan.note).put("mode", plan.mode)
                .put("before", if (plan.reminder) plan.before else 0).put("tagIds", JSONArray(plan.tagIds)).put("date", plan.date)
            plan.who?.let { body.put("who", it).put("whoKind", plan.whoKind ?: JSONObject.NULL) }
            for (key in schedule.keys()) body.put(key, schedule.get(key))
            request(path, "POST", body)
            return
        }
        val patch = JSONObject()
        if (plan.sourceId != old.sourceId) patch.put("sourceId", plan.sourceId)
        if (plan.targetId != old.targetId) patch.put("targetId", plan.targetId)
        if (plan.amount != old.amount) patch.put("amount", plan.amount)
        if (plan.note != old.note) patch.put("note", plan.note)
        if (plan.mode != old.mode) patch.put("mode", plan.mode)
        val before = if (plan.reminder) plan.before else 0
        if (before != old.before) patch.put("before", before)
        // Сменили сумму или счет — «Зачислено» уже не прежнее
        if (plan.targetAmount != old.targetAmount || (plan.targetAmount != null && patch.length() > 0))
            patch.put("targetAmount", plan.targetAmount ?: JSONObject.NULL)
        if (plan.tagIds != old.tagIds) patch.put("tagIds", JSONArray(plan.tagIds))
        if (plan.who != old.who || plan.whoKind != old.whoKind)
            patch.put("who", plan.who ?: JSONObject.NULL).put("whoKind", plan.whoKind ?: JSONObject.NULL)
        val moved = plan.date != old.date || schedule.toString() != scheduleJson(old.repeat).toString()
        if (moved) for (key in schedule.keys()) patch.put(key, schedule.get(key))
        // С датой сервер убирает и будущую операцию, с которой повтор начинался
        if (moved || (old.op != null && patch.length() > 0)) patch.put("date", plan.date)
        if (patch.length() > 0) request("$path/" + uuid(plan.id), "PATCH", patch)
    }

    // Удалить строку «Запланировано»: прошлые операции остаются в ленте; разовая на потом — сама операция
    fun deletePlan(book: Book, plan: Plan) {
        request("/books/" + uuid(book.id) + (if (plan.op == plan.id) "/operations/" else "/repeats/") + uuid(plan.id), "DELETE")
    }

    // Удаление с «Отменить»: rev нужен, чтобы вернуть ту же операцию
    fun delete(book: Book, entry: Entry): Long =
        JSONObject(request("/books/" + uuid(book.id) + "/operations/" + uuid(entry.id) + "?undo=1", "DELETE").body).getLong("rev")

    fun restore(book: Book, id: String, rev: Long) {
        request("/books/" + uuid(book.id) + "/operations/" + uuid(id) + "/restore", "POST", JSONObject().put("rev", rev))
    }

    // «Удалить повтор»: прошлые операции остаются в ленте
    fun deleteRepeat(book: Book, id: String) {
        request("/books/" + uuid(book.id) + "/repeats/" + uuid(id), "DELETE")
    }

    fun currency(code: String) {
        request("/me/settings", "PATCH", JSONObject().put("currency", code))
    }

    fun tag(book: Book, id: String, name: String, create: Boolean, itemId: String? = null) {
        val path = "/books/" + uuid(book.id) + "/tags"
        val values = JSONObject().put("name", name)
        if (create) request(path, "POST", values.put("id", uuid(id)).also { if (itemId != null) it.put("itemId", uuid(itemId)) })
        else request("$path/" + uuid(id), "PATCH", values)
    }

    // Поля статьи или счета: только переданные; условия и проценты сервер заменяет целиком
    fun patchItem(book: Book, id: String, values: JSONObject) {
        request("/books/" + uuid(book.id) + "/items/" + uuid(id), "PATCH", values)
    }

    // Статья приложения (growth, loss — «Вложения»): есть в архиве — возвращается, нет — заводится.
    // Отдает ее, чтобы записать на нее операцию
    fun systemItem(book: Book, system: String, name: String): Item {
        book.items.firstOrNull { it.role == system }?.let {
            if (it.archived) patchItem(book, it.id, JSONObject().put("archived", false))
            return it.copy(archived = false)
        }
        val kind = if (system == "interest" || system == "growth") Kind.income else Kind.expense
        val id = UUID.randomUUID().toString()
        request("/books/" + uuid(book.id) + "/items", "POST", JSONObject().put("id", id).put("kind", kind.name).put("name", name)
            .put("icon", "chart").put("color", defaultColor(kind, book.items.count { it.kind == kind })).put("system", system))
        return Item(id, kind, name = name, icon = "chart", system = true, role = system)
    }

    fun archive(book: Book, item: Item) {
        request("/books/" + uuid(book.id) + "/items/" + uuid(item.id), "PATCH", JSONObject().put("archived", !item.archived))
    }

    fun budget(book: Book, id: String, amount: Long) {
        require(amount >= 0)
        request("/books/" + uuid(book.id) + "/items/" + uuid(id) + "/budgets/" + java.time.YearMonth.now(),
            "PUT", JSONObject().put("amount", amount))
    }

    // Новая статья или правка: название, иконка, цвет; у счета — валюта, тип и «Учитывать в общем балансе»
    // hint — подсказка помощнику: null — не менялась
    fun item(book: Book, id: String, kind: Kind, name: String, create: Boolean, amount: Long, currency: String,
             included: Boolean, type: String, icon: String, color: String?, account: AccountTerms? = null, hint: String? = null) {
        val path = "/books/" + uuid(book.id) + "/items"
        val values = JSONObject().put("name", name).put("icon", icon)
        if (hint != null) values.put("hint", hint)
        if (kind == Kind.account) values.put("included", included).put("accountType", type)
        else values.put("color", color ?: JSONObject.NULL)
        if (account != null) values.put("interest", account.interest ?: JSONObject.NULL).put("terms", account.terms ?: JSONObject.NULL)
        if (create) {
            values.put("id", uuid(id)).put("kind", kind.name)
            if (kind == Kind.account) values.put("currency", currency).put("opening", amount)
            else values.put("budget", amount)
            request(path, "POST", values)
        } else request("$path/" + uuid(id), "PATCH", values)
    }

    // Остаток или долг счета одной операцией сегодня уходит на target, счет — в архив.
    // Счет уже в архиве — переносится только остаток. rev нужен для «Отменить»
    fun close(book: Book, account: String, target: String, operation: String, rest: Long, date: String, note: String): Long {
        val body = JSONObject().put("targetId", uuid(target)).put("date", date).put("operationId", uuid(operation))
            .put("expectedRest", rest).put("note", note)
        val reply = request("/books/" + uuid(book.id) + "/items/" + uuid(account) + "/close", "POST", body)
        return JSONObject(reply.body).getJSONObject("item").getLong("rev")
    }

    fun undoClose(book: Book, account: String, operation: String, rev: Long) {
        request("/books/" + uuid(book.id) + "/items/" + uuid(account) + "/undo-close", "POST",
            JSONObject().put("operationId", uuid(operation)).put("rev", rev))
    }

    // Метка снимается с операций и повторов; сервер помнит связи для «Отменить»
    fun deleteTag(book: Book, id: String): Long =
        JSONObject(request("/books/" + uuid(book.id) + "/tags/" + uuid(id) + "?undo=1", "DELETE").body).getLong("rev")

    fun restoreTag(book: Book, id: String, rev: Long) {
        request("/books/" + uuid(book.id) + "/tags/" + uuid(id) + "/restore", "POST", JSONObject().put("rev", rev))
    }

    // Статья метки: null — общая, видна у всех статей
    fun bindTag(book: Book, id: String, itemId: String?) {
        request("/books/" + uuid(book.id) + "/tags/" + uuid(id), "PATCH",
            JSONObject().put("itemId", itemId?.let(::uuid) ?: JSONObject.NULL))
    }

    // Порядок плиток: новое место у статей, которые сдвинулись
    fun reorder(book: Book, positions: Map<String, Int>) {
        for ((id, position) in positions) request("/books/" + uuid(book.id) + "/items/" + uuid(id), "PATCH",
            JSONObject().put("position", position))
    }

    // Память помощника: сохранить и забыть. Названия, ушедшие к другой записи, сервер снимает сам
    fun memories(book: Book, save: List<MemoryEntry>, forget: List<String> = emptyList()) {
        val rows = JSONArray(save.map { memoryJson(it, ::uuid).apply { remove("createdAt") } })
        request("/books/" + uuid(book.id) + "/memories", "POST", JSONObject().put("save", rows).put("forget", JSONArray(forget.map(::uuid))))
    }

    // Ключи ИИ: проверка у сервиса, сохранение, модель, отключение
    fun ai() = JSONObject(request("/ai").body)
    fun aiCheck(provider: String, key: String) = JSONObject(request("/ai/check", "POST", JSONObject().put("provider", provider).put("key", key)).body)
    fun aiSave(provider: String, key: String, model: String) {
        request("/ai/keys/" + aiProvider(provider), "PUT", JSONObject().put("key", key).put("model", model))
    }
    fun aiModels(provider: String) = JSONObject(request("/ai/keys/" + aiProvider(provider) + "/models").body)
    fun aiModel(provider: String, model: String) {
        request("/ai/keys/" + aiProvider(provider), "PATCH", JSONObject().put("model", model))
    }
    fun aiRemove(provider: String) { request("/ai/keys/" + aiProvider(provider), "DELETE") }
    private fun aiProvider(id: String) = id.also { require(it in AI_PROVIDERS) }

    // Импорт из SMS: ключ целиком приходит один раз — при создании
    fun smsKey(): JSONObject? = JSONObject(request("/import/sms/key").body).optJSONObject("key")
    fun newSmsKey() = JSONObject(request("/import/sms/key", "POST", JSONObject()).body)
    fun dropSmsKey() { request("/import/sms/key", "DELETE") }

    fun applyBase(book: Book) {
        require(book.items.isEmpty())
        request("/books/" + uuid(book.id) + "/templates/base/apply", "POST", JSONObject())
    }
}

fun catalogAmount(raw: String, signed: Boolean): Long? {
    val negative = signed && raw.startsWith('-')
    val text = if (negative) raw.drop(1) else raw
    if (text.matches(Regex("0{1,9}([.,]0{0,2})?"))) return 0L
    return cents(text)?.let { if (negative) -it else it }
}
