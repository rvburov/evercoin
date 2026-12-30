package org.evercoin.mobile

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import org.evercoin.mobile.R.string as S

// Значок статьи: круг в цвете, белая линия иконки, как ItemCircle в вебе
@Composable fun ItemCircle(item: Item, color: Color = Ink.of(item.color), size: Dp = 40.dp) {
    Box(Modifier.size(size).background(color, CircleShape), contentAlignment = Alignment.Center) {
        Icon(painterResource(itemIcons[item.icon] ?: R.drawable.ic_item_money), null, Modifier.size(size * 0.55f), Ink.accentFg)
    }
}

// Кольцо: доли с узким зазором; одна доля или пусто — целое кольцо
@Composable private fun Donut(slices: List<Slice>, size: Dp) {
    val total = slices.sumOf { it.value }
    Canvas(Modifier.size(size)) {
        val width = this.size.minDimension * 0.1f
        val box = Size(this.size.width - width, this.size.height - width)
        val corner = Offset(width / 2, width / 2)
        if (slices.size < 2) {
            drawArc(if (total == 0L) Ink.surface2 else color(slices[0]), 0f, 360f, false, corner, box, style = Stroke(width))
            return@Canvas
        }
        val gap = 1.4f
        var angle = -90f
        for (slice in slices) {
            val sweep = slice.value * 360f / total
            drawArc(color(slice), angle + gap / 2, maxOf(0.4f, sweep - gap), false, corner, box, style = Stroke(width))
            angle += sweep
        }
    }
}

private fun color(slice: Slice) = if (slice.id == "rest") Ink.idle else Ink.of(slice.color)

@Composable fun Stats(book: Book, span: Span, statement: Statement, shift: (Int) -> Unit, browse: () -> Unit) {
    val locale = LocalConfiguration.current.locales[0]
    var kind by rememberSaveable { mutableStateOf(Kind.expense) }
    var all by remember(kind) { mutableStateOf(false) }
    var open by remember { mutableStateOf<String?>(null) }
    val rings = remember(book, span, kind) {
        (-1..1).map { step -> val part = if (step == 0) span else span.shift(step)
            categoryRows(book.items, book.entries, kind, part.first.toString(), part.last.toString(), book.currency, book.rates) }
    }
    val rows = rings[1]
    val total = rows.sumOf { it.amount }
    val slices = slicesOf(rows)
    val tint = { id: String -> slices.firstOrNull { it.id == id }?.let(::color) ?: Ink.idle }
    val today = LocalDate.now()
    Column(Modifier.padding(8.dp).fillMaxWidth().background(Ink.surface, RoundedCornerShape(20.dp)).padding(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(S.ec_stats_categories), Modifier.weight(1f), fontSize = 18.sp, fontWeight = FontWeight.Medium)
            Text(plural("stats.categoriesCount", rows.size), color = Ink.fg3, fontSize = 13.sp)
        }
        // Соседние периоды по краям, меньше и бледнее: нажатие или свайп листают период
        var drag by remember { mutableFloatStateOf(0f) }
        Row(Modifier.fillMaxWidth().padding(vertical = 10.dp).pointerInput(span) {
            detectHorizontalDragGestures(onDragEnd = {
                if (kotlin.math.abs(drag) > 80) shift(if (drag < 0) 1 else -1)
                drag = 0f
            }) { _, amount -> drag += amount }
        }, horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            val back = stringResource(if (span.custom != null) S.ec_period_prev_custom else
                listOf(S.ec_period_prev_day, S.ec_period_prev_week, S.ec_period_prev_month, S.ec_period_prev_year)[span.step.ordinal])
            val ahead = stringResource(if (span.custom != null) S.ec_period_next_custom else
                listOf(S.ec_period_next_day, S.ec_period_next_week, S.ec_period_next_month, S.ec_period_next_year)[span.step.ordinal])
            Box(Modifier.alpha(0.45f).clickable(onClickLabel = back) { shift(-1) }.semantics { contentDescription = back }) {
                Donut(slicesOf(rings[0]), 56.dp)
            }
            Box(Modifier.clickable(onClickLabel = stringResource(S.ec_plate_browse_by), onClick = browse), contentAlignment = Alignment.Center) {
                Donut(slices, 190.dp)
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(stringResource(if (kind == Kind.expense) S.ec_home_expenses else S.ec_home_incomes), color = Ink.fg2, fontSize = 13.sp)
                    Text(money(total, currency = book.currency), fontSize = if (total >= 100_000_000) 18.sp else 22.sp, fontWeight = FontWeight.SemiBold)
                }
            }
            val later = span.last < today
            Box(Modifier.alpha(if (later) 0.45f else 0.15f).clickable(enabled = later, onClickLabel = ahead) { shift(1) }
                .semantics { contentDescription = ahead }) {
                Donut(slicesOf(rings[2]), 56.dp)
            }
        }
        Row(Modifier.fillMaxWidth().background(Ink.surface2, RoundedCornerShape(14.dp)).padding(3.dp)
            .semantics { contentDescription = "" }) {
            listOf(Kind.expense to S.ec_plate_expense, Kind.income to S.ec_plate_income).forEach { (option, name) ->
                val on = kind == option
                Text(stringResource(name), Modifier.weight(1f).clip(RoundedCornerShape(12.dp))
                    .background(if (on) Ink.surface else Color.Transparent)
                    .semantics { selected = on; role = Role.RadioButton }
                    .clickable { kind = option; open = null }.padding(8.dp), textAlign = TextAlign.Center,
                    fontWeight = if (on) FontWeight.Medium else FontWeight.Normal)
            }
        }
        if (rows.isEmpty()) Text(stringResource(S.ec_stats_empty), Modifier.padding(vertical = 18.dp), color = Ink.fg2)
        (if (all) rows else rows.take(RING_TOP)).forEach { row ->
            val parts = row.tags.entries.sortedByDescending { it.value.amount }
            val expanded = open == row.item.id
            val plan = span.plan(row.item.plan)
            Row(Modifier.fillMaxWidth().clickable(enabled = parts.isNotEmpty(),
                onClickLabel = stringResource(S.ec_stats_by_tags).replace("{{name}}", label(row.item.id))) {
                open = if (expanded) null else row.item.id
            }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                ItemCircle(row.item, tint(row.item.id))
                Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                    Text(label(row.item.id), fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(plural("stats.operations", row.count) + " · " + sharePercent(row.amount, total, locale), color = Ink.fg2, fontSize = 12.sp)
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(money(row.amount, currency = book.currency), fontWeight = FontWeight.Medium)
                    if (plan > 0) Text(stringResource(S.ec_stats_of_plan).replace("{{plan}}", money(plan, currency = book.currency)),
                        color = Ink.fg3, fontSize = 12.sp)
                }
                if (parts.isNotEmpty()) Text(if (expanded) "˄" else "˅", Modifier.padding(start = 6.dp), color = Ink.fg3)
            }
            if (expanded) Column(Modifier.padding(start = 50.dp, bottom = 6.dp)) {
                (parts.map { it.key to it.value } + if (row.untagged > 0) listOf("" to TagSum(row.untagged, 0)) else emptyList())
                    .forEach { (tag, part) ->
                        Row(Modifier.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("#", color = Ink.fg3, modifier = Modifier.padding(end = 6.dp))
                            Column(Modifier.weight(1f)) {
                                Text(if (tag.isEmpty()) stringResource(S.ec_stats_no_tag) else book.tags[tag] ?: "—",
                                    color = if (tag.isEmpty()) Ink.fg2 else Ink.fg)
                                Text((if (part.count > 0) plural("stats.operations", part.count) + " · " else "") +
                                    sharePercent(part.amount, row.amount, locale), color = Ink.fg3, fontSize = 12.sp)
                            }
                            Text(money(part.amount, currency = book.currency), fontSize = 14.sp)
                        }
                    }
            }
        }
        if (rows.size > RING_TOP) TextButton({ all = !all }, Modifier.fillMaxWidth()) {
            Text(if (all) stringResource(S.ec_stats_collapse) else plural("stats.showAll", rows.size))
        }
    }
    span.parts()?.let { (unit, ranges) -> Parts(book, span, statement, unit, ranges) }
}

// График и таблица по частям периода: год — месяцы, месяц — недели, неделя — дни, у дня частей нет
@Composable private fun Parts(book: Book, span: Span, statement: Statement, unit: Step, ranges: List<Pair<LocalDate, LocalDate>>) {
    val locale = LocalConfiguration.current.locales[0]
    val thousand = stringResource(S.ec_format_thousand)
    val months = stringResource(S.ec_format_months_short).split(",")
    val weekdays = stringResource(S.ec_format_weekdays_short).split(",")
    val today = LocalDate.now()
    val sums = remember(book, ranges) {
        ranges.map { (from, to) -> periodSums(book.items, book.entries, from.toString(), to.toString(), book.currency, book.rates) }
    }
    val max = maxOf(1L, sums.maxOfOrNull { maxOf(it.first, it.second) } ?: 1L)
    val many = ranges.size > 7
    fun tick(from: LocalDate, to: LocalDate) = when (unit) {
        Step.year -> from.year.toString()
        Step.month -> months[from.monthValue - 1]
        Step.week -> if (from == to || many) from.dayOfMonth.toString() else "${from.dayOfMonth}–${to.dayOfMonth}"
        Step.day -> if (span.custom != null) from.dayOfMonth.toString() else weekdays[from.dayOfWeek.value % 7]
    }
    val dayMonth = DateTimeFormatter.ofPattern("d MMMM", locale)
    val weekText = stringResource(S.ec_stats_week_number)
    val shortMonth = DateTimeFormatter.ofPattern("d MMM", locale)
    fun title(from: LocalDate, to: LocalDate): Pair<String, String?> = when (unit) {
        Step.year -> from.year.toString() to if (from.dayOfYear == 1 && to == to.withDayOfYear(to.lengthOfYear())) null
            else from.format(dayMonth) + " – " + to.format(dayMonth)
        Step.month -> (if (from.dayOfMonth == 1 && to.dayOfMonth == to.lengthOfMonth())
            from.format(DateTimeFormatter.ofPattern("LLLL", locale)).replaceFirstChar { it.titlecase(locale) }
            else "${from.dayOfMonth} – " + to.format(dayMonth)) to if (span.first.year != span.last.year) from.year.toString() else null
        Step.week -> (if (from == to) from.format(dayMonth) else if (from.monthValue == to.monthValue) "${from.dayOfMonth} – " + to.format(dayMonth)
            else from.format(shortMonth) + " – " + to.format(shortMonth)) to
            weekText.replace("{{number}}", weekNumber(from).toString())
        Step.day -> from.format(dayMonth) to from.format(DateTimeFormatter.ofPattern("EEEE", locale))
    }
    val heading = stringResource(when (unit) { Step.day -> S.ec_stats_by_days; Step.week -> S.ec_stats_by_weeks
        Step.month -> S.ec_stats_by_months; Step.year -> S.ec_stats_by_years })
    Column(Modifier.padding(8.dp).fillMaxWidth().background(Ink.surface, RoundedCornerShape(20.dp)).padding(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(heading, Modifier.weight(1f), fontSize = 18.sp, fontWeight = FontWeight.Medium)
            Box(Modifier.size(8.dp).background(Ink.income, CircleShape))
            Text(stringResource(S.ec_stats_legend_income), Modifier.padding(start = 4.dp, end = 10.dp), color = Ink.fg3, fontSize = 12.sp)
            Box(Modifier.size(8.dp).background(Ink.expense, CircleShape))
            Text(stringResource(S.ec_stats_legend_expense), Modifier.padding(start = 4.dp), color = Ink.fg3, fontSize = 12.sp)
        }
        // Значения есть в таблице, поэтому для чтения с экрана график скрыт
        Row(Modifier.fillMaxWidth().height(130.dp).padding(top = 12.dp).clearAndSetSemantics {}, verticalAlignment = Alignment.Bottom) {
            ranges.forEachIndexed { index, (from, to) ->
                val (income, expense) = sums[index]
                val now = today in from..to
                Column(Modifier.weight(1f).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally) {
                    Row(Modifier.weight(1f), verticalAlignment = Alignment.Bottom) {
                        listOf(income to Ink.income, expense to Ink.expense).forEach { (value, ink) ->
                            Box(Modifier.width(if (many) 4.dp else 7.dp).fillMaxHeight(if (value == 0L) 0f else maxOf(0.03f, value.toFloat() / max))
                                .background(ink, RoundedCornerShape(topStart = 3.dp, topEnd = 3.dp)))
                            Spacer(Modifier.width(1.dp))
                        }
                    }
                    Text(tick(from, to), fontSize = 10.sp, maxLines = 1, color = if (now) Ink.accent else Ink.fg3,
                        fontWeight = if (now) FontWeight.SemiBold else FontWeight.Normal)
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 12.dp).background(Ink.surface2, RoundedCornerShape(10.dp)).padding(8.dp)) {
            Text(stepLabel(unit), Modifier.weight(1.6f), color = Ink.fg2, fontSize = 12.sp)
            listOf(S.ec_plate_income, S.ec_plate_expense, S.ec_plate_total).forEach {
                Text(stringResource(it), Modifier.weight(1f), color = Ink.fg2, fontSize = 12.sp, textAlign = TextAlign.End)
            }
        }
        ranges.forEachIndexed { index, (from, to) ->
            val (label, sub) = title(from, to)
            val now = today in from..to
            Row(Modifier.fillMaxWidth().background(if (now) Ink.accentSoft else Color.Transparent, RoundedCornerShape(10.dp))
                .padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1.6f)) {
                    Text(label, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    sub?.let { Text(it, fontSize = 11.sp, color = Ink.fg3) }
                }
                Sums(sums[index].first, sums[index].second, thousand, locale)
            }
        }
        val total = when {
            span.custom != null -> stringResource(S.ec_stats_total_period)
            span.step == Step.year -> stringResource(S.ec_stats_total_year).replace("{{year}}", span.anchor.year.toString())
            span.step == Step.month -> stringResource(S.ec_stats_total_month).replace("{{month}}",
                span.anchor.format(DateTimeFormatter.ofPattern("LLLL", locale)))
            else -> stringResource(S.ec_stats_total_week)
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(total, Modifier.weight(1.6f), fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
            Sums(statement.income, statement.expense, thousand, locale)
        }
    }
}

// Доход | Расход | Итог строки таблицы; пустая ячейка — прочерк
@Composable private fun RowScope.Sums(income: Long, expense: Long, thousand: String, locale: java.util.Locale) {
    val net = income - expense
    val empty = income == 0L && expense == 0L
    Text(if (income != 0L) shortSum(income, thousand, locale) else "—", Modifier.weight(1f), textAlign = TextAlign.End,
        color = if (income != 0L) Ink.incomeInk else Ink.fg3, fontSize = 13.sp)
    Text(if (expense != 0L) shortSum(expense, thousand, locale) else "—", Modifier.weight(1f), textAlign = TextAlign.End,
        color = if (expense != 0L) Ink.expenseInk else Ink.fg3, fontSize = 13.sp)
    Text(if (empty) "—" else (if (net > 0) "+" else if (net < 0) "−" else "") + shortSum(net, thousand, locale), Modifier.weight(1f),
        textAlign = TextAlign.End, color = if (empty) Ink.fg3 else if (net >= 0) Ink.incomeInk else Ink.expenseInk, fontSize = 13.sp)
}
