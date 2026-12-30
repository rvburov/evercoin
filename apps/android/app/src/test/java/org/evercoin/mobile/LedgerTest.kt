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

    private fun spanOf(json: com.google.gson.JsonObject): Span {
        val custom = json["custom"].takeUnless { it.isJsonNull }?.asJsonArray
        return Span(java.time.LocalDate.parse(json["anchor"].asString), Step.valueOf(json["step"].asString),
            custom?.let { java.time.LocalDate.parse(it[0].asString) to java.time.LocalDate.parse(it[1].asString) })
    }

    private fun json(span: Span) = com.google.gson.JsonObject().apply {
        addProperty("step", span.step.name)
        addProperty("anchor", span.anchor.toString())
        add("custom", span.custom?.let { (a, b) -> com.google.gson.JsonArray().apply { add(a.toString()); add(b.toString()) } }
            ?: com.google.gson.JsonNull.INSTANCE)
    }

    // Периоды веба и сервера (packages/domain/src/period.ts) на общих примерах
    @Test fun sharedPeriods() {
        val period = fixture["period"].asJsonObject
        fun cases(name: String) = period[name].asJsonArray.map { it.asJsonObject }
        fun day(value: com.google.gson.JsonElement) = java.time.LocalDate.parse(value.asString)
        fun range(span: Span) = listOf(span.first.toString(), span.last.toString())
        fun list(value: com.google.gson.JsonElement) = value.asJsonArray.map { it.asString }
        for (case in cases("weekRange")) assertEquals(list(case["expected"]), range(Span(day(case["args"].asJsonArray[0]), Step.week)))
        for (case in cases("monthRange")) assertEquals(list(case["expected"]),
            range(Span(YearMonth.parse(case["args"].asJsonArray[0].asString).atDay(1), Step.month)))
        for (case in cases("spanRange")) assertEquals(list(case["expected"]), range(spanOf(case["args"].asJsonArray[0].asJsonObject)))
        for (case in cases("shiftSpan")) {
            val args = case["args"].asJsonArray
            assertEquals(case["expected"], json(spanOf(args[0].asJsonObject).shift(args[1].asInt)))
        }
        for (case in cases("withStep")) {
            val args = case["args"].asJsonArray
            assertEquals(case["expected"], json(spanOf(args[0].asJsonObject).withStep(Step.valueOf(args[1].asString))))
        }
        for (case in cases("withMonth")) {
            val args = case["args"].asJsonArray
            assertEquals(case["expected"], json(spanOf(args[0].asJsonObject).withMonth(YearMonth.parse(args[1].asString))))
        }
        for (case in cases("reveal")) {
            val args = case["args"].asJsonArray
            assertEquals(case["expected"], json(spanOf(args[0].asJsonObject).reveal(day(args[1]))))
        }
        for (case in cases("fromRange")) {
            val args = case["args"].asJsonArray
            val today = if (args.size() > 3 && !args[3].isJsonNull) day(args[3]) else null
            assertEquals(case["expected"], json(Span.fromRange(spanOf(args[0].asJsonObject), day(args[1]), day(args[2]), today)))
        }
        for (case in cases("prorate")) {
            val args = case["args"].asJsonArray
            val bounds = list(args[1])
            if (!args[0].isJsonPrimitive) continue
            val span = Span(java.time.LocalDate.parse(bounds[0]), Step.day, java.time.LocalDate.parse(bounds[0]) to java.time.LocalDate.parse(bounds[1]))
            assertEquals(case.toString(), case["expected"].asLong, span.plan(args[0].asLong))
        }
        // Части статистики: месяц — недели с понедельника, свой период больше 14 дней — недели
        val month = Span(java.time.LocalDate.parse("2026-12-02"), Step.month).parts()!!
        assertEquals(Step.week, month.first)
        assertEquals("2026-12-01" to "2026-12-06", month.second.first().let { it.first.toString() to it.second.toString() })
        assertEquals("2026-12-28" to "2026-12-31", month.second.last().let { it.first.toString() to it.second.toString() })
        val custom = Span(java.time.LocalDate.parse("2026-12-02"), Step.month,
            java.time.LocalDate.parse("2026-11-10") to java.time.LocalDate.parse("2026-12-20")).parts()!!
        assertEquals(Step.week, custom.first)
        assertNull(Span(java.time.LocalDate.parse("2026-12-02"), Step.day).parts())
    }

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

    // Проценты и графики (packages/domain/src/interest.ts, terms.ts) на общих примерах
    @Test fun sharedInterestAndTerms() {
        val interest = fixture["interest"].asJsonObject
        val ledger = interest["ledger"].asJsonObject
        val openings = ledger["items"].asJsonArray.associate { it.asJsonObject["id"].asString to it.asJsonObject["opening"].asLong }
        val moves = ledger["entries"].asJsonArray.map { it.asJsonObject }
            .map { Entry(it["sourceId"].asString, it["targetId"].asString, it["amount"].asLong, it["date"].asString) }
        fun text(value: com.google.gson.JsonElement) = value.takeUnless { it.isJsonNull }?.asString
        for (case in interest["accrualDates"].asJsonArray.map { it.asJsonObject }) {
            val args = case["args"].asJsonArray
            assertEquals(case["expected"].asJsonArray.map { it.asString },
                accrualDates(args[0].asInt, args[1].asString, args[2].asString, text(args[3])))
        }
        for (case in interest["interestFor"].asJsonArray.map { it.asJsonObject }) {
            val args = case["args"].asJsonArray
            val id = args[0].asString
            assertEquals(case.toString(), case["expected"].asLong,
                interestFor(id, openings.getValue(id), moves, args[1].asInt, args[2].asString, args[3].asString, args[4].asString))
        }
        val terms = fixture["terms"].asJsonObject
        for (case in terms["payRows"].asJsonArray.map { it.asJsonObject }) {
            val args = case["args"].asJsonArray
            val rule = args[1].asJsonObject
            val own = args[2].asJsonObject
            fun com.google.gson.JsonObject.str(key: String) = get(key)?.takeUnless { it.isJsonNull }?.asString
            val rows = payRows(args[0].asLong,
                PayRule(rule["rate"].asInt, rule["day"].asInt, rule["since"].asString, rule.str("last"), rule.str("until"), rule.get("payment")?.asLong),
                Terms(own.str("view"), own.str("start"), own.str("method"), own.str("rateUnit")), args[3].asString, args[4].asBoolean)
            val expected = case["expected"].asJsonArray
            assertEquals(case.toString(), listOf(expected[0].asInt, expected[1].asLong, expected[2].asString, expected[3].asLong, expected[4].asLong),
                listOf(rows.size, rows.first().pay, rows.last().date, rows.last().pay, rows.sumOf { it.interest }))
        }
        for (case in terms["monthlyPayment"].asJsonArray.map { it.asJsonObject }) {
            val args = case["args"].asJsonArray
            assertEquals(case["expected"].asLong, monthlyPayment(args[0].asString, args[1].asLong, args[2].asInt, args[3].asInt))
        }
        for (case in terms["termEnd"].asJsonArray.map { it.asJsonObject }) {
            val args = case["args"].asJsonArray
            val term = args[1].asJsonObject
            assertEquals(case["expected"].asString, termEnd(args[0].asString, term["count"].asInt, term["unit"].asString,
                args[2].takeUnless { it.isJsonNull }?.asInt))
        }
    }
}
