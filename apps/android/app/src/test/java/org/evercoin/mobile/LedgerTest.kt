package org.evercoin.mobile

import com.google.gson.JsonParser
import java.time.YearMonth
import org.junit.Assert.*
import org.junit.Test

class LedgerTest {
    @Test fun periodCrossesYearAndProratesLeapFebruary() {
        val week = Span(java.time.LocalDate.parse("2025-01-01"), Step.week)
        assertEquals("2024-12-30", week.first.toString())
        assertEquals("2025-01-05", week.last.toString())
        assertEquals(700L, week.plan(3100))
        assertEquals(100L, Span(java.time.LocalDate.parse("2024-02-29"), Step.day).plan(2900))
        val entries = listOf("2024-12-29", "2024-12-30", "2025-01-05", "2025-01-06").map { Entry("a", "e", 100, it) }
        val result = Statement(listOf(Item("a", Kind.account, 1000), Item("e", Kind.expense)), entries, YearMonth.from(week.first), span = week)
        assertEquals(200L, result.expense)
        assertEquals(700L, result.balance)
    }

    private val fixture = javaClass.getResourceAsStream("/domain.json")!!.bufferedReader()
        .use { JsonParser.parseReader(it).asJsonObject }

    @Test fun transferUsesTheDayRateAndPreservesActualCredit() {
        val rates = listOf(Rate("2026-02-01", mapOf("RUB" to 90.0, "USD" to 1.0)),
            Rate("2026-02-28", mapOf("RUB" to 95.0, "USD" to 1.0)))
        assertEquals(100L, convert(9000, "RUB", "USD", "2026-02-03", rates))
        assertNull(convert(9000, "RUB", "EUR", "2026-02-03", rates))
        val accounts = listOf(Item("card", Kind.account, opening = 9000), Item("usd", Kind.account, currency = "USD"))
        val transfer = Entry("card", "usd", 9000, "2026-02-03", 98)
        val statement = Statement(accounts, listOf(transfer), YearMonth.of(2026, 2), "RUB", rates)
        assertEquals(9310L, statement.balance)
        assertEquals(0L, statement.income)
        assertEquals(0L, statement.expense)
    }

    @Test fun sharedBalances() {
        val ledger = fixture["ledger"].asJsonObject
        val items = ledger["items"].asJsonArray.map { row ->
            val i = row.asJsonObject
            Item(i["id"].asString, Kind.valueOf(i["kind"].asString), i["opening"].asLong,
                included = i["included"].asBoolean, currency = i["currency"]?.asString ?: "RUB")
        }
        val entries = ledger["entries"].asJsonArray.map { row ->
            val e = row.asJsonObject
            Entry(e["sourceId"].asString, e["targetId"].asString, e["amount"].asLong,
                e["date"].asString, e["targetAmount"]?.asLong)
        }
        for (name in listOf("accountBalance", "itemTotal", "totalBalance", "totals")) {
            for (row in fixture["balance"].asJsonObject[name].asJsonArray) {
                val args = row.asJsonObject["args"].asJsonArray
                val expected = row.asJsonObject["expected"]
                val id = args[0].asString
                val end = when {
                    args[1].isJsonNull -> "9999-12-31"
                    name == "totals" -> args[1].asJsonArray[1].asString
                    else -> args[1].asString
                }
                val filtered = entries.filter { it.date <= end }
                val statement = Statement(items, filtered, YearMonth.parse(end.take(7)), id)
                when (name) {
                    "totals" -> {
                        assertEquals(expected.asJsonObject["income"].asLong, statement.income)
                        assertEquals(expected.asJsonObject["expense"].asLong, statement.expense)
                    }
                    "totalBalance" -> assertEquals(expected.asLong, statement.balance)
                    "itemTotal" -> assertEquals(expected.asLong, itemTotal(id, filtered))
                    else -> assertEquals(expected.asLong, statement.value(items.first { it.id == id }))
                }
            }
        }
    }

    @Test fun amountAndDirections() {
        assertEquals(1234L, cents("12,34"))
        assertEquals(1L, cents("0.01"))
        assertEquals(MAX_CENTS, cents("999999999.99"))
        listOf("0", "-1", "", "3.001", "1e7", "1000000000", "1.2,3").forEach { assertNull(cents(it)) }
        val entry = Entry("card", "cash", 100, "2026-12-01")
        assertTrue(validEntry(entry))
        assertFalse(validEntry(entry.copy(targetId = "card")))
        assertFalse(validEntry(entry.copy(sourceId = "salary", targetId = "food")))
        assertFalse(validEntry(entry.copy(amount = 0)))
        assertFalse(validEntry(entry.copy(date = "2026-02-29")))
    }

    @Test fun demoScenario() {
        val month = YearMonth.of(2026, 12)
        val date = "2026-12-01"
        val seed = demoEntries(date)
        val start = Statement(demoItems, seed, month)
        val added = listOf(Entry("card", "food", 101, date), Entry("salary", "cash", 500, date),
            Entry("cash", "card", 300, date))
        assertTrue(added.all { validEntry(it) })
        val end = Statement(demoItems, seed + added, month)
        assertEquals(start.balance + 399, end.balance)
        assertEquals(start.income + 500, end.income)
        assertEquals(start.expense + 101, end.expense)
        assertEquals(added.last(), end.rows.first())
        val next = Statement(demoItems, seed + added, month.plusMonths(1))
        assertEquals(end.balance, next.balance)
        assertTrue(next.rows.isEmpty())
    }

    @Test fun sharedRepeatDates() {
        for (row in fixture["repeat"].asJsonObject["nextDates"].asJsonArray) {
            val args = row.asJsonObject["args"].asJsonArray
            val json = args[1].asJsonObject
            fun opt(key: String) = json[key]?.takeUnless { it.isJsonNull }
            val rule = Schedule(json["unit"].asString, json["every"].asInt, opt("days")?.asJsonArray?.map { it.asInt },
                opt("anchor")?.asString, opt("until")?.asString)
            val after = if (args.size() > 3) args[3].asString else args[0].asString
            val expected = row.asJsonObject["expected"].asJsonArray.map { it.asString }
            assertEquals(row.toString(), expected, nextDates(args[0].asString, rule, args[2].asInt, after))
        }
    }

    @Test fun repeatTexts() {
        assertEquals(listOf("one", "few", "many", "many", "many", "one", "few", "many"),
            listOf(1, 2, 5, 11, 12, 21, 22, 25).map { pluralForm(it, "ru") })
        assertEquals(listOf("one", "other"), listOf(1, 2).map { pluralForm(it, "en") })
        val months = "января,февраля,марта,апреля,мая,июня,июля,августа,сентября,октября,ноября,декабря".split(",")
        val and = "{{list}} и {{last}}"
        assertEquals("25, 26 и 27 ноября", datesText(listOf("2026-11-25", "2026-11-26", "2026-11-27"), "2026", months, and))
        assertEquals("29 ноября, 6 и 13 декабря", datesText(listOf("2026-11-29", "2026-12-06", "2026-12-13"), "2026", months, and))
        assertEquals("24 ноября 2028 и 2030", datesText(listOf("2028-11-24", "2030-11-24"), "2026", months, and))
        assertEquals("30 декабря, 6 января 2027", datesText(listOf("2026-12-30", "2027-01-06"), "2026", months, and))
        assertEquals(Schedule("week", 1, listOf(3)), startSchedule("week", "2026-12-30"))
        assertEquals(Schedule("month", 1, null, "2026-12-30"), startSchedule("month", "2026-12-30"))
    }
}
