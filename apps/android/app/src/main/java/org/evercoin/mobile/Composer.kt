package org.evercoin.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import java.util.UUID
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.time.LocalDate
import java.time.ZoneOffset
import org.evercoin.mobile.R.string as S

private enum class Panel { repeat, tags, scope, who }

// Окно операции. template — новая операция с готовыми полями, settle — что отметить вместе с ней («Записать» по напоминанию).
// plan — строка «Запланировано»: ближайшая дата, повтор или один раз, записать или напомнить; planNew — новая строка
@Composable
internal fun Composer(initial: String, original: Entry?, cancel: () -> Unit, pair: Pair<String, String>? = null,
                      template: Entry? = null, settle: Settle? = null, plan: Plan? = null, planNew: Boolean = false,
                      savePlan: (PlanChange, String) -> Unit = { _, _ -> }, submit: (Change) -> Unit) {
    val book = LocalBook.current
    val active = book.active
    val first = active.first { it.id == initial }
    val account = active.firstOrNull { it.kind == Kind.account }?.id.orEmpty()
    val expense = active.firstOrNull { it.kind == Kind.expense }?.id.orEmpty()
    val income = active.firstOrNull { it.kind == Kind.income }?.id.orEmpty()
    val id = remember { original?.id ?: UUID.randomUUID().toString() }
    // Поля, с которых окно начинается: правка, готовая операция или строка «Запланировано»
    val seed = original ?: template ?: plan?.entry()?.takeIf { !planNew || it.sourceId.isNotEmpty() && it.targetId.isNotEmpty() }
    // Плитку перетащили на плитку: откуда и куда уже известны
    var source by remember { mutableStateOf(seed?.sourceId ?: pair?.first ?: if (first.kind == Kind.expense) account else initial) }
    var target by remember { mutableStateOf(seed?.targetId ?: pair?.second ?: when (first.kind) {
        Kind.income -> account; Kind.expense -> initial; Kind.account -> expense
    }) }
    var mode by remember { mutableIntStateOf(when {
        first.kind == Kind.income -> 1
        pair != null && active.any { it.id == pair.second && it.kind == Kind.account } -> 2
        seed != null && active.any { it.id == target && it.kind == Kind.account } -> 2
        else -> 0
    }) }
    var choosing by remember { mutableIntStateOf(0) }
    fun raw(n: Long?) = n?.let { java.math.BigDecimal.valueOf(it, 2).stripTrailingZeros().toPlainString().replace('.', ',') } ?: ""
    var amount by remember { mutableStateOf(raw(seed?.amount?.takeIf { it > 0 })) }
    var credited by remember(source, target) {
        mutableStateOf(if (seed?.sourceId == source && seed.targetId == target) raw(seed.targetAmount) else "")
    }
    var date by remember { mutableStateOf(seed?.date ?: LocalDate.now().toString()) }
    var note by remember { mutableStateOf(seed?.note.orEmpty()) }
    var tags by remember { mutableStateOf(seed?.tagIds.orEmpty()) }
    var newTags by remember { mutableStateOf(listOf<NewTag>()) }
    // Счет «Долги»: кто должен — человек или организация (whoKind org)
    var who by remember { mutableStateOf(seed?.who) }
    var whoKind by remember { mutableStateOf(seed?.whoKind) }
    // Повтор, начатый этой операцией; у новой операции — выбранный в окне «Повтор»; у строки «Запланировано» — ее
    val own = original?.let { book.ownRepeat(it) }
    var repeat by remember { mutableStateOf(if (plan != null) plan.repeat else own) }
    // «Запланировано»: записать операцию или напомнить и за сколько дней
    var planMode by remember { mutableStateOf(plan?.mode ?: "operation") }
    var before by remember { mutableIntStateOf(plan?.before ?: 0) }
    val reminder = plan != null && planMode == "reminder"
    var panel by remember { mutableStateOf<Panel?>(null) }
    var picking by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    val titles = if (original == null) listOf(S.ec_composer_new_expense, S.ec_composer_new_income, S.ec_composer_new_transfer)
        else listOf(S.ec_composer_edit_expense, S.ec_composer_edit_income, S.ec_composer_edit_transfer)
    // Строка «Запланировано»: новый повтор, новая операция или напоминание
    val planKind = if (reminder) 2 else if (repeat != null) 0 else 1
    val title = if (plan == null) titles[mode]
        else (if (planNew) listOf(S.ec_plans_new_repeat, S.ec_plans_new_once, S.ec_plans_new_reminder)
            else listOf(S.ec_plans_edit_repeat, S.ec_plans_edit_once, S.ec_plans_edit_reminder))[planKind]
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
    // Имя остается, пока счет «Долги» на одной из сторон
    val debts = listOfNotNull(src, dst).firstOrNull(::isDebts)
    val candidate = Entry(source, target, debit ?: 0, date, credit, id, note, tags, forId = seed?.forId,
        who = who.takeIf { debts != null }, whoKind = whoKind.takeIf { debts != null && who != null })
    val today = LocalDate.now().toString()
    // У напоминания суммы может не быть; запланированная операция — не задним числом
    val probe = if (reminder && (debit ?: 0) == 0L) candidate.copy(amount = 1, targetAmount = if (fx) 1 else null) else candidate
    val valid = validEntry(probe, active) && (if (plan == null) date <= today else reminder || date >= today)
    val locked = original?.origin == "interest"
    // Метки статьи — ее подгруппы: доход или расход операции, у перевода статьи нет
    val category = when {
        dst?.kind == Kind.expense -> dst.id
        src?.kind == Kind.income -> src.id
        else -> null
    }
    val names = book.tags + newTags.associate { it.id to it.name }
    fun save(scope: String) = submit(Change(candidate, original != null, repeat = if (settle != null) null else repeat, before = original,
        repeatChanged = original != null && repeat != own, scope = scope, tags = newTags, settle = settle))
    val planTime = plan?.time ?: book.planTime
    val late = runCatching { java.time.LocalTime.now() >= java.time.LocalTime.parse(planTime) }.getOrDefault(true)
    val whenText = planWhen(planMode, before, date, planTime, late, today)
    // Новая ближайшая дата — расписание считается от нее
    fun moveTo(day: String) {
        date = day
        if (plan != null) repeat = repeat?.let { scheduleAt(it, day) }
    }
    fun savePlanNow() {
        plan ?: return
        val next = plan.copy(sourceId = source, targetId = target, amount = debit ?: 0, targetAmount = credit, note = note,
            tagIds = tags, mode = planMode, before = if (reminder) before else 0, repeat = repeat, date = date,
            who = candidate.who, whoKind = candidate.whoKind)
        when {
            // Первая дата — сегодня и время прошло: новая операция записывается сразу, повтор — от нее
            !reminder && date <= today && late && planNew ->
                submit(Change(candidate.copy(date = today), false, repeat = repeat, tags = newTags))
            else -> savePlan(PlanChange(next, plan.takeUnless { planNew }, tags = newTags,
                record = if (!reminder && date <= today && late && plan.op != plan.id)
                    Change(candidate.copy(date = today), false, tags = newTags, settle = Settle(next.target, next.id, next.date)) else null),
                whenText)
        }
    }
    if (deleting && plan != null && !planNew) {
        val kind = listOf("repeat", "once", "reminder")[if (plan.reminder) 2 else if (plan.repeat != null) 0 else 1]
        val deleted = planText("deleted", kind)
        AlertDialog(onDismissRequest = { deleting = false },
            title = { Text(planText("deleteQ", kind)) }, text = { Text(planText("deleteHint", kind)) },
            confirmButton = { TextButton({
                deleting = false
                savePlan(PlanChange(plan, plan, delete = true), deleted)
            }) { Text(stringResource(S.ec_common_delete), color = Ink.expenseInk) } },
            dismissButton = { TextButton({ deleting = false }) { Text(stringResource(S.ec_common_cancel)) } })
    }
    if (deleting && original != null) {
        // Операция начала повтор и он не снят в окне «Повтор»: удаляется только повтор
        val dropOnly = own != null && repeat != null
        AlertDialog(onDismissRequest = { deleting = false },
            title = { Text(stringResource(if (dropOnly) S.ec_composer_delete_repeat_q else S.ec_composer_delete_operation_q)) },
            text = { Text(stringResource(if (dropOnly) S.ec_composer_delete_repeat_hint else S.ec_composer_delete_operation_hint)) },
            confirmButton = { TextButton({
                deleting = false
                submit(if (dropOnly) Change(original, true, dropRepeat = original.repeatRuleId) else Change(original, true, true))
            }) { Text(stringResource(S.ec_common_delete), color = Ink.expenseInk) } },
            dismissButton = { TextButton({ deleting = false }) { Text(stringResource(S.ec_common_cancel)) } })
    }
    if (picking && plan != null) DateDialog(date.takeIf { it >= today } ?: today, min = today, close = { picking = false }) {
        moveTo(it)
        picking = false
    } else if (picking) DateDialog(date, max = today, close = { picking = false }) { date = it; picking = false }
    Text(stringResource(if (panel == Panel.scope) S.ec_composer_scope_q else title), Modifier.padding(18.dp), color = Ink.accentFg, fontSize = 22.sp)
    Column(Modifier.fillMaxWidth().background(Ink.surface, RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp))
        .verticalScroll(rememberScrollState()).padding(16.dp)) {
        when (panel) {
            Panel.repeat -> {
                RepeatPanel(date, repeat, { panel = null }, none = if (plan != null) S.ec_plans_once else S.ec_repeat_none) {
                    // Расписание поменяли — ближайшая дата по нему, с сегодня
                    if (plan != null && it != null && it != repeat) date = planDate(it, date, today)
                    repeat = it
                    panel = null
                }
                return@Column
            }
            Panel.tags -> {
                TagPanel(book, tags, newTags, category) { picked, made ->
                    tags = picked
                    newTags = made
                    panel = null
                }
                return@Column
            }
            Panel.scope -> {
                ScopePanel({ panel = null }) { save(it) }
                return@Column
            }
            Panel.who -> {
                WhoPanel(book, debts ?: return@Column, who, debts.id == target, { panel = null }) { name, org ->
                    who = name
                    whoKind = if (org) "org" else null
                    panel = null
                }
                return@Column
            }
            null -> {}
        }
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
        // Под статьей и счетом — подсказка, как в вебе: остаток, свободный лимит карты или месяц статьи с планом
        val inMain = debit?.let { sum -> unit?.let { convert(sum, it, book.currency, date, book.rates) } } ?: 0L
        listOf(S.ec_composer_from to source, S.ec_sheets_where to target).forEachIndexed { index, (name, id) ->
            val item = active.firstOrNull { it.id == id }
            val party = item?.let { remember(book, it, index, debit, inMain, date, original) {
                partyNote(book, it, index == 0, debit ?: 0, inMain, date, original)
            } }
            Row(Modifier.fillMaxWidth().clickable(enabled = !locked) { choosing = index + 1 }.heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(name), Modifier.weight(1f), color = Ink.fg2)
                Column(horizontalAlignment = Alignment.End) {
                    Text(label(id) + if (locked) "" else "  ⌄", color = if (locked) Ink.fg else Ink.accent)
                    if (party != null && item != null) {
                        val (text, over) = partyText(party, index == 0, item, book.currency, date)
                        Text(text, fontSize = 12.sp, color = if (over) Ink.expenseInk else Ink.fg3, textAlign = TextAlign.End)
                    }
                }
            }
        }
        if (debts != null) {
            val into = debts.id == target
            Row(Modifier.fillMaxWidth().clickable { panel = Panel.who }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(if (into) S.ec_acc_who_sheet_title else S.ec_acc_who_sheet_title_from), Modifier.weight(1f), color = Ink.fg2)
                Text((who ?: stringResource(S.ec_acc_who_sheet_pick)) + "  ›", color = Ink.accent, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        // Проценты начисляет приложение: откуда и куда не меняются
        if (locked) Text(stringResource(S.ec_composer_interest_locked), fontSize = 13.sp, color = Ink.fg2)
        if (!book.demo) {
            val shown = tags.mapNotNull { names[it] }
            Row(Modifier.fillMaxWidth().clickable { panel = Panel.tags }.heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(S.ec_sheets_tags), Modifier.weight(1f), color = Ink.fg2)
                Text((shown.take(2).joinToString(", ") + if (shown.size > 2) " +" + (shown.size - 2) else "").ifEmpty { "—" } + "  ›",
                    color = Ink.accent, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
            // Курс для проверки; пока сумм нет — сколько пришло на счет
            val rate = credit?.let { got -> debit?.let { fxRate(it, got) } }
            val locale = LocalConfiguration.current.locales[0]
            Text(if (rate != null && src != null && dst != null) {
                val (value, forward) = rate
                val number = java.text.NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = if (value >= 10) 2 else 4 }
                    .format(value)
                val (cheap, dear) = if (forward) src.currency to dst.currency else dst.currency to src.currency
                stringResource(S.ec_composer_rate).replace("{{value}}", number).replace("{{cheap}}", sign(cheap)).replace("{{dear}}", sign(dear))
            } else stringResource(S.ec_composer_credited_hint).replace("{{sign}}", sign(dst?.currency ?: book.currency)),
                Modifier.align(Alignment.CenterHorizontally), color = Ink.fg3, fontSize = 13.sp)
        } else {
            if (debit != null && unit != null && unit != book.currency) {
                convert(debit, unit, book.currency, date, book.rates)?.let {
                    Text(money(it, true, currency = book.currency), Modifier.align(Alignment.CenterHorizontally), color = Ink.fg3)
                }
            }
            // Операцию записал помощник: проверить перед сохранением
            if (original?.origin == "assistant") Text(stringResource(S.ec_composer_draft), Modifier.align(Alignment.CenterHorizontally),
                color = Ink.fg3, fontSize = 13.sp)
            if (reminder && (debit ?: 0) == 0L) Text(stringResource(S.ec_plans_no_amount), Modifier.align(Alignment.CenterHorizontally),
                color = Ink.fg3, fontSize = 13.sp)
        }
        if (account.isEmpty() || source.isEmpty() || target.isEmpty()) Text(stringResource(S.ec_app_add_account_first))
        if (plan != null) {
            // Когда наступит день: записать операцию или напомнить
            Row(Modifier.align(Alignment.CenterHorizontally), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("operation" to S.ec_plans_mode_operation, "reminder" to S.ec_plans_mode_reminder).forEach { (value, name) ->
                    FilterChip(planMode == value, {
                        planMode = value
                        // Просроченное напоминание стало операцией: задним числом она не запишется
                        if (value == "operation" && date < today) moveTo(today)
                    }, { Text(stringResource(name)) })
                }
            }
            val nearest = stringResource(S.ec_plans_date_label).replace("{{date}}", dayMonth(date))
            Row(Modifier.fillMaxWidth().clickable { picking = true }.heightIn(min = 48.dp).semantics { contentDescription = nearest },
                verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(S.ec_plans_nearest), Modifier.weight(1f), color = Ink.fg2)
                Text((if (date.take(4) == today.take(4)) dayMonth(date) else shortDate(date)) + "  ›", color = Ink.accent)
            }
            Row(Modifier.fillMaxWidth().clickable { panel = Panel.repeat }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(S.ec_composer_repeat), Modifier.weight(1f), color = Ink.fg2)
                Text((repeat?.let { repeatSummary(it) } ?: stringResource(S.ec_plans_once)) + "  ›", color = Ink.accent,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (reminder) {
                Text(stringResource(S.ec_plans_when), color = Ink.fg2)
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    PLAN_BEFORE.forEach { days -> FilterChip(before == days, { before = days }, { Text(beforeText(days)) }) }
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(whenText, Modifier.weight(1f), color = Ink.fg2, fontSize = 13.sp)
                if (!planNew) TextButton({
                    submit(Change(candidate.copy(date = today), false, tags = newTags, settle = Settle(plan.target, plan.id, plan.date)))
                }, enabled = validEntry(candidate.copy(date = today), active)) { Text(stringResource(S.ec_plans_record_now)) }
            }
        } else {
        // Вчера | Сегодня | Дата: другой день — на третьей кнопке, другого года — дд.мм.гггг
        val yesterday = LocalDate.now().minusDays(1).toString()
        Row(Modifier.align(Alignment.CenterHorizontally), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(date == yesterday, { date = yesterday }, { Text(stringResource(S.ec_composer_yesterday)) })
            FilterChip(date == today, { date = today }, { Text(stringResource(S.ec_plate_today)) })
            val other = date != yesterday && date != today
            FilterChip(other, { picking = true }, { Text(if (other) shortDate(date) else stringResource(S.ec_composer_date)) })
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
        OutlinedTextField(note, { if (it.length <= 200) note = it }, Modifier.fillMaxWidth(),
            label = { Text(stringResource(S.ec_sheets_note)) })
        // Повтор: у новой операции и у начавшей повтор; операция из повтора, проценты и запись по напоминанию — без него
        if (!book.demo && !locked && original?.origin != "repeat" && plan == null && settle == null) {
            val summary = repeat?.let { repeatSummary(it) }
            FilterChip(repeat != null, { panel = Panel.repeat }, {
                Text(summary?.let { stringResource(S.ec_composer_repeat) + ": " + it } ?: stringResource(S.ec_composer_repeat),
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }, Modifier.padding(top = 6.dp))
        }
        if (original != null || (plan != null && !planNew)) TextButton({ deleting = true }) {
            Text(stringResource(S.ec_common_delete), color = Ink.expenseInk)
        }
        Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilledTonalButton(cancel, Modifier.weight(1f).heightIn(min = 48.dp),
                colors = ButtonDefaults.filledTonalButtonColors(containerColor = Ink.surface2, contentColor = Ink.fg)) {
                Text(stringResource(S.ec_common_cancel))
            }
            Button({
                if (plan != null) return@Button savePlanNow()
                // Правка операции повтора: поменяли что-то кроме самого повтора — спросить
                val changed = original != null &&
                    candidate.copy(origin = original.origin, repeatRuleId = original.repeatRuleId) != original
                if (original != null && book.inRepeat(original) && changed && repeat == own) panel = Panel.scope
                else save("one")
            }, Modifier.weight(1f).heightIn(min = 48.dp), enabled = valid) {
                Text(stringResource(if (original == null && (plan == null || planNew)) S.ec_common_add else S.ec_common_save))
            }
        }
    }
}

// «22 декабря»
@Composable internal fun dayMonth(date: String): String =
    date.substring(8).toInt().toString() + " " + stringResource(S.ec_format_months_gen).split(",")[date.substring(5, 7).toInt() - 1]

// «В этот же день», «За 1 день»
@Composable internal fun beforeText(days: Int) = if (days == 0) stringResource(S.ec_plans_same_day) else plural("plans.before", days)

// Тексты строки «Запланировано» по виду: repeat, once или reminder
private val planTexts = mapOf(
    "deleteQ" to listOf(S.ec_plans_delete_q_repeat, S.ec_plans_delete_q_once, S.ec_plans_delete_q_reminder),
    "deleteHint" to listOf(S.ec_plans_delete_hint_repeat, S.ec_plans_delete_hint_once, S.ec_plans_delete_hint_reminder),
    "deleted" to listOf(S.ec_plans_deleted_repeat, S.ec_plans_deleted_once, S.ec_plans_deleted_reminder),
)
@Composable internal fun planText(key: String, kind: String): String =
    stringResource(planTexts.getValue(key)[listOf("repeat", "once", "reminder").indexOf(kind)])

// «Запишется 22 декабря в 09:00», «Напомним сегодня в 09:00», «Запишется сразу»
@Composable internal fun planWhen(mode: String, before: Int, date: String, time: String, late: Boolean, today: String): String {
    val reminder = mode == "reminder"
    val day = if (reminder) plusDays(date, -before.toLong()) else date
    if (day < today || (day == today && late)) return stringResource(if (reminder) S.ec_plans_remind_now else S.ec_plans_write_now)
    return stringResource(if (reminder) S.ec_plans_remind_at else S.ec_plans_write_at)
        .replace("{{date}}", if (day == today) stringResource(S.ec_plans_today) else dayMonth(day)).replace("{{time}}", time)
}

// Текст подсказки под «Откуда» и «Куда» и нужна ли красная: перерасход плана или не хватает лимита карты
@Composable private fun partyText(note: PartyNote, source: Boolean, item: Item, currency: String, date: String): Pair<String, Boolean> =
    when (note) {
        is PartyNote.Rest -> stringResource(S.ec_composer_account_note)
            .replace("{{role}}", stringResource(if (source) S.ec_sheets_from_account else S.ec_sheets_to_account))
            .replace("{{sum}}", money(note.balance, currency = item.currency)) to false
        is PartyNote.Card -> (if (note.lack > 0) stringResource(S.ec_acc_card_lack).replace("{{lack}}", money(note.lack, currency = item.currency))
            else stringResource(S.ec_acc_card_available))
            .replace("{{free}}", money(note.free, currency = item.currency))
            .replace("{{limit}}", money(note.limit, currency = item.currency)) to (note.lack > 0)
        is PartyNote.Month -> {
            val month = stringResource(S.ec_format_months_in).split(',')[date.substring(5, 7).toInt() - 1]
            (if (note.plan > 0) stringResource(S.ec_composer_in_month_of).replace("{{plan}}", money(note.plan, currency = currency))
                else stringResource(S.ec_composer_in_month))
                .replace("{{month}}", month).replace("{{spent}}", money(note.spent, currency = currency)) to note.over
        }
    }

// «Изменить повтор?»: только эта операция или эта и следующие
@Composable private fun ScopePanel(close: () -> Unit, choose: (String) -> Unit) {
    Text(stringResource(S.ec_composer_scope_hint), color = Ink.fg2)
    listOf(Triple("one", S.ec_composer_scope_one, S.ec_composer_scope_one_hint),
        Triple("following", S.ec_composer_scope_following, S.ec_composer_scope_following_hint)).forEach { (scope, name, hint) ->
        Column(Modifier.padding(top = 10.dp).fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Ink.surface2)
            .clickable { choose(scope) }.padding(14.dp)) {
            Text(stringResource(name), fontWeight = FontWeight.Medium)
            Text(stringResource(hint), fontSize = 13.sp, color = Ink.fg2)
        }
    }
    OutlinedButton(close, Modifier.padding(top = 12.dp).fillMaxWidth()) { Text(stringResource(S.ec_common_cancel)) }
}

// «Метки»: поиск и создание в одном поле, сверху метки статьи, затем общие, чужие скрыты
@Composable private fun TagPanel(book: Book, value: List<String>, made: List<NewTag>, itemId: String?,
                                 done: (List<String>, List<NewTag>) -> Unit) {
    var picked by remember { mutableStateOf(value) }
    var created by remember { mutableStateOf(made) }
    var query by remember { mutableStateOf("") }
    val names = book.tags + created.associate { it.id to it.name }
    val counts = book.entries.flatMap { it.tagIds }.groupingBy { it }.eachCount()
    fun ownerOf(tag: String) = created.firstOrNull { it.id == tag }?.itemId ?: book.tagOwner(tag)
    val typed = query.trim().replace(Regex("\\s+"), " ").take(30)
    val found = names.keys.filter { tag ->
        if (typed.isNotEmpty()) names.getValue(tag).contains(typed, true)
        else ownerOf(tag).let { it == null || it == itemId } || tag in picked
    }.sortedWith(compareByDescending<String> { counts[it] ?: 0 }.thenBy { names.getValue(it).lowercase() })
    val own = found.filter { itemId != null && ownerOf(it) == itemId }
    val rest = found.filter { itemId == null || ownerOf(it) != itemId }
    val exact = names.entries.firstOrNull { it.value.equals(typed, true) }?.key
    fun toggle(tag: String) {
        picked = if (tag in picked) picked - tag else (picked + tag).take(20)
    }
    OutlinedTextField(query, { if (it.length <= 40) query = it }, Modifier.fillMaxWidth(), singleLine = true,
        label = { Text(stringResource(S.ec_sheets_find_or_create_tag)) })
    if (typed.isNotEmpty() && exact == null) TextButton({
        val tag = NewTag(UUID.randomUUID().toString(), typed, itemId)
        created = created + tag
        if (picked.size < 20) picked = picked + tag.id
        query = ""
    }) { Text("+ " + stringResource(S.ec_sheets_create_tag).replace("{{tag}}", typed)) }
    @Composable fun row(tag: String) {
        Row(Modifier.fillMaxWidth().clickable { toggle(tag) }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("# " + names.getValue(tag), Modifier.weight(1f))
            counts[tag]?.let { Text(it.toString(), color = Ink.fg3, fontSize = 13.sp) }
            Checkbox(tag in picked, { toggle(tag) })
        }
    }
    val item = itemId?.let { id -> book.items.firstOrNull { it.id == id } }
    if (own.isNotEmpty() && item != null) Text(label(item.id), Modifier.padding(top = 8.dp), color = Ink.fg2, fontSize = 13.sp)
    own.forEach { row(it) }
    if (own.isNotEmpty() && rest.isNotEmpty()) Text(stringResource(S.ec_tags_general), Modifier.padding(top = 8.dp), color = Ink.fg2, fontSize = 13.sp)
    rest.forEach { row(it) }
    Button({
        // Если нажали «Готово», не нажав «Создать», — найденная по имени метка тоже ставится
        val final = if (exact != null && exact !in picked && picked.size < 20) picked + exact else picked
        done(final, created.filter { it.id in final })
    }, Modifier.padding(top = 12.dp).fillMaxWidth().heightIn(min = 48.dp)) { Text(stringResource(S.ec_common_done)) }
}

// Окно «Повтор»: Нет | День | Неделя | Месяц | Год, периодичность, дни, дата, «Повторять до»
// и три ближайшие даты. Как RepeatSheet.tsx, без напоминаний
// none — подпись первой вкладки: «Нет» у операции, «Один раз» у строки «Запланировано»
@Composable private fun RepeatPanel(date: String, value: Schedule?, close: () -> Unit, none: Int = S.ec_repeat_none,
                                    save: (Schedule?) -> Unit) {
    var rule by remember { mutableStateOf(value?.copy(until = null)) }
    var until by remember { mutableStateOf(value?.until?.takeIf { it.isNotEmpty() }) }
    var window by remember { mutableStateOf("") }
    val months = stringResource(S.ec_format_months_gen).split(",")
    val and = stringResource(S.ec_format_and_list)
    if (window == "until") DateDialog(until ?: LocalDate.parse(date).plusDays(1).toString(),
        min = LocalDate.parse(date).plusDays(1).toString(), clear = { until = null; window = "" }, close = { window = "" }) {
        until = it
        window = ""
    }
    val current = rule
    if (window == "date" && current != null) {
        AnchorPanel(current, current.anchor ?: date) { rule = current.copy(anchor = it); window = "" }
        return
    }
    Row {
        listOf("none" to none, "day" to S.ec_period_step_day, "week" to S.ec_period_step_week,
            "month" to S.ec_period_step_month, "year" to S.ec_period_step_year).forEach { (unit, name) ->
            val on = (current?.unit ?: "none") == unit
            FilterChip(on, { if (!on) rule = if (unit == "none") null else startSchedule(unit, date) },
                { Text(stringResource(name), fontSize = 12.sp, maxLines = 1) }, Modifier.weight(1f).padding(horizontal = 1.dp))
        }
    }
    if (current != null) {
        if (current.unit == "day") Text(stringResource(S.ec_repeat_once_per_day), Modifier.padding(vertical = 12.dp), fontWeight = FontWeight.Medium)
        else Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(S.ec_repeat_frequency), Modifier.weight(1f))
            val less = stringResource(S.ec_repeat_less)
            val more = stringResource(S.ec_repeat_more)
            OutlinedButton({ rule = current.copy(every = current.every - 1) }, Modifier.semantics { contentDescription = less },
                enabled = current.every > 1) { Text("−") }
            Text(current.every.toString(), Modifier.padding(horizontal = 14.dp), fontSize = 18.sp)
            OutlinedButton({ rule = current.copy(every = current.every + 1) }, Modifier.semantics { contentDescription = more },
                enabled = current.every < 99) { Text("+") }
        }
        if (current.unit == "week") {
            Text(stringResource(S.ec_repeat_by_days), color = Ink.fg2)
            val days = current.days ?: listOf(LocalDate.parse(date).dayOfWeek.value)
            Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), Arrangement.SpaceBetween) {
                stringResource(S.ec_repeat_weekday_buttons).split(",").forEachIndexed { index, name ->
                    val day = index + 1
                    val on = day in days
                    Box(Modifier.size(40.dp).clip(CircleShape).background(if (on) Ink.accent else Ink.surface2)
                        .semantics { selected = on; role = Role.Checkbox }
                        .clickable {
                            // Хотя бы один день остается отмеченным
                            if (!(on && days.size == 1)) rule = current.copy(days = if (on) days - day else (days + day).sorted())
                        }, contentAlignment = Alignment.Center) {
                        Text(name, color = if (on) Ink.accentFg else Ink.fg, fontSize = 13.sp)
                    }
                }
            }
        }
        if (current.unit == "month" || current.unit == "year") {
            val anchor = current.anchor ?: date
            Row(Modifier.fillMaxWidth().clickable { window = "date" }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(S.ec_composer_date), Modifier.weight(1f))
                val day = anchor.substring(8).toInt().toString() + " " + months[anchor.substring(5, 7).toInt() - 1]
                Text((if (current.unit == "year") day + " " + anchor.take(4) else day) + "  ›", color = Ink.accent)
            }
            if (current.unit == "month" && anchor.substring(8).toInt() >= 29) Text(stringResource(S.ec_repeat_last_day), fontSize = 13.sp, color = Ink.fg2)
        }
        Row(Modifier.fillMaxWidth().clickable { window = "until" }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(S.ec_repeat_until), Modifier.weight(1f))
            Text((until?.let { shortDate(it, true) } ?: stringResource(S.ec_sheets_no_end)) + "  ›", color = Ink.accent)
        }
    }
    var error = false
    val summary = when {
        current == null -> stringResource(S.ec_repeat_once)
        until != null && until!! <= date -> { error = true; stringResource(S.ec_repeat_until_early) }
        else -> {
            val next = nextDates(date, current.copy(until = until), 3)
            if (next.isEmpty()) { error = true; stringResource(S.ec_repeat_none_until) }
            else stringResource(if (next.size == 1) S.ec_repeat_next_one else S.ec_repeat_next_other)
                .replace("{{dates}}", datesText(next, date.take(4), months, and)).replace("{{count}}", next.size.toString())
        }
    }
    Text(summary, Modifier.padding(vertical = 10.dp), color = if (error) Ink.expenseInk else Ink.fg2, fontSize = 14.sp)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilledTonalButton(close, Modifier.weight(1f).heightIn(min = 48.dp),
            colors = ButtonDefaults.filledTonalButtonColors(containerColor = Ink.surface2, contentColor = Ink.fg)) {
            Text(stringResource(S.ec_common_cancel))
        }
        Button({ save(current?.copy(until = until)) }, Modifier.weight(1f).heightIn(min = 48.dp), enabled = !error) {
            Text(stringResource(S.ec_common_done))
        }
    }
}

// «Дата повтора»: у месяца — месяц и число, у года сверху еще год стрелками
@Composable private fun AnchorPanel(rule: Schedule, start: String, done: (String) -> Unit) {
    var anchor by remember { mutableStateOf(LocalDate.parse(start)) }
    fun set(year: Int, month: Int, day: Int) {
        val ym = java.time.YearMonth.of(year, month)
        anchor = ym.atDay(minOf(day, ym.lengthOfMonth()))
    }
    Text(stringResource(S.ec_repeat_date), fontSize = 18.sp, fontWeight = FontWeight.Medium)
    if (rule.unit == "year") Row(Modifier.fillMaxWidth(), Arrangement.Center, Alignment.CenterVertically) {
        val prev = stringResource(S.ec_period_prev_year)
        val next = stringResource(S.ec_period_next_year)
        TextButton({ set(anchor.year - 1, anchor.monthValue, anchor.dayOfMonth) }, Modifier.semantics { contentDescription = prev }) { Text("‹") }
        Text(stringResource(S.ec_period_year_title).replace("{{year}}", anchor.year.toString()), fontWeight = FontWeight.Medium)
        TextButton({ set(anchor.year + 1, anchor.monthValue, anchor.dayOfMonth) }, Modifier.semantics { contentDescription = next }) { Text("›") }
    }
    Text(stringResource(S.ec_repeat_month), Modifier.padding(top = 8.dp), color = Ink.fg2)
    stringResource(S.ec_format_months_short).split(",").chunked(4).forEachIndexed { row, names ->
        Row {
            names.forEachIndexed { column, name ->
                val month = row * 4 + column + 1
                FilterChip(anchor.monthValue == month, { set(anchor.year, month, anchor.dayOfMonth) },
                    { Text(name.replaceFirstChar { it.titlecase() }) }, Modifier.weight(1f).padding(2.dp))
            }
        }
    }
    Text(stringResource(S.ec_repeat_day_of_month), Modifier.padding(top = 8.dp), color = Ink.fg2)
    (1..anchor.lengthOfMonth()).chunked(7).forEach { week ->
        Row {
            week.forEach { day ->
                val on = anchor.dayOfMonth == day
                Box(Modifier.weight(1f).aspectRatio(1f).padding(2.dp).clip(CircleShape)
                    .background(if (on) Ink.accent else Ink.surface2).semantics { selected = on }
                    .clickable { set(anchor.year, anchor.monthValue, day) }, contentAlignment = Alignment.Center) {
                    Text(day.toString(), color = if (on) Ink.accentFg else Ink.fg, fontSize = 13.sp)
                }
            }
            repeat(7 - week.size) { Spacer(Modifier.weight(1f)) }
        }
    }
    if (rule.unit == "month" && anchor.dayOfMonth >= 29) Text(stringResource(S.ec_repeat_last_day), fontSize = 13.sp, color = Ink.fg2)
    if (rule.unit == "year" && anchor.monthValue == 2 && anchor.dayOfMonth == 29) Text(stringResource(S.ec_repeat_leap), fontSize = 13.sp, color = Ink.fg2)
    Button({ done(anchor.toString()) }, Modifier.padding(top = 12.dp).fillMaxWidth().heightIn(min = 48.dp)) {
        Text(stringResource(S.ec_common_done))
    }
}

// «Каждый месяц, 10-го», «Каждые 2 недели, пн, ср» — как repeatSummary в вебе
@Composable internal fun repeatSummary(rule: Schedule): String {
    val lang = stringResource(S.ec_mobile_lang)
    val head = if (rule.every == 1) stringResource(everyOne.getValue(rule.unit))
        else stringResource(everyN.getValue(rule.unit + "_" + pluralForm(rule.every, lang))).replace("{{count}}", rule.every.toString())
    val anchor = rule.anchor?.takeIf { it.length == 10 }
    return when {
        rule.unit == "week" && !rule.days.isNullOrEmpty() -> {
            val names = stringResource(S.ec_format_weekdays_mon).split(",")
            head + ", " + rule.days.sorted().joinToString(", ") { names[it - 1] }
        }
        rule.unit == "month" && anchor != null ->
            head + ", " + stringResource(S.ec_repeat_month_day).replace("{{day}}", anchor.substring(8).toInt().toString())
        rule.unit == "year" && anchor != null ->
            head + ", " + anchor.substring(8).toInt() + " " + stringResource(S.ec_format_months_gen).split(",")[anchor.substring(5, 7).toInt() - 1]
        else -> head
    }
}

private val everyOne = mapOf("day" to S.ec_repeat_every_one_day, "week" to S.ec_repeat_every_one_week,
    "month" to S.ec_repeat_every_one_month, "year" to S.ec_repeat_every_one_year)
private val everyN = mapOf(
    "day_one" to S.ec_repeat_every_n_day_one, "day_few" to S.ec_repeat_every_n_day_few,
    "day_many" to S.ec_repeat_every_n_day_many, "day_other" to S.ec_repeat_every_n_day_other,
    "week_one" to S.ec_repeat_every_n_week_one, "week_few" to S.ec_repeat_every_n_week_few,
    "week_many" to S.ec_repeat_every_n_week_many, "week_other" to S.ec_repeat_every_n_week_other,
    "month_one" to S.ec_repeat_every_n_month_one, "month_few" to S.ec_repeat_every_n_month_few,
    "month_many" to S.ec_repeat_every_n_month_many, "month_other" to S.ec_repeat_every_n_month_other,
    "year_one" to S.ec_repeat_every_n_year_one, "year_few" to S.ec_repeat_every_n_year_few,
    "year_many" to S.ec_repeat_every_n_year_many, "year_other" to S.ec_repeat_every_n_year_other)

// «5 декабря»; другого года или full — дд.мм.гггг
@Composable internal fun shortDate(date: String, full: Boolean = false): String {
    val day = LocalDate.parse(date)
    if (full || day.year != LocalDate.now().year) return "%02d.%02d.%d".format(day.dayOfMonth, day.monthValue, day.year)
    return day.dayOfMonth.toString() + " " + stringResource(S.ec_format_months_gen).split(",")[day.monthValue - 1]
}

// Календарь даты: дни вне min..max не выбираются. clear — «Без окончания»
@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun DateDialog(value: String, min: String? = null, max: String? = null, clear: (() -> Unit)? = null,
                                    close: () -> Unit, pick: (String) -> Unit) {
    fun millis(date: String) = LocalDate.parse(date).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
    val low = min?.let(::millis)
    val high = max?.let(::millis)
    val state = rememberDatePickerState(initialSelectedDateMillis = millis(value), selectableDates = object : SelectableDates {
        override fun isSelectableDate(utcTimeMillis: Long) = (low == null || utcTimeMillis >= low) && (high == null || utcTimeMillis <= high)
    })
    DatePickerDialog(onDismissRequest = close, confirmButton = {
        TextButton({
            state.selectedDateMillis?.let { pick(java.time.Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString()) } ?: close()
        }) { Text(stringResource(S.ec_common_done)) }
    }, dismissButton = {
        if (clear != null) TextButton(clear) { Text(stringResource(S.ec_sheets_no_end)) }
        else TextButton(close) { Text(stringResource(S.ec_common_cancel)) }
    }) { DatePicker(state) }
}
