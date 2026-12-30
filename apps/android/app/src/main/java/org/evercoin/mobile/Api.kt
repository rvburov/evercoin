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
    val schedules: Map<String, Schedule> = emptyMap(), val tagOwners: Map<String, String> = emptyMap()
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
        val connection = URL("https://evercoin.duckdns.org/api/v1$path").openConnection() as HttpsURLConnection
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
        val items = snapshot.getJSONArray("items").objects().filterNot { it.getBoolean("deleted") }.map {
            Item(it.getString("id"), Kind.valueOf(it.getString("kind")), it.getLong("opening"),
                it.getLong("budget"), it.getBoolean("included"), it.str("currency") ?: "RUB",
                it.getString("name"), it.getBoolean("archived"), it.getString("icon"), it.str("color"),
                it.optString("accountType").ifEmpty { "current" }, it.optJSONObject("interest")?.toString(), it.optJSONObject("terms")?.toString())
        }
        val ids = items.map { it.id }.toSet()
        require(ids.size == items.size)
        val today = LocalDate.now(java.time.ZoneId.of(book.optString("timezone", java.time.ZoneId.systemDefault().id))).toString()
        val operations = snapshot.getJSONArray("operations").objects().filterNot { it.getBoolean("deleted") }
            .sortedBy { it.getString("createdAt") }.map { it.entry("date") }
        require(operations.all { it.sourceId in ids && it.targetId in ids })
        val rules = snapshot.getJSONArray("repeats").objects().filterNot { it.getBoolean("deleted") }
        val repeats = rules.filterNot { it.isNull("nextDate") }.map { it.entry("nextDate") }
        val schedules = rules.associate { rule ->
            val days = rule.optJSONArray("days")
            rule.getString("id") to Schedule(rule.getString("unit"), rule.optInt("every", 1),
                days?.let { List(it.length()) { i -> it.getInt(i) } }, rule.str("anchor"), rule.str("until"))
        }
        val liveTags = snapshot.getJSONArray("tags").objects().filterNot { it.getBoolean("deleted") }
        val tags = liveTags.associate { it.getString("id") to it.getString("name") }
        val owners = liveTags.mapNotNull { tag -> tag.str("itemId")?.let { tag.getString("id") to it } }.toMap()
        val rates = if (items.any { it.kind == Kind.account && it.currency != currency }) {
            JSONObject(request("/rates").body).getJSONArray("rates").objects().map { row ->
                val values = row.getJSONObject("values")
                Rate(row.getString("date"), values.keys().asSequence().associateWith { values.getDouble(it) })
            }.sortedBy { it.date }
        } else emptyList()
        return Book(items, operations.filter { it.date <= today }, id, book.getString("name"), currency,
            rates, tags, (repeats + operations.filter { it.date > today }).sortedBy { it.date },
            repeats.map { it.id }.toSet(), settings.optBoolean("plannedInFeed"), settings.optString("center") == "assistant",
            settings.optBoolean("colorOverspend", true), Step.valueOf(settings.optString("period", "month")),
            schedules, owners)
    }

    private fun JSONObject.entry(dateKey: String): Entry {
        val tags = getJSONArray("tagIds")
        return Entry(getString("sourceId"), getString("targetId"), getLong("amount"),
            LocalDate.parse(getString(dateKey)).toString(), if (isNull("targetAmount")) null else getLong("targetAmount"),
            getString("id"), getString("note"), List(tags.length()) { tags.getString(it) }, optString("origin", "manual"),
            str("repeatRuleId"))
    }

    // Новая операция или правка. В правке уходят только измененные поля: при «Эту и следующие»
    // в шаблон повтора попадает лишь то, что поменяли сейчас (как в вебе)
    fun write(book: Book, change: Change) {
        val entry = change.entry
        require(validEntry(entry, book.active))
        val path = "/books/" + uuid(book.id) + "/operations"
        for (tag in change.tags) if (tag.id in entry.tagIds) tag(book, tag.id, tag.name, true, tag.itemId)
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
            // Поменяли повтор — это про следующие: scope не нужен, сервер меняет и шаблон
            if (change.repeatChanged) body.put("repeat", change.repeat?.let(::repeatJson) ?: JSONObject.NULL)
            else if (book.inRepeat(before)) body.put("scope", change.scope)
            if (body.length() == 0 || body.keys().asSequence().toSet() == setOf("scope")) return
            request("$path/" + uuid(entry.id), "PATCH", body)
        } else {
            val body = JSONObject().put("sourceId", entry.sourceId).put("targetId", entry.targetId)
                .put("date", entry.date).put("amount", entry.amount).put("note", entry.note)
                .put("tagIds", JSONArray(entry.tagIds)).put("targetAmount", entry.targetAmount ?: JSONObject.NULL)
            change.repeat?.let { body.put("repeat", repeatJson(it)) }
            request(path, "POST", body.put("id", uuid(entry.id)))
        }
    }

    private fun repeatJson(rule: Schedule): JSONObject {
        val json = JSONObject().put("unit", rule.unit).put("every", rule.every)
            .put("until", rule.until?.takeIf { it.isNotEmpty() } ?: JSONObject.NULL).put("mode", "operation").put("before", 0)
        if (rule.unit == "week" && !rule.days.isNullOrEmpty()) json.put("days", JSONArray(rule.days))
        if ((rule.unit == "month" || rule.unit == "year") && !rule.anchor.isNullOrEmpty()) json.put("anchor", rule.anchor)
        return json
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

    fun archive(book: Book, item: Item) {
        request("/books/" + uuid(book.id) + "/items/" + uuid(item.id), "PATCH", JSONObject().put("archived", !item.archived))
    }

    fun budget(book: Book, id: String, amount: Long) {
        require(amount >= 0)
        request("/books/" + uuid(book.id) + "/items/" + uuid(id) + "/budgets/" + java.time.YearMonth.now(),
            "PUT", JSONObject().put("amount", amount))
    }

    // Новая статья или правка: название, иконка, цвет; у счета — валюта, тип и «Учитывать в общем балансе»
    fun item(book: Book, id: String, kind: Kind, name: String, create: Boolean, amount: Long, currency: String,
             included: Boolean, type: String, icon: String, color: String?, account: AccountTerms? = null) {
        val path = "/books/" + uuid(book.id) + "/items"
        val values = JSONObject().put("name", name).put("icon", icon)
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
