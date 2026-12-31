package org.evercoin.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import org.evercoin.mobile.R.string as S
import org.json.JSONObject

// Карточка ответа помощника, как CardBody и CardFoot в apps/web/src/AssistantCard.tsx:
// статус, итог, «Как понял», строки на объект или шаги, выбор, варианты ответа, кнопки
private const val ROWS_SHOWN = 5

private fun tone(name: String) = when (name) { "plus" -> Ink.incomeInk; "minus" -> Ink.expenseInk; else -> Ink.fg }

private val statusText = mapOf("ask" to S.ec_assistant_card_status_ask, "idea" to S.ec_assistant_card_status_idea,
    "wait" to S.ec_assistant_card_status_wait, "recorded" to S.ec_assistant_card_status_recorded,
    "edited" to S.ec_assistant_card_status_edited, "deleted" to S.ec_assistant_card_status_deleted,
    "done" to S.ec_assistant_card_status_done, "cancelled" to S.ec_assistant_card_status_cancelled,
    "undone" to S.ec_assistant_card_status_undone, "refused" to S.ec_assistant_card_status_refused)

// Плашка статуса: зеленая — сделано и предложение, желтая — ждет и уточняю, серая — отменено, красная — не сделаю
private fun statusColors(status: String): Pair<Color, Color> = when (status) {
    "ask", "wait" -> Ink.warnSoft to Ink.warnInk
    "deleted", "cancelled", "undone" -> Ink.surface to Ink.fg2
    "refused" -> Ink.expense.copy(alpha = .15f) to Ink.expenseInk
    else -> Ink.accentSoft to Ink.positiveInk
}

// Операция строкой, как в ленте: круг статьи, статья, «счет · дата», сумма
private class OpLine(val kind: String, val main: Item?, val name: String, val sub: String, val sum: String, val tone: Color)

@Composable private fun opLine(entry: Entry, book: Book, day: String): OpLine {
    val source = book.items.firstOrNull { it.id == entry.sourceId }
    val target = book.items.firstOrNull { it.id == entry.targetId }
    val kind = when { source?.kind == Kind.income -> "income"; target?.kind == Kind.expense -> "expense"; else -> "transfer" }
    val main = when (kind) { "income" -> source; "expense" -> target; else -> source }
    val via = if (kind == "income") target else source
    val sum = money(entry.amount, true, currency = via?.currency ?: book.currency)
    val date = if (entry.date == day) emptyList() else listOf(LocalDate.parse(entry.date).format(DateTimeFormatter.ofPattern("d MMM",
        java.util.Locale.forLanguageTag(stringResource(S.ec_mobile_lang)))))
    return OpLine(kind, main, if (kind == "transfer") stringResource(S.ec_feed_transfer) else main?.let { label(it.id) }.orEmpty(),
        (listOf(if (kind == "transfer") label(entry.sourceId) + " → " + label(entry.targetId) else via?.let { label(it.id) }.orEmpty()) + date)
            .joinToString(" · "),
        when (kind) { "income" -> "+$sum"; "expense" -> "−$sum"; else -> sum },
        when (kind) { "income" -> Ink.incomeInk; "expense" -> Ink.expenseInk; else -> Ink.fg })
}

@Composable private fun Circle(item: Item?, glyph: String = "") {
    when {
        item != null -> ItemCircle(item, if (item.kind == Kind.account) Ink.account else Ink.of(item.color), 30.dp)
        else -> Box(Modifier.size(30.dp).background(Ink.idle, CircleShape), contentAlignment = Alignment.Center) {
            Text(when (glyph) { "tag" -> "#"; "ask" -> "?"; "fx" -> "¤"; else -> "" }, color = Ink.accentFg)
        }
    }
}

@Composable private fun Bar(share: Float, color: Color) {
    Box(Modifier.fillMaxWidth().padding(top = 4.dp).height(6.dp).background(Ink.surface, RoundedCornerShape(3.dp))) {
        Box(Modifier.fillMaxWidth(share.coerceIn(0f, 1f)).fillMaxHeight().background(color, RoundedCornerShape(3.dp)))
    }
}

// План статьи за месяц полосой: «Кафе за ноябрь 14 950 из 12 000 ₽»
@Composable private fun PlanBar(item: Item, month: String, book: Book) {
    if (item.plan <= 0 || item.kind == Kind.account) return
    val ym = runCatching { YearMonth.parse(month) }.getOrNull() ?: return
    val spent = Statement(book.items, book.entries, ym, book.currency, book.rates).value(item)
    val over = item.kind == Kind.expense && spent > item.plan
    val name = ym.month.getDisplayName(java.time.format.TextStyle.FULL_STANDALONE, java.util.Locale.forLanguageTag(stringResource(S.ec_mobile_lang)))
    Column(Modifier.padding(vertical = 6.dp)) {
        Row {
            Text(stringResource(S.ec_assistant_card_bar_label).replace("{{name}}", label(item.id)).replace("{{month}}", name),
                Modifier.weight(1f), color = Ink.fg2, fontSize = 13.sp)
            Text(stringResource(S.ec_assistant_card_bar_value).replace("{{spent}}", money(spent).removeSuffix(" " + sign(book.currency)))
                .replace("{{plan}}", money(item.plan, currency = book.currency)), fontSize = 13.sp, fontWeight = FontWeight.Medium)
        }
        Bar(spent.toFloat() / item.plan, if (over) Ink.expense else if (item.kind == Kind.income) Ink.income else Ink.positive)
    }
}

@Composable private fun Chips(values: List<String>, mark: String) {
    if (values.isEmpty()) return
    Row(Modifier.padding(vertical = 4.dp).horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
        Text(mark, color = Ink.fg3, modifier = Modifier.padding(end = 6.dp))
        values.forEach {
            Text(it, Modifier.padding(end = 6.dp).background(Ink.surface, RoundedCornerShape(10.dp)).padding(horizontal = 8.dp, vertical = 3.dp),
                fontSize = 13.sp, color = Ink.fg2)
        }
    }
}

// Что делает человек с карточкой: ответ, подтверждение, переход
internal class CardActions(
    val act: (String, JSONObject) -> Unit,
    val option: (JSONObject) -> Unit,
    val file: @Composable (String) -> Unit,
    val open: (String) -> Unit,
    val edit: (Entry) -> Unit,
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun Bubble(row: ChatRow, book: Book, busy: Boolean, actions: CardActions) {
    val mine = row.who == "me"
    if (mine) {
        Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), horizontalArrangement = Arrangement.End) {
            Column(Modifier.widthIn(max = 320.dp).background(Ink.accentSoft, RoundedCornerShape(18.dp)).padding(12.dp)) {
                row.file?.let { Text(it.text("name").ifBlank { stringResource(S.ec_assistant_file_word) }, color = Ink.fg2, fontSize = 13.sp) }
                if (row.body.text("text").isNotBlank()) Text(row.body.text("text"))
            }
        }
        return
    }
    var all by remember { mutableStateOf(false) }
    var chosen by remember { mutableStateOf(mapOf<String, String>()) }
    // «Другое…»: все статьи или счета этого вида
    var picking by remember { mutableStateOf<JSONObject?>(null) }
    val card = row.card
    val day = runCatching { Instant.parse(row.at).atZone(ZoneId.systemDefault()).toLocalDate().toString() }.getOrDefault("")
    val opId = card.text("op").ifBlank { row.entry }
    val entry = book.entries.firstOrNull { it.id == opId } ?: book.plans.firstOrNull { it.id == opId }
    val status = card.text("status").ifBlank { if (entry != null && row.state.isBlank()) "recorded" else "" }
    val line = entry?.let { opLine(it, book, day) }
    val rows = card.optJSONArray("rows").records()
    val single = status != "wait" && status != "idea" && (line != null || (rows.size == 1 && rows[0].text("op").isNotEmpty() &&
        !card.has("feed") && !card.has("steps")))
    val sms = row.id.startsWith("sms-")
    val recorded = line?.let { stringResource(when (it.kind) {
        "income" -> S.ec_assistant_recorded_income; "transfer" -> S.ec_assistant_recorded_transfer; else -> S.ec_assistant_recorded_expense
    }) + if (sms) " " + stringResource(S.ec_assistant_card_from_sms) else "" }
    val statusLine = when {
        status == "recorded" && recorded != null -> recorded
        single && card.text("title").isNotEmpty() -> card.text("title")
        status.isNotEmpty() -> statusText[status]?.let { stringResource(it) }.orEmpty()
        else -> ""
    }
    val faded = status in listOf("deleted", "cancelled", "undone")
    val title = if (single) "" else card.text("title").ifBlank { if (card.has("total") || card.has("rank")) "" else row.title }
    val textFirst = status == "ask" || status == "refused"
    val say = row.body.optJSONObject("sms")?.optJSONObject("reply")?.text("text") ?: row.body.text("text")
    val open = row.kind.isNotEmpty() && row.state.isBlank()
    Column(Modifier.fillMaxWidth().padding(vertical = 5.dp).background(Ink.surface2, RoundedCornerShape(18.dp)).padding(12.dp)) {
        if (statusLine.isNotEmpty()) {
            val (paper, ink) = statusColors(status)
            Text(statusLine, Modifier.background(paper, RoundedCornerShape(10.dp)).padding(horizontal = 10.dp, vertical = 4.dp),
                color = ink, fontSize = 13.sp, fontWeight = FontWeight.Medium)
        }
        if (title.isNotEmpty()) Text(title + card.text("sum").let { if (it.isEmpty()) "" else " · $it" }, Modifier.padding(top = 6.dp),
            fontWeight = FontWeight.Medium, fontSize = 16.sp)
        card.optJSONObject("total")?.let { total ->
            Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.Bottom) {
                Text(total.text("label"), Modifier.weight(1f), color = Ink.fg2)
                Text(total.text("value"), color = tone(total.text("tone")), fontSize = 20.sp, fontWeight = FontWeight.Medium)
            }
        }
        if (card.text("note").isNotEmpty()) Text(card.text("note"), color = Ink.fg2, fontSize = 13.sp)
        if (textFirst && say.isNotBlank()) Text(say, Modifier.padding(top = 6.dp))
        card.optJSONArray("plate").records().takeIf { it.isNotEmpty() }?.let { cells ->
            Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
                cells.forEach { cell ->
                    Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(cell.text("label"), color = Ink.fg2, fontSize = 11.sp, maxLines = 1)
                        Text(cell.text("value"), color = tone(cell.text("tone")), fontSize = 13.sp, maxLines = 1, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
        Chips(card.strings("cond"), "⚲")
        if (line != null && entry != null) Row(Modifier.fillMaxWidth().padding(top = 6.dp).clickable(role = Role.Button) { actions.edit(entry) },
            verticalAlignment = Alignment.CenterVertically) {
            Circle(line.main)
            Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                Text(line.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(line.sub, color = Ink.fg2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Text(line.sum, color = line.tone, fontWeight = FontWeight.Medium)
        }
        if (entry != null && line?.kind != "transfer" && !faded) line?.main?.let { PlanBar(it, entry.date.take(7), book) }
        card.optJSONObject("bar")?.let { bar -> book.items.firstOrNull { it.id == bar.text("item") }?.let { PlanBar(it, bar.text("month"), book) } }
        // Запись уже не найти в книге — прежние строки «ключ: значение»
        if (status == "recorded" && line == null && rows.isEmpty()) row.body.optJSONArray("facts")?.let { facts ->
            for (i in 0 until facts.length()) facts.optJSONArray(i)?.let { pair ->
                Row { Text(pair.optString(0) + ": ", color = Ink.fg2); Text(pair.optString(1), color = tone(pair.optString(2))) }
            }
        }
        card.optJSONObject("rank")?.let { rank ->
            Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
                Text(rank.text("label"), Modifier.weight(1f), color = Ink.fg2)
                Text(rank.text("total"), fontWeight = FontWeight.Medium)
            }
            val ranked = rank.optJSONArray("rows").records()
            val top = ranked.maxOfOrNull { it.optDouble("share") }?.takeIf { it > 0 } ?: 1.0
            ranked.forEach { one ->
                val item = book.items.firstOrNull { it.id == one.text("item") }
                Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Circle(item, "tag")
                    Column(Modifier.weight(1f).padding(start = 10.dp)) {
                        Text(one.text("name"), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Bar((one.optDouble("share") / top).toFloat(), if (item?.kind == Kind.account) Ink.account else item?.let { Ink.of(it.color) } ?: Ink.idle)
                        Row {
                            Text(one.text("sum"), Modifier.weight(1f), fontSize = 13.sp)
                            Text(String.format(java.util.Locale.forLanguageTag(stringResource(S.ec_mobile_lang)), "%.1f%%", one.optDouble("share") * 100),
                                color = Ink.fg2, fontSize = 12.sp)
                        }
                    }
                }
            }
            if (rank.text("rest").isNotEmpty()) Text(rank.text("rest"), color = Ink.fg2, fontSize = 13.sp)
        }
        val shown = if (all) rows else rows.take(if (rows.size > ROWS_SHOWN + 1) ROWS_SHOWN else rows.size)
        shown.forEach { one ->
            val item = book.items.firstOrNull { it.id == one.text("item") }
            val op = one.text("op").takeIf { id -> id.isNotEmpty() && book.entries.any { it.id == id } }
            Column(Modifier.fillMaxWidth().padding(top = 6.dp).then(if (op != null && !faded)
                Modifier.clickable(role = Role.Button) { book.entries.firstOrNull { it.id == op }?.let(actions.edit) } else Modifier)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Circle(item, one.text("glyph"))
                    Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                        Text(one.text("name"), maxLines = 2, overflow = TextOverflow.Ellipsis, color = if (one.optBoolean("muted") || faded) Ink.fg3 else Ink.fg)
                        if (one.text("sub").isNotEmpty()) Text(one.text("sub"), color = Ink.fg2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    when {
                        one.text("tag").isNotEmpty() -> Text(stringResource(when (one.text("tag")) {
                            "delete" -> S.ec_assistant_card_tag_delete; "archive" -> S.ec_assistant_card_tag_archive; else -> S.ec_assistant_card_tag_choose
                        }), color = Ink.warnInk, fontSize = 12.sp)
                        one.text("now").isNotEmpty() -> Column(horizontalAlignment = Alignment.End) {
                            if (one.text("was").isNotEmpty()) Text(one.text("was"), color = Ink.fg3, fontSize = 12.sp, textDecoration = TextDecoration.LineThrough)
                            Text(one.text("now"), fontWeight = FontWeight.Medium)
                        }
                        one.text("sum").isNotEmpty() -> Column(horizontalAlignment = Alignment.End) {
                            Text(one.text("sum"), color = tone(one.text("tone")), fontWeight = FontWeight.Medium)
                            if (one.text("alt").isNotEmpty()) Text(one.text("alt"), color = Ink.fg3, fontSize = 11.sp)
                        }
                    }
                }
                if (one.has("bar")) Bar(one.optDouble("bar").toFloat(), if (one.optBoolean("over")) Ink.expense else if (one.optBoolean("limit")) Ink.account else Ink.positive)
            }
        }
        if (card.text("rest").isNotEmpty()) Text(card.text("rest"), color = Ink.fg2, fontSize = 13.sp)
        val hidden = rows.size - shown.size
        if (hidden > 0) TextButton({ all = true }) { Text(plural("assistant.card.more", hidden)) }
        card.optJSONArray("diff").records().forEach { diff ->
            Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(diff.text("label") + "  ", color = Ink.fg2, fontSize = 13.sp)
                if (diff.text("was").isNotEmpty()) Text(diff.text("was") + " → ", color = Ink.fg3, textDecoration = TextDecoration.LineThrough)
                Text(diff.text("now"), fontWeight = FontWeight.Medium)
            }
        }
        card.optJSONArray("steps").records().forEachIndexed { index, step ->
            Row(Modifier.padding(top = 6.dp)) {
                Text((index + 1).toString(), Modifier.padding(end = 10.dp).size(22.dp).background(Ink.accentSoft, CircleShape).wrapContentSize(),
                    color = Ink.accent, fontSize = 12.sp)
                Column {
                    Text(step.text("title") + step.text("sum").let { if (it.isEmpty()) "" else " · $it" }, fontWeight = FontWeight.Medium)
                    if (step.text("sub").isNotEmpty()) Text(step.text("sub"), color = Ink.fg2, fontSize = 13.sp)
                    step.optJSONArray("move")?.let { move ->
                        Text(label(move.optString(0)) + " → " + label(move.optString(1)), color = Ink.fg2, fontSize = 13.sp)
                    }
                }
            }
        }
        if (open && row.kind == "confirm") row.choices.forEach { ask ->
            val key = ask.text("key")
            Column(Modifier.padding(top = 8.dp).fillMaxWidth().background(Ink.warnSoft, RoundedCornerShape(12.dp)).padding(10.dp)) {
                Text("⚠ " + ask.text("text"), fontWeight = FontWeight.Medium)
                ask.optJSONArray("groups").records().forEach { group ->
                    if (group.text("title").isNotEmpty()) Text(group.text("title"), color = Ink.fg2, fontSize = 12.sp)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        group.optJSONArray("options").records().forEach { option ->
                            val value = option.text("value").ifEmpty { option.text("label") }
                            val on = chosen[key] == value
                            FilterChip(on, {
                                chosen = if (on && key.startsWith("review:")) chosen - key else chosen + (key to value)
                            }, { Text(option.text("label")) })
                        }
                    }
                }
            }
        }
        if (!textFirst && say.isNotBlank()) Text(say, Modifier.padding(top = 6.dp))
        Chips(card.strings("basis"), "∑")
        val options = row.options
        if (options.isNotEmpty() && status != "cancelled" && row.state.isBlank()) FlowRow(Modifier.padding(top = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            options.forEach { option ->
                AssistChip({ if (option.has("pick")) picking = option else actions.option(option) }, { Text(option.text("label")) }, enabled = !busy,
                    leadingIcon = book.items.firstOrNull { it.id == option.text("item") }?.let { item -> { Circle(item) } })
            }
        }
        picking?.let { other ->
            val kind = other.text("pick")
            FlowRow(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                book.active.filter { it.kind.name == kind || (kind == "source" && it.kind != Kind.expense) }.forEach { item ->
                    val name = label(item.id)
                    SuggestionChip({ picking = null; actions.option(JSONObject().put("label", name).put("item", item.id)) }, { Text(name) }, enabled = !busy)
                }
            }
        }
        val learned = card.strings("learned").mapNotNull { id -> book.memories.firstOrNull { it.id == id } }
        val itemNames = book.items.associate { it.id to label(it.id) }
        if (learned.isNotEmpty() && !faded) TextButton({ actions.open("memory") }) {
            Text(stringResource(S.ec_memory_learned) + " " + learned.joinToString(", ") { it.name + " — " + (it.itemId?.let(itemNames::get) ?: "") },
                fontSize = 13.sp)
        }
        if (open && row.kind == "confirm") Row(Modifier.padding(top = 6.dp)) {
            Button({ actions.act("confirm", JSONObject().apply { if (chosen.isNotEmpty()) put("choices", JSONObject(chosen)) }) },
                enabled = !busy && row.choices.all { chosen.containsKey(it.text("key")) },
                colors = if (card.optBoolean("danger")) ButtonDefaults.buttonColors(Ink.expense) else ButtonDefaults.buttonColors()) {
                Text(card.text("button").ifBlank { stringResource(S.ec_assistant_confirm) })
            }
            TextButton({ actions.act("cancel", JSONObject()) }, enabled = !busy) {
                Text(stringResource(if (sms || card.optBoolean("skip")) S.ec_assistant_card_no_record else S.ec_common_cancel))
            }
        }
        if (open && row.kind == "ask") TextButton({ actions.act("cancel", JSONObject()) }, enabled = !busy) { Text(stringResource(S.ec_common_cancel)) }
        if (open && row.kind == "file") actions.file(row.key)
        card.optJSONObject("stats")?.let { TextButton({ actions.open("stats") }) { Text(stringResource(S.ec_assistant_card_stats)) } }
        card.optJSONObject("open")?.let { target ->
            TextButton({ actions.open(target.text("to")) }) {
                Text(stringResource(when (target.text("to")) {
                    "archive" -> S.ec_assistant_card_open_archive; "memory" -> S.ec_assistant_card_open_memory; else -> S.ec_assistant_card_open_home
                }))
            }
        }
        // Низ: «Изменить», «Отменить до …» и время
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            if (entry != null && status != "undone" && book.entries.any { it.id == entry.id }) TextButton({ actions.edit(entry) }) {
                Text(stringResource(S.ec_assistant_edit))
            }
            if (open && row.kind == "undo") {
                TextButton({ actions.act("undo", JSONObject()) }, enabled = !busy) { Text(stringResource(S.ec_assistant_undo)) }
                if (entry == null && day.isNotEmpty()) Text(stringResource(S.ec_assistant_card_until).replace("{{date}}",
                    LocalDate.parse(day).plusDays(7).format(DateTimeFormatter.ofPattern("d.MM"))), color = Ink.fg3, fontSize = 12.sp)
            }
            if (row.state.isNotBlank()) Text(stringResource(when (row.state) {
                "cancelled" -> S.ec_assistant_state_cancelled
                "undone" -> S.ec_assistant_state_undone
                else -> S.ec_assistant_state_confirmed
            }), color = Ink.fg2, fontSize = 12.sp)
            Spacer(Modifier.weight(1f))
            Text(runCatching { Instant.parse(row.at).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("HH:mm")) }.getOrDefault(""),
                fontSize = 11.sp, color = Ink.fg3)
        }
    }
}
