package org.evercoin.mobile

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.math.BigDecimal
import java.time.LocalDate
import java.util.UUID
import org.evercoin.mobile.R.string as S

// Экран счета, как AccountScreen.tsx: кредит и займ, кредитная карта, долги по именам, вклад, вложения.
// Открывается с главной; остальные счета открывают ленту

// Что экран просит у главной: назад, правка счета (null — нельзя, демо), лента счета, окно операции
// с готовыми полями (row — отметить платеж по графику), окно платежа, напоминание, долг в отдельный счет
internal class AccountActions(
    val back: () -> Unit,
    val edit: ((Item, Boolean) -> Unit)?,
    val feed: (String) -> Unit,
    val draft: (Entry, InterestPlan?) -> Unit,
    val pay: (InterestPlan) -> Unit,
    val remind: (Entry) -> Unit,
    val split: ((Item, Debtor) -> Unit)?,
)

private fun today() = LocalDate.now().toString()
private fun usable(book: Book, account: Item) = book.items.filter {
    it.kind == Kind.account && !it.archived && it.id != account.id && it.type != "loan" && it.currency == account.currency
}
// Счет для денег: выбранный в условиях или тот, с которого записывали последним
private fun walletOf(book: Book, account: Item, id: String?) =
    usable(book, account).firstOrNull { it.id == id } ?: lastAccount(book, account.currency, account.id)
private fun percentText(share: Long) = BigDecimal.valueOf(share, 2).stripTrailingZeros().toPlainString().replace('.', ',') + " %"
private fun sumText(value: Long) = if (value <= 0) "" else BigDecimal.valueOf(value, 2).stripTrailingZeros().toPlainString().replace('.', ',')
private fun sumOf(text: String) = if (text.isBlank()) 0L else cents(text.trim().replace(" ", "")) ?: -1L
private fun whole(value: Long, currency: String) = money(value, currency = currency)
private fun signed(value: Long, currency: String) = (if (value > 0) "+" else if (value < 0) "−" else "") + whole(kotlin.math.abs(value), currency)
private fun share(part: Long, all: Long) = (if (part > 0) "+" else if (part < 0) "−" else "") +
    percentText(Math.round(kotlin.math.abs(part).toDouble() / (if (all == 0L) 1 else all) * 1000) * 10)
private fun interestOf(account: Item) = interestJson(account)
private fun rateText(account: Item, per: String): String {
    val rate = interestOf(account)?.optInt("rate") ?: 0
    val unit = termsJson(account).textOr("rateUnit")
    return percentText(Math.round(rate.toDouble() / (if (unit == "month") 12 else if (unit == "day") 365 else 1))) + " " + per
}
@Composable private fun perText(account: Item) = stringResource(when (termsJson(account).textOr("rateUnit")) {
    "month" -> S.ec_acc_per_month; "day" -> S.ec_acc_per_day; else -> S.ec_acc_per_year })
@Composable private fun t(id: Int, vararg pairs: Pair<String, String>) =
    pairs.fold(stringResource(id)) { text, (key, value) -> text.replace("{{$key}}", value) }
@Composable private fun fullDay(date: String) = dayMonth(date) + " " + date.take(4)
@Composable private fun shortDay(date: String) =
    date.substring(8).toInt().toString() + " " + stringResource(S.ec_format_months_short).split(",")[date.substring(5, 7).toInt() - 1]

@Composable internal fun AccountScreen(session: MobileSession, book: Book, account: Item, actions: AccountActions) {
    val view = termsJson(account).textOr("view")
    when {
        view == "debts" -> DebtsScreen(session, book, account, actions)
        view == "credit-card" -> CardScreen(book, account, actions)
        account.type == "investment" && termsJson(account).number("put") != null -> InvestScreen(session, book, account, actions)
        account.type == "loan" -> CreditScreen(session, book, account, actions)
        else -> DepositScreen(session, book, account, actions)
    }
}

// ---------- части экрана ----------

@Composable private fun Shell(account: Item, actions: AccountActions, buttons: List<Pair<String, () -> Unit>>, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().background(Ink.surface)) {
        Row(Modifier.fillMaxWidth().background(Ink.accent), verticalAlignment = Alignment.CenterVertically) {
            IconButton(actions.back) { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, stringResource(S.ec_common_back), tint = Ink.accentFg) }
            Text(label(account.id), Modifier.weight(1f).padding(vertical = 14.dp).semantics { heading() }, color = Ink.accentFg, fontSize = 20.sp, maxLines = 1)
            actions.edit?.let { edit ->
                IconButton({ edit(account, false) }) { Icon(Icons.Outlined.Edit, stringResource(S.ec_acc_screen_edit), tint = Ink.accentFg) }
            }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(bottom = 12.dp), content = content)
        if (buttons.isNotEmpty()) Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            buttons.forEachIndexed { index, (name, click) ->
                if (index == 0) Button(click, Modifier.weight(1f).heightIn(min = 48.dp)) { Text(name, textAlign = TextAlign.Center) }
                else OutlinedButton(click, Modifier.weight(1f).heightIn(min = 48.dp)) { Text(name, textAlign = TextAlign.Center) }
            }
        }
    }
}

@Composable private fun Meter(share: Double, debt: Boolean) {
    val part = maxOf(if (share > 0) 0.01 else 0.0, minOf(share, 1.0)).toFloat()
    Box(Modifier.padding(top = 10.dp).fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp)).background(Ink.surface2)) {
        if (part > 0) Box(Modifier.fillMaxWidth(part).fillMaxHeight().background(if (debt) Ink.expense else Ink.accent))
    }
}

@Composable private fun Hero(label: String, value: String, sub: String? = null, subColor: Color = Ink.fg2, share: Double? = null,
                             debt: Boolean = false, left: String? = null, right: String? = null) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 14.dp)) {
        Text(label, color = Ink.fg2, fontSize = 13.sp)
        Text(value, color = Ink.fg, fontSize = 30.sp, fontWeight = FontWeight.Medium)
        sub?.let { Text(it, color = subColor, fontSize = 14.sp) }
        share?.let { Meter(it, debt) }
        if (left != null || right != null) Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
            Text(left.orEmpty(), Modifier.weight(1f), color = Ink.fg2, fontSize = 13.sp)
            Text(right.orEmpty(), color = Ink.fg2, fontSize = 13.sp)
        }
    }
}

// Ближайший платеж или начисление: заголовок, пояснения и сумма справа
@Composable private fun Next(title: String, sum: String, lines: List<String>) {
    Row(Modifier.padding(horizontal = 12.dp, vertical = 4.dp).fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Ink.infoSoft)
        .padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, color = Ink.fg)
            lines.forEach { Text(it, color = Ink.fg2, fontSize = 13.sp) }
        }
        Text(sum, Modifier.padding(start = 8.dp), color = Ink.fg, fontWeight = FontWeight.Medium)
    }
}

@Composable private fun Facts(rows: List<Pair<String, String>>) {
    if (rows.isEmpty()) return
    Group {
        rows.forEach { (key, value) ->
            Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp)) {
                Text(key, Modifier.weight(1f), color = Ink.fg2)
                Text(value, color = Ink.fg, textAlign = TextAlign.End)
            }
        }
    }
}

@Composable private fun AllOps(account: Item, actions: AccountActions) =
    Line(stringResource(S.ec_acc_screen_all_ops), stringResource(S.ec_acc_screen_all_ops_sub)) { actions.feed(account.id) }

// Сумма в окне: подпись слева, поле справа
@Composable private fun SumField(label: String, sub: String?, value: String, sign: String, change: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(label)
            sub?.let { Text(it, color = Ink.fg3, fontSize = 13.sp) }
        }
        OutlinedTextField(value, { next -> change(next.filter { it.isDigit() || it == ',' || it == '.' }.replace('.', ',')) },
            Modifier.width(160.dp).semantics { contentDescription = label }, placeholder = { Text("0") }, suffix = { Text(sign) },
            singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
    }
}

@Composable private fun SheetActions(close: () -> Unit, label: String, cancel: String = stringResource(S.ec_common_cancel), save: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(close, Modifier.weight(1f).heightIn(min = 48.dp)) { Text(cancel) }
        Button(save, Modifier.weight(1f).heightIn(min = 48.dp)) { Text(label) }
    }
}

// Окно поверх экрана счета; пока сохраняется — не закрывается
@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun Sheet(session: MobileSession, close: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    ModalBottomSheet(onDismissRequest = { if (!session.busy) close() }, sheetState = rememberModalBottomSheetState(true)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            content()
            session.message?.let { Text(stringResource(it), color = Ink.expenseInk, fontSize = 13.sp) }
        }
    }
}

// Выбор статьи или счета: строка — название, у выбранной галочка
@Composable private fun Picks(title: String, options: List<Item>, value: String?, pick: (Item) -> Unit) {
    Text(title, fontSize = 20.sp)
    options.forEach { option ->
        Row(Modifier.fillMaxWidth().clickable { pick(option) }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(label(option.id), Modifier.weight(1f))
            if (option.id == value) Text("✓", color = Ink.accent)
        }
    }
}

// Статья расхода для потери: «Прочее», если она есть; иначе выберет человек
private fun lossTiles(book: Book) = book.items.filter { it.kind == Kind.expense && !it.archived && it.role != "loan-interest" }
@Composable private fun spareTile(tiles: List<Item>): Item? {
    val names = tiles.associateWith { label(it.id) }
    return tiles.firstOrNull { Regex("проч|друг|other|misc", RegexOption.IGNORE_CASE).containsMatchIn(names.getValue(it)) }
}

// ---------- кредит и займ ----------

@Composable private fun CreditScreen(session: MobileSession, book: Book, account: Item, actions: AccountActions) {
    var open by remember { mutableStateOf("") }
    val currency = account.currency
    fun sum(value: Long) = whole(value, currency)
    val lent = isLent(account)
    val plan = remember(book, account) { planOf(book, account) }
    val left = maxOf((if (lent) 1 else -1) * balanceOn(book, account), 0)
    val terms = termsJson(account)
    val all = maxOf(terms.number("sum") ?: left, left)
    val row = remember(book, account) { interestPlan(book, account) }
    val wallet = walletOf(book, account, interestOf(account)?.textOr("payFromId"))
    val scheduled = isScheduled(termsOf(account))
    val method = terms.textOr("method")
    if (open == "schedule" && plan != null) return SchedulePage(plan, false, currency) { open = "" }
    val coming = plan?.rows?.drop(plan.passed).orEmpty()
    val past = plan?.rows?.take(plan.passed).orEmpty()
    val last = coming.lastOrNull()
    fun transfer() = actions.draft(if (lent) Entry(account.id, wallet?.id.orEmpty(), 0, today()) else Entry(wallet?.id.orEmpty(), account.id, 0, today()), null)
    val early: () -> Unit = { if (scheduled && (method == "annuity" || method == "diff")) open = "early" else transfer() }
    val facts = mutableListOf<Pair<String, String>>()
    terms.textOr("who")?.let { facts += stringResource(if (lent) S.ec_acc_screen_who_owes else S.ec_acc_screen_who_lent) to it }
    if ((interestOf(account)?.optInt("rate") ?: 0) > 0) facts += stringResource(S.ec_acc_screen_rate) to rateText(account, perText(account))
    // Платеж меньше процентов: долг не кончится, срок и переплату не показать
    val ends = last != null && last.left == 0L
    if (scheduled && left > 0 && ends) {
        if (plan!!.rows.size > 1) facts += stringResource(S.ec_acc_screen_pays_left) to t(S.ec_acc_of_count, "left" to coming.size.toString(), "all" to plan.rows.size.toString())
        facts += stringResource(S.ec_acc_screen_closes) to fullDay(last.date)
    }
    val got = totalOf(past, "interest")
    val will = if (scheduled && ends) totalOf(coming, "interest") else 0
    if (got > 0) facts += stringResource(if (lent) S.ec_acc_screen_got_interest else S.ec_acc_screen_paid_interest) to sum(got)
    if (will > 0 && left > 0) facts += stringResource(if (lent) S.ec_acc_screen_will_interest else S.ec_acc_screen_left_interest) to sum(will)
    val buttons = mutableListOf<Pair<String, () -> Unit>>()
    if (left > 0 && row != null && scheduled) buttons += stringResource(if (lent) S.ec_acc_screen_came else S.ec_acc_screen_pay) to { actions.pay(row.copy(payer = row.payer ?: wallet)) }
    if (left > 0) buttons += stringResource(if (lent) S.ec_acc_screen_came_early else if (method == "annuity" || method == "diff") S.ec_acc_screen_early else S.ec_acc_screen_pay_part) to early
    val bullet = method == "interest" && plan != null && plan.passed > 0
    Shell(account, actions, buttons) {
        Hero(stringResource(if (lent) S.ec_acc_screen_owed_to_you else S.ec_acc_screen_left_to_pay), sum(left),
            share = if (bullet) plan.passed.toDouble() / plan.rows.size else if (all > 0) (all - left).toDouble() / all else 1.0,
            left = if (left == 0L) stringResource(S.ec_acc_screen_done)
                else if (bullet) t(S.ec_acc_screen_passed, "done" to plan.passed.toString(), "all" to plan.rows.size.toString())
                else t(if (lent) S.ec_acc_screen_returned else S.ec_acc_screen_paid, "sum" to sum(all - left)),
            right = if (bullet && last != null) t(S.ec_acc_screen_till, "date" to fullDay(last.date)) else t(S.ec_acc_screen_of, "sum" to sum(all)))
        if (left > 0 && row != null) {
            val lines = mutableListOf<String>()
            if (row.interest > 0) lines += if (row.principal > 0) t(S.ec_acc_screen_parts, "interest" to sum(row.interest), "principal" to sum(row.principal))
                else stringResource(if (scheduled) S.ec_acc_screen_only_interest else S.ec_acc_grows_debt)
            lines += whenText(row, lent)
            Next(t(if (lent) S.ec_acc_screen_wait_on else S.ec_acc_screen_pay_on, "date" to dayMonth(row.date)), sum(row.payment ?: row.interest), lines)
        }
        Facts(facts)
        Group {
            if (plan != null && scheduled && left > 0 && plan.rows.size > 1)
                Line(stringResource(S.ec_acc_schedule_title), stringResource(if (lent) S.ec_acc_screen_schedule_lent_sub else S.ec_acc_screen_schedule_sub)) { open = "schedule" }
            AllOps(account, actions)
            if (lent && left > 0) Line(stringResource(S.ec_acc_screen_lost), stringResource(S.ec_acc_screen_lost_sub)) { open = "lost" }
        }
    }
    if (open == "early" && plan != null) EarlySheet(session, book, account, plan, wallet) { open = "" }
    if (open == "lost") LostSheet(session, book, account, left, actions) { open = "" }
}

@Composable private fun whenText(row: InterestPlan, into: Boolean): String {
    if (row.mode == "reminder") return stringResource(if (row.date < today()) S.ec_acc_screen_late else S.ec_acc_screen_manual)
    val to = row.payer ?: row.payout ?: row.account
    return t(if (into) S.ec_acc_screen_auto_to else S.ec_acc_screen_auto, "name" to label(to.id))
}

// Сумма сверх платежа: меньше срок или меньше платеж, сразу с экономией
@Composable private fun EarlySheet(session: MobileSession, book: Book, account: Item, plan: AccountPlan, wallet: Item?, close: () -> Unit) {
    var text by remember { mutableStateOf("") }
    var pick by remember { mutableStateOf("shorter") }
    val id = remember { UUID.randomUUID().toString() }
    val currency = account.currency
    fun sum(value: Long) = whole(value, currency)
    val lent = isLent(account)
    val extra = maxOf(sumOf(text), 0)
    val left = plan.left
    val all = extra >= left
    val made = remember(extra, book) {
        val rule = ruleOf(account)
        if (extra > 0 && !all && rule != null) prepay(account, book.entries, rule, termsOf(account), sideOf(account), extra, today()) else null
    }
    val was = interestOf(account)?.number("payment") ?: 0
    var error by remember { mutableStateOf(false) }
    @Composable fun gain(value: Long) = if (value > 0) t(if (lent) S.ec_acc_early_earn else S.ec_acc_early_save, "sum" to sum(value)) else ""
    Sheet(session, close) {
        Text(stringResource(S.ec_acc_early_title), fontSize = 20.sp)
        SumField(stringResource(S.ec_acc_early_sum), wallet?.let { t(if (lent) S.ec_acc_early_to else S.ec_acc_early_from, "name" to label(it.id)) },
            text, sign(currency)) { text = it; error = false }
        if (made != null) {
            Choice(stringResource(S.ec_acc_early_shorter), listOf(t(S.ec_acc_early_shorter_sub, "payment" to sum(was), "date" to fullDay(made.until ?: today())),
                gain(made.shorterSaved)).filter { it.isNotEmpty() }.joinToString("\n"), pick == "shorter") { pick = "shorter" }
            // Срока нет — уменьшать платеж не от чего
            if (interestOf(account)?.textOr("until") != null)
                Choice(stringResource(S.ec_acc_early_lighter), listOf(t(S.ec_acc_early_lighter_sub, "payment" to sum(made.payment), "was" to sum(was),
                    "date" to fullDay(made.lighter.lastOrNull()?.date ?: today())), gain(made.lighterSaved)).filter { it.isNotEmpty() }.joinToString("\n"),
                    pick == "lighter") { pick = "lighter" }
        }
        Text(stringResource(if (all && left > 0 && extra == left) S.ec_acc_early_all else S.ec_acc_early_hint), color = Ink.fg2, fontSize = 13.sp)
        if (error) Text(t(S.ec_acc_error_sum, "max" to sum(left)), color = Ink.expenseInk, fontSize = 13.sp)
        SheetActions(close, stringResource(S.ec_plans_record)) {
            if (wallet == null || extra !in 1..MAX_CENTS || extra > left || sumOf(text) < 0) { error = true; return@SheetActions }
            val debt = sideOf(account) == "debt"
            val entry = Entry(if (debt) wallet.id else account.id, if (debt) account.id else wallet.id, extra, today(), id = id)
            session.prepaid(account, entry, if (pick == "lighter") made?.payment else null, close)
        }
    }
}

// Деньги не вернут: остаток — расход, счет — в архив
@Composable private fun LostSheet(session: MobileSession, book: Book, account: Item, sum: Long, actions: AccountActions, close: () -> Unit) {
    val tiles = lossTiles(book)
    val spare = spareTile(tiles)
    var tile by remember { mutableStateOf(spare) }
    var picking by remember { mutableStateOf(false) }
    val id = remember { UUID.randomUUID().toString() }
    Sheet(session, close) {
        if (picking) {
            Picks(stringResource(S.ec_acc_lost_sheet_tile), tiles, tile?.id) { tile = it; picking = false }
            return@Sheet
        }
        Text(stringResource(S.ec_acc_lost_sheet_title), fontSize = 20.sp)
        Text(t(S.ec_acc_lost_sheet_text, "sum" to whole(sum, account.currency)), color = Ink.fg2)
        Line(stringResource(S.ec_acc_lost_sheet_tile), value = tile?.let { label(it.id) } ?: stringResource(S.ec_acc_not_set)) { picking = true }
        SheetActions(close, stringResource(S.ec_plans_record)) {
            val chosen = tile ?: run { picking = true; return@SheetActions }
            session.writeOff(account, chosen.id, sum, id) { close(); actions.back() }
        }
    }
}

// ---------- график ----------

// Экран «График платежей» или «График начислений»: сверху ближайший платеж, сколько осталось и когда закроется
@Composable private fun SchedulePage(plan: AccountPlan, saving: Boolean, currency: String, back: () -> Unit) {
    androidx.activity.compose.BackHandler(onBack = back)
    val rows = plan.rows
    val next = rows.getOrNull(plan.passed) ?: rows.lastOrNull() ?: return
    val last = rows.last()
    Column(Modifier.fillMaxSize().background(Ink.surface)) {
        Row(Modifier.fillMaxWidth().background(Ink.accent), verticalAlignment = Alignment.CenterVertically) {
            IconButton(back) { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, stringResource(S.ec_common_back), tint = Ink.accentFg) }
            Text(stringResource(if (saving) S.ec_acc_schedule_accruals else S.ec_acc_schedule_title), Modifier.padding(vertical = 14.dp).semantics { heading() },
                color = Ink.accentFg, fontSize = 20.sp)
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(12.dp)) {
            Row(Modifier.fillMaxWidth()) {
                listOf(stringResource(if (saving) S.ec_acc_schedule_interest else S.ec_acc_schedule_pay) to whole(next.pay, currency),
                    stringResource(S.ec_acc_schedule_rest) to t(S.ec_acc_of_count, "left" to (rows.size - plan.passed).toString(), "all" to rows.size.toString()),
                    stringResource(if (saving) S.ec_acc_schedule_ends else S.ec_acc_schedule_closes) to shortDay(last.date) + " " + last.date.take(4)
                ).forEach { (name, value) ->
                    Column(Modifier.weight(1f)) {
                        Text(name, color = Ink.fg2, fontSize = 12.sp)
                        Text(value, fontWeight = FontWeight.Medium)
                    }
                }
            }
            if (!saving && rows.size > 1) PayChart(rows, plan.passed)
            PayTable(rows, plan.passed, saving)
        }
    }
}

// Столбик — платеж: снизу долг, сверху проценты. Прошлые бледнее
@Composable private fun PayChart(rows: List<PayRow>, passed: Int) {
    val description = stringResource(S.ec_acc_chart_label)
    Text(stringResource(S.ec_acc_chart_title), Modifier.padding(top = 16.dp), fontWeight = FontWeight.Medium)
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("■ " + stringResource(S.ec_acc_chart_interest), color = Ink.account, fontSize = 12.sp)
        Text("■ " + stringResource(S.ec_acc_chart_debt), color = Ink.accent, fontSize = 12.sp)
    }
    val top = maxOf(rows.maxOf { it.pay }, 1)
    Canvas(Modifier.fillMaxWidth().height(96.dp).padding(top = 6.dp).semantics { contentDescription = description }) {
        val slot = size.width / rows.size
        val gap = if (slot > 5) 2f else slot * 0.3f
        rows.forEachIndexed { index, row ->
            val alpha = if (index < passed) 0.36f else 1f
            val debt = row.principal.toFloat() / top * size.height
            val interest = row.interest.toFloat() / top * size.height
            val x = index * slot + gap / 2
            drawRect(Ink.accent.copy(alpha = alpha), Offset(x, size.height - debt), Size(slot - gap, debt))
            drawRect(Ink.account.copy(alpha = alpha), Offset(x, size.height - debt - interest), Size(slot - gap, interest))
        }
    }
}

// Дата, платеж, проценты, в долг и остаток; у вклада — дата, проценты и сколько на вкладе
@Composable private fun PayTable(rows: List<PayRow>, passed: Int, saving: Boolean) {
    val heads = if (saving) listOf(S.ec_acc_schedule_date, S.ec_acc_schedule_interest, S.ec_acc_schedule_on_deposit)
        else listOf(S.ec_acc_schedule_date, S.ec_acc_schedule_pay, S.ec_acc_schedule_interest, S.ec_acc_schedule_principal, S.ec_acc_schedule_left)
    fun bare(value: Long) = java.text.NumberFormat.getIntegerInstance(java.util.Locale.forLanguageTag("ru")).format(Math.round(value / 100.0))
    Column(Modifier.padding(top = 12.dp)) {
        Row(Modifier.fillMaxWidth().padding(vertical = 6.dp)) { heads.forEach { Text(stringResource(it), Modifier.weight(1f), color = Ink.fg2, fontSize = 12.sp) } }
        rows.forEachIndexed { index, row ->
            val year = row.date.take(4)
            if (index == 0 || rows[index - 1].date.take(4) != year) Text(year, Modifier.padding(top = 8.dp), color = Ink.fg3, fontSize = 12.sp)
            val cells = if (saving) listOf(row.interest, row.left) else listOf(row.pay, row.interest, row.principal, row.left)
            Row(Modifier.fillMaxWidth().background(if (index == passed) Ink.accentSoft else Color.Transparent).padding(vertical = 5.dp)) {
                val ink = if (index < passed) Ink.fg3 else Ink.fg
                Text(shortDay(row.date), Modifier.weight(1f), color = ink, fontSize = 13.sp)
                cells.forEach { Text(bare(it), Modifier.weight(1f), color = ink, fontSize = 13.sp) }
            }
        }
    }
}

// ---------- кредитная карта ----------

@Composable private fun CardScreen(book: Book, account: Item, actions: AccountActions) {
    val currency = account.currency
    fun sum(value: Long) = whole(value, currency)
    val terms = termsJson(account)
    val limit = terms.number("limit") ?: 0
    val grace = terms.number("grace")?.toInt()
    val monthStart = terms.number("monthStart")?.toInt() ?: 1
    val minShare = terms.number("minShare")?.toInt()
    val cardRate = terms.number("cardRate")?.toInt()
    val today = today()
    val balance = balanceOn(book, account)
    val debt = maxOf(-balance, 0)
    val row = remember(book, account) { interestPlan(book, account) }
    val until = row?.date ?: if (account.interest == null) graceEnd(grace, monthStart, today) else null
    val due = if (until != null && grace != null) cardDue(account, book.entries, monthStart, until, today) else 0
    val low = if (minShare != null) minOf(minPayment(debt, minShare), debt) else 0
    val month = if (cardRate != null && cardRate > 0 && debt > 0) interestFor(account.id, -debt, emptyList(), cardRate, "debt", today, plusDays(today, 30)) else 0
    val wallet = walletOf(book, account, interestOf(account)?.textOr("payFromId"))
    val facts = mutableListOf<Pair<String, String>>()
    if (grace != null) facts += stringResource(S.ec_acc_card_grace) to plural("acc.card.graceDays", grace)
    if (cardRate != null && cardRate > 0) facts += stringResource(S.ec_acc_screen_rate) to t(S.ec_acc_card_rate_year, "rate" to percentText(cardRate.toLong()))
    if (interestOf(account)?.textOr("payFromId") != null && wallet != null) facts += stringResource(S.ec_acc_pay_from) to label(wallet.id)
    val buttons = mutableListOf<Pair<String, () -> Unit>>()
    if (debt > 0) buttons += stringResource(S.ec_acc_screen_pay_off) to { actions.draft(Entry(wallet?.id.orEmpty(), account.id, if (due > 0) due else debt, today), row) }
    buttons += stringResource(S.ec_acc_screen_all_ops) to { actions.feed(account.id) }
    Shell(account, actions, buttons) {
        Hero(stringResource(S.ec_acc_card_free), sum(cardFree(limit, balance)), share = usedShare(maxOf(limit, 1), balance), debt = true,
            left = if (debt > 0) t(S.ec_acc_card_debt_now, "sum" to sum(debt)) else stringResource(S.ec_acc_card_no_debt),
            right = t(S.ec_acc_card_limit_of, "sum" to sum(limit)))
        if (due > 0 && until != null) Next(stringResource(S.ec_acc_card_no_interest), sum(due),
            listOf(t(S.ec_acc_card_put_till, "date" to dayMonth(until))) +
                if (until >= today) listOf(plural("acc.card.daysLeft", daysBetween(today, until))) else emptyList())
        if (debt > 0 && (low > 0 || month > 0)) Group {
            if (low > 0) Line(stringResource(S.ec_acc_card_min),
                if (row != null) t(S.ec_acc_card_min_sub, "date" to dayMonth(row.date), "share" to percentText(minShare!!.toLong()))
                else t(S.ec_acc_card_min_sub_no_day, "share" to percentText(minShare!!.toLong())), sum(low))
            if (month > 0) Line(stringResource(S.ec_acc_card_if_not), stringResource(S.ec_acc_card_if_not_sub), sum(month))
        }
        Facts(facts)
    }
}

// ---------- вклад ----------

@Composable private fun DepositScreen(session: MobileSession, book: Book, account: Item, actions: AccountActions) {
    val currency = account.currency
    fun sum(value: Long) = whole(value, currency)
    val own = interestOf(account)
    val until = own?.textOr("until")
    val today = today()
    val balance = balanceOn(book, account)
    val ended = until != null && until <= today && balance > 0
    var open by remember { mutableStateOf(if (ended) "end" else "") }
    val plan = remember(book, account) { planOf(book, account) }
    val row = remember(book, account) { interestPlan(book, account) }
    var walletId by remember { mutableStateOf<String?>(null) }
    val wallet = walletOf(book, account, walletId ?: own?.textOr("payoutId"))
    if (open == "schedule" && plan != null) return SchedulePage(plan, true, currency) { open = "" }
    val past = plan?.rows?.take(plan.passed).orEmpty()
    val coming = plan?.rows?.drop(plan.passed).orEmpty()
    val inside = own?.textOr("payoutId") == null
    val earned = if (inside) minOf(totalOf(past, "interest"), maxOf(balance, 0)) else 0
    val will = totalOf(coming, "interest")
    val facts = mutableListOf<Pair<String, String>>()
    if (own != null) facts += stringResource(S.ec_acc_screen_rate) to rateText(account, perText(account))
    if (until != null && will > 0) {
        facts += stringResource(S.ec_acc_deposit_left) to sum(will)
        facts += stringResource(S.ec_acc_deposit_take_end) to sum(balance + if (inside) will else 0)
    } else if (until == null && coming.isNotEmpty()) facts += stringResource(S.ec_acc_deposit_year) to sum(totalOf(coming.take(12), "interest"))
    val start = termsJson(account).textOr("start")
    val elapsed = if (start != null && until != null)
        minOf(maxOf(daysBetween(start, today).toDouble() / maxOf(daysBetween(start, until), 1), 0.0), 1.0) else null
    val buttons = if (ended) listOf(stringResource(S.ec_acc_screen_ended) to { open = "end" })
        else listOf(stringResource(S.ec_acc_screen_top_up) to { actions.draft(Entry(wallet?.id.orEmpty(), account.id, 0, today), null) },
            if (until != null && balance > 0) stringResource(S.ec_acc_screen_close_early) to { open = "close" }
            else stringResource(S.ec_acc_screen_withdraw) to { actions.draft(Entry(account.id, wallet?.id.orEmpty(), 0, today), null) })
    Shell(account, actions, buttons) {
        Hero(stringResource(S.ec_acc_deposit_on), sum(balance), sub = if (earned > 0) t(S.ec_acc_deposit_earned, "sum" to sum(earned)) else null,
            share = elapsed, left = if (start != null && until != null) fullDay(start) else null,
            right = until?.let { t(S.ec_acc_screen_till, "date" to fullDay(it)) })
        if (row != null && !ended && row.interest > 0) Next(t(S.ec_acc_deposit_next, "date" to dayMonth(row.date)), "+" + sum(row.interest),
            listOf(if (row.mode == "reminder") stringResource(S.ec_acc_deposit_will_remind) else if (inside) stringResource(S.ec_acc_deposit_grows)
                else t(S.ec_acc_deposit_goes, "name" to (row.payout?.let { label(it.id) } ?: ""))))
        Facts(facts)
        Group {
            if (plan != null && plan.rows.size > 13) Line(stringResource(S.ec_acc_schedule_accruals), stringResource(S.ec_acc_screen_accruals_sub)) { open = "schedule" }
            AllOps(account, actions)
        }
        if (plan != null && plan.rows.isNotEmpty() && plan.rows.size <= 13) Box(Modifier.padding(horizontal = 12.dp)) { PayTable(plan.rows, plan.passed, true) }
    }
    if (open == "end") EndSheet(session, book, account, balance, earned, wallet, actions, { walletId = it }) { open = "" }
    if (open == "close" && wallet != null) CloseSheet(session, book, account, balance, wallet, actions) { open = "" }
}

// Вклад закончился: перевести на счет, продлить или оставить без процентов
@Composable private fun EndSheet(session: MobileSession, book: Book, account: Item, balance: Long, earned: Long, wallet: Item?,
                                 actions: AccountActions, choose: (String) -> Unit, close: () -> Unit) {
    var pick by remember { mutableStateOf(if (wallet != null) "move" else "extend") }
    var picking by remember { mutableStateOf(false) }
    val currency = account.currency
    val name = label(account.id)
    Sheet(session, close) {
        if (picking) {
            Picks(stringResource(S.ec_acc_end_move), usable(book, account), wallet?.id) { choose(it.id); picking = false }
            return@Sheet
        }
        Text(stringResource(S.ec_acc_end_title), fontSize = 20.sp)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(name)
                if (earned > 0) Text(t(S.ec_acc_end_inner, "sum" to whole(earned, currency)), color = Ink.fg3, fontSize = 13.sp)
            }
            Text(whole(balance, currency), fontWeight = FontWeight.Medium)
        }
        if (wallet != null) Choice(stringResource(S.ec_acc_end_move), t(S.ec_acc_end_move_sub, "name" to label(wallet.id)), pick == "move") { pick = "move" }
        if (actions.edit != null) Choice(stringResource(S.ec_acc_end_extend), stringResource(S.ec_acc_end_extend_sub), pick == "extend") { pick = "extend" }
        Choice(stringResource(S.ec_acc_end_keep), stringResource(S.ec_acc_end_keep_sub), pick == "keep") { pick = "keep" }
        if (pick == "move" && usable(book, account).size > 1) TextButton({ picking = true }) { Text(stringResource(S.ec_acc_pay_other)) }
        SheetActions(close, stringResource(S.ec_common_done), stringResource(S.ec_acc_end_later)) {
            when (pick) {
                "extend" -> { close(); actions.edit?.invoke(extended(book, account), true) }
                "move" -> wallet?.let { session.closeAccount(account, it, name) { close(); actions.back() } }
                else -> session.dropInterest(account) { close(); actions.back() }
            }
        }
    }
}

// Вклад на новый срок: карточка с сегодняшней датой и нынешней суммой
private fun extended(book: Book, account: Item): Item {
    val today = today()
    val terms = termsJson(account).put("start", today).put("sum", balanceOn(book, account, today))
    val interest = interestOf(account)?.apply { remove("last"); put("since", today) }
    return account.copy(terms = terms.toString(), interest = interest?.toString())
}

// Закрыли раньше срока: банк вернул меньше, чем на вкладе
@Composable private fun CloseSheet(session: MobileSession, book: Book, account: Item, balance: Long, wallet: Item, actions: AccountActions, close: () -> Unit) {
    val currency = account.currency
    var text by remember { mutableStateOf(sumText(balance)) }
    val tiles = lossTiles(book)
    val spare = spareTile(tiles)
    var tile by remember { mutableStateOf(spare) }
    var picking by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val id = remember { UUID.randomUUID().toString() }
    val back = sumOf(text)
    val lost = balance - back
    val name = label(account.id)
    val over = stringResource(S.ec_acc_close_over)
    val wrong = t(S.ec_acc_error_sum, "max" to whole(balance, currency))
    Sheet(session, close) {
        if (picking) {
            Picks(stringResource(S.ec_acc_close_tile), tiles, tile?.id) { tile = it; picking = false }
            return@Sheet
        }
        Text(stringResource(S.ec_acc_close_title), fontSize = 20.sp)
        SumField(stringResource(S.ec_acc_close_back), t(S.ec_acc_close_to, "name" to label(wallet.id)), text, sign(currency)) { text = it; error = null }
        Facts(listOf(stringResource(S.ec_acc_close_now) to whole(balance, currency), stringResource(S.ec_acc_close_lost) to whole(maxOf(lost, 0), currency)))
        if (lost > 0) Line(stringResource(S.ec_acc_close_tile), value = tile?.let { label(it.id) } ?: stringResource(S.ec_acc_not_set)) { picking = true }
        Text(t(if (lost > 0) S.ec_acc_close_note else S.ec_acc_close_note_even, "sum" to whole(maxOf(back, 0), currency)), color = Ink.fg2, fontSize = 13.sp)
        error?.let { Text(it, color = Ink.expenseInk, fontSize = 13.sp) }
        SheetActions(close, stringResource(S.ec_acc_close_save)) {
            if (lost < 0) { error = over; return@SheetActions }
            if (back !in 1..MAX_CENTS) { error = wrong; return@SheetActions }
            if (lost > 0 && tile == null) { picking = true; return@SheetActions }
            session.closeEarly(account, wallet, tile?.id, lost, id, name) { close(); actions.back() }
        }
    }
}

// ---------- вложения ----------

@Composable private fun InvestScreen(session: MobileSession, book: Book, account: Item, actions: AccountActions) {
    var open by remember { mutableStateOf(false) }
    val currency = account.currency
    fun sum(value: Long) = whole(value, currency)
    val now = balanceOn(book, account)
    val put = putOf(book, account, today())
    val profit = now - put
    val terms = termsJson(account)
    val papers = papersOf(account)
    val cash = if (papers.isNotEmpty()) now - papers.sumOf { it.now } else 0
    val wallet = lastAccount(book, currency, account.id)
    val pays = usable(book, account).firstOrNull { it.id == terms.textOr("dividendsId") } ?: account
    val got = dividendsOf(book, account)
    val row = remember(book, account) { interestPlan(book, account) }
    val incomes = book.active.filter { it.kind == Kind.income && it.role != "growth" }
    val incomeNames = incomes.associateWith { label(it.id) }
    val source = incomes.firstOrNull { Regex("дивид|купон|divid|coupon", RegexOption.IGNORE_CASE).containsMatchIn(incomeNames.getValue(it)) }
        ?: incomes.firstOrNull { it.role == "interest" } ?: incomes.firstOrNull()
    Shell(account, actions, listOf(stringResource(S.ec_acc_invest_update) to { open = true },
        stringResource(S.ec_acc_screen_top_up) to { actions.draft(Entry(wallet?.id.orEmpty(), account.id, 0, today()), null) })) {
        Hero(stringResource(S.ec_acc_invest_worth), sum(now),
            sub = if (put > 0) t(S.ec_acc_invest_to_sum, "profit" to signed(profit, currency), "put" to sum(put), "share" to share(profit, put)) else null,
            subColor = if (profit > 0) Ink.positiveInk else Ink.fg2)
        ValueChart(remember(book, account) { valueYear(book, account) }, currency)
        if (papers.isNotEmpty()) Group {
            papers.forEach { paper ->
                Line(paper.name, t(S.ec_acc_invest_paper_sub, "sum" to sum(paper.put)),
                    sum(paper.now) + if (paper.put > 0) "\n" + share(paper.now - paper.put, paper.put) else "")
            }
            if (cash > 0) Line(stringResource(S.ec_acc_invest_cash), stringResource(S.ec_acc_invest_cash_sub), sum(cash))
        }
        if (row != null && row.interest > 0) Next(t(S.ec_acc_deposit_next, "date" to dayMonth(row.date)), "+" + sum(row.interest),
            listOf(if (row.mode == "reminder") stringResource(S.ec_acc_deposit_will_remind) else t(S.ec_acc_deposit_goes, "name" to label((row.payout ?: account).id))))
        Facts(listOf(stringResource(S.ec_acc_invest_got_year) to sum(got),
            stringResource(S.ec_acc_invest_updated) to (terms.textOr("valued")?.let { fullDay(it) } ?: stringResource(S.ec_acc_invest_never))))
        Group {
            Line(stringResource(S.ec_acc_invest_add_dividends), t(S.ec_acc_invest_add_dividends_sub, "name" to label(pays.id))) {
                actions.draft(Entry(source?.id.orEmpty(), pays.id, 0, today(), forId = account.id), null)
            }
            AllOps(account, actions)
        }
    }
    if (open) ValueSheet(session, account, now) { open = false }
}

// Стоимость — линия, вложено — ступенька для сравнения, за двенадцать месяцев
@Composable private fun ValueChart(rows: List<ValuePoint>, currency: String) {
    val all = rows.flatMap { listOf(it.now, it.put) }
    val low = all.min()
    val high = all.max()
    if (high == low) return
    val million = high >= 1_000_000_000
    val description = stringResource(S.ec_acc_invest_chart_label)
    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(t(if (million) S.ec_acc_invest_year_m else S.ec_acc_invest_year_k, "sign" to sign(currency)), Modifier.weight(1f), fontSize = 13.sp, fontWeight = FontWeight.Medium)
            Text("— " + stringResource(S.ec_acc_invest_value), color = Ink.income, fontSize = 12.sp)
            Text("— " + stringResource(S.ec_acc_invest_put_line), color = Ink.fg3, fontSize = 12.sp)
        }
        Canvas(Modifier.fillMaxWidth().height(120.dp).padding(top = 6.dp).semantics { contentDescription = description }) {
            fun x(index: Int) = index * size.width / (rows.size - 1)
            fun y(value: Long) = size.height - 4 - (value - low).toFloat() / (high - low) * (size.height - 12)
            val put = Path().apply {
                moveTo(x(0), y(rows[0].put))
                rows.forEachIndexed { index, row -> if (index > 0) { lineTo(x(index), y(rows[index - 1].put)); lineTo(x(index), y(row.put)) } }
            }
            drawPath(put, Ink.fg3, style = Stroke(width = 2f))
            val now = Path().apply { rows.forEachIndexed { index, row -> if (index == 0) moveTo(x(0), y(row.now)) else lineTo(x(index), y(row.now)) } }
            drawPath(now, Ink.income, style = Stroke(width = 4f))
            drawCircle(Ink.income, 8f, Offset(x(rows.size - 1), y(rows.last().now)))
        }
    }
}

// Сумма из приложения брокера: по каждой бумаге или одна на весь счет
@Composable private fun ValueSheet(session: MobileSession, account: Item, now: Long, close: () -> Unit) {
    val currency = account.currency
    val old = remember { papersOf(account) }
    var papers by remember { mutableStateOf(old.map { sumText(it.now) }) }
    // Пополнили, а бумаг еще не купили: остаток сверх бумаг — деньги на счете
    val cash = maxOf(now - old.sumOf { it.now }, 0)
    var total by remember { mutableStateOf(sumText(if (old.isNotEmpty()) cash else now)) }
    var error by remember { mutableStateOf(false) }
    val id = remember { UUID.randomUUID().toString() }
    val parts = papers.map { maxOf(sumOf(it), 0) }
    val value = parts.sum() + maxOf(sumOf(total), 0)
    val diff = value - now
    Sheet(session, close) {
        Text(stringResource(S.ec_acc_invest_update), fontSize = 20.sp)
        old.forEachIndexed { index, paper ->
            SumField(paper.name, t(S.ec_acc_invest_was, "sum" to whole(paper.now, currency)), papers[index], sign(currency)) { text ->
                papers = papers.toMutableList().also { it[index] = text }
                error = false
            }
        }
        if (old.isNotEmpty() && cash > 0) SumField(stringResource(S.ec_acc_invest_cash), t(S.ec_acc_invest_was, "sum" to whole(cash, currency)), total, sign(currency)) { total = it }
        if (old.isEmpty()) SumField(stringResource(S.ec_acc_invest_update_sum), t(S.ec_acc_invest_was, "sum" to whole(now, currency)), total, sign(currency)) {
            total = it
            error = false
        }
        Text(t(if (diff > 0) S.ec_acc_invest_up else if (diff < 0) S.ec_acc_invest_down else S.ec_acc_invest_same,
            "sum" to whole(value, currency), "diff" to whole(kotlin.math.abs(diff), currency)), color = Ink.fg2, fontSize = 13.sp)
        if (error) Text(t(S.ec_acc_error_sum, "max" to whole(MAX_CENTS, currency)), color = Ink.expenseInk, fontSize = 13.sp)
        SheetActions(close, stringResource(S.ec_plans_record)) {
            if ((papers + total).any { sumOf(it) < 0 } || value > MAX_CENTS) { error = true; return@SheetActions }
            session.updateValue(account, value, if (old.isEmpty()) null else old.mapIndexed { index, paper -> paper.copy(now = parts[index]) }, id, close)
        }
    }
}

// ---------- долги ----------

@Composable private fun DebtsScreen(session: MobileSession, book: Book, account: Item, actions: AccountActions) {
    var name by remember { mutableStateOf<String?>(null) }
    var closedOpen by remember { mutableStateOf(false) }
    val currency = account.currency
    fun sum(value: Long) = whole(value, currency)
    val people = remember(book, account) { peopleOf(book, account) }
    val totals = debtTotals(people, balanceOn(book, account))
    val wallet = lastAccount(book, currency, account.id)
    val person = people.firstOrNull { it.name == name }
    @Composable fun line(one: Debtor) = Line(one.name, if (one.sum != 0L) lastLine(account, one) else stringResource(S.ec_acc_debts_even),
        (if (one.sum < 0) "−" else "") + sum(kotlin.math.abs(one.sum))) { name = one.name }
    @Composable fun rest(positive: Boolean) {
        if (totals.rest != 0L && totals.rest > 0 == positive)
            Line(stringResource(S.ec_acc_debts_no_name), stringResource(S.ec_acc_debts_no_name_sub), (if (positive) "" else "−") + sum(kotlin.math.abs(totals.rest)))
    }
    Shell(account, actions, listOf(
        stringResource(S.ec_acc_debts_give) to { actions.draft(Entry(wallet?.id.orEmpty(), account.id, 0, today()), null) },
        stringResource(S.ec_acc_debts_take) to { actions.draft(Entry(account.id, wallet?.id.orEmpty(), 0, today()), null) })) {
        Row(Modifier.fillMaxWidth().padding(16.dp)) {
            Column(Modifier.weight(1f)) {
                Text(stringResource(S.ec_acc_debts_mine), color = Ink.fg2, fontSize = 13.sp)
                Text(sum(totals.mine), fontSize = 22.sp, fontWeight = FontWeight.Medium)
            }
            Column(Modifier.weight(1f)) {
                Text(stringResource(S.ec_acc_debts_theirs), color = Ink.fg2, fontSize = 13.sp)
                Text(sum(totals.theirs), fontSize = 22.sp, fontWeight = FontWeight.Medium, color = if (totals.theirs > 0) Ink.expenseInk else Ink.fg)
            }
        }
        if (totals.mine > 0) {
            Caption(stringResource(S.ec_acc_debts_mine))
            Group { people.filter { it.sum > 0 }.forEach { line(it) }; rest(true) }
        }
        if (totals.theirs > 0) {
            Caption(stringResource(S.ec_acc_debts_theirs))
            Group { people.filter { it.sum < 0 }.forEach { line(it) }; rest(false) }
        }
        if (totals.mine == 0L && totals.theirs == 0L) Text(stringResource(S.ec_acc_debts_empty), Modifier.padding(16.dp), color = Ink.fg2)
        Caption(stringResource(S.ec_acc_debts_more))
        Group {
            AllOps(account, actions)
            val closed = people.filter { it.sum == 0L }
            if (closed.isNotEmpty()) Line(stringResource(S.ec_acc_debts_closed), plural("acc.debts.closedSub", closed.size)) { closedOpen = !closedOpen }
            if (closedOpen) closed.forEach { line(it) }
        }
    }
    person?.let { PersonSheet(session, book, account, it, wallet, actions) { name = null } }
}

@Composable private fun lastLine(account: Item, one: Debtor): String {
    val last = one.entries.reduce { late, entry -> if (entry.date > late.date) entry else late }
    val into = last.targetId == account.id
    val key = if (one.sum > 0 == into) (if (into) S.ec_acc_debts_last_gave else S.ec_acc_debts_last_took) else S.ec_acc_debts_last_back
    return t(key, "date" to shortDay(last.date))
}

// Человек или организация: история, «Вернул», простить, напомнить, вынести в отдельный счет
@Composable private fun PersonSheet(session: MobileSession, book: Book, account: Item, one: Debtor, wallet: Item?, actions: AccountActions, close: () -> Unit) {
    var picking by remember { mutableStateOf(false) }
    val id = remember { UUID.randomUUID().toString() }
    val currency = account.currency
    val owes = one.sum > 0
    val size = kotlin.math.abs(one.sum)
    val whoKind = if (one.org) "org" else null
    fun go(into: Boolean, amount: Long = 0) {
        close()
        actions.draft(Entry(if (into) wallet?.id.orEmpty() else account.id, if (into) account.id else wallet?.id.orEmpty(), amount, today(),
            who = one.name, whoKind = whoKind), null)
    }
    val tiles = book.active.filter { it.kind == (if (owes) Kind.expense else Kind.income) && !it.system }
    Sheet(session, close) {
        if (picking) {
            Picks(stringResource(if (owes) S.ec_acc_debts_forgive else S.ec_acc_debts_forgiven), tiles, null) { tile ->
                val entry = if (owes) Entry(account.id, tile.id, size, today(), id = id, who = one.name, whoKind = whoKind)
                    else Entry(tile.id, account.id, size, today(), id = id, who = one.name, whoKind = whoKind)
                session.accountMove(entry, S.ec_acc_debts_forgive_done, close)
            }
            return@Sheet
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(if (one.org) "⌂" else one.name.trim().take(1).uppercase(), Modifier.size(40.dp).clip(CircleShape).background(Ink.surface2).padding(top = 8.dp),
                textAlign = TextAlign.Center)
            Column(Modifier.weight(1f).padding(start = 12.dp)) {
                Text(one.name, fontWeight = FontWeight.Medium)
                Text(stringResource(if (one.sum == 0L) S.ec_acc_debts_even else if (owes) S.ec_acc_debts_owes_you else S.ec_acc_debts_you_owe), color = Ink.fg2, fontSize = 13.sp)
            }
            Text(whole(size, currency), fontSize = 20.sp, color = if (one.sum < 0) Ink.expenseInk else Ink.fg)
        }
        // История: последние двадцать операций, новые сверху
        val history = one.entries.sortedByDescending { it.date }.take(20)
        history.forEach { entry ->
            val into = entry.targetId == account.id
            val other = book.items.firstOrNull { it.id == (if (into) entry.sourceId else entry.targetId) }
            val position = one.entries.indexOf(entry)
            val before = one.entries.filterIndexed { index, row -> row.date < entry.date || (row.date == entry.date && index > position) }
                .sumOf { if (it.targetId == account.id) it.amount else -it.amount }
            val title = if (into) (if (before < 0) S.ec_acc_debts_paid_back else S.ec_acc_debts_gave) else if (before > 0) S.ec_acc_debts_got_back else S.ec_acc_debts_took
            Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(title))
                    Text(listOfNotNull(dayMonth(entry.date), other?.let { label(it.id) }, entry.note.ifEmpty { null }).joinToString(" · "), color = Ink.fg3, fontSize = 12.sp)
                }
                Text(whole(entry.amount, currency))
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (size > 0) Button({ go(!owes, size) }, Modifier.weight(1f)) { Text(stringResource(if (owes) S.ec_acc_debts_returned else S.ec_acc_debts_repay)) }
            OutlinedButton({ go(owes || size == 0L) }, Modifier.weight(1f)) {
                Text(stringResource(if (owes || size == 0L) (if (size > 0) S.ec_acc_debts_give_more else S.ec_acc_debts_give) else S.ec_acc_debts_take_more))
            }
        }
        if (size > 0) Group {
            Line(stringResource(S.ec_acc_debts_remind), stringResource(S.ec_acc_debts_remind_sub)) {
                close()
                actions.remind(Entry(if (owes) account.id else wallet?.id.orEmpty(), if (owes) wallet?.id.orEmpty() else account.id, size, today(),
                    who = one.name, whoKind = whoKind))
            }
            Line(stringResource(if (owes) S.ec_acc_debts_forgive else S.ec_acc_debts_forgiven),
                stringResource(if (owes) S.ec_acc_debts_forgive_sub else S.ec_acc_debts_forgiven_sub)) { picking = true }
            actions.split?.let { split ->
                Line(stringResource(S.ec_acc_debts_split), stringResource(S.ec_acc_debts_split_sub)) { close(); split(account, one) }
            }
        }
    }
}

// «Кому»: человек или организация счета «Долги», новое имя — сразу из поиска (WhoSheet в AccountScreen.tsx)
@Composable internal fun WhoPanel(book: Book, account: Item, value: String?, into: Boolean, close: () -> Unit, pick: (String?, Boolean) -> Unit) {
    val people = remember(book, account) { peopleOf(book, account) }
    var org by remember { mutableStateOf(people.firstOrNull { it.name == value }?.org ?: false) }
    var find by remember { mutableStateOf("") }
    fun plain(name: String) = name.lowercase().replace('ё', 'е')
    val query = plain(find.trim())
    val listed = people.filter { if (query.isNotEmpty()) plain(it.name).contains(query) else it.org == org }
    val known = people.any { plain(it.name) == query }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(stringResource(if (into) S.ec_acc_who_sheet_title else S.ec_acc_who_sheet_title_from), fontSize = 18.sp)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(false to S.ec_acc_who_sheet_human, true to S.ec_acc_who_sheet_org).forEach { (kind, name) ->
                FilterChip(kind == org, { org = kind }, { Text(stringResource(name)) })
            }
        }
        OutlinedTextField(find, { find = it.take(60) }, Modifier.fillMaxWidth(), singleLine = true, label = { Text(stringResource(S.ec_acc_who_sheet_find)) })
        if (query.isNotEmpty() && !known) Row(Modifier.fillMaxWidth().clickable { pick(find.trim(), org) }.heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Column {
                Text(t(S.ec_acc_add, "name" to find.trim()), color = Ink.accent)
                Text(stringResource(if (org) S.ec_acc_who_sheet_new_org else S.ec_acc_who_sheet_new_human), color = Ink.fg3, fontSize = 12.sp)
            }
        }
        listed.forEach { one ->
            Row(Modifier.fillMaxWidth().clickable { pick(one.name, one.org) }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(one.name + if (one.name == value) "  ✓" else "")
                    Text(stringResource(if (one.sum > 0) S.ec_acc_who_sheet_owes_you else if (one.sum < 0) S.ec_acc_who_sheet_you_owe else S.ec_acc_who_sheet_even),
                        color = Ink.fg3, fontSize = 12.sp)
                }
                if (one.sum != 0L) Text(whole(kotlin.math.abs(one.sum), account.currency), color = if (one.sum < 0) Ink.expenseInk else Ink.fg)
            }
        }
        if (value != null) TextButton({ pick(null, false) }) { Text(stringResource(S.ec_acc_who_sheet_none)) }
        TextButton(close) { Text(stringResource(S.ec_common_cancel)) }
    }
}
