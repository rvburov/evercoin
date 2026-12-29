package org.evercoin.mobile

import java.time.LocalDate
import java.time.YearMonth

enum class Kind { income, account, expense }
data class Item(
    val id: String, val kind: Kind, val opening: Long = 0, val plan: Long = 0,
    val included: Boolean = true, val currency: String = "RUB",
    val name: String? = null, val archived: Boolean = false, val icon: String = id
)

data class Entry(
    val sourceId: String, val targetId: String, val amount: Long, val date: String,
    val targetAmount: Long? = null, val id: String = java.util.UUID.randomUUID().toString(),
    val note: String = "", val tagIds: List<String> = emptyList(), val origin: String = "manual",
    // Повтор, который операция начала или по которому создана (origin "repeat")
    val repeatRuleId: String? = null
)

const val MAX_CENTS = 99_999_999_999L

fun cents(input: String): Long? {
    if (!input.matches(Regex("[0-9]{1,9}([.,][0-9]{0,2})?"))) return null
    val parts = input.replace(',', '.').split('.')
    val value = parts[0].toLong() * 100 + parts.getOrElse(1) { "" }.padEnd(2, '0').toLong()
    return value.takeIf { it in 1..MAX_CENTS }
}

fun validEntry(entry: Entry, items: List<Item> = demoItems): Boolean {
    val from = items.find { it.id == entry.sourceId } ?: return false
    val to = items.find { it.id == entry.targetId } ?: return false
    if (entry.amount !in 1..MAX_CENTS || from == to || from.archived || to.archived ||
        entry.note.length > 200 || entry.tagIds.size > 20 ||
        runCatching { LocalDate.parse(entry.date) }.isFailure) return false
    val fx = from.kind == Kind.account && to.kind == Kind.account && from.currency != to.currency
    if (if (fx) (entry.targetAmount ?: 0) !in 1..MAX_CENTS else entry.targetAmount != null) return false
    return when (from.kind) {
        Kind.income -> to.kind == Kind.account
        Kind.account -> to.kind != Kind.income
        Kind.expense -> false
    }
}

fun itemTotal(id: String, entries: List<Entry>) = entries.filter { it.targetId == id }.sumOf { it.amount }

data class Rate(val date: String, val values: Map<String, Double>)

fun convert(amount: Long, from: String, to: String, date: String, rates: List<Rate>): Long? {
    if (from == to) return amount
    if (rates.isEmpty()) return null
    val idx = rates.binarySearchBy(date) { it.date }
    val values = rates[if (idx >= 0) idx else (-idx - 2).coerceAtLeast(0)].values
    val source = values[from] ?: return null
    val target = values[to] ?: return null
    if (source <= 0 || target <= 0) return null
    return Math.round(amount * target / source)
}

enum class Step { day, week, month, year }

data class Span(val anchor: LocalDate, val step: Step) {
    val first = when (step) {
        Step.day -> anchor
        Step.week -> anchor.minusDays(anchor.dayOfWeek.value - 1L)
        Step.month -> anchor.withDayOfMonth(1)
        Step.year -> anchor.withDayOfYear(1)
    }
    fun move(by: Long, from: LocalDate = anchor): LocalDate = when (step) {
        Step.day -> from.plusDays(by)
        Step.week -> from.plusWeeks(by)
        Step.month -> from.plusMonths(by)
        Step.year -> from.plusYears(by)
    }
    val last = move(1, first).minusDays(1)
    fun plan(monthly: Long): Long {
        var day = first
        var total = 0.0
        while (day <= last) {
            val end = minOf(last, YearMonth.from(day).atEndOfMonth())
            total += monthly.toDouble() * (end.dayOfMonth - day.dayOfMonth + 1) / day.lengthOfMonth()
            day = end.plusDays(1)
        }
        return Math.round(total / 100) * 100
    }
}

class Statement(val items: List<Item>, entries: List<Entry>, month: YearMonth,
                val currency: String = "RUB", rates: List<Rate> = emptyList(),
                val span: Span = Span(month.atDay(1), Step.month)) {
    val end = span.last.toString()
    val byId = items.associateBy { it.id }
    val rows: List<Entry>
    val income: Long
    val expense: Long
    val balance: Long
    private val values = items.associate { it.id to it.opening }.toMutableMap()
    fun value(item: Item) = values.getValue(item.id)
    fun unit(item: Item) = if (item.kind == Kind.account) item.currency else currency

    init {
        val first = span.first.toString()
        val current = mutableListOf<Entry>()
        var received = 0L
        var spent = 0L
        for (entry in entries) {
            if (entry.date > end) continue
            val source = byId.getValue(entry.sourceId)
            val target = byId.getValue(entry.targetId)
            if (source.kind == Kind.account) values[source.id] = value(source) - entry.amount
            if (target.kind == Kind.account) values[target.id] = value(target) + (entry.targetAmount ?: entry.amount)
            if (entry.date < first) continue
            current.add(entry)
            val category = when {
                source.kind == Kind.income -> source
                target.kind == Kind.expense -> target
                else -> continue
            }
            val account = if (source.kind == Kind.income) target else source
            val amount = convert(entry.amount, account.currency, currency, entry.date, rates) ?: continue
            values[category.id] = value(category) + amount
            if (category.kind == Kind.income) received += amount else spent += amount
        }
        rows = current.asReversed().sortedByDescending { it.date }
        income = received
        expense = spent
        balance = items.filter { it.kind == Kind.account && it.included }
            .sumOf { convert(value(it), it.currency, currency, end, rates) ?: 0L }
    }
}
