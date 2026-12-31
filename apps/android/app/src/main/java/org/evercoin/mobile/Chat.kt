package org.evercoin.mobile

import java.time.Instant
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

internal fun Api.chatPage(before: ChatRow? = null): ChatPage {
    val query = if (before == null) "" else "&beforeAt=" + java.net.URLEncoder.encode(before.at, "UTF-8") +
        "&beforeN=" + before.raw.getLong("n")
    val json = JSONObject(request("/me/chat?limit=100$query").body)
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
