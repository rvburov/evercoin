package org.evercoin.mobile

import java.time.LocalDate
import org.json.JSONObject

// «Запланировано»: проценты и платежи из карточек счетов, как interestPlan в apps/web/src/plans.ts

// side — debt у взятого кредита, asset у вклада, вложений и выданного займа.
// date — ближайший день начисления или платежа, просроченный — последний из них; interest — примерно, до рубля.
// payer — счет оплаты: payment спишется с него, principal уйдет в долг. item — статья процентов, payout — куда приходят проценты
data class InterestPlan(
    val account: Item, val mode: String, val side: String, val date: String, val interest: Long,
    val principal: Long = 0, val payment: Long? = null, val payer: Item? = null, val item: Item? = null, val payout: Item? = null,
    val rule: PayRule, val terms: Terms?, val before: Int = 0,
) {
    val scheduled get() = isScheduled(terms)
    // Напоминание приходит за before дней до платежа
    fun isDue(today: String) = mode == "reminder" && plusDays(date, -before.toLong()) <= today
}

internal fun JSONObject.textOr(key: String) = if (has(key) && !isNull(key)) getString(key) else null
internal fun JSONObject.number(key: String) = if (has(key) && !isNull(key)) getLong(key) else null

// Условия счета для графика: terms сервера как есть
fun termsOf(item: Item): Terms? = item.terms?.let(::JSONObject)?.let { t ->
    Terms(t.textOr("view"), t.textOr("start"), t.textOr("method"), t.textOr("rateUnit"), t.textOr("basis"), t.textOr("base"),
        t.optBoolean("fromStart"), t.number("accrualDay")?.toInt(), t.textOr("every"))
}

// Вклад, вложения и выданный займ — проценты на плюс; взяли — на долг
fun sideOf(item: Item): String {
    val view = item.terms?.let(::JSONObject)?.textOr("view")
    return if (item.type == "loan" && view != "org-lent" && view != "person-lent") "debt" else "asset"
}

// Статья процентов счета: своя или та, что завело приложение
fun interestItemOf(items: List<Item>, account: Item): Item? {
    val own = account.interest?.let(::JSONObject)?.textOr("itemId")
    return items.firstOrNull { own != null && it.id == own && !it.archived }
        ?: items.firstOrNull { it.role == (if (sideOf(account) == "debt") "loan-interest" else "interest") }
}

// Расписание процентов и платежей из карточки счета, как payRule в apps/web/src/data.ts
fun ruleOf(item: Item): PayRule? {
    val own = item.interest?.let(::JSONObject) ?: return null
    return PayRule(own.optInt("rate"), own.optInt("day"), own.textOr("since") ?: return null, own.textOr("last"), own.textOr("until"),
        own.number("payment"))
}

// Есть расписание начислений или платежей, хотя бы и без процентов
fun hasRule(item: Item) = item.kind == Kind.account && !item.archived && item.type in setOf("deposit", "investment", "loan") &&
    item.interest != null

fun interestPlan(book: Book, account: Item, today: String = LocalDate.now().toString()): InterestPlan? {
    if (!hasRule(account)) return null
    val own = JSONObject(account.interest!!)
    val terms = termsOf(account)
    val rule = ruleOf(account) ?: return null
    val after = afterOf(rule)
    fun ahead(to: String) = dueDates(rule, terms, after, to)
    val near = ahead(plusDays(if (today > after) today else after, 62))
    // Квартал, год и «все в конце» — дальше двух месяцев
    val dates = near.ifEmpty { ahead(rule.until ?: plusDays(after, 400)) }
    val date = dates.lastOrNull { it <= today } ?: dates.firstOrNull() ?: return null
    val side = sideOf(account)
    fun live(id: String?) = book.items.firstOrNull {
        it.id == id && it.kind == Kind.account && !it.archived && it.type != "loan" && it.currency == account.currency
    }
    val scheduled = isScheduled(terms)
    val payer = if (side == "debt" || scheduled) live(own.textOr("payFromId")) else null
    // Платить не с чего — приложение только напомнит, как и сервер
    val mode = own.textOr("mode") ?: if (scheduled && payer == null) "reminder" else "operation"
    val (dueInterest, duePrincipal) = payOn(account.id, account.opening, book.entries, rule, terms, side, after, date)
    val before = account.terms?.let(::JSONObject)?.optInt("before") ?: 0
    val base = InterestPlan(account, mode, side, date, 0, payer = payer, item = interestItemOf(book.items, account), rule = rule,
        terms = terms, before = before)
    if (scheduled) {
        if (dueInterest == 0L && duePrincipal == 0L) return null
        return base.copy(interest = dueInterest, principal = duePrincipal, payment = dueInterest + duePrincipal)
    }
    val interest = Math.round(dueInterest / 100.0) * 100
    val payment = if (payer != null) rule.payment else null
    val debt = maxOf(-accountBalance(account.id, account.opening, book.entries), 0)
    val (part, principal) = payment?.let { splitPayment(it, interest, debt) } ?: (interest to 0L)
    return base.copy(interest = part, principal = principal, payment = payment,
        payout = if (side == "asset") live(own.textOr("payoutId")) ?: account else null)
}

fun interestPlans(book: Book, today: String = LocalDate.now().toString()) = book.items.mapNotNull { interestPlan(book, it, today) }

// Операции дня начисления — как их запишет сервер; второе в паре — счет, за который проценты (forId)
fun interestEntries(row: InterestPlan, date: String = row.date): List<Pair<Entry, String?>> {
    val made = mutableListOf<Pair<Entry, String?>>()
    val debt = row.side == "debt"
    val item = row.item
    if (item != null && row.interest > 0) made += (if (debt) Entry((row.payer ?: row.account).id, item.id, row.interest, date)
        else Entry(item.id, (row.payer ?: row.payout ?: row.account).id, row.interest, date)) to row.account.id
    val payer = row.payer
    if (payer != null && row.principal > 0) made += Entry(if (debt) payer.id else row.account.id,
        if (debt) row.account.id else payer.id, row.principal, date) to null
    return made
}

// Доходы и расходы будущего отрезка от процентов и платежей, которые запишутся сами
fun interestTotals(book: Book, from: String, to: String, today: String = LocalDate.now().toString()): Pair<Long, Long> {
    var income = 0L
    var expense = 0L
    val byId = book.items.associateBy { it.id }
    val last = book.rates.lastOrNull()?.date ?: to
    for (row in interestPlans(book, today).filter { it.mode == "operation" }) {
        if (dueDates(row.rule, row.terms, plusDays(from, -1), to).isEmpty()) continue
        for ((entry, _) in interestEntries(row)) {
            val source = byId[entry.sourceId] ?: continue
            val target = byId[entry.targetId] ?: continue
            val gets = source.kind == Kind.income
            if (!gets && target.kind != Kind.expense) continue
            val sum = convert(entry.amount, (if (gets) target else source).currency, book.currency, last, book.rates) ?: 0L
            if (gets) income += sum else expense += sum
        }
    }
    return income to expense
}

// Счет, с которого платят обычно: последний, с которого были траты, среди текущих и наличных
fun lastAccount(book: Book, currency: String, except: String): Item? {
    val open = book.items.filter { it.kind == Kind.account && !it.archived && it.id != except && it.type != "loan" && it.currency == currency }
    val list = open.filter { it.type == "current" || it.type == "cash" }.ifEmpty { open }
    val ids = list.map { it.id }.toSet()
    val last = book.entries.filter { it.sourceId in ids }.maxByOrNull { it.date }
    return list.firstOrNull { it.id == last?.sourceId } ?: list.firstOrNull()
}
