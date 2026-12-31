package org.evercoin.mobile

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

internal fun JSONArray?.records() = if (this == null) emptyList() else List(length()) { getJSONObject(it) }
internal fun JSONObject.text(key: String) = if (isNull(key)) "" else getString(key)
internal fun JSONObject.strings(key: String): List<String> {
    val values = optJSONArray(key) ?: return emptyList()
    return List(values.length()) { values.optString(it) }
}

data class ChatRow(val raw: JSONObject) {
    val id = raw.getString("id")
    val who = raw.getString("who")
    val at = raw.getString("at")
    val body = raw.getJSONObject("body")
    private val sms = body.optJSONObject("sms")
    private val reply = sms?.optJSONObject("reply") ?: body
    val card = reply.optJSONObject("card") ?: JSONObject()
    private val action = reply.optJSONObject("action")
    val key = action?.text("id") ?: reply.text("actionId")
    val state = action?.text("state").orEmpty()
    val kind = if (key.isBlank() || state.isNotBlank()) "" else action?.text("kind") ?: reply.text("kind")
    val choices = card.optJSONArray("choose").records()
    val options = card.optJSONArray("options").records()
    val file = body.optJSONObject("file")
    val entry = reply.text("entryId").ifBlank { card.text("op") }
    val title = card.text("title").ifBlank { reply.text("title") }
    val lines: List<String> = buildList {
        fun row(data: JSONObject) {
            val line = listOf("label", "name", "title", "sub", "was", "now", "sum", "alt", "value", "total")
                .map { data.text(it) }.filter { it.isNotBlank() }.joinToString(" · ")
            if (line.isNotBlank()) add(line)
        }
        add(reply.text("text")); add(card.text("sum")); add(card.text("note"))
        addAll(card.strings("cond")); addAll(card.strings("basis"))
        card.optJSONObject("total")?.let { row(it) }
        for (part in listOf("plate", "rows", "diff", "steps")) card.optJSONArray(part).records().forEach { row(it) }
        card.optJSONObject("rank")?.let { rank -> row(rank); rank.optJSONArray("rows").records().forEach { row(it) } }
        add(card.text("rest"))
        if (!reply.has("card")) {
            reply.optJSONArray("rows").records().forEach { row(it) }
            reply.optJSONArray("facts")?.let { facts ->
                for (i in 0 until facts.length()) {
                    val pair = facts.optJSONArray(i)
                    if (pair == null) add(facts.optString(i))
                    else add(List(pair.length()) { pair.optString(it) }.joinToString(" · "))
                }
            }
        }
        file?.let { add(it.text("name").ifBlank { it.text("kind") }) }
    }.filter { it.isNotBlank() && it != title }.distinct()
    fun history() = JSONObject().put("role", if (who == "me") "user" else "assistant")
        .put("text", (listOf(title) + lines).joinToString(" ").trim().take(600).trimEnd { it.isHighSurrogate() })

    fun close(result: String): ChatRow {
        val copy = JSONObject(raw.toString())
        copy.getJSONObject("body").optJSONObject("action")?.put("state", result)
        return ChatRow(copy)
    }
}

data class ChatPage(val rows: List<ChatRow> = emptyList(), val more: Boolean = false, val pending: Boolean = false)
data class ChatCommand(val text: String = "", val source: ChatRow? = null, val verb: String = "",
    val fields: JSONObject = JSONObject(), val attachment: JSONObject? = null, val second: String? = null)

// Поиск по переписке (ChatSearch в apps/web/src/chat.ts): строка, вид сообщений и период из окна «Листать по»
data class ChatSearch(val q: String = "", val kind: String = "all", val span: Span? = null) {
    val active get() = q.isNotBlank() || kind != "all" || span != null
}
// sms — SMS банка и ответы по ним, me — свои, bot — ответы помощника
val chatKinds = listOf("all", "sms", "me", "bot")
const val CHAT_QUERY_MAX = 100

// Как на сервере: без регистра и «ё», «1860» находит «−1 860 ₽»
fun chatSearchable(text: String) = text.lowercase().replace('ё', 'е')
    .replace(Regex("(\\d)[\\s\u00a0\u202f]+(?=\\d)"), "$1").replace(Regex("[\\s\u00a0\u202f]+"), " ").trim()

// SMS и ответ по ней: «sms-12» и «sms-12-recorded», в демо «sms-demo-1»
private fun smsRoot(id: String) = Regex("^sms-(?:demo-)?\\d+").find(id)?.value.orEmpty()

internal fun ChatRow.day(zone: ZoneId = ZoneId.systemDefault()): LocalDate? =
    runCatching { Instant.parse(at).atZone(zone).toLocalDate() }.getOrNull()

// Поиск без сервера — в демо, по переписке на устройстве. SMS находится вместе с ответом по ней
fun searchLocal(rows: List<ChatRow>, search: ChatSearch, zone: ZoneId = ZoneId.systemDefault()): List<ChatRow> {
    val q = chatSearchable(search.q)
    val span = search.span
    val base = rows.filter { row ->
        val sms = smsRoot(row.id).isNotEmpty()
        val kind = when (search.kind) { "sms" -> sms; "me" -> row.who == "me"; "bot" -> row.who == "bot" && !sms; else -> true }
        kind && (span == null || row.day(zone)?.let { it in span.first..span.last } == true)
    }
    if (q.isEmpty()) return base
    val found = base.filter { row -> chatSearchable((listOf(row.body.text("sender"), row.title) + row.lines).joinToString(" ")).contains(q) }
        .map { it.id }.toSet()
    val roots = found.map(::smsRoot).filter { it.isNotEmpty() }.toSet()
    return base.filter { it.id in found || smsRoot(it.id) in roots }
}

// Страница переписки раньше before; с поиском — найденное по всей истории, период — с полуночи первого дня до полуночи после последнего
internal fun Api.chatPage(before: ChatRow? = null, search: ChatSearch = ChatSearch(), zone: ZoneId = ZoneId.systemDefault()): ChatPage {
    fun encode(value: String) = java.net.URLEncoder.encode(value, "UTF-8")
    val query = buildString {
        append("limit=100")
        search.q.trim().take(CHAT_QUERY_MAX).takeIf { it.isNotEmpty() }?.let { append("&q=").append(encode(it)) }
        if (search.kind != "all") append("&kind=").append(search.kind)
        search.span?.let { span ->
            append("&from=").append(encode(span.first.atStartOfDay(zone).toInstant().toString()))
            append("&to=").append(encode(span.last.plusDays(1).atStartOfDay(zone).toInstant().toString()))
        }
        if (before != null) append("&beforeAt=").append(encode(before.at)).append("&beforeN=").append(before.raw.getLong("n"))
    }
    val json = JSONObject(request("/me/chat?$query").body)
    return ChatPage(json.getJSONArray("messages").records().map(::ChatRow), json.getBoolean("more"))
}

internal fun Api.saveChat(batch: List<ChatRow>) {
    val messages = JSONArray()
    batch.filterNot { it.id.startsWith("sms-") }.forEach { messages.put(it.raw) }
    if (messages.length() > 0) request("/me/chat", "PUT", JSONObject().put("messages", messages))
}

internal fun chatRow(who: String, body: JSONObject): ChatRow {
    val stamp = Instant.now().toString()
    return ChatRow(JSONObject().put("id", UUID.randomUUID().toString()).put("who", who).put("at", stamp).put("body", body))
}

internal fun Api.talk(book: Book, history: List<ChatRow>, cmd: ChatCommand): List<ChatRow> {
    require(!book.demo)
    val changes = mutableListOf<ChatRow>()
    val question = history.lastOrNull { it.who == "bot" }?.takeIf { it.kind == "ask" && it.key.isNotEmpty() }
    val path: String
    val payload: JSONObject
    if (cmd.source == null) {
        require(cmd.text.isNotBlank() || cmd.attachment != null)
        require(cmd.text.length <= 4000)
        val mine = JSONObject().put("text", cmd.text)
        path = "/books/" + uuid(book.id) + "/assistant"
        payload = JSONObject().put("text", cmd.text).put("history", JSONArray(history.takeLast(8).map { it.history() }))
        if (question != null) payload.put("answerTo", uuid(question.key))
        cmd.second?.let { payload.put("second", it) }
        cmd.attachment?.let { file ->
            val uploaded = JSONObject(request("/me/chat/files", "POST", file).body)
            require(uploaded.getString("id") == file.getString("id"))
            for (key in listOf("kind", "w", "h", "name")) if (file.has(key)) uploaded.put(key, file.get(key))
            mine.put("file", uploaded)
            payload.put("file", uuid(uploaded.getString("id")))
        }
        changes.add(chatRow("me", mine))
    } else {
        require(cmd.source.state.isBlank() && cmd.verb in when (cmd.source.kind) {
            "confirm" -> listOf("confirm", "cancel")
            "ask" -> listOf("answer", "cancel")
            "undo" -> listOf("undo")
            else -> emptyList()
        })
        path = "/ai/actions/" + uuid(cmd.source.key) + "/" + cmd.verb
        payload = cmd.fields
    }
    // A timed out POST may already have affected the ledger. Never replay it automatically.
    val result = try { JSONObject(request(path, "POST", payload).body) }
        catch (e: ApiFailure) { throw e }
        catch (_: Exception) { throw ApiFailure("mobile.chatUncertain") }
    val old = cmd.source ?: question?.takeIf { result.optBoolean("answered") }
    if (old != null) changes.add(old.close(when (cmd.verb) { "cancel" -> "cancelled"; "undo" -> "undone"; else -> "done" }))
    val body = JSONObject()
    for (key in listOf("title", "text", "facts", "card", "rows")) if (result.has(key)) body.put(key, result.get(key))
    if (result.has("operationId")) body.put("entryId", result.get("operationId"))
    result.text("actionId").takeIf { it.isNotEmpty() }?.let { id ->
        val kind = when (val name = result.text("kind")) {
            "ask", "confirm", "file" -> name
            else -> if (result.optBoolean("undo")) "undo" else "list"
        }
        body.put("action", JSONObject().put("id", uuid(id)).put("kind", kind))
    }
    if (body.toString().length > 30000) body.remove("rows")
    changes.add(chatRow("bot", body))
    return changes
}

internal fun Api.skip(book: Book, row: Entry) {
    require(row.id in book.rules)
    request("/books/" + uuid(book.id) + "/repeats/" + uuid(row.id) + "/done", "POST", JSONObject().put("date", row.date))
}

internal fun Api.export(book: Book, format: String, action: String? = null): ByteArray {
    require(format in listOf("csv", "json"))
    val path = if (action == null) "/books/" + uuid(book.id) + "/export." + format else "/ai/actions/" + uuid(action) + "/file"
    return request(path).body.toByteArray()
}

internal fun Api.profile(name: String, login: String, oldLogin: String, password: String) {
    val json = JSONObject().put("name", name)
    if (login != oldLogin) json.put("login", login).put("currentPassword", password)
    request("/me/profile", "PATCH", json)
}

internal fun Api.password(current: String, next: String) {
    request("/me/password", "POST", JSONObject().put("currentPassword", current).put("password", next))
}

internal fun Api.template(book: Book, key: String) {
    require(key in listOf("base", "family", "student", "business", "full"))
    request("/books/" + uuid(book.id) + "/templates/$key/apply", "POST", JSONObject())
}
