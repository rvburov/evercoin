package org.evercoin.mobile

import java.time.LocalDate

// Статистика как в apps/web/src/Stats.tsx: статьи периода по убыванию суммы, кольцо из семи
// крупных долей в цвете статьи и серой доли остальных, суммы по частям периода
data class TagSum(val amount: Long, val count: Int)
data class CategoryRow(val item: Item, val amount: Long, val count: Int, val tags: Map<String, TagSum>, val untagged: Long)
data class Slice(val id: String, val value: Long, val color: String?)

const val RING_TOP = 7

// Доли и планы — в основной валюте, другие валюты по курсу дня операции
fun categoryRows(items: List<Item>, entries: List<Entry>, kind: Kind, from: String, to: String,
                 currency: String, rates: List<Rate>): List<CategoryRow> {
    val byId = items.associateBy { it.id }
    val sums = linkedMapOf<String, CategoryRow>()
    for (entry in entries) {
        if (entry.date < from || entry.date > to) continue
        val item = byId[if (kind == Kind.expense) entry.targetId else entry.sourceId] ?: continue
        if (item.kind != kind) continue
        val account = byId[if (kind == Kind.expense) entry.sourceId else entry.targetId] ?: continue
        val amount = convert(entry.amount, account.currency, currency, entry.date, rates) ?: continue
        val row = sums[item.id] ?: CategoryRow(item, 0, 0, emptyMap(), 0)
        val tags = row.tags.toMutableMap()
        for (tag in entry.tagIds) {
            val part = tags[tag] ?: TagSum(0, 0)
            tags[tag] = TagSum(part.amount + amount, part.count + 1)
        }
        sums[item.id] = CategoryRow(item, row.amount + amount, row.count + 1, tags,
            row.untagged + if (entry.tagIds.isEmpty()) amount else 0)
    }
    return sums.values.sortedByDescending { it.amount }
}

fun slicesOf(rows: List<CategoryRow>): List<Slice> {
    val rest = rows.drop(RING_TOP).sumOf { it.amount }
    return rows.take(RING_TOP).map { Slice(it.item.id, it.amount, it.item.color) } +
        if (rest > 0) listOf(Slice("rest", rest, null)) else emptyList()
}

// Доход и расход отрезка в основной валюте: как плашка периода
fun periodSums(items: List<Item>, entries: List<Entry>, from: String, to: String,
               currency: String, rates: List<Rate>): Pair<Long, Long> {
    val byId = items.associateBy { it.id }
    var income = 0L
    var expense = 0L
    for (entry in entries) {
        if (entry.date < from || entry.date > to) continue
        val source = byId[entry.sourceId] ?: continue
        val target = byId[entry.targetId] ?: continue
        if (source.kind == Kind.income) convert(entry.amount, target.currency, currency, entry.date, rates)?.let { income += it }
        else if (target.kind == Kind.expense) convert(entry.amount, source.currency, currency, entry.date, rates)?.let { expense += it }
    }
    return income to expense
}

// Номер недели по ISO: неделя с понедельника, номер — по четвергу
fun weekNumber(date: LocalDate): Int = date.get(java.time.temporal.IsoFields.WEEK_OF_WEEK_BASED_YEAR)

// Короткая сумма таблицы: 860, 7,8к, 174к, 2 018к
fun shortSum(kopecks: Long, thousand: String, locale: java.util.Locale): String {
    val rubles = kotlin.math.abs(kopecks) / 100.0
    if (rubles < 1000) return Math.round(rubles).toString()
    val thousands = rubles / 1000
    val digits = if (thousands < 10) 1 else 0
    val format = java.text.NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = digits }
    return format.format(java.math.BigDecimal(thousands).setScale(digits, java.math.RoundingMode.HALF_UP)) + thousand
}

// Сумма фильтра ленты: «1 200,50» → копейки; пусто или не число — null
fun amountOf(text: String): Long? {
    val clean = text.filterNot { it.isWhitespace() || it == '\u00a0' || it == '\u202f' }.replace(',', '.')
    val value = clean.takeIf { it.isNotEmpty() }?.toBigDecimalOrNull()?.takeIf { it.signum() >= 0 } ?: return null
    return value.movePointRight(2).setScale(0, java.math.RoundingMode.HALF_UP).toLong()
}
