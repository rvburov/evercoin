package org.evercoin.mobile

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.*
import java.time.LocalDate
import org.json.JSONObject
import org.evercoin.mobile.R.string as S

// Виды кредитов и займов по группам: взяли, выдали, много мелких
val loanGroups = listOf(
    "took" to listOf("bank-loan", "credit-card", "org-loan", "person-loan"),
    "gave" to listOf("org-lent", "person-lent"),
    "many" to listOf("debts"),
)
private val lent = setOf("org-lent", "person-lent")
private val people = setOf("person-loan", "org-lent", "person-lent")
// Кредит или займ с суммой и сроком, а не карта и не список долгов
fun isCredit(view: String?) = view != null && view !in setOf("credit-card", "debts", "deposit", "invest")
private val rateTimes = mapOf("year" to 1, "month" to 12, "day" to 365)

// Поля условий, которых на телефоне нет: остаются как были (веб: formOf)
data class Kept(
    val mode: String? = null, val before: Int? = null, val basis: String? = null, val base: String? = null,
    val fromStart: Boolean = false, val accrualDay: Int? = null, val monthStart: Int? = null, val itemId: String? = null,
    val payment: Long? = null, val extra: Map<String, Any> = emptyMap(),
)

// Что ввели в условиях счета (AccountForm в apps/web/src/accounts.ts). Текст — как в поле; пустой — не указано
data class TermsForm(
    val view: String = "bank-loan", val who: String = "", val sum: String = "", val rate: String = "",
    val rateUnit: String = "year", val count: String = "", val unit: String = "month", val until: String = "",
    val start: String = LocalDate.now().toString(), val day: Int? = null, val method: String? = null,
    val payFromId: String? = null, val payoutId: String? = null, val every: String? = null,
    val limit: String = "", val grace: String = "", val cardRate: String = "", val minShare: String = "", val put: String = "",
    val kept: Kept = Kept(),
    // Условия трогали: только тогда они уходят на сервер
    val changed: Boolean = false,
    // «Откуда деньги» у нового вклада или кредита: с этого счета (или на него) запишется операция открытия.
    // null — как в вебе по умолчанию, пусто — «Не записывать»
    val moneyId: String? = null,
) {
    // Счет для операции открытия: выбранный; по умолчанию у кредитов и займов — последний счет, у вклада и покупки — нет
    fun moneyFor(type: String, spare: String?): String? = when (moneyId) {
        null -> if (type == "deposit" || (type == "loan" && view == "org-loan")) null else spare
        "" -> null
        else -> moneyId
    }

    companion object {
        private fun JSONObject.int(key: String) = if (has(key) && !isNull(key)) getInt(key) else null
        private fun JSONObject.long(key: String) = if (has(key) && !isNull(key)) getLong(key) else null
        private fun JSONObject.text(key: String) = if (has(key) && !isNull(key)) getString(key) else null
        private fun amount(value: Long?) = value?.takeIf { it != 0L }?.let { java.math.BigDecimal.valueOf(it, 2).stripTrailingZeros().toPlainString() }.orEmpty()
        private fun percent(value: Int?) = value?.takeIf { it != 0 }?.let { java.math.BigDecimal.valueOf(it.toLong(), 2).stripTrailingZeros().toPlainString() }.orEmpty()

        // Карточка заведенного счета: условия и проценты сервера
        fun of(item: Item, balance: Long): TermsForm {
            val interest = item.interest?.let(::JSONObject)
            val terms = item.terms?.let(::JSONObject) ?: JSONObject()
            val view = when (item.type) { "deposit" -> "deposit"; "investment" -> "invest"; else -> terms.text("view") ?: "bank-loan" }
            val unit = terms.text("rateUnit") ?: "year"
            val term = terms.optJSONObject("term")
            val turned = view == "credit-card" && item.terms == null
            val extra = listOf("papers", "remindDay", "valued", "dividendsId").filter { terms.has(it) }.associateWith { terms.get(it) }
            return TermsForm(
                view = view, who = terms.text("who").orEmpty(),
                sum = amount(terms.long("sum") ?: kotlin.math.abs(balance)),
                rate = percent(interest?.int("rate")?.let { Math.round(it.toDouble() / rateTimes.getValue(unit)).toInt() }),
                rateUnit = unit, count = term?.int("count")?.toString().orEmpty(), unit = term?.text("unit") ?: "month",
                until = if (term != null) "" else interest?.text("until").orEmpty(),
                start = terms.text("start") ?: if (interest != null) "" else LocalDate.now().toString(),
                day = interest?.int("day"), method = terms.text("method"),
                payFromId = interest?.text("payFromId"), payoutId = interest?.text("payoutId"), every = terms.text("every"),
                limit = amount(terms.long("limit")), grace = terms.int("grace")?.toString().orEmpty(),
                cardRate = percent(terms.int("cardRate") ?: if (turned) interest?.int("rate") else null),
                minShare = percent(terms.int("minShare")), put = amount(terms.long("put")),
                kept = Kept(
                    mode = if (interest != null && !turned) interest.text("mode") ?: "operation" else null, before = terms.int("before"),
                    basis = terms.text("basis"), base = terms.text("base"), fromStart = terms.optBoolean("fromStart"),
                    accrualDay = terms.int("accrualDay"), monthStart = terms.int("monthStart"), itemId = interest?.text("itemId"),
                    payment = if (interest != null && interest.text("until") == null) interest.long("payment") else null, extra = extra,
                ),
            )
        }
    }

    // Итог: что отправить и что показать в предпросмотре (settle в вебе)
    // live — свой открытый счет той же валюты: только на него платят и зачисляют проценты
    fun settle(type: String, today: String = LocalDate.now().toString(), live: (String) -> Boolean = { true }): Settled {
        val payFromId = payFromId?.takeIf(live)
        val payoutId = payoutId?.takeIf(live)
        val view = when (type) { "deposit" -> "deposit"; "investment" -> "invest"; "loan" -> view; else -> return Settled() }
        val rateValue = rateOf(rate) ?: return Settled(error = S.ec_item_interest_rate_error, invalid = true)
        // Неверную сумму подсвечивает поле
        val sumValue = sumOf(if (view == "invest") put else sum) ?: return Settled(invalid = true)
        val side = if (view in lent || view == "deposit" || view == "invest") "asset" else "debt"
        val yearRate = minOf(Math.round(rateValue.toDouble() * rateTimes.getValue(rateUnit)).toInt(), MAX_RATE)
        val startDate = start.ifBlank { null }
        val from = startDate ?: today
        val own = day ?: from.takeLast(2).toInt()
        val countValue = count.toIntOrNull()?.takeIf { it > 0 }
        val credit = isCredit(view)
        val untilRaw = if (countValue != null) termEnd(from, countValue, unit, if (credit) own else null) else until.ifBlank { null }
        val untilDate = untilRaw?.takeIf { it > from }
        val method = methodOf(view, untilDate != null, rateValue, countValue)
        val scheduled = credit && method != "free"
        val payDay = if (scheduled && method == "end" && untilDate != null) untilDate.takeLast(2).toInt() else own
        val mode = kept.mode ?: if (view in people || view == "credit-card" || (credit && payFromId == null)) "reminder" else "operation"
        val before = kept.before ?: if (view in people || view == "deposit" || view == "credit-card") 3 else 0
        val shared = JSONObject().apply {
            startDate?.let { put("start", it) }
            if (countValue != null && startDate != null) put("term", JSONObject().put("count", countValue).put("unit", unit))
            if (rateUnit != "year") put("rateUnit", rateUnit)
            kept.basis?.let { put("basis", it) }
            if (kept.fromStart) put("fromStart", true)
        }
        // Вложено при заведении счета: поле не пустое
        val invested = put.isNotBlank()
        val terms = when (view) {
            "debts" -> JSONObject().put("view", view)
            "credit-card" -> JSONObject().put("view", view).apply {
                sumOf(limit)?.takeIf { it > 0 }?.let { put("limit", it) }
                grace.toIntOrNull()?.takeIf { it > 0 }?.let { put("grace", it) }
                rateOf(cardRate)?.takeIf { it > 0 }?.let { put("cardRate", it) }
                kept.monthStart?.let { put("monthStart", it) }
                rateOf(minShare)?.takeIf { it > 0 }?.let { put("minShare", it) }
                if (day != null) put("before", before)
            }
            "deposit" -> JSONObject(shared.toString()).apply {
                if (sumValue > 0) put("sum", sumValue)
                kept.base?.let { put("base", it) }
                if (every != null && !(every == "end" && untilDate == null)) put("every", every)
                if (untilDate != null) put("before", before)
            }
            "invest" -> (if (yearRate > 0 || untilDate != null) JSONObject(shared.toString()) else JSONObject()).apply {
                if (invested) put("put", sumValue)
                kept.extra.forEach { (key, value) -> put(key, value) }
            }
            else -> JSONObject(shared.toString()).apply {
                put("view", view)
                who.trim().ifEmpty { null }?.let { put("who", it) }
                if (sumValue > 0) put("sum", sumValue)
                put("method", method)
                kept.accrualDay?.let { put("accrualDay", it) }
                if (mode == "reminder") put("before", before)
            }
        }
        val domain = Terms(terms.optString("view").ifEmpty { null }, startDate, terms.optString("method").ifEmpty { null },
            rateUnit.takeIf { it != "year" }, kept.basis, kept.base, kept.fromStart, kept.accrualDay, terms.optString("every").ifEmpty { null })
        val has = if (view == "credit-card") day != null else view != "debts" && (yearRate > 0 || scheduled)
        val termsOut = terms.takeIf { it.length() > 0 }
        if (!has) return Settled(termsOut, null, side = side, method = method, left = sumValue, credit = credit,
            fresh = from == today || untilDate == null)
        if (view == "credit-card") {
            val interest = JSONObject().put("rate", 0).put("day", payDay).apply {
                if (mode == "reminder") put("mode", "reminder")
                payFromId?.let { put("payFromId", it) }
            }
            return Settled(termsOut, interest, side = side, method = method, left = sumValue, credit = false, fresh = true)
        }
        val since = accrualStart(from, kept.fromStart)!!
        val first = PayRule(yearRate, payDay, since, until = untilDate)
        val payment = if (untilDate == null && method != "free") kept.payment
            else if (method == "annuity" || method == "diff") monthlyPayment(method, sumValue, yearRate, dueDates(first, domain, since, untilDate ?: from).size)
            else null
        val rule = first.copy(payment = payment?.takeIf { it > 0 })
        val grows = if (credit) method == "free" else payoutId == null
        val upTo = if (untilDate != null || rule.payment != null) null else monthLater(if (today > since) today else since, 12)
        val rows = payRows(if (side == "debt") -sumValue else sumValue, rule, domain, side, grows, upTo = upTo)
        val passed = rows.count { it.date < today }
        val interest = JSONObject().put("rate", yearRate).put("day", payDay).apply {
            untilDate?.let { put("until", it) }
            if (mode == "reminder") put("mode", "reminder")
            rule.payment?.let { put("payment", it) }
            if (isScheduled(domain)) payFromId?.let { put("payFromId", it) }
            if (!credit) payoutId?.let { put("payoutId", it) }
            kept.itemId?.let { put("itemId", it) }
        }
        return Settled(termsOut, interest, rows = rows, payment = rule.payment, until = untilDate, side = side, method = method,
            left = if (passed > 0) rows[passed - 1].left else sumValue, passed = passed, credit = credit, rate = yearRate, fresh = passed == 0)
    }

    // Нет ставки — рассрочка или дата возврата, нет срока — просто долг
    private fun methodOf(view: String, hasTerm: Boolean, rate: Int, count: Int?): String {
        if (!hasTerm) return if (kept.payment != null) "annuity" else "free"
        method?.let { return it }
        if (view == "org-loan") return if (unit == "day" && count != null) "end" else "annuity"
        if (view in people) return if (rate > 0) "interest" else "end"
        return "annuity"
    }
}

data class Settled(
    val terms: JSONObject? = null, val interest: JSONObject? = null, val error: Int? = null,
    val rows: List<PayRow> = emptyList(), val payment: Long? = null, val until: String? = null,
    val side: String = "asset", val method: String = "free", val left: Long = 0, val passed: Int = 0,
    val credit: Boolean = false, val rate: Int = 0, val invalid: Boolean = false,
    // Платежей по графику еще не было: можно записать, откуда пришли деньги
    val fresh: Boolean = false,
) {
    // Остаток счета со знаком: у кредита — долг
    val opening get() = if (side == "debt") -left else left
}

// Ставка: «16,5» — 1650 сотых процента; пусто — 0, не число — null
fun rateOf(text: String): Int? {
    val clean = text.trim().replace(',', '.')
    if (clean.isEmpty()) return 0
    if (!clean.matches(Regex("[0-9]{1,3}(\\.[0-9]{0,2})?"))) return null
    return java.math.BigDecimal(clean).movePointRight(2).toInt().takeIf { it <= MAX_RATE }
}
private fun sumOf(text: String): Long? = if (text.isBlank()) 0L else cents(text.filter { !it.isWhitespace() })

// Операция открытия нового вклада или кредита: деньги пришли на счет или ушли с него (accountFrom в вебе).
// Остаток нового счета — за вычетом нее: сумма придет операцией
fun openingMove(form: TermsForm, done: Settled, type: String, book: Book, id: String, currency: String): Entry? {
    val view = when (type) { "deposit" -> "deposit"; "loan" -> form.view; else -> return null }
    if (!(isCredit(view) || view == "deposit") || !done.fresh) return null
    val chosen = form.moneyFor(type, lastAccount(book, currency, id)?.id)
    val money = book.items.firstOrNull { it.id == chosen && !it.archived && it.id != id } ?: return null
    val sum = sumOf(form.sum)?.takeIf { it > 0 } ?: return null
    val who = form.who.trim().takeIf { isDebts(money) && it.isNotEmpty() }
    val whoKind = if (who != null && view.startsWith("org")) "org" else null
    val date = form.start.ifBlank { LocalDate.now().toString() }
    return if (done.side == "debt") Entry(id, money.id, sum, date, who = who, whoKind = whoKind)
        else Entry(money.id, id, sum, date, who = who, whoKind = whoKind)
}

// Счета и статьи для «Откуда деньги»: у покупки в рассрочку без ставки — и расходы
private fun moneyOptions(book: Book, payers: List<Item>, buy: Boolean, chosen: String?): List<Item> {
    val list = (if (buy) book.active.filter { it.kind == Kind.expense && !it.system } else emptyList()) + payers
    val held = book.active.firstOrNull { it.id == chosen }
    return if (held != null && list.none { it.id == held.id }) listOf(held) + list else list
}

// Условия по типу счета: вклад, вложения, кредиты, карта, долги — как AccountFields.tsx
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AccountFields(book: Book, type: String, form: TermsForm, self: String?, currency: String, update: (TermsForm) -> Unit) {
    if (type !in setOf("deposit", "loan", "investment")) return
    fun change(next: TermsForm) = update(next.copy(changed = true))
    val view = when (type) { "deposit" -> "deposit"; "investment" -> "invest"; else -> form.view }
    val payers = book.active.filter { it.kind == Kind.account && it.id != self && it.currency == currency && it.type != "loan" }
    val done = form.settle(type) { id -> payers.any { it.id == id } }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(stringResource(S.ec_acc_terms), fontWeight = FontWeight.Medium)
        if (type == "loan") {
            Text(stringResource(S.ec_acc_view_label), color = Ink.fg2, fontSize = 13.sp)
            loanGroups.forEach { (group, views) ->
                Text(stringResource(when (group) { "took" -> S.ec_acc_group_took; "gave" -> S.ec_acc_group_gave; else -> S.ec_acc_group_many }),
                    color = Ink.fg3, fontSize = 12.sp)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    views.forEach { option -> FilterChip(form.view == option, { change(form.copy(view = option, method = null)) }, { Text(stringResource(viewTitle(option))) }) }
                }
            }
            Text(stringResource(viewHint(form.view)), color = Ink.fg3, fontSize = 12.sp)
        }
        when (view) {
            "debts" -> return@Column
            "credit-card" -> {
                Money(form.limit, S.ec_acc_card_limit, currency) { change(form.copy(limit = it)) }
                Number(form.grace, S.ec_acc_card_grace) { change(form.copy(grace = it)) }
                Number(form.cardRate, S.ec_acc_rate, decimal = true) { change(form.copy(cardRate = it)) }
                Number(form.minShare, S.ec_acc_card_min, decimal = true, suffix = stringResource(S.ec_acc_card_of_debt)) { change(form.copy(minShare = it)) }
                DayPicker(form.day, S.ec_acc_card_pay_till) { change(form.copy(day = it)) }
                Payer(book, payers, form.payFromId) { change(form.copy(payFromId = it)) }
                Text(stringResource(S.ec_acc_card_note), color = Ink.fg3, fontSize = 12.sp)
                return@Column
            }
        }
        if (isCredit(view) && view != "bank-loan") OutlinedTextField(form.who, { if (it.length <= 60) change(form.copy(who = it)) },
            Modifier.fillMaxWidth(), singleLine = true, label = { Text(stringResource(if (view in lent) S.ec_acc_whom else S.ec_acc_who)) },
            placeholder = { Text(stringResource(if (view.startsWith("org")) S.ec_acc_org_name else S.ec_acc_person_name)) })
        if (view == "invest") Money(form.put, S.ec_acc_invest_put, currency) { change(form.copy(put = it)) }
        else Money(form.sum, S.ec_acc_sum, currency) { change(form.copy(sum = it)) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(form.rate, { change(form.copy(rate = it)) }, Modifier.weight(1f), singleLine = true,
                isError = rateOf(form.rate) == null, label = { Text(stringResource(S.ec_acc_rate) + ", %") },
                placeholder = { Text(stringResource(S.ec_acc_no_rate)) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            listOf("year" to S.ec_acc_per_year, "month" to S.ec_acc_per_month, "day" to S.ec_acc_per_day).forEach { (unit, title) ->
                FilterChip(form.rateUnit == unit, { change(form.copy(rateUnit = unit)) }, { Text(stringResource(title)) }, Modifier.padding(start = 4.dp))
            }
        }
        Text(stringResource(S.ec_acc_term_label), color = Ink.fg2, fontSize = 13.sp)
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(form.count, { if (it.length <= 5 && it.all(Char::isDigit)) change(form.copy(count = it, until = "")) },
                Modifier.width(110.dp), singleLine = true, label = { Text(stringResource(S.ec_acc_term_how_long)) },
                placeholder = { Text(stringResource(S.ec_acc_term_none)) }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
            listOf("day" to S.ec_acc_term_units_day, "month" to S.ec_acc_term_units_month, "year" to S.ec_acc_term_units_year).forEach { (unit, title) ->
                FilterChip(form.unit == unit, { change(form.copy(unit = unit)) }, { Text(stringResource(title)) }, Modifier.padding(start = 4.dp))
            }
        }
        if (form.count.isBlank() && form.until.isNotBlank()) Text(stringResource(S.ec_acc_term_to).replace("{{date}}", form.until), color = Ink.fg2)
        DateField(form.start, if (view == "deposit") S.ec_acc_deposit_start else S.ec_composer_date_label) { change(form.copy(start = it)) }
        if (form.start < LocalDate.now().toString() && isCredit(view)) Text(stringResource(S.ec_acc_start_hint), color = Ink.fg3, fontSize = 12.sp)
        DayPicker(form.day, if (view == "deposit") S.ec_acc_payout_day else S.ec_item_interest_pay_day) { change(form.copy(day = it)) }
        if (isCredit(view) && done.until != null) {
            Text(stringResource(S.ec_acc_method_label), color = Ink.fg2, fontSize = 13.sp)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("annuity", "diff", "interest", "end").forEach { option ->
                    FilterChip(done.method == option, { change(form.copy(method = option)) }, { Text(stringResource(methodTitle(option, done.rate))) })
                }
            }
            Text(stringResource(methodHint(done.method, done.rate)), color = Ink.fg3, fontSize = 12.sp)
        }
        if (self == null && done.fresh && (isCredit(view) || view == "deposit")) {
            val buy = view == "org-loan" && done.rate == 0
            val title = when { view == "deposit" -> S.ec_acc_money_from; buy -> S.ec_acc_buy_now; view in lent -> S.ec_acc_money_out; else -> S.ec_acc_money_in }
            val chosen = form.moneyFor(type, lastAccount(book, currency, self.orEmpty())?.id)
            Pick(moneyOptions(book, payers, buy, chosen), chosen, title, S.ec_acc_not_record) { change(form.copy(moneyId = it ?: "")) }
            Text(stringResource(if (buy) S.ec_acc_buy_note else S.ec_acc_money_note), color = Ink.fg3, fontSize = 12.sp)
        }
        if (view == "deposit" || (isCredit(view) && done.rate > 0)) Accrual(form, view, done, currency, ::change)
        if (isCredit(view)) Payer(book, payers, form.payFromId) { change(form.copy(payFromId = it)) }
        if (view == "deposit") {
            Text(stringResource(S.ec_acc_deposit_payout), color = Ink.fg2, fontSize = 13.sp)
            Option(form.payoutId == null && form.every != "end", S.ec_acc_payouts_same, S.ec_acc_payouts_same_hint) {
                change(form.copy(payoutId = null, every = null))
            }
            Option(form.payoutId != null, S.ec_acc_payouts_other, S.ec_acc_payouts_other_hint) {
                change(form.copy(payoutId = form.payoutId ?: payers.firstOrNull()?.id, every = null))
            }
            if (form.payoutId != null) Payer(book, payers, form.payoutId, S.ec_item_interest_payout) { change(form.copy(payoutId = it)) }
            if (done.until != null) Option(form.every == "end", S.ec_acc_payouts_end, S.ec_acc_payouts_end_hint) {
                change(form.copy(every = "end", payoutId = null))
            }
        }
        Preview(done, view, currency)
    }
}

// Предпросмотр: платеж, последний платеж и переплата или проценты вклада за срок
@Composable private fun Preview(done: Settled, view: String, currency: String) {
    val rows = done.rows
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (rows.isEmpty()) {
            if (isCredit(view)) Text(stringResource(S.ec_acc_just_debt), color = Ink.fg2, fontSize = 13.sp)
            return@Column
        }
        val interest = rows.sumOf { it.interest }
        if (done.credit) {
            val pay = done.payment ?: rows.first().pay
            Line(stringResource(methodTitle(done.method, done.rate)),
                stringResource(if (rows.size == 1) S.ec_acc_method_once else S.ec_acc_method_monthly).replace("{{sum}}", money(pay, currency = currency)))
            Line(stringResource(S.ec_acc_last_pay), rows.last().date.let { dayMonthYear(it) })
            Line(stringResource(S.ec_acc_pays_left), (rows.size - done.passed).toString())
            if (interest > 0) Text(stringResource(if (done.side == "debt") S.ec_acc_method_over else S.ec_acc_method_gain)
                .replace("{{sum}}", money(interest, currency = currency)), color = Ink.fg2, fontSize = 13.sp)
        } else if (done.until != null) {
            Line(stringResource(S.ec_acc_deposit_total), money(interest, currency = currency))
            Line(stringResource(S.ec_acc_deposit_ends), dayMonthYear(done.until))
        } else Line(stringResource(S.ec_acc_deposit_month), money(rows.first().interest, currency = currency))
    }
}

private fun dayMonthYear(date: String) =
    LocalDate.parse(date).format(java.time.format.DateTimeFormatter.ofPattern("d MMMM yyyy", java.util.Locale.getDefault()))

@Composable private fun Line(name: String, value: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(name, Modifier.weight(1f), color = Ink.fg2, fontSize = 14.sp)
        Text(value, fontWeight = FontWeight.Medium, fontSize = 14.sp)
    }
}

// «Проценты начисляются»: строка с итогом, по нажатию — когда, как считать и с какого дня (как окно в AccountFields.tsx)
@OptIn(ExperimentalLayoutApi::class)
@Composable private fun Accrual(form: TermsForm, view: String, done: Settled, currency: String, change: (TermsForm) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val kept = form.kept
    fun keep(next: Kept) = change(form.copy(kept = next))
    val deposit = view == "deposit"
    val summary = stringResource(if (kept.basis == "month") S.ec_acc_how_months else S.ec_acc_how_days) + ", " + when {
        deposit -> stringResource(if (kept.base == "min") S.ec_acc_how_on_min else S.ec_acc_how_on_day)
        kept.accrualDay != null -> stringResource(S.ec_acc_how_on_number).replace("{{day}}", kept.accrualDay.toString())
        else -> stringResource(S.ec_acc_how_on_pay_day)
    }
    OutlinedButton({ open = !open }, Modifier.fillMaxWidth()) {
        Column(Modifier.weight(1f)) {
            Text(stringResource(S.ec_acc_how_label), color = Ink.fg2)
            Text(summary, fontSize = 13.sp)
        }
        Text(if (open) "⌃" else "⌄")
    }
    if (!open) return
    @Composable fun Ask(title: Int, note: Int, options: List<Pair<Boolean, String>>, pick: (Int) -> Unit) {
        Text(stringResource(title), color = Ink.fg2, fontSize = 13.sp)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            options.forEachIndexed { index, (on, name) -> FilterChip(on, { pick(index) }, { Text(name) }) }
        }
        Text(stringResource(note), color = Ink.fg3, fontSize = 12.sp)
    }
    Column(Modifier.fillMaxWidth().padding(start = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (deposit) Ask(S.ec_acc_how_base, S.ec_acc_how_base_note,
            listOf((kept.base != "min") to stringResource(S.ec_acc_how_each_day), (kept.base == "min") to stringResource(S.ec_acc_how_min))) {
            keep(kept.copy(base = if (it == 1) "min" else null))
        } else {
            Ask(S.ec_acc_how_when, S.ec_acc_how_when_note, listOf((kept.accrualDay == null) to stringResource(S.ec_acc_how_pay_day),
                (kept.accrualDay != null) to stringResource(S.ec_acc_how_other_day))) {
                keep(kept.copy(accrualDay = if (it == 1) kept.accrualDay ?: 31 else null))
            }
            if (kept.accrualDay != null) DayPicker(kept.accrualDay, S.ec_acc_how_other_day) { keep(kept.copy(accrualDay = it)) }
        }
        Ask(S.ec_acc_how_count, S.ec_acc_how_count_note, listOf((kept.basis != "month") to stringResource(S.ec_acc_how_days),
            (kept.basis == "month") to stringResource(S.ec_acc_how_months))) { keep(kept.copy(basis = if (it == 1) "month" else null)) }
        Ask(S.ec_acc_how_from, if (deposit) S.ec_acc_how_from_note_deposit else S.ec_acc_how_from_note,
            listOf(kept.fromStart to stringResource(if (deposit) S.ec_acc_how_open_day else S.ec_acc_how_take_day),
                !kept.fromStart to stringResource(S.ec_acc_how_next_day))) { keep(kept.copy(fromStart = it == 0)) }
        done.rows.firstOrNull()?.takeIf { it.interest > 0 }?.let { first ->
            Text(stringResource(S.ec_acc_how_first).replace("{{sum}}", money(first.interest, currency = currency))
                .replace("{{date}}", dayMonthYear(first.date)), color = Ink.fg2, fontSize = 13.sp)
        }
    }
}

// Выбор счета или статьи из списка; none — строка «не выбрано»
@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun Pick(options: List<Item>, chosen: String?, title: Int, none: Int, pick: (String?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val names = options.associate { it.id to label(it.id) }
    ExposedDropdownMenuBox(open, { open = it }) {
        OutlinedTextField(chosen?.let { names[it] } ?: stringResource(none), {},
            Modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable), readOnly = true,
            label = { Text(stringResource(title)) }, trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(open) })
        ExposedDropdownMenu(open, { open = false }) {
            DropdownMenuItem({ Text(stringResource(none)) }, { pick(null); open = false })
            options.forEach { option -> DropdownMenuItem({ Text(names.getValue(option.id)) }, { pick(option.id); open = false }) }
        }
    }
}

@Composable private fun Option(on: Boolean, title: Int, hint: Int, pick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = pick).padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        RadioButton(on, null)
        Column(Modifier.padding(start = 8.dp)) {
            Text(stringResource(title))
            Text(stringResource(hint), color = Ink.fg3, fontSize = 12.sp)
        }
    }
}

@Composable private fun Money(value: String, title: Int, currency: String, change: (String) -> Unit) {
    OutlinedTextField(value, change, Modifier.fillMaxWidth(), singleLine = true, isError = sumOf(value) == null,
        label = { Text(stringResource(title) + " · " + sign(currency)) }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
}

@Composable private fun Number(value: String, title: Int, decimal: Boolean = false, suffix: String? = null, change: (String) -> Unit) {
    OutlinedTextField(value, { if (it.length <= 6) change(it) }, Modifier.fillMaxWidth(), singleLine = true,
        isError = decimal && rateOf(value) == null, label = { Text(stringResource(title)) },
        suffix = suffix?.let { { Text(it) } },
        keyboardOptions = KeyboardOptions(keyboardType = if (decimal) KeyboardType.Decimal else KeyboardType.Number))
}

// Число месяца: платеж, выплата или начисление; в коротком месяце — последний день
@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun DayPicker(day: Int?, title: Int, pick: (Int?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(open, { open = it }) {
        OutlinedTextField(day?.let { stringResource(S.ec_item_interest_day_value).replace("{{day}}", it.toString()) } ?: stringResource(S.ec_acc_not_set),
            {}, Modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable), readOnly = true,
            label = { Text(stringResource(title)) }, trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(open) })
        ExposedDropdownMenu(open, { open = false }) {
            (1..31).forEach { option ->
                DropdownMenuItem({ Text(stringResource(S.ec_item_interest_day_value).replace("{{day}}", option.toString())) }, { pick(option); open = false })
            }
        }
    }
}

// Счет оплаты или выплаты: свои счета той же валюты; «Не указано» — приложение только напомнит
@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun Payer(book: Book, accounts: List<Item>, chosen: String?, title: Int = S.ec_acc_pay_from, pick: (String?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val names = accounts.associate { it.id to label(it.id) }
    ExposedDropdownMenuBox(open, { open = it }) {
        OutlinedTextField(chosen?.let { names[it] } ?: stringResource(S.ec_acc_not_set), {},
            Modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable), readOnly = true,
            label = { Text(stringResource(title)) }, trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(open) })
        ExposedDropdownMenu(open, { open = false }) {
            if (title == S.ec_acc_pay_from) DropdownMenuItem({ Text(stringResource(S.ec_acc_not_set)) }, { pick(null); open = false })
            accounts.forEach { account -> DropdownMenuItem({ Text(names.getValue(account.id)) }, { pick(account.id); open = false }) }
        }
    }
    if (title == S.ec_acc_pay_from) Text(stringResource(S.ec_acc_payer_note), color = Ink.fg3, fontSize = 12.sp)
}

// Дата выдачи или открытия: не позже сегодняшней
@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun DateField(date: String, title: Int, pick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton({ open = true }, Modifier.fillMaxWidth()) {
        Text(stringResource(title), Modifier.weight(1f), color = Ink.fg2)
        Text(date.ifBlank { null }?.let(::dayMonthYear) ?: stringResource(S.ec_acc_not_set))
    }
    if (open) {
        val zone = java.time.ZoneOffset.UTC
        val state = rememberDatePickerState(
            initialSelectedDateMillis = (date.ifBlank { null }?.let(LocalDate::parse) ?: LocalDate.now()).atStartOfDay(zone).toInstant().toEpochMilli(),
            selectableDates = object : SelectableDates {
                override fun isSelectableDate(utcTimeMillis: Long) =
                    java.time.Instant.ofEpochMilli(utcTimeMillis).atZone(zone).toLocalDate() <= LocalDate.now()
            })
        DatePickerDialog({ open = false }, confirmButton = {
            TextButton({
                state.selectedDateMillis?.let { pick(java.time.Instant.ofEpochMilli(it).atZone(zone).toLocalDate().toString()) }
                open = false
            }) { Text(stringResource(S.ec_common_done)) }
        }, dismissButton = { TextButton({ open = false }) { Text(stringResource(S.ec_common_cancel)) } }) { DatePicker(state) }
    }
}

internal fun viewTitle(view: String) = when (view) {
    "bank-loan" -> S.ec_acc_view_bank_loan; "credit-card" -> S.ec_acc_view_credit_card; "org-loan" -> S.ec_acc_view_org_loan
    "person-loan" -> S.ec_acc_view_person_loan; "org-lent" -> S.ec_acc_view_org_lent; "person-lent" -> S.ec_acc_view_person_lent
    else -> S.ec_acc_view_debts
}
private fun viewHint(view: String) = when (view) {
    "bank-loan" -> S.ec_acc_view_hint_bank_loan; "credit-card" -> S.ec_acc_view_hint_credit_card; "org-loan" -> S.ec_acc_view_hint_org_loan
    "person-loan" -> S.ec_acc_view_hint_person_loan; "org-lent" -> S.ec_acc_view_hint_org_lent; "person-lent" -> S.ec_acc_view_hint_person_lent
    else -> S.ec_acc_view_hint_debts
}
// Без ставки аннуитет — «Равными частями»
private fun methodTitle(method: String, rate: Int) = when (method) {
    "annuity" -> if (rate > 0) S.ec_acc_method_annuity else S.ec_acc_method_equal
    "diff" -> S.ec_acc_method_diff; "interest" -> S.ec_acc_method_interest; "end" -> S.ec_acc_method_end; else -> S.ec_acc_method_free
}
private fun methodHint(method: String, rate: Int) = when (method) {
    "annuity" -> if (rate > 0) S.ec_acc_method_hint_annuity else S.ec_acc_method_hint_equal
    "diff" -> S.ec_acc_method_hint_diff; "interest" -> S.ec_acc_method_hint_interest; "end" -> S.ec_acc_method_hint_end
    else -> S.ec_acc_method_hint_free
}
