package org.evercoin.mobile

import java.time.LocalDate
import org.json.JSONObject

// Экран счета: график с прошлыми платежами, досрочное погашение, карта, вложения и долги —
// как apps/web/src/accounts.ts и packages/domain/src/terms.ts

private fun today() = LocalDate.now().toString()
internal fun termsJson(item: Item) = item.terms?.let(::JSONObject) ?: JSONObject()
internal fun interestJson(item: Item) = item.interest?.let(::JSONObject)

fun isLent(item: Item) = termsJson(item).textOr("view").let { it == "org-lent" || it == "person-lent" }
fun balanceOn(book: Book, item: Item, date: String = today()) =
    accountBalance(item.id, item.opening, book.entries.filter { it.date <= date })

fun isDebts(item: Item) = item.kind == Kind.account && termsJson(item).textOr("view") == "debts"

// У каких счетов свой экран: остальные открывают ленту
fun hasScreen(item: Item): Boolean {
    if (item.kind != Kind.account || item.archived) return false
    val terms = termsJson(item)
    return when (item.type) {
        "loan" -> terms.textOr("view")?.let { it != "credit-card" || terms.number("limit") != null } ?: false
        "deposit" -> isRate(interestJson(item)?.optInt("rate") ?: 0)
        "investment" -> terms.number("put") != null
        else -> false
    }
}

// Строки графика, сколько из них прошло, сумма по договору и остаток сегодня
data class AccountPlan(val rows: List<PayRow>, val passed: Int, val sum: Long, val left: Long)

// График по договору от суммы без операций; без срока — год вперед
private fun rowsOf(sum: Long, side: String, rule: PayRule, terms: Terms?, grow: Boolean, until: String?, today: String): List<PayRow> {
    val upTo = if (until != null || rule.payment != null) null else monthLater(if (today > rule.since) today else rule.since, 12)
    return payRows(if (side == "debt") -sum else sum, rule, terms, side, grow, upTo = upTo)
}

// Прошлые платежи — из операций, а до них по договору; будущие — от нынешнего остатка:
// досрочное погашение и правки уже учтены
fun planOf(book: Book, account: Item, today: String = today()): AccountPlan? {
    val own = interestJson(account) ?: return null
    val rule = ruleOf(account) ?: return null
    val terms = termsOf(account)
    val side = sideOf(account)
    val sign = if (side == "debt") -1 else 1
    val left = maxOf(sign * accountBalance(account.id, account.opening, book.entries), 0)
    val growing = !isScheduled(terms) && own.textOr("payoutId") == null
    val upTo = if (rule.until != null || (rule.payment != null && !growing)) null else monthLater(today, 12)
    val coming = payRows(account.opening, rule, terms, side, growing, upTo = upTo, entries = book.entries, id = account.id)
    val sum = termsJson(account).number("sum") ?: left
    val last = afterOf(rule)
    val start = terms?.start
    if (start == null || rule.last == null) return AccountPlan(coming, 0, sum, left)
    val full = rule.copy(since = accrualStart(start, terms.fromStart)!!, last = null)
    val theory = rowsOf(sum, side, full, terms, growing, last, today)
    val dates = dueDates(full, terms, full.since, last)
    val byId = book.items.associateBy { it.id }
    val scheduled = isScheduled(terms)
    // Платеж вносят и на день раньше, и на день позже: он — у ближайшей даты
    val near = dates + (coming.firstOrNull()?.date ?: monthLater(last, 1))
    fun closest(date: String) = near.indices.minBy { kotlin.math.abs(daysBetween(near[it], date)) }
    class Made { var interest = 0L; var principal = 0L; var change = 0L; var real = false }
    val made = near.map { Made() }
    for (entry in book.entries) {
        val into = entry.targetId == account.id
        val ours = into || entry.sourceId == account.id
        if ((!ours && entry.forId != account.id) || entry.date < start || entry.date > today) continue
        val other = byId[if (into) entry.sourceId else entry.targetId]
        val isInterest = entry.forId == account.id && other?.role != "growth" && other?.role != "loss"
        val back = scheduled && ours && other?.kind == Kind.account && into == (side == "debt")
        // Деньги при выдаче — начало счета, а не движение в графике
        if (!isInterest && !back && entry.date == start) continue
        val row = made[closest(entry.date)]
        if (isInterest) row.interest += entry.amount
        if (back) row.principal += entry.amount
        if (ours) row.change += (if (into) 1 else -1) * sign * entry.amount
        row.real = row.real || isInterest || back
    }
    // Счет завели с остатком: до первой операции — платежи по договору
    val firstReal = made.indexOfFirst { it.real }
    val past = dates.mapIndexed { index, date ->
        val row = made[index]
        val planned = theory.getOrNull(index)
        if (account.opening != 0L && planned != null && (firstReal < 0 || index < firstReal)) {
            row.change += (if (growing) planned.interest else 0) - planned.principal
            planned.copy(date = date)
        } else PayRow(date, row.interest, row.principal, 0)
    }.toMutableList()
    // Остаток назад от сегодняшнего: сходится с книгой
    var rest = left - made.last().change
    for (index in past.indices.reversed()) {
        past[index] = past[index].copy(left = maxOf(rest, 0))
        rest -= made[index].change
    }
    return AccountPlan(past + coming, past.size, sum, left)
}

fun totalOf(rows: List<PayRow>, key: String) = rows.sumOf { when (key) { "interest" -> it.interest; "principal" -> it.principal; else -> it.pay } }

// Сколько платежей от after до конца срока
fun paymentsLeft(rule: PayRule, terms: Terms?, after: String = afterOf(rule)) =
    if (rule.until == null) 0 else dueDates(rule, terms, after, rule.until).size

// Досрочно: долг уже меньше на extra. shorter — платеж прежний, срок меньше; lighter — срок прежний, платеж меньше
data class Prepaid(val left: Long, val shorter: List<PayRow>, val shorterSaved: Long, val lighter: List<PayRow>,
                   val payment: Long, val lighterSaved: Long) {
    val until get() = shorter.lastOrNull()?.date
}
fun prepay(account: Item, entries: List<Entry>, rule: PayRule, terms: Terms?, side: String, extra: Long, date: String): Prepaid {
    val before = payRows(account.opening, rule, terms, side, entries = entries, id = account.id)
    val paid = entries + if (side == "debt") Entry("", account.id, extra, date) else Entry(account.id, "", extra, date)
    val balance = accountBalance(account.id, account.opening, paid)
    val left = maxOf(if (side == "debt") -balance else balance, 0)
    val shorter = payRows(account.opening, rule, terms, side, entries = paid, id = account.id)
    val payment = monthlyPayment(terms?.method ?: "annuity", left, rule.rate, paymentsLeft(rule, terms))
    val lighter = payRows(account.opening, rule.copy(payment = payment), terms, side, entries = paid, id = account.id)
    fun saved(rows: List<PayRow>) = totalOf(before, "interest") - totalOf(rows, "interest")
    return Prepaid(left, shorter, saved(shorter), lighter, payment, saved(lighter))
}

// ---------- кредитная карта ----------

// Доступно: лимит минус долг; переплата прибавляется
fun cardFree(limit: Long, balance: Long) = limit + balance
fun usedShare(limit: Long, balance: Long) = minOf(maxOf(-balance.toDouble() / limit, 0.0), 1.0)

// Начало расчетного месяца банка, в который попадает день
private fun periodStart(day: String, start: Int): String {
    val own = clampDate(day.take(4).toInt(), day.substring(5, 7).toInt(), start)
    return if (own <= day) own else monthLater(day, -1, start)
}
// Сколько внести до date, чтобы не было процентов: долг на конец прошлого расчетного месяца без того,
// что уже внесли после. today — по какой день есть операции
fun cardDue(account: Item, entries: List<Entry>, monthStart: Int, date: String, today: String): Long {
    val debt = restOn(account.id, account.opening, entries, "debt", today)
    val closed = plusDays(periodStart(date, monthStart), -1)
    if (closed >= today) return debt
    val paid = entries.sumOf { if (it.targetId == account.id && it.date > closed && it.date <= today) credited(it) else 0L }
    return minOf(debt, maxOf(restOn(account.id, account.opening, entries, "debt", closed) - paid, 0))
}
// До какого дня без процентов: начало месяца покупок плюс льготный период
fun graceEnd(grace: Int?, monthStart: Int, today: String) = grace?.let { plusDays(periodStart(today, monthStart), it - 1L) }
fun minPayment(debt: Long, share: Int) = Math.round(debt * share / 10_000.0)

// ---------- вложения ----------

// Вложено: сколько было при заведении счета и переводы туда и обратно
fun putOf(book: Book, account: Item, date: String? = null): Long {
    val accounts = book.items.filter { it.kind == Kind.account }.map { it.id }.toSet()
    var sum = termsJson(account).number("put") ?: 0L
    for (entry in book.entries) {
        if (date != null && entry.date > date) continue
        if (entry.targetId == account.id && entry.sourceId in accounts) sum += credited(entry)
        else if (entry.sourceId == account.id && entry.targetId in accounts) sum -= entry.amount
    }
    return sum
}
// Стоимость и вложенное на конец каждого из последних двенадцати месяцев
data class ValuePoint(val month: String, val now: Long, val put: Long)
fun valueYear(book: Book, account: Item, today: String = today()): List<ValuePoint> = List(12) { index ->
    val month = monthLater(today.take(7) + "-01", index - 11)
    val end = plusDays(monthLater(month, 1), -1)
    val date = if (end > today) today else end
    ValuePoint(month.take(7), balanceOn(book, account, date), putOf(book, account, date))
}
// Дивиденды и купоны за год: доход за этот счет, кроме роста стоимости
fun dividendsOf(book: Book, account: Item, today: String = today()): Long {
    val incomes = book.items.filter { it.kind == Kind.income && it.role != "growth" }.map { it.id }.toSet()
    val from = monthLater(today, -12)
    return book.entries.sumOf {
        if (it.date > from && it.date <= today && it.sourceId in incomes && (it.forId == account.id || it.targetId == account.id)) it.amount else 0L
    }
}
// Бумаги счета вложений: название, иконка, вложено и стоит сейчас
data class Paper(val id: String, val name: String, val icon: String, val put: Long, val now: Long)
fun papersOf(account: Item): List<Paper> {
    val list = termsJson(account).optJSONArray("papers") ?: return emptyList()
    return List(list.length()) { list.getJSONObject(it) }.map {
        Paper(it.optString("id"), it.optString("name"), it.optString("icon", "chart"), it.optLong("put"), it.optLong("now"))
    }
}

// ---------- мелкие долги ----------

fun whoKey(name: String) = name.trim().lowercase().replace('ё', 'е')
// С плюсом — должны вам, с минусом — должны вы
data class Debtor(val name: String, val org: Boolean, val sum: Long, val entries: List<Entry>)
// Кто кому должен внутри счета «Долги»: остаток по каждому имени
fun debtors(accountId: String, entries: List<Entry>): List<Debtor> {
    val people = LinkedHashMap<String, Debtor>()
    for (entry in entries) {
        val who = entry.who
        if (who.isNullOrEmpty() || (entry.sourceId != accountId && entry.targetId != accountId)) continue
        val key = whoKey(who)
        val one = people[key] ?: Debtor(who, entry.whoKind == "org", 0, emptyList())
        people[key] = one.copy(sum = one.sum + if (entry.targetId == accountId) credited(entry) else -entry.amount,
            entries = one.entries + entry)
    }
    return people.values.sortedByDescending { kotlin.math.abs(it.sum) }
}
fun peopleOf(book: Book, account: Item, today: String = today()) = debtors(account.id, book.entries.filter { it.date <= today })
// Всего должны вам и вы; rest — без имени: старые операции и сумма при заведении счета
data class DebtTotals(val mine: Long, val theirs: Long, val rest: Long)
fun debtTotals(people: List<Debtor>, balance: Long): DebtTotals {
    val rest = balance - people.sumOf { it.sum }
    val sums = people.map { it.sum } + rest
    return DebtTotals(sums.sumOf { maxOf(it, 0) }, sums.sumOf { maxOf(-it, 0) }, rest)
}
