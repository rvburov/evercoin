package org.evercoin.mobile

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.background
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.evercoin.mobile.R.string as S

// Текст с числом: форма по языку приложения, {{count}} — само число
@Composable fun plural(key: String, count: Int): String {
    val forms = pluralKeys.getValue(key)
    val form = pluralForm(count, stringResource(S.ec_mobile_lang))
    return stringResource(forms[listOf("one", "few", "many", "other").indexOf(form)]).replace("{{count}}", count.toString())
}

private fun dayMonth(date: LocalDate, locale: Locale, year: Boolean) =
    date.format(DateTimeFormatter.ofPattern(if (year) "d MMMM yyyy" else "d MMMM", locale))

// «23 – 29 ноября», «10 ноября – 17 декабря»; год — если он не текущий (rangeLabel в apps/web/src/period.ts)
fun rangeLabel(start: LocalDate, end: LocalDate, locale: Locale, today: LocalDate = LocalDate.now()): String {
    val crossYear = start.year != end.year
    val otherYear = crossYear || start.year != today.year
    if (start == end) return dayMonth(start, locale, otherYear)
    if (start.withDayOfMonth(1) == end.withDayOfMonth(1)) return "${start.dayOfMonth} – " + dayMonth(end, locale, otherYear)
    return dayMonth(start, locale, crossYear) + " – " + dayMonth(end, locale, otherYear)
}

@Composable fun spanTitle(span: Span): String {
    val locale = LocalConfiguration.current.locales[0]
    val today = LocalDate.now()
    span.custom?.let { (start, end) -> return rangeLabel(start, end, locale, today) }
    return when (span.step) {
        Step.day -> {
            val label = dayMonth(span.anchor, locale, span.anchor.year != today.year)
            when (span.anchor) {
                today -> stringResource(S.ec_format_today_date).replace("{{date}}", label)
                today.minusDays(1) -> stringResource(S.ec_format_yesterday_date).replace("{{date}}", label)
                else -> label
            }
        }
        Step.week -> rangeLabel(span.first, span.last, locale, today)
        Step.year -> stringResource(S.ec_period_year_title).replace("{{year}}", span.anchor.year.toString())
        Step.month -> span.first.format(DateTimeFormatter.ofPattern("LLLL yyyy", locale)).replaceFirstChar { it.titlecase(locale) }
    }
}

// Доля: от 1% — целые, меньше — две значащие цифры, а не «<1%»
fun sharePercent(part: Long, total: Long, locale: Locale): String {
    val percent = if (total == 0L) 0.0 else part * 100.0 / total
    val text = if (percent > 0 && percent < 1) java.math.BigDecimal(percent).round(java.math.MathContext(2)).stripTrailingZeros()
        .let { NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = 10 }.format(it) }
        else NumberFormat.getIntegerInstance(locale).format(Math.round(percent))
    return "$text%"
}

@Composable fun stepLabel(step: Step) = stringResource(when (step) {
    Step.day -> S.ec_period_step_day
    Step.week -> S.ec_period_step_week
    Step.month -> S.ec_period_step_month
    Step.year -> S.ec_period_step_year
})

// «Листать по»: сегодня, шаги с подписью того, что появится в плашке, и «Свой период» — даты в календаре
@OptIn(ExperimentalMaterial3Api::class)
@Composable fun PeriodSheet(span: Span, pick: (Span) -> Unit, close: () -> Unit) {
    val today = LocalDate.now()
    var range by remember { mutableStateOf(false) }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true), containerColor = Ink.surface) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(stringResource(S.ec_plate_browse_by), fontSize = 20.sp, fontWeight = FontWeight.Medium)
            if (!span.isCurrent(today)) {
                val now = span.current(today)
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Ink.accentSoft).clickable { pick(now); close() }.padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(stringResource(S.ec_plate_today), fontWeight = FontWeight.Medium)
                        Text(spanTitle(now), color = Ink.fg2, fontSize = 13.sp)
                    }
                    Text("›", color = Ink.fg3, fontSize = 22.sp)
                }
            }
            Step.entries.forEach { step ->
                val next = span.withStep(step, today)
                Option(stepLabel(step), spanTitle(next), span.custom == null && span.step == step) { pick(next); close() }
            }
            Option(stringResource(S.ec_plate_custom), span.custom?.let { spanTitle(span) } ?: stringResource(S.ec_plate_custom_hint),
                span.custom != null) { range = true }
        }
    }
    if (range) RangeDialog(span, { range = false }) { start, end -> pick(Span.fromRange(span, start, end, today)); close() }
}

@Composable private fun Option(title: String, hint: String, on: Boolean, choose: () -> Unit) {
    Row(Modifier.fillMaxWidth().semantics { selected = on }.clickable(role = Role.RadioButton, onClick = choose).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        RadioButton(on, null)
        Column(Modifier.padding(start = 10.dp)) {
            Text(title, fontWeight = FontWeight.Medium)
            Text(hint, color = Ink.fg2, fontSize = 13.sp)
        }
    }
}

private fun millis(date: LocalDate) = date.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
private fun dayOf(millis: Long) = Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate()

// Первое нажатие — начало, второе — конец, то же число дважды — один день
@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun RangeDialog(span: Span, close: () -> Unit, apply: (LocalDate, LocalDate) -> Unit) {
    val state = rememberDateRangePickerState(millis(span.first), millis(span.last))
    val start = state.selectedStartDateMillis?.let(::dayOf)
    val end = state.selectedEndDateMillis?.let(::dayOf) ?: start
    DatePickerDialog(onDismissRequest = close, confirmButton = {
        TextButton({ if (start != null && end != null) apply(start, end) }, enabled = start != null) {
            Text(if (start != null && end != null) stringResource(S.ec_plate_show_range)
                .replace("{{range}}", rangeLabel(start, end, LocalConfiguration.current.locales[0])) else stringResource(S.ec_plate_pick_end))
        }
    }, dismissButton = { TextButton(close) { Text(stringResource(S.ec_common_cancel)) } }) {
        DateRangePicker(state, Modifier.weight(1f), title = {
            Text(stringResource(S.ec_plate_period), Modifier.padding(start = 24.dp, top = 16.dp), fontSize = 18.sp)
        })
    }
}
