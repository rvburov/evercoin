package org.evercoin.mobile

import java.math.BigInteger
import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.ChronoUnit

// Проценты и график платежей — как packages/domain/src/interest.ts и terms.ts:
// тот же ответ до копейки, сверка по shared/fixtures/domain.json. Ставка — сотые доли процента в год
const val MAX_RATE = 99_999
fun isRate(rate: Int) = rate in 1..MAX_RATE

internal fun credited(entry: Entry) = entry.targetAmount ?: entry.amount
fun accountBalance(id: String, opening: Long, entries: List<Entry>) =
    entries.fold(opening) { sum, e -> sum + (if (e.targetId == id) credited(e) else 0) - (if (e.sourceId == id) e.amount else 0) }

internal fun clampDate(year: Int, month: Int, day: Int): String {
    val ym = YearMonth.of(year, month)
    return ym.atDay(minOf(day, ym.lengthOfMonth())).toString()
}
internal fun plusDays(date: String, days: Long) = LocalDate.parse(date).plusDays(days).toString()
internal fun daysBetween(from: String, to: String) = ChronoUnit.DAYS.between(LocalDate.parse(from), LocalDate.parse(to)).toInt()

// Тот же день через n месяцев; в коротком месяце — последний
fun monthLater(date: String, n: Int, day: Int = date.takeLast(2).toInt()): String {
    val ym = YearMonth.parse(date.take(7)).plusMonths(n.toLong())
    return clampDate(ym.year, ym.monthValue, day)
}

// Последний платеж: срок от дня выдачи, в месяцах — в день платежа
fun termEnd(start: String, count: Int, unit: String, day: Int? = null): String =
    if (unit == "day") plusDays(start, count.toLong())
    else monthLater(start, count * (if (unit == "year") 12 else 1), day ?: start.takeLast(2).toInt())

// Даты начисления после after и не позже upTo: число day каждого месяца, с until — последнее в день окончания
fun accrualDates(day: Int, after: String, upTo: String, until: String? = null): List<String> {
    val end = if (until != null && until < upTo) until else upTo
    val dates = mutableListOf<String>()
    var month = YearMonth.parse(after.take(7))
    while (true) {
        val date = clampDate(month.year, month.monthValue, day)
        if (date > end) break
        if (date > after) dates += date
        month = month.plusMonths(1)
    }
    if (until != null && until <= upTo && until > after && dates.lastOrNull() != until) dates += until
    return dates
}

data class InterestOptions(val basis: String? = null, val base: String? = null, val fixedYear: Boolean = false, val day: Int? = null)

private data class Part(val full: String, val start: String, val end: String)
private fun monthsOf(from: String, to: String, day: Int?): List<Part> {
    var month = YearMonth.parse(to.take(7))
    val own = if (day != null && clampDate(month.year, month.monthValue, day) == to) day else to.takeLast(2).toInt()
    val months = mutableListOf<Part>()
    var end = to
    while (end > from) {
        month = month.minusMonths(1)
        val full = clampDate(month.year, month.monthValue, own)
        months += Part(full, if (full > from) full else from, end)
        end = full
    }
    return months
}

// Проценты за дни после from по to включительно: Σ остаток × ставка / (10 000 × дней в году), половина — вверх
fun interestFor(id: String, opening: Long, entries: List<Entry>, rate: Int, side: String, from: String, to: String,
                options: InterestOptions = InterestOptions()): Long {
    if (!isRate(rate) || to <= from) return 0
    var balance = accountBalance(id, opening, entries.filter { it.date <= from })
    val byDay = HashMap<String, Long>()
    for (entry in entries) {
        if (entry.date <= from || entry.date > to) continue
        val delta = (if (entry.targetId == id) credited(entry) else 0) - (if (entry.sourceId == id) entry.amount else 0)
        if (delta != 0L) byDay[entry.date] = (byDay[entry.date] ?: 0) + delta
    }
    val sums = LinkedHashMap<Int, BigInteger>()
    val months = if (options.basis != null || options.base != null) monthsOf(from, to, options.day).reversed() else listOf(Part(from, from, to))
    for ((full, start, end) in months) {
        val days = mutableListOf<Pair<LocalDate, Long>>()
        var date = LocalDate.parse(start).plusDays(1)
        val last = LocalDate.parse(end)
        while (!date.isAfter(last)) {
            balance += byDay[date.toString()] ?: 0
            days += date to maxOf(if (side == "asset") balance else -balance, 0)
            date = date.plusDays(1)
        }
        val least = if (options.base == "min") days.minOfOrNull { it.second } else null
        val inMonth = if (options.basis == "month") 12 * daysBetween(full, end) else null
        for ((day, sum) in days) {
            val value = least ?: sum
            if (value == 0L) continue
            val parts = inMonth ?: if (options.fixedYear) 365 else day.lengthOfYear()
            sums[parts] = (sums[parts] ?: BigInteger.ZERO) + BigInteger.valueOf(value)
        }
    }
    var numerator = BigInteger.ZERO
    var denominator = BigInteger.ONE
    for ((parts, sum) in sums) {
        val part = BigInteger.valueOf(10_000L * parts)
        numerator = numerator * part + sum * BigInteger.valueOf(rate.toLong()) * denominator
        denominator *= part
    }
    return ((BigInteger.TWO * numerator + denominator) / (BigInteger.TWO * denominator)).toLong()
}

// Платеж делится на проценты и долг: процентов больше платежа — весь платеж проценты
fun splitPayment(payment: Long, interest: Long, debt: Long): Pair<Long, Long> {
    val part = minOf(maxOf(interest, 0), payment)
    return part to minOf(payment - part, maxOf(debt, 0))
}

// Условия, от которых зависит график
data class Terms(
    val view: String? = null, val start: String? = null, val method: String? = null, val rateUnit: String? = null,
    val basis: String? = null, val base: String? = null, val fromStart: Boolean = false, val accrualDay: Int? = null,
    val every: String? = null,
)
data class PayRule(val rate: Int, val day: Int, val since: String, val last: String? = null, val until: String? = null, val payment: Long? = null)
data class PayRow(val date: String, val interest: Long, val principal: Long, val left: Long) { val pay get() = interest + principal }

fun isScheduled(terms: Terms?) = terms?.view == "credit-card" || (terms?.method != null && terms.method != "free")
fun accrualStart(start: String?, fromStart: Boolean) = start?.let { if (fromStart) plusDays(it, -1) else it }

// Дни платежей или начислений после after и не позже upTo
fun dueDates(rule: PayRule, terms: Terms?, after: String, upTo: String): List<String> {
    val end = if (rule.until != null && rule.until < upTo) rule.until else upTo
    if (terms?.method == "end" || terms?.every == "end")
        return if (rule.until != null && rule.until > after && rule.until <= upTo) listOf(rule.until) else emptyList()
    if (terms?.every == "day") {
        val dates = mutableListOf<String>()
        var date = plusDays(after, 1)
        while (date <= end) { dates += date; date = plusDays(date, 1) }
        return dates
    }
    val dates = accrualDates(rule.day, after, upTo, rule.until)
    val start = terms?.start ?: return dates
    fun month(date: String) = date.take(4).toInt() * 12 + date.substring(5, 7).toInt()
    if (terms.every != null) {
        val step = if (terms.every == "quarter") 3 else 12
        return dates.filter { it == rule.until || (it > start && (month(it) - month(start)) % step == 0) }
    }
    // Первый платеж — не раньше следующего месяца после выдачи
    return if (isScheduled(terms) && terms.view != "credit-card") dates.filter { it == rule.until || month(it) > month(start) } else dates
}

fun afterOf(rule: PayRule) = if (rule.last != null && rule.last > rule.since) rule.last else rule.since

// По какой день посчитаны проценты платежа date
private fun accrualEnd(rule: PayRule, terms: Terms?, date: String): String {
    val day = terms?.accrualDay ?: return date
    if (date == rule.until) return date
    val own = clampDate(date.take(4).toInt(), date.substring(5, 7).toInt(), day)
    return if (own <= date) own else monthLater(date, -1, day)
}

internal fun restOn(id: String, opening: Long, entries: List<Entry>, side: String, date: String) =
    maxOf(accountBalance(id, opening, entries.filter { it.date <= date }).let { if (side == "debt") -it else it }, 0)

// Что платят в день date: проценты и часть долга. after — прошлый платеж. Кредитную карту не считаем
internal fun payOn(id: String, opening: Long, entries: List<Entry>, rule: PayRule, terms: Terms?, side: String,
                  after: String, date: String): Pair<Long, Long> {
    if (terms?.view == "credit-card") return 0L to 0L
    val from = if (after == rule.since) after else accrualEnd(rule, terms, after)
    val options = InterestOptions(terms?.basis, terms?.base, terms?.rateUnit == "day", terms?.accrualDay ?: rule.day)
    val interest = if (isRate(rule.rate)) interestFor(id, opening, entries, rule.rate, side, from, accrualEnd(rule, terms, date), options) else 0
    if (!isScheduled(terms)) return interest to 0L
    val left = restOn(id, opening, entries, side, date)
    if (left == 0L) return interest to 0L
    if (date == rule.until) return interest to left
    return when (terms!!.method) {
        "diff" -> interest to minOf(rule.payment ?: 0, left)
        "annuity" -> splitPayment(rule.payment ?: 0, interest, left)
        else -> interest to 0L
    }
}

// График от прошлого платежа до конца срока или пока долг не кончится. grows — проценты остаются на счете.
// entries — операции книги, id — счет: без них график от остатка opening
fun payRows(opening: Long, rule: PayRule, terms: Terms?, side: String, grows: Boolean = false,
            limit: Int = 600, upTo: String? = null, entries: List<Entry> = emptyList(), id: String = "a"): List<PayRow> {
    val own = entries.filter { it.sourceId == id || it.targetId == id }.toMutableList()
    val rows = mutableListOf<PayRow>()
    var after = afterOf(rule)
    val end = upTo ?: rule.until ?: monthLater(after, 600)
    for (date in dueDates(rule, terms, after, end)) {
        if (rows.size >= limit) break
        val (interest, principal) = payOn(id, opening, own, rule, terms, side, after, date)
        after = date
        val change = (if (grows) interest else 0) - principal
        if (change != 0L) {
            val into = if (side == "asset") change > 0 else change < 0
            own += Entry(if (into) "" else id, if (into) id else "", kotlin.math.abs(change), date)
        }
        val left = restOn(id, opening, own, side, date)
        if (interest == 0L && principal == 0L && left == 0L) break
        rows += PayRow(date, interest, principal, left)
        if (left == 0L && principal != 0L) break
    }
    return rows
}

// Платеж в месяц на n месяцев: аннуитетный или равная часть долга
fun monthlyPayment(method: String, sum: Long, rate: Int, n: Int): Long {
    if (n < 1) return sum
    if (method != "annuity" || rate == 0) return Math.round(sum.toDouble() / n)
    val month = rate / 120_000.0
    return Math.round(sum * month / (1 - StrictMath.pow(1 + month, -n.toDouble())))
}
