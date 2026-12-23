package org.evercoin.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import java.util.UUID
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.*
import java.time.LocalDate
import org.evercoin.mobile.R.string as S

@Composable
internal fun Composer(initial: String, original: Entry?, cancel: () -> Unit, submit: (Change) -> Unit) {
    val book = LocalBook.current
    val active = book.active
    val first = active.first { it.id == initial }
    val account = active.firstOrNull { it.kind == Kind.account }?.id.orEmpty()
    val expense = active.firstOrNull { it.kind == Kind.expense }?.id.orEmpty()
    val income = active.firstOrNull { it.kind == Kind.income }?.id.orEmpty()
    val id = remember { original?.id ?: UUID.randomUUID().toString() }
    var source by remember { mutableStateOf(original?.sourceId ?: if (first.kind == Kind.expense) account else initial) }
    var target by remember { mutableStateOf(original?.targetId ?: when (first.kind) {
        Kind.income -> account; Kind.expense -> initial; Kind.account -> expense
    }) }
    var mode by remember { mutableIntStateOf(when {
        first.kind == Kind.income -> 1
        original != null && active.any { it.id == target && it.kind == Kind.account } -> 2
        else -> 0
    }) }
    var choosing by remember { mutableIntStateOf(0) }
    fun raw(n: Long?) = n?.let { java.math.BigDecimal.valueOf(it, 2).stripTrailingZeros().toPlainString().replace('.', ',') } ?: ""
    var amount by remember { mutableStateOf(raw(original?.amount)) }
    var credited by remember(source, target) {
        mutableStateOf(if (original?.sourceId == source && original.targetId == target) raw(original.targetAmount) else "")
    }
    var date by remember { mutableStateOf(original?.date ?: LocalDate.now().toString()) }
    var note by remember { mutableStateOf(original?.note.orEmpty()) }
    var tags by remember { mutableStateOf(original?.tagIds.orEmpty()) }
    var repeat by remember { mutableIntStateOf(0) }
    var deleting by remember { mutableStateOf(false) }
    val titles = if (original == null) listOf(S.ec_composer_new_expense, S.ec_composer_new_income, S.ec_composer_new_transfer)
        else listOf(S.ec_composer_edit_expense, S.ec_composer_edit_income, S.ec_composer_edit_transfer)
    val title = titles[mode]
    val options = listOf(S.ec_plate_expense, S.ec_plate_income, S.ec_add_kind_transfer_name)
    val from = if (mode == 1) Kind.income else Kind.account
    val to = if (mode == 0) Kind.expense else Kind.account
    val src = active.firstOrNull { it.id == source }
    val dst = active.firstOrNull { it.id == target }
    val fx = mode == 2 && src?.currency != dst?.currency
    val unit = if (mode == 1) dst?.currency else src?.currency
    val debit = cents(amount)
    val suggested = if (fx && debit != null && src != null && dst != null) {
        convert(debit, src.currency, dst.currency, date, book.rates)?.takeIf { it in 1..MAX_CENTS }
    } else null
    val credit = if (!fx) null else if (credited.isBlank()) suggested else cents(credited)
    val candidate = Entry(source, target, debit ?: 0, date, credit, id, note, tags)
    val valid = validEntry(candidate, active) && date <= LocalDate.now().toString()
    val locked = original?.origin == "interest"
    if (deleting && original != null) AlertDialog(onDismissRequest = { deleting = false },
        title = { Text(stringResource(S.ec_composer_delete_operation_q)) },
        confirmButton = { TextButton({ deleting = false; submit(Change(original, true, true)) }) { Text(stringResource(S.ec_common_delete)) } },
        dismissButton = { TextButton({ deleting = false }) { Text(stringResource(S.ec_common_cancel)) } })
    Text(stringResource(title), Modifier.padding(18.dp), color = Ink.accentFg, fontSize = 22.sp)
    Column(Modifier.fillMaxWidth().background(Ink.surface, RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp))
        .verticalScroll(rememberScrollState()).padding(16.dp)) {
        if (choosing != 0) {
            Text(stringResource(if (choosing == 1) S.ec_composer_from else S.ec_sheets_where), fontSize = 17.sp)
            val kind = if (choosing == 1) from else to
            active.filter { it.kind == kind && it.id != (if (choosing == 1) target else source) }.forEach { item ->
                TextButton({
                    if (choosing == 1) source = item.id else target = item.id
                    choosing = 0
                }, Modifier.fillMaxWidth()) { Text(label(item.id)) }
            }
            OutlinedButton({ choosing = 0 }, Modifier.fillMaxWidth()) { Text(stringResource(S.ec_common_cancel)) }
            return@Column
        }
        Row {
            options.forEachIndexed { index, name ->
                FilterChip(mode == index, {
                    if (!locked && mode != index) {
                        val selected = (if (mode == 1) target else source).ifEmpty { account }
                        mode = index
                        source = if (mode == 1) income else selected
                        target = when (mode) {
                            0 -> expense; 1 -> selected; else -> active.firstOrNull { it.kind == Kind.account && it.id != selected }?.id.orEmpty()
                        }
                    }
                }, { Text(stringResource(name), fontSize = 13.sp) }, Modifier.weight(1f).padding(horizontal = 2.dp))
            }
        }
        listOf(S.ec_composer_from to source, S.ec_sheets_where to target).forEachIndexed { index, (name, id) ->
            Row(Modifier.fillMaxWidth().clickable(enabled = !locked) { choosing = index + 1 }.heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(name), Modifier.weight(1f), color = Ink.fg2)
                Text(label(id) + "  ⌄", color = Ink.accent)
            }
        }
        val description = stringResource(S.ec_composer_amount_label)
        Text(amount.ifEmpty { "0" } + " " + sign(unit ?: book.currency), Modifier.align(Alignment.CenterHorizontally)
            .semantics { contentDescription = description }, fontSize = 28.sp)
        if (fx) {
            val automatic = if (credited.isBlank()) raw(suggested) else ""
            OutlinedTextField(credited, { credited = it }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text(stringResource(S.ec_composer_credited) + " · " + automatic + " " + sign(dst?.currency ?: "")) },
                isError = credited.isNotBlank() && cents(credited) == null)
        } else if (debit != null && unit != null && unit != book.currency) {
            convert(debit, unit, book.currency, date, book.rates)?.let {
                Text(money(it, true, currency = book.currency), Modifier.align(Alignment.CenterHorizontally), color = Ink.fg3)
            }
        }
        if (account.isEmpty() || source.isEmpty() || target.isEmpty()) Text(stringResource(S.ec_app_add_account_first))
        Row(Modifier.align(Alignment.CenterHorizontally), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(S.ec_composer_yesterday, S.ec_plate_today).forEachIndexed { i, key ->
                val day = LocalDate.now().minusDays(1L - i).toString()
                FilterChip(date == day, { date = day }, { Text(stringResource(key)) })
            }
        }
        "123456789,0⌫".chunked(3).forEach { line ->
            Row {
                line.forEach { key ->
                    val name = when (key) {
                        '⌫' -> stringResource(S.ec_common_erase)
                        ',' -> stringResource(S.ec_composer_decimal)
                        else -> key.toString()
                    }
                    TextButton({
                        amount = when {
                            key == '⌫' -> amount.dropLast(1)
                            key == ',' && amount.isEmpty() -> "0,"
                            amount == "0" && key != ',' -> key.toString()
                            else -> (amount + key).takeIf { it.matches(Regex("[0-9]{1,9}(,[0-9]{0,2})?")) } ?: amount
                        }
                    }, Modifier.weight(1f).heightIn(min = 48.dp).semantics { contentDescription = name }) {
                        Text(key.toString(), fontSize = 22.sp, color = Ink.fg)
                    }
                }
            }
        }
        OutlinedTextField(date, { date = it.take(10) }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text(stringResource(S.ec_composer_date_label) + " · YYYY-MM-DD") },
            isError = runCatching { LocalDate.parse(date) }.getOrNull()?.let { it > LocalDate.now() } ?: true)
        OutlinedTextField(note, { if (it.length <= 200) note = it }, Modifier.fillMaxWidth(),
            label = { Text(stringResource(S.ec_sheets_note)) })
        if (book.tags.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState())) {
            book.tags.forEach { (tag, name) ->
                FilterChip(tag in tags, { tags = if (tag in tags) tags - tag else (tags + tag).take(20) },
                    { Text(name) }, Modifier.padding(end = 6.dp))
            }
        }
        if (!book.demo && original == null) {
            Text(stringResource(S.ec_composer_repeat))
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                listOf(S.ec_repeat_none, S.ec_period_step_day, S.ec_period_step_week, S.ec_period_step_month, S.ec_period_step_year)
                    .forEachIndexed { index, name ->
                        FilterChip(repeat == index, { repeat = index }, { Text(stringResource(name)) }, Modifier.padding(end = 4.dp))
                    }
            }
        }
        if (original != null) TextButton({ deleting = true }) { Text(stringResource(S.ec_common_delete), color = Ink.expenseInk) }
        Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilledTonalButton(cancel, Modifier.weight(1f).heightIn(min = 48.dp),
                colors = ButtonDefaults.filledTonalButtonColors(containerColor = Ink.surface2, contentColor = Ink.fg)) {
                Text(stringResource(S.ec_common_cancel))
            }
            Button({
                submit(Change(candidate, original != null, repeat = listOf(null, "day", "week", "month", "year")[repeat]))
            }, Modifier.weight(1f).heightIn(min = 48.dp), enabled = valid) {
                Text(stringResource(if (original == null) S.ec_common_add else S.ec_common_save))
            }
        }
    }
}
