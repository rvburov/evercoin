package org.evercoin.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.evercoin.mobile.R.string as S
import org.json.JSONObject

internal fun Step.label() = when (this) {
    Step.day -> S.ec_period_step_day
    Step.week -> S.ec_period_step_week
    Step.month -> S.ec_period_step_month
    Step.year -> S.ec_period_step_year
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun Profile(session: MobileSession, data: JSONObject, close: () -> Unit) {
    val oldLogin = data.getString("login")
    var login by remember { mutableStateOf(oldLogin) }
    var name by remember { mutableStateOf(data.getString("name")) }
    var password by remember { mutableStateOf("") }
    var next by remember { mutableStateOf("") }
    var repeat by remember { mutableStateOf("") }
    var changing by remember { mutableStateOf(false) }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true)) {
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(S.ec_profile_title), style = MaterialTheme.typography.titleLarge)
            if (!changing) {
                OutlinedTextField(name, { name = it.take(200) }, Modifier.fillMaxWidth(), singleLine = true, label = { Text(stringResource(S.ec_mobile_profile_name)) })
                OutlinedTextField(login, { login = it.take(64) }, Modifier.fillMaxWidth(), singleLine = true, label = { Text(stringResource(S.ec_auth_login)) })
            }
            if (changing || login != oldLogin)
                Secret(password, { password = it }, S.ec_profile_current_password, session.busy)
            if (changing) {
                Secret(next, { next = it }, S.ec_auth_new_password, session.busy)
                Secret(repeat, { repeat = it }, S.ec_password_repeat, session.busy)
            } else TextButton({ changing = true; password = "" }) { Text(stringResource(S.ec_auth_change_password)) }
            Row {
                TextButton(close) { Text(stringResource(S.ec_common_cancel)) }
                Button({
                    session.fetch({ api ->
                        if (changing) api.password(password, next) else api.profile(name.trim(), login.trim(), oldLogin, password)
                    }) { close(); session.message = if (changing) S.ec_profile_password_changed else S.ec_profile_saved }
                }, enabled = if (changing) password.isNotEmpty() && next.isNotEmpty() && next == repeat
                    else name.isNotBlank() && login.isNotBlank() && (login == oldLogin || password.isNotEmpty())) {
                    Text(stringResource(S.ec_common_save))
                }
            }
        }
    }
}

@Composable internal fun PlanRows(book: Book, session: MobileSession, entries: List<Entry>) {
    var skip by remember { mutableStateOf<Entry?>(null) }
    if (entries.isEmpty()) Text(stringResource(S.ec_feed_empty), Modifier.padding(12.dp))
    entries.forEach { row ->
        val from = book.items.firstOrNull { it.id == row.sourceId }
        val target = book.items.firstOrNull { it.id == row.targetId }
        val unit = if (from?.kind == Kind.account) from.currency else target?.currency
        Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(row.date + " · " + label(row.sourceId) + " → " + label(row.targetId) + "\n" +
                money(row.amount, true, currency = unit ?: book.currency) + " " + row.note, Modifier.weight(1f), color = Ink.fg2)
            if (row.id in book.rules) TextButton({ skip = row }) { Text(stringResource(S.ec_plans_skip)) }
        }
    }
    skip?.let { row ->
        AlertDialog(onDismissRequest = { skip = null }, title = { Text(stringResource(S.ec_mobile_skip_confirm)) },
            text = { Text(row.date + " · " + label(row.sourceId) + " → " + label(row.targetId)) },
            confirmButton = { Button({ session.update({ api, current -> api.skip(current, row) }) { skip = null } }) {
                Text(stringResource(S.ec_plans_skip))
            } }, dismissButton = { TextButton({ skip = null }) { Text(stringResource(S.ec_common_cancel)) } })
    }
}

// Название строки «Запланировано»: заметка напоминания или статья; у перевода — счет, куда
internal fun planItem(book: Book, plan: Plan): Item? {
    val source = book.items.firstOrNull { it.id == plan.sourceId }
    return if (source?.kind == Kind.income) source else book.items.firstOrNull { it.id == plan.targetId }
}
@Composable internal fun planName(book: Book, plan: Plan) =
    plan.note.takeIf { plan.reminder && it.isNotEmpty() } ?: planItem(book, plan)?.let { label(it.id) }.orEmpty()

// «Каждый месяц, за 1 день» или «Один раз»
@Composable internal fun planSummary(plan: Plan) = (plan.repeat?.let { repeatSummary(it) } ?: stringResource(S.ec_plans_once)) +
    if (plan.reminder && plan.before > 0) ", " + beforeText(plan.before).lowercase() else ""

// «Запланировано»: вкладки «Операции» и «Напоминания», ближайшие сверху, внизу «Добавить …».
// open — окно строки: (строка, вид) или (null, вид) для новой; account — проценты и платеж открывают свой счет
@Composable internal fun PlanPage(book: Book, open: (Plan?, String) -> Unit, account: (Item) -> Unit = {}) {
    var tab by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf("operation") }
    val today = java.time.LocalDate.now()
    val plans = planRows(book.planned, tab)
    val interest = interestPlans(book, today.toString()).filter { it.mode == tab }
    // Строки и проценты вместе, ближайшие сверху
    val rows: List<Any> = (plans.map { it.date to it } + interest.map { it.date to it }).sortedBy { it.first }.map { it.second }
    Column(Modifier.padding(12.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("operation" to S.ec_plans_tab_operation, "reminder" to S.ec_plans_tab_reminder).forEach { (value, name) ->
                FilterChip(tab == value, { tab = value }, { Text(stringResource(name)) })
            }
        }
        if (tab == "operation" && rows.isNotEmpty()) {
            // Что запишется в следующем месяце: напоминания денег не меняют
            val next = java.time.YearMonth.from(today).plusMonths(1)
            val (income, expense) = plannedTotals(book, next.atDay(1).toString(), next.atEndOfMonth().toString())
            val month = stringResource(S.ec_format_months_in).split(',')[next.monthValue - 1]
            Row(Modifier.padding(vertical = 8.dp)) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(S.ec_settings_income_in).replace("{{month}}", month), color = Ink.fg2)
                    Text("+" + money(Math.round(income / 100.0) * 100, currency = book.currency), color = Ink.positiveInk)
                }
                Column(Modifier.weight(1f)) {
                    Text(stringResource(S.ec_settings_expense_in).replace("{{month}}", month), color = Ink.fg2)
                    Text("−" + money(Math.round(expense / 100.0) * 100, currency = book.currency), color = Ink.expenseInk)
                }
            }
        }
        if (rows.isNotEmpty()) Text(stringResource(S.ec_settings_upcoming), Modifier.padding(top = 8.dp), color = Ink.fg3)
        rows.forEach { row ->
            if (row is InterestPlan) {
                InterestRow(row, today.toString()) { account(row.account) }
                return@forEach
            }
            val plan = row as Plan
            val source = book.items.firstOrNull { it.id == plan.sourceId }
            val target = book.items.firstOrNull { it.id == plan.targetId }
            val income = source?.kind == Kind.income
            val expense = target?.kind == Kind.expense
            val currency = (if (income) target else source)?.currency ?: book.currency
            val sign = if (plan.reminder) "" else if (income) "+" else if (expense) "−" else ""
            Row(Modifier.fillMaxWidth().clickable { open(plan, plan.mode) }.heightIn(min = 56.dp).padding(vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(planName(book, plan))
                    Text(planSummary(plan), color = Ink.fg3, fontSize = 13.sp)
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(if (plan.amount > 0) sign + money(plan.amount, true, currency = currency) else stringResource(S.ec_plans_no_amount),
                        color = if (plan.reminder) Ink.fg else if (income) Ink.positiveInk else if (expense) Ink.expenseInk else Ink.fg)
                    Text(if (plan.date.take(4) == today.year.toString()) dayMonth(plan.date) else shortDate(plan.date, true),
                        color = Ink.fg3, fontSize = 13.sp)
                }
            }
        }
        val hint = if (tab == "operation") S.ec_plans_hint_operation else S.ec_plans_hint_reminder
        val empty = if (tab == "operation") S.ec_plans_empty_operation else S.ec_plans_empty_reminder
        Text(if (rows.isNotEmpty()) stringResource(hint).replace("{{time}}", book.planTime) else stringResource(empty),
            Modifier.padding(vertical = 10.dp), color = Ink.fg2, fontSize = 13.sp)
        // В демо повторов нет: строки «Запланировано» заводятся в рабочей книге
        if (!book.demo) Button({ open(null, tab) }, Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
            Text(stringResource(if (tab == "operation") S.ec_plans_add_operation else S.ec_plans_add_reminder))
        }
    }
}

// Проценты и платеж из карточки счета: сумма примерная, нажатие открывает счет
@Composable private fun InterestRow(row: InterestPlan, today: String, open: () -> Unit) {
    val income = row.side == "asset"
    val sum = money(row.payment ?: row.interest, true, currency = row.account.currency)
    Row(Modifier.fillMaxWidth().clickable(onClick = open).heightIn(min = 56.dp).padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(stringResource(interestName(row)))
            Text(stringResource(S.ec_plans_from_account).replace("{{name}}", label(row.account.id)), color = Ink.fg3, fontSize = 13.sp)
        }
        Column(horizontalAlignment = Alignment.End) {
            Text((if (row.mode == "reminder") "" else if (income) "+" else "−") + sum,
                color = if (income) Ink.positiveInk else Ink.expenseInk)
            Text(if (row.date.take(4) == today.take(4)) dayMonth(row.date) else shortDate(row.date, true), color = Ink.fg3, fontSize = 13.sp)
        }
    }
}

// Наступившие напоминания над лентой: записать операцию или пропустить эту дату.
// Проценты и платежи из карточек счетов — такие же карточки, «Записать» открывает платеж. Ближайшие сверху
@Composable internal fun ReminderCards(book: Book, record: (Plan) -> Unit, skip: (Plan) -> Unit,
                                       recordInterest: (InterestPlan) -> Unit = {}, skipInterest: (InterestPlan) -> Unit = {}) {
    val today = java.time.LocalDate.now().toString()
    val cards = book.planned.filter { it.isDue(today) }.map { it.date to it } +
        interestPlans(book, today).filter { it.isDue(today) }.map { it.date to it }
    cards.sortedBy { it.first }.forEach { (date, row) ->
        val head = if (date == today) stringResource(S.ec_plans_due_today)
            else stringResource(S.ec_plans_due_on).replace("{{date}}", dayMonth(date))
        if (row is InterestPlan) {
            val sum = row.payment ?: row.interest
            ReminderCard(head, stringResource(interestName(row)), listOfNotNull(label(row.account.id), sum.takeIf { it > 0 }?.let {
                stringResource(S.ec_plans_about).replace("{{sum}}", money(it, true, currency = row.account.currency))
            }).joinToString(" · "), { recordInterest(row) }) { skipInterest(row) }
        } else {
            val plan = row as Plan
            val item = planItem(book, plan)
            val account = book.items.firstOrNull { it.id == if (item?.id == plan.sourceId) plan.targetId else plan.sourceId }
            ReminderCard(head, planName(book, plan), listOfNotNull(account?.let { label(it.id) },
                plan.amount.takeIf { it > 0 }?.let { money(it, true, currency = account?.currency ?: book.currency) }).joinToString(" · "),
                { record(plan) }) { skip(plan) }
        }
    }
}

@Composable private fun ReminderCard(head: String, name: String, sub: String, record: () -> Unit, skip: () -> Unit) {
    Column(Modifier.padding(horizontal = 12.dp, vertical = 6.dp).fillMaxWidth()
        .background(Ink.surface, androidx.compose.foundation.shape.RoundedCornerShape(16.dp)).padding(12.dp)) {
        Text(head, color = Ink.fg2, fontSize = 13.sp)
        Text(name, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium)
        Text(sub, color = Ink.fg3, fontSize = 13.sp)
        Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(skip) { Text(stringResource(S.ec_plans_skip)) }
            Button(record) { Text(stringResource(S.ec_plans_record)) }
        }
    }
}
