package org.evercoin.mobile

import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.ChronoUnit

// Расписание повтора, как RepeatSchedule в packages/domain. until null — без окончания
data class Schedule(
    val unit: String, val every: Int = 1, val days: List<Int>? = null,
    val anchor: String? = null, val until: String? = null
)

// Новое расписание с вкладки окна «Повтор»: неделя — день даты, месяц и год — от даты
fun startSchedule(unit: String, base: String): Schedule {
    val day = LocalDate.parse(base)
    return Schedule(unit, 1, if (unit == "week") listOf(day.dayOfWeek.value) else null,
        if (unit == "month" || unit == "year") base else null)
}

// nextDates из packages/domain/src/repeat.ts: до limit дат после after (и после base).
// Примеры — shared/fixtures/domain.json, их проверяют веб, сервер, Kotlin и Swift
fun nextDates(base: String, rule: Schedule, limit: Int, after: String = base): List<String> {
    val found = mutableListOf<String>()
    if (rule.unit == "once") return found
    val every = maxOf(1, rule.every)
    val floor = if (after > base) after else base
    val until = rule.until?.takeIf { it.isNotEmpty() }
    // false — дальше искать не нужно
    fun accept(date: LocalDate): Boolean {
        val text = date.toString()
        if (text <= floor) return true
        if (until != null && text > until) return false
        found += text
        return found.size < limit
    }
    val start = LocalDate.parse(base)
    when (rule.unit) {
        "day" -> {
            // Сразу к нужному шагу: повтор мог начаться давно
            val skip = maxOf(0L, ChronoUnit.DAYS.between(start, LocalDate.parse(floor)) / every - 1)
            var step = skip + 1
            while (step < skip + 40_000 && accept(start.plusDays(step * every))) step++
        }
        "week" -> {
            val monday = start.minusDays(start.dayOfWeek.value - 1L)
            val days = (rule.days?.takeIf { it.isNotEmpty() } ?: listOf(start.dayOfWeek.value)).sorted()
            var week = 0L
            outer@ while (week < 6000) {
                for (day in days) if (!accept(monday.plusDays(week * 7 + day - 1))) break@outer
                week += every
            }
        }
        else -> {
            val anchor = LocalDate.parse(rule.anchor?.takeIf { it.isNotEmpty() } ?: base)
            val months = if (rule.unit == "month") every else every * 12
            for (step in 0 until 2400) {
                val total = anchor.monthValue - 1 + step * months
                val month = YearMonth.of(anchor.year + total / 12, total % 12 + 1)
                if (!accept(month.atDay(minOf(anchor.dayOfMonth, month.lengthOfMonth())))) break
            }
        }
    }
    return found
}

// Форма числа для текстов «Каждые 2 недели» / «Каждые 5 недель»
fun pluralForm(count: Int, lang: String): String {
    if (lang != "ru") return if (count == 1) "one" else "other"
    val tens = count % 100
    return when {
        count % 10 == 1 && tens != 11 -> "one"
        count % 10 in 2..4 && tens !in 12..14 -> "few"
        else -> "many"
    }
}

// «А и Б», «А, Б и В»: шаблон format.andList
fun andList(items: List<String>, pattern: String): String =
    if (items.size <= 1) items.firstOrNull().orEmpty()
    else pattern.replace("{{list}}", items.dropLast(1).joinToString(", ")).replace("{{last}}", items.last())

// datesText из RepeatSheet.tsx: «25, 26 и 27 ноября», «29 ноября, 6 и 13 декабря»,
// «24 ноября 2028 и 2030». Год пишется, если он не год операции
fun datesText(dates: List<String>, baseYear: String, months: List<String>, and: String): String {
    fun dayMonth(date: String) = date.substring(8).toInt().toString() + " " + months[date.substring(5, 7).toInt() - 1]
    if (dates.size > 1 && dates.all { it.substring(5) == dates[0].substring(5) })
        return dayMonth(dates[0]) + " " + andList(dates.map { it.take(4) }, and)
    val parts = mutableListOf<String>()
    var index = 0
    while (index < dates.size) {
        val year = dates[index].take(4)
        val groups = mutableListOf<String>()
        while (index < dates.size && dates[index].take(4) == year) {
            val month = dates[index].take(7)
            val days = mutableListOf<String>()
            while (index < dates.size && dates[index].take(7) == month) days += dates[index++].substring(8).toInt().toString()
            groups += andList(days, and) + " " + months[month.substring(5).toInt() - 1]
        }
        parts += groups.joinToString(", ") + if (year == baseYear) "" else " $year"
    }
    return parts.joinToString(", ")
}
