package org.evercoin.mobile

import java.time.LocalDate
import java.time.YearMonth

enum class Kind { income, account, expense }
data class Item(
    val id: String, val kind: Kind, val opening: Long = 0, val plan: Long = 0,
    val included: Boolean = true, val currency: String = "RUB",
    val name: String? = null, val archived: Boolean = false, val icon: String = id,
    // Цвет статьи из палитры (Ink.of); у счетов цвет плитки свой
    val color: String? = null,
    // Тип счета (cash, current, deposit, investment, loan), проценты и условия — JSON сервера как есть
    val type: String = "current", val interest: String? = null, val terms: String? = null,
    // Место плитки среди статей того же вида
    val position: Int = 0,
    // Подсказка помощнику своими словами; system — статью завело приложение (проценты, «Вложения»)
    val hint: String = "", val system: Boolean = false,
    // Какую статью завело приложение: interest, loan-interest, growth, loss
    val role: String? = null
)

data class Entry(
    val sourceId: String, val targetId: String, val amount: Long, val date: String,
    val targetAmount: Long? = null, val id: String = java.util.UUID.randomUUID().toString(),
    val note: String = "", val tagIds: List<String> = emptyList(), val origin: String = "manual",
    // Повтор, который операция начала или по которому создана (origin "repeat")
    val repeatRuleId: String? = null,
    // Магазин и карта, которые помощник взял из фразы или SMS: по ним «Что запомнил» считает встречи
    val place: String? = null, val card: String? = null,
    // Счет, за который проценты или дивиденды; в счете «Долги» — кто должен (whoKind org — организация)
    val forId: String? = null, val who: String? = null, val whoKind: String? = null,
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

// Остаток счета на сегодня: операции книги уже не позже сегодняшнего дня
fun restOf(book: Book, item: Item): Long =
    Statement(book.items, book.entries, YearMonth.now(), book.currency, book.rates, Span(LocalDate.now(), Step.day)).value(item)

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

// Период плашки (packages/domain/src/period.ts): шаг листания и опорная дата
// либо свой отрезок из календаря. Один период на главной, в ленте и статистике
data class Span(val anchor: LocalDate, val step: Step, val custom: Pair<LocalDate, LocalDate>? = null) {
    val first: LocalDate = custom?.first ?: when (step) {
        Step.day -> anchor
        Step.week -> anchor.minusDays(anchor.dayOfWeek.value - 1L)
        Step.month -> anchor.withDayOfMonth(1)
        Step.year -> anchor.withDayOfYear(1)
    }
    val last: LocalDate = custom?.second ?: when (step) {
        Step.day -> anchor
        Step.week -> first.plusDays(6)
        Step.month -> YearMonth.from(anchor).atEndOfMonth()
        Step.year -> anchor.withMonth(12).withDayOfMonth(31)
    }

    // Стрелки листают шаг, свой период сдвигается на свою длину
    fun shift(direction: Int): Span {
        if (custom != null) {
            val length = java.time.temporal.ChronoUnit.DAYS.between(first, last) + 1
            return copy(custom = first.plusDays(direction * length) to last.plusDays(direction * length))
        }
        return copy(anchor = when (step) {
            Step.day -> anchor.plusDays(direction.toLong())
            Step.week -> anchor.plusDays(7L * direction)
            Step.month -> anchor.plusMonths(direction.toLong())
            Step.year -> anchor.plusMonths(12L * direction)
        })
    }

    // Другой шаг на том же месте; после своего периода — сегодня, если оно внутри, иначе начало
    fun withStep(next: Step, today: LocalDate? = null): Span =
        if (custom == null) Span(anchor, next) else Span(if (today != null && today in first..last) today else first, next)

    fun isCurrent(today: LocalDate) = custom == null && today in first..last
    // Тот же шаг на сегодня; после своего периода — текущий месяц
    fun current(today: LocalDate) = Span(today, if (custom != null) Step.month else step)
    fun withMonth(month: YearMonth) = Span(month.atDay(minOf(anchor.dayOfMonth, month.lengthOfMonth())), step)
    // Сохраненная операция видна: вне периода он переходит к ней
    fun reveal(date: LocalDate) = if (date in first..last) this else Span(date, step)

    // Части для графика и таблицы статистики: год — месяцы, месяц — недели,
    // неделя — дни, у дня частей нет. Свой период — самые мелкие части, которых не больше 14
    fun parts(): Pair<Step, List<Pair<LocalDate, LocalDate>>>? {
        if (custom != null) {
            for (unit in listOf(Step.day, Step.week, Step.month)) split(unit, 14)?.let { return unit to it }
            return Step.year to split(Step.year)!!
        }
        val unit = when (step) { Step.year -> Step.month; Step.month -> Step.week; Step.week -> Step.day; Step.day -> return null }
        return unit to split(unit)!!
    }

    fun split(unit: Step, limit: Int = Int.MAX_VALUE): List<Pair<LocalDate, LocalDate>>? {
        val parts = mutableListOf<Pair<LocalDate, LocalDate>>()
        var from = first
        while (from <= last) {
            val end = Span(from, unit).last
            val to = minOf(end, last)
            parts += from to to
            if (parts.size > limit) return null
            from = to.plusDays(1)
        }
        return parts
    }

    // Месячный план на отрезок: по дням каждого месяца, до рубля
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

    companion object {
        // Отрезок из календаря: целый день, неделя, месяц или год становится шагом
        fun fromRange(span: Span, start: LocalDate, end: LocalDate, today: LocalDate?): Span {
            val anchor = if (today != null && today in start..end) today else start
            for (step in Step.entries) {
                val whole = Span(anchor, step)
                if (whole.first == start && whole.last == end) return whole
            }
            return span.copy(custom = start to end)
        }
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

// Подсказка под «Откуда» и «Куда» в окне операции (partyNote в apps/web/src/OperationComposer.tsx)
sealed interface PartyNote {
    // Счет: остаток
    data class Rest(val balance: Long) : PartyNote
    // Кредитная карта: свободный лимит; lack — сколько не хватает на эту трату
    data class Card(val free: Long, val limit: Long, val lack: Long) : PartyNote
    // Статья: сумма за месяц операции без нее самой и план; over — расход с ней выходит за план
    data class Month(val spent: Long, val plan: Long, val over: Boolean) : PartyNote
}

// amount — сумма операции в валюте счета списания, inMain — в основной валюте; editing — операция до правки
fun partyNote(book: Book, item: Item, source: Boolean, amount: Long, inMain: Long, date: String, editing: Entry?): PartyNote {
    if (item.kind == Kind.account) {
        val balance = accountBalance(item.id, item.opening, book.entries)
        val terms = item.terms?.let { runCatching { org.json.JSONObject(it) }.getOrNull() }
        if (terms != null && terms.optString("view") == "credit-card" && terms.has("limit") && !terms.isNull("limit")) {
            val limit = terms.getLong("limit")
            // Прежняя трата с карты при правке снова свободна
            val free = limit + balance + if (editing?.sourceId == item.id) editing.amount else 0
            return PartyNote.Card(free, limit, if (source) maxOf(0, amount - free) else 0)
        }
        return PartyNote.Rest(balance)
    }
    val month = YearMonth.parse(date.take(7))
    val spent = Statement(book.items, book.entries.filterNot { it.id == editing?.id }, month, book.currency, book.rates).value(item)
    // Перерасход плохой только у расхода; доход сверх плана — хорошо
    return PartyNote.Month(spent, item.plan, item.kind == Kind.expense && item.plan > 0 && spent + inMain > item.plan)
}

// Курс для проверки перевода между валютами: сколько более дешевой валюты за 1 более дорогую.
// forward — дешевле валюта списания
fun fxRate(spent: Long, got: Long): Pair<Double, Boolean>? {
    if (spent <= 0 || got <= 0) return null
    val forward = spent.toDouble() / got >= 1
    return (if (forward) spent.toDouble() / got else got.toDouble() / spent) to forward
}
