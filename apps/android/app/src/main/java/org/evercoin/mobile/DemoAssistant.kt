package org.evercoin.mobile

import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale
import java.util.UUID
import kotlin.math.abs
import kotlin.math.roundToInt
import org.evercoin.mobile.R.string as S
import org.json.JSONArray
import org.json.JSONObject

// Помощник в демо, как reply, respond и answer в apps/web/src/Assistant.tsx: без ИИ, простыми правилами.
// Ответ — тело сообщения переписки с той же карточкой, что присылает сервер
internal class DemoWords(val text: (Int) -> String, val plural: (String, Int) -> String, val lang: String) {
    val locale: Locale = Locale.forLanguageTag(lang)
}

internal class DemoReply(val body: JSONObject, val entry: Entry? = null, val learned: MemoryEntry? = null)

// Месяц в вопросе: «в ноябре», «за март». Май — отдельно, чтобы «маме» и «магазин» не стали маем
private val months = listOf("январ|january|\\bjan\\b", "феврал|february|\\bfeb\\b", "(^|[^а-я])март|march|\\bmar\\b",
    "апрел|april|\\bapr\\b", "(^|[^а-я])ма[йяе](?![а-я])|\\bin may\\b", "июн|june|\\bjun\\b", "июл|july|\\bjul\\b",
    "август|august|\\baug\\b", "сентябр|september|\\bsep\\b", "октябр|october|\\boct\\b", "ноябр|november|\\bnov\\b",
    "декабр|december|\\bdec\\b").map(::Regex)
private val balanceWords = Regex("баланс|остат|осталось на|на счете|на карте|balance|left on|on (the |my )?card")
private val mostWords = Regex("больше всего|на что (ушло|ушли|потратил)|куда ушл|топ|most|biggest|\\btop\\b")

internal fun draftJson(draft: Draft) = JSONObject().put("kind", draft.kind).put("amount", draft.amount)
    .put("sourceId", draft.sourceId).put("targetId", draft.targetId).put("date", draft.date).put("place", draft.place)

internal fun draftOf(json: JSONObject) = Draft(json.text("kind"), json.optLong("amount"), json.text("sourceId"),
    json.text("targetId"), json.text("date"), json.text("place"))

internal fun demoReply(book: Book, names: Map<String, String>, history: List<ChatRow>, text: String, today: LocalDate,
                       words: DemoWords): DemoReply {
    val named = book.items.map { Named(it.id, it.kind, names[it.id] ?: it.name.orEmpty(), it.archived) }
    val lower = normalize(text)
    val asked = history.lastOrNull { it.who == "bot" }?.body?.optJSONObject("ask")?.let(::draftOf)
    if (asked != null) {
        val next = complete(asked, text, named)
        if (next != asked) {
            val result = respond(next, book, named, words)
            // Человек назвал статью магазина — запомнить, кроме «Спрашивать каждый раз»
            val place = asked.place.takeIf { asked.targetId.isEmpty() && it.isNotEmpty() }
            if (place == null || next.targetId.isEmpty() || exactMemory(place, Kind.expense, book.memories)?.ask == true) return result
            val learned = learnMemory(book.memories, Kind.expense, place, next.targetId) {
                it.copy(id = UUID.randomUUID().toString(), createdAt = Instant.now().toString())
            } ?: return result
            result.body.getJSONObject("card").put("learned", JSONArray(listOf(learned.id)))
            return DemoReply(result.body, result.entry, learned)
        }
    }
    if (QUESTION.containsMatchIn(lower)) return DemoReply(answer(lower, book, named, today, words))
    val draft = parse(text, named, book.memories, today)
    if (draft.amount == 0L && draft.sourceId.isEmpty() && draft.targetId.isEmpty())
        return DemoReply(JSONObject().put("text", words.text(S.ec_assistant_not_understood)))
    return respond(draft, book, named, words)
}

// Варианты ответа на уточнение: до шести статей или счетов, которыми пользуются чаще, и «Другое…»
private fun choices(book: Book, named: List<Named>, kind: Kind, place: String, words: DemoWords): JSONArray {
    val alive = live(named, kind)
    val used = book.entries.flatMap { listOf(it.sourceId, it.targetId) }.groupingBy { it }.eachCount()
    val top = alive.sortedByDescending { used[it.id] ?: 0 }.take(6)
    val options = JSONArray()
    top.forEach { options.put(JSONObject().put("label", it.name).put("item", it.id)) }
    if (alive.size > top.size) options.put(JSONObject().put("label", words.text(if (kind == Kind.expense) S.ec_memory_other_item else S.ec_assistant_card_other))
        .put("pick", kind.name).apply { if (place.isNotEmpty()) put("value", place) })
    return options
}

// Чего не хватает — спросить, хватает всего — записать
private fun respond(draft: Draft, book: Book, named: List<Named>, words: DemoWords): DemoReply {
    val sum = if (draft.amount > 0) money(draft.amount, true, currency = book.currency) else ""
    fun say(id: Int) = words.text(id).replace("{{sum}}", sum).replace("{{name}}", draft.place)
    fun ask(text: String, kind: Kind?): DemoReply {
        val card = JSONObject().put("status", "ask")
        if (kind != null) card.put("options", choices(book, named, kind, if (kind == Kind.expense) draft.place else "", words))
        return DemoReply(JSONObject().put("text", text).put("ask", draftJson(draft)).put("card", card))
    }
    if (draft.amount == 0L) return ask(say(when (draft.kind) {
        "income" -> S.ec_assistant_ask_income; "transfer" -> S.ec_assistant_ask_transfer; else -> S.ec_assistant_ask_expense
    }), null)
    if (draft.kind == "expense" && draft.targetId.isEmpty()) return ask(when {
        draft.place.isEmpty() -> say(S.ec_assistant_ask_category)
        exactMemory(draft.place, Kind.expense, book.memories)?.ask == true -> say(S.ec_memory_ask_place)
        else -> say(S.ec_memory_new_place)
    }, Kind.expense)
    if (draft.kind == "income" && draft.sourceId.isEmpty()) return ask(say(S.ec_assistant_ask_source), Kind.income)
    if (draft.sourceId.isEmpty())
        return ask(say(if (draft.kind == "transfer") S.ec_assistant_ask_from_transfer else S.ec_assistant_ask_from), Kind.account)
    if (draft.targetId.isEmpty())
        return ask(say(if (draft.kind == "transfer") S.ec_assistant_ask_to_transfer else S.ec_assistant_ask_to), Kind.account)
    val entry = Entry(draft.sourceId, draft.targetId, draft.amount, draft.date, id = UUID.randomUUID().toString(),
        origin = "assistant", place = draft.place.ifEmpty { null })
    val name = { id: String -> named.firstOrNull { it.id == id }?.name.orEmpty() }
    val date = JSONArray(listOf(words.text(S.ec_fact_date), LocalDate.parse(draft.date).format(DateTimeFormatter.ofPattern("d MMMM", words.locale))))
    val facts = when (draft.kind) {
        "income" -> listOf(JSONArray(listOf(words.text(S.ec_fact_amount), "+$sum", "plus")), JSONArray(listOf(words.text(S.ec_fact_income), name(draft.sourceId))),
            JSONArray(listOf(words.text(S.ec_fact_to_account), name(draft.targetId))), date)
        "transfer" -> listOf(JSONArray(listOf(words.text(S.ec_fact_amount), sum)), JSONArray(listOf(words.text(S.ec_fact_from_account), name(draft.sourceId))),
            JSONArray(listOf(words.text(S.ec_fact_to_account), name(draft.targetId))), date)
        else -> listOf(JSONArray(listOf(words.text(S.ec_fact_amount), "−$sum", "minus")), JSONArray(listOf(words.text(S.ec_fact_expense), name(draft.targetId))),
            JSONArray(listOf(words.text(S.ec_fact_from_account), name(draft.sourceId))), date)
    }
    val title = words.text(when (draft.kind) {
        "income" -> S.ec_assistant_recorded_income; "transfer" -> S.ec_assistant_recorded_transfer; else -> S.ec_assistant_recorded_expense
    })
    return DemoReply(JSONObject().put("title", title).put("facts", JSONArray(facts)).put("entryId", entry.id)
        .put("card", JSONObject().put("status", "recorded").put("op", entry.id)), entry)
}

private fun signed(value: Long, currency: String) = (if (value < 0) "−" else "") + money(abs(value), currency = currency)

// Вопрос о деньгах: остаток, на что ушло больше всего, итог статьи или месяца
private fun answer(lower: String, book: Book, named: List<Named>, today: LocalDate, words: DemoWords): JSONObject {
    val main = book.currency
    if (balanceWords.containsMatchIn(lower)) {
        val now = Statement(book.items, book.entries, YearMonth.from(today), main, book.rates, Span(today, Step.day))
        fun row(id: String): JSONObject {
            val item = book.items.first { it.id == id }
            val balance = now.value(item)
            val type = words.text(when (item.type) {
                "cash" -> S.ec_assistant_card_types_cash; "deposit" -> S.ec_assistant_card_types_deposit
                "investment" -> S.ec_assistant_card_types_investment; "loan" -> S.ec_assistant_card_types_loan
                else -> S.ec_assistant_card_types_current
            })
            return JSONObject().put("item", id).put("name", named.first { it.id == id }.name).put("sub", type)
                .put("sum", signed(balance, item.currency)).apply { if (balance < 0) put("tone", "minus") }
        }
        val account = findItems(live(named, Kind.account), lower).firstOrNull()
        if (account != null) {
            val item = book.items.first { it.id == account.id }
            val value = signed(now.value(item), item.currency)
            return JSONObject().put("title", "${account.name}: $value").put("card", JSONObject()
                .put("total", JSONObject().put("label", words.text(S.ec_assistant_card_balance_of).replace("{{name}}", account.name)).put("value", value))
                .put("rows", JSONArray(listOf(row(account.id)))))
        }
        val accounts = live(named, Kind.account).sortedByDescending { named -> now.value(book.items.first { it.id == named.id }) }
        val total = signed(now.balance, main)
        val label = words.text(S.ec_assistant_card_balance_today)
        return JSONObject().put("title", "$label: $total").put("card", JSONObject()
            .put("total", JSONObject().put("label", label).put("value", total).apply { if (now.balance < 0) put("tone", "minus") })
            .put("rows", JSONArray(accounts.map { row(it.id) })))
    }
    val found = months.indexOfFirst { it.containsMatchIn(lower) }
    val index = if (found >= 0) found else today.monthValue - 1
    val month = YearMonth.of(today.year - if (index + 1 > today.monthValue) 1 else 0, index + 1)
    val statement = Statement(book.items, book.entries, month, main, book.rates)
    val monthName = month.month.getDisplayName(TextStyle.FULL_STANDALONE, words.locale).lowercase(words.locale)
    val stats = JSONObject().put("from", month.atDay(1).toString()).put("to", month.atEndOfMonth().toString())
    if (mostWords.containsMatchIn(lower)) {
        val sums = book.items.filter { it.kind == Kind.expense }.map { it to statement.value(it) }.filter { it.second > 0 }.sortedByDescending { it.second }
        val total = sums.sumOf { it.second }
        // Доли — без копеек, как на сервере
        fun whole(kopeks: Long) = money((kopeks + 50) / 100 * 100, currency = main)
        if (sums.size > 1 && total > 0) {
            val first = sums.first()
            val name = { item: Item -> named.first { it.id == item.id }.name }
            val rest = sums.drop(5)
            val rank = JSONObject().put("label", words.text(S.ec_assistant_card_rank_label).replace("{{month}}", monthName))
                .put("total", whole(total)).put("rows", JSONArray(sums.take(5).map { (item, value) ->
                    JSONObject().put("item", item.id).put("name", name(item)).put("sum", whole(value)).put("share", value.toDouble() / total)
                }))
            if (rest.isNotEmpty()) rank.put("rest", words.plural("assistant.card.rankRest", rest.size).replace("{{sum}}", whole(rest.sumOf { it.second })))
            return JSONObject().put("text", words.text(S.ec_assistant_card_rank_say).replace("{{name}}", name(first.first))
                .replace("{{percent}}", (first.second * 100.0 / total).roundToInt().toString()))
                .put("card", JSONObject().put("rank", rank).put("stats", stats.put("kind", "expense")))
        }
    }
    val item = findItems(named.filter { it.kind != Kind.account && !it.archived }, lower).firstOrNull()
    if (item != null) {
        val real = book.items.first { it.id == item.id }
        val spent = statement.value(real)
        val own = statement.rows.count { (if (real.kind == Kind.income) it.sourceId else it.targetId) == real.id }
        val label = "${item.name} · $monthName"
        val note = listOfNotNull(words.plural("assistant.card.ops", own),
            if (real.plan > 0) words.text(S.ec_assistant_card_plan).replace("{{sum}}", money(real.plan, currency = main)) else null).joinToString(" · ")
        val card = JSONObject().put("total", JSONObject().put("label", label).put("value", money(spent, currency = main))).put("note", note)
            .put("stats", stats.put("kind", if (real.kind == Kind.income) "income" else "expense"))
        if (real.plan > 0) card.put("bar", JSONObject().put("item", real.id).put("month", month.toString()))
        return JSONObject().put("title", "$label: " + money(spent, currency = main)).put("card", card)
    }
    // Итог за месяц — четыре суммы, как на плашке
    val net = statement.income - statement.expense
    val title = monthName.replaceFirstChar { it.titlecase(words.locale) } + " " + month.year
    return JSONObject().put("title", title).put("card", JSONObject().put("title", title).put("plate", JSONArray(listOf(
        JSONObject().put("label", words.text(S.ec_plate_balance)).put("value", signed(statement.balance, main)).apply { if (statement.balance < 0) put("tone", "minus") },
        JSONObject().put("label", words.text(S.ec_plate_income)).put("value", "+" + money(statement.income, currency = main)).put("tone", "plus"),
        JSONObject().put("label", words.text(S.ec_plate_expense)).put("value", "−" + money(statement.expense, currency = main)).put("tone", "minus"),
        JSONObject().put("label", words.text(S.ec_plate_total)).put("value", (if (net < 0) "−" else "+") + money(abs(net), currency = main))
            .put("tone", if (net < 0) "minus" else "plus"),
    ))).put("stats", stats))
}
