package org.evercoin.mobile

import java.time.LocalDate
import java.time.temporal.ChronoUnit

// «Запланировано», как apps/web/src/plans.ts: операции и напоминания на будущие дни.
// Деньгами они не считаются, пока день не наступил (docs/MONEY.md)
data class Plan(
    val id: String, val sourceId: String, val targetId: String, val amount: Long,
    val targetAmount: Long? = null, val note: String = "", val tagIds: List<String> = emptyList(),
    // operation — запишется сама в свой день, reminder — придет напоминание за before дней
    val mode: String = "operation", val before: Int = 0,
    // Повтор; null — один раз
    val repeat: Schedule? = null,
    // Ближайшая дата и время, когда запишется операция или придет напоминание
    val date: String, val time: String = DEFAULT_PLAN_TIME,
    // Будущая операция книги: разовая строка (op == id) или первая дата повтора
    val op: String? = null,
    // Счет «Долги»: кто должен
    val who: String? = null, val whoKind: String? = null,
) {
    val reminder get() = mode == "reminder"
    // Напоминание приходит за before дней
    val remindDate get() = plusDays(date, -before.toLong())
    // Для «Записать»: разовая операция книги или дата повтора
    val target get() = if (op == id) "future" else "repeat"
    // Строка ленты или окна операции на эту дату
    fun entry(day: String = date) = Entry(sourceId, targetId, amount, day, targetAmount, id, note, tagIds, who = who, whoKind = whoKind)
}

const val DEFAULT_PLAN_TIME = "09:00"
// «В этот же день», «За 1 день» … «За 7 дней»
val PLAN_BEFORE = listOf(0, 1, 2, 3, 7)

// Пора записать или пропустить: напоминание уже пришло
fun Plan.isDue(today: String) = reminder && remindDate <= today

// Строки вкладки «Операции» или «Напоминания», ближайшие сверху
fun planRows(plans: List<Plan>, mode: String) = plans.filter { it.mode == mode }.sortedBy { it.date }

// Даты операции с from по to: ближайшая и повторы после нее
fun datesOf(plan: Plan, from: String, to: String): List<String> {
    val first = if (plan.date in from..to) listOf(plan.date) else emptyList()
    val rule = plan.repeat ?: return first
    if (to < plan.date) return first
    val until = rule.until?.takeIf { it.isNotEmpty() && it < to } ?: to
    val floor = plusDays(from, -1)
    return first + nextDates(plan.date, rule.copy(until = until), 100, if (floor > plan.date) floor else plan.date)
}

// Доходы и расходы будущего отрезка — только операции: напоминания денег не меняют.
// Другие валюты — по последнему курсу
fun plannedTotals(book: Book, from: String, to: String): Pair<Long, Long> {
    var income = 0L
    var expense = 0L
    val byId = book.items.associateBy { it.id }
    val last = book.rates.lastOrNull()?.date ?: to
    for (plan in planRows(book.planned, "operation")) {
        val source = byId[plan.sourceId] ?: continue
        val target = byId[plan.targetId] ?: continue
        val gets = source.kind == Kind.income
        if (!gets && target.kind != Kind.expense) continue
        val times = datesOf(plan, from, to).size
        if (times == 0) continue
        val sum = times * (convert(plan.amount, (if (gets) target else source).currency, book.currency, last, book.rates) ?: 0L)
        if (gets) income += sum else expense += sum
    }
    // И проценты с платежами из карточек счетов
    val (gain, loss) = interestTotals(book, from, to)
    return income + gain to expense + loss
}

// Расписание от новой ближайшей даты: число месяца и день недели — от нее (scheduleAt в packages/domain)
fun scheduleAt(rule: Schedule, date: String): Schedule {
    if (rule.unit == "month" || rule.unit == "year") return rule.copy(days = null, anchor = anchorAt(rule, date))
    if (rule.unit != "week") return rule.copy(days = null, anchor = null)
    val day = LocalDate.parse(date).dayOfWeek.value
    val days = rule.days?.takeIf { it.isNotEmpty() } ?: listOf(day)
    return rule.copy(anchor = null, days = if (day in days) days else listOf(day))
}

// «31-го» в коротком месяце приходится на 28–30: дата совпала с расписанием — число остается прежним
private fun anchorAt(rule: Schedule, date: String): String {
    val anchor = rule.anchor?.takeIf { it.isNotEmpty() } ?: return date
    val day = LocalDate.parse(date)
    val same = rule.unit == "month" || anchor.substring(5, 7) == date.substring(5, 7)
    if (!same || day.withDayOfMonth(minOf(anchor.substring(8).toInt(), day.lengthOfMonth())) != day) return date
    val months = ChronoUnit.MONTHS.between(LocalDate.parse(anchor).withDayOfMonth(1), day.withDayOfMonth(1))
    val step = if (rule.unit == "month") rule.every else rule.every * 12
    return if (anchor <= date && months % maxOf(1, step) == 0L) anchor else date
}

// Ближайшая дата нового расписания: у месяца и года — их дата, у дней и недель — прежняя ближайшая, не раньше сегодня
fun planDate(rule: Schedule, date: String, today: String): String {
    val from = if (date > today && (rule.unit == "day" || rule.unit == "week")) date else today
    if (rule.unit == "day") return from
    if (rule.unit == "week") {
        val weekday = LocalDate.parse(from).dayOfWeek.value
        val days = rule.days?.takeIf { it.isNotEmpty() } ?: listOf(weekday)
        return if (weekday in days) from else nextDates(from, rule, 1).firstOrNull() ?: from
    }
    return nextDates(plusDays(from, -1), rule, 1).firstOrNull() ?: from
}
