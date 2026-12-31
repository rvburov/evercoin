package org.evercoin.mobile

import java.time.YearMonth
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ApiTest {
    @Test fun catalogWritesOnlyTheRequestedFields() {
        val id = "00000000-0000-4000-8000-000000000007"
        val book = Book(emptyList(), emptyList(), id)
        val sent = mutableListOf<Pair<String, JSONObject>>()
        val api = Api { path, method, body, _ ->
            if (path == "/auth/login") Reply(200, """{"status":"ok","user":{"id":7}}""", "evercoin_session=fixture")
            else { sent += "$method $path" to JSONObject(body!!); Reply(200, "{}") }
        }
        api.authenticate(AuthStep.login, "test", "test", "")
        api.item(book, id, Kind.account, "Cash", true, -300L, "GBP", false, "cash", "wallet", null)
        api.item(book, id, Kind.account, "New", false, 0, "RUB", true, "cash", "wallet", null)
        api.budget(book, id, 0)
        api.archive(book, Item(id, Kind.expense, archived = true))
        api.tag(book, id, "Blue", true)
        api.currency("USD")
        assertEquals("POST /books/$id/items", sent[0].first)
        assertEquals(-300L, sent[0].second.getLong("opening"))
        assertEquals("cash", sent[0].second.getString("accountType"))
        assertEquals(setOf("name", "icon", "included", "accountType"), sent[1].second.keys().asSequence().toSet())
        assertTrue(sent[2].first.startsWith("PUT /books/$id/items/$id/budgets/"))
        assertEquals(0L, sent[2].second.getLong("amount"))
        assertFalse(sent[3].second.getBoolean("archived"))
        assertEquals("Blue", sent[4].second.getString("name"))
        assertEquals("PATCH /me/settings", sent[5].first)
        // Расход с цветом, перенос остатка с «Отменить», метка: удаление, возврат и статья
        api.item(book, id, Kind.expense, "Food", true, 500L, "RUB", true, "current", "cart", "s3")
        assertEquals("s3", sent[6].second.getString("color"))
        assertEquals(500L, sent[6].second.getLong("budget"))
        assertFalse(sent[6].second.has("accountType"))
        val other = "00000000-0000-4000-8000-000000000008"
        val operation = "00000000-0000-4000-8000-000000000009"
        val closing = Api { path, method, body, _ ->
            if (path == "/auth/login") Reply(200, """{"status":"ok","user":{"id":7}}""", "evercoin_session=fixture")
            else {
                sent += "$method $path" to (body?.let(::JSONObject) ?: JSONObject())
                when {
                    path.endsWith("/close") -> Reply(200, """{"item":{"rev":42},"operation":{}}""")
                    method == "DELETE" -> Reply(200, """{"rev":43}""")
                    else -> Reply(200, "{}")
                }
            }
        }
        closing.authenticate(AuthStep.login, "test", "test", "")
        assertEquals(42L, closing.close(book, id, other, operation, -1500, "2026-12-30", "Остаток"))
        assertEquals("POST /books/$id/items/$id/close", sent[7].first)
        assertEquals(other, sent[7].second.getString("targetId"))
        assertEquals(-1500L, sent[7].second.getLong("expectedRest"))
        closing.undoClose(book, id, operation, 42)
        assertEquals(42L, sent[8].second.getLong("rev"))
        assertEquals(43L, closing.deleteTag(book, id))
        assertEquals("DELETE /books/$id/tags/$id?undo=1", sent[9].first)
        closing.restoreTag(book, id, 43)
        assertEquals("POST /books/$id/tags/$id/restore", sent[10].first)
        closing.bindTag(book, id, null)
        assertTrue(sent[11].second.isNull("itemId"))
        // Подсказка уходит, только если менялась; пустая — стирает прежнюю
        api.item(book, id, Kind.expense, "Food", false, 0, "RUB", true, "current", "cart", "s3", hint = "Обеды на работе")
        assertEquals("Обеды на работе", sent[12].second.getString("hint"))
        api.item(book, id, Kind.expense, "Food", false, 0, "RUB", true, "current", "cart", "s3", hint = "")
        assertEquals("", sent[13].second.getString("hint"))
        assertFalse(sent[6].second.has("hint"))
        assertNull(catalogAmount("-1", false))
        assertEquals(-123L, catalogAmount("-1,23", true))
        assertEquals(0L, catalogAmount("0.00", false))
    }

    @Test fun sessionAndBook() {
        val fixture = javaClass.getResourceAsStream("/mobile.json")!!.bufferedReader().use { it.readText() }
        val id = JSONObject(fixture).getJSONObject("book").getString("id")
        val cookie = "evercoin_session=fixture"
        var expired = false
        val api = Api { path, method, body, headers ->
            if (!path.startsWith("/auth/")) {
                assertEquals(cookie, headers["Cookie"])
                assertEquals("7", headers["x-evercoin-user"])
            }
            when (path) {
                "/auth/login" -> Reply(200, """{"status":"totp_required","loginToken":"fixture"}""")
                "/auth/totp" -> Reply(200, """{"status":"ok","user":{"id":7}}""", cookie)
                "/books" -> Reply(200, """[{"id":"$id"}]""")
                "/books/$id/changes?since=0" -> if (expired) Reply(401, "") else Reply(200, fixture)
                "/me/settings" -> Reply(200, """{"currency":"RUB"}""")
                "/rates" -> Reply(200, """{"rates":[{"date":"2026-01-01","values":{"RUB":90,"USD":1}}]}""")
                "/books/$id/operations" -> {
                    assertEquals("POST", method)
                    assertEquals(123L, JSONObject(body!!).getLong("amount"))
                    val repeat = JSONObject(body).getJSONObject("repeat")
                    assertEquals("week", repeat.getString("unit"))
                    assertEquals(2, repeat.getInt("every"))
                    assertEquals(3, repeat.getJSONArray("days").getInt(0))
                    assertFalse(repeat.has("anchor"))
                    Reply(201, "{}")
                }
                else -> error(path)
            }
        }
        assertEquals(AuthStep.totp, api.authenticate(AuthStep.login, "test", "test", ""))
        assertEquals(AuthStep.ready, api.authenticate(AuthStep.totp, "", "", "123456"))
        val book = api.load()
        assertEquals(2, book.entries.size)
        assertEquals(2, book.plans.size)
        // Подсказка помощнику и статья приложения: в ней раздела «Для помощника» нет
        assertEquals("Продукты и обеды", book.items.first { it.id == "e" }.hint)
        assertFalse(book.items.first { it.id == "e" }.system)
        assertTrue(book.items.first { it.id == "i" }.system)
        assertEquals(28800L, Statement(book.items, book.entries, YearMonth.of(2026, 1), book.currency, book.rates).balance)
        api.write(book, Change(Entry("a", "e", 123, "2026-01-01"), false, repeat = Schedule("week", 2, listOf(3))))
        expired = true
        assertThrows(ApiFailure::class.java) { api.load(id) }
        assertThrows(IllegalStateException::class.java) { api.load() }
    }

    @Test fun repeatEditsSendOnlyChangesAndUndoRestoresTheSameOperation() {
        val fixture = javaClass.getResourceAsStream("/mobile.json")!!.bufferedReader().use { it.readText() }
        val id = JSONObject(fixture).getJSONObject("book").getString("id")
        val sent = mutableListOf<Triple<String, String, String?>>()
        val api = Api { path, method, body, _ ->
            if (path == "/auth/login") Reply(200, """{"status":"ok","user":{"id":7}}""", "evercoin_session=fixture")
            else when (path) {
                "/books" -> Reply(200, """[{"id":"$id"}]""")
                "/books/$id/changes?since=0" -> Reply(200, fixture)
                "/me/settings" -> Reply(200, """{"currency":"RUB"}""")
                "/rates" -> Reply(200, """{"rates":[]}""")
                else -> {
                    sent += Triple(method, path, body)
                    Reply(200, if (path.endsWith("?undo=1")) """{"rev":42}""" else "{}")
                }
            }
        }
        api.authenticate(AuthStep.login, "test", "test", "")
        val book = api.load()
        val head = book.entries.first { it.id == "00000000-0000-4000-8000-000000000011" }
        val rule = "00000000-0000-4000-8000-000000000020"
        assertEquals(rule, head.repeatRuleId)
        assertEquals(Schedule("week", 2, listOf(5, 1), null, "2099-12-31"), book.ownRepeat(head))
        assertTrue(book.inRepeat(head))
        assertFalse(book.inRepeat(book.entries.first { it.id != head.id }))
        assertEquals("e", book.tagOwner("t"))

        // «Эту и следующие»: только измененная сумма и scope, без прочих полей операции
        api.write(book, Change(head.copy(amount = 300), true, repeat = book.ownRepeat(head), before = head, scope = "following"))
        // Повтор сняли в окне «Повтор»: repeat null, без scope
        api.write(book, Change(head, true, before = head, repeatChanged = true))
        // Ничего не поменяли — запроса нет
        api.write(book, Change(head, true, repeat = book.ownRepeat(head), before = head))
        val tag = NewTag("00000000-0000-4000-8000-000000000030", "Kiosk", null)
        api.write(book, Change(Entry("a", "e", 100, "2026-01-05", tagIds = listOf(tag.id)), false, tags = listOf(tag)))
        assertEquals(42L, api.delete(book, head))
        api.restore(book, head.id, 42)
        api.deleteRepeat(book, rule)

        val ops = "/books/$id/operations"
        assertEquals(listOf("PATCH $ops/${head.id}", "PATCH $ops/${head.id}", "POST /books/$id/tags", "POST $ops",
            "DELETE $ops/${head.id}?undo=1", "POST $ops/${head.id}/restore", "DELETE /books/$id/repeats/$rule"),
            sent.map { it.first + " " + it.second })
        val following = JSONObject(sent[0].third!!)
        assertEquals(setOf("amount", "scope"), following.keys().asSequence().toSet())
        assertEquals("following", following.getString("scope"))
        val stop = JSONObject(sent[1].third!!)
        assertEquals(setOf("repeat"), stop.keys().asSequence().toSet())
        assertTrue(stop.isNull("repeat"))
        assertEquals("Kiosk", JSONObject(sent[2].third!!).getString("name"))
        assertEquals(tag.id, JSONObject(sent[3].third!!).getJSONArray("tagIds").getString(0))
        assertEquals(42L, JSONObject(sent[5].third!!).getLong("rev"))
    }

    // «Запланировано», как plansOfSnap и server.ts в вебе: напоминания не в ленте, правка — только измененные поля
    @Test fun plansRemindersAndSettlementsLikeTheWeb() {
        val snapshot = JSONObject(javaClass.getResourceAsStream("/mobile.json")!!.bufferedReader().use { it.readText() })
        val id = snapshot.getJSONObject("book").getString("id")
        val rent = "00000000-0000-4000-8000-000000000021"
        snapshot.getJSONArray("repeats").put(JSONObject("""{"id":"$rent","kind":"expense","sourceId":"a","targetId":"e","amount":0,
            "targetAmount":null,"note":"Аренда","tagIds":[],"mode":"reminder","before":2,"unit":"month","every":1,"days":null,
            "anchor":"2099-02-10","startDate":"2099-02-10","until":null,"time":"10:00","nextDate":"2099-02-10","next":[],
            "who":null,"whoKind":null,"rev":3,"deleted":false}"""))
        val sent = mutableListOf<Triple<String, String, String?>>()
        val api = Api { path, method, body, _ ->
            if (path == "/auth/login") Reply(200, """{"status":"ok","user":{"id":7}}""", "evercoin_session=fixture")
            else when (path) {
                "/books" -> Reply(200, """[{"id":"$id"}]""")
                "/books/$id/changes?since=0" -> Reply(200, snapshot.toString())
                "/me/settings" -> Reply(200, """{"currency":"RUB","repeatTime":"08:30"}""")
                "/rates" -> Reply(200, """{"rates":[]}""")
                else -> { sent += Triple(method, path, body); Reply(200, "{}") }
            }
        }
        api.authenticate(AuthStep.login, "test", "test", "")
        val book = api.load()
        assertEquals("08:30", book.planTime)
        assertEquals(3, book.planned.size)
        // В ленте и карточках — только то, что запишется само
        assertEquals(2, book.plans.size)
        assertFalse(book.plans.any { it.id == rent })
        val reminder = book.planned.first { it.id == rent }
        assertEquals(Plan(rent, "a", "e", 0, note = "Аренда", mode = "reminder", before = 2,
            repeat = Schedule("month", 1, null, "2099-02-10", null), date = "2099-02-10", time = "10:00"), reminder)
        assertTrue(reminder.isDue("2099-02-08"))
        assertFalse(reminder.isDue("2099-02-07"))
        assertEquals("repeat", reminder.target)
        val future = book.planned.first { it.op == it.id }
        assertEquals("00000000-0000-4000-8000-000000000013", future.id)
        assertEquals("future", future.target)
        assertNull(future.repeat)
        assertEquals(listOf("2099-01-01", "2099-01-05", "2099-02-10"), book.planned.map { it.date })

        // Новая строка: расписание и первая дата; правка суммы — только сумма; новая дата — с расписанием
        val fresh = reminder.copy(id = "00000000-0000-4000-8000-000000000022", amount = 150_000)
        api.savePlan(book, fresh, null, emptyList())
        api.savePlan(book, reminder.copy(amount = 99_000), reminder, emptyList())
        api.savePlan(book, reminder.copy(date = "2099-03-10", repeat = scheduleAt(reminder.repeat!!, "2099-03-10")), reminder, emptyList())
        // Будущая операция книги становится новой строкой: операция уходит
        api.savePlan(book, future.copy(mode = "reminder", before = 1), future, emptyList())
        api.deletePlan(book, reminder)
        api.deletePlan(book, future)
        // «Записать» по напоминанию: операция и отметка даты одной транзакцией
        api.write(book, Change(reminder.entry("2099-02-08").copy(amount = 120_000, id = "00000000-0000-4000-8000-000000000023"),
            false, settle = Settle(reminder.target, reminder.id, reminder.date)))
        api.skip(book, reminder.entry())

        val path = "/books/$id"
        assertEquals(listOf("POST $path/repeats", "PATCH $path/repeats/$rent", "PATCH $path/repeats/$rent",
            "DELETE $path/operations/${future.id}", "POST $path/repeats", "DELETE $path/repeats/$rent",
            "DELETE $path/operations/${future.id}", "POST $path/settlements", "POST $path/repeats/$rent/done"),
            sent.map { it.first + " " + it.second })
        val created = JSONObject(sent[0].third!!)
        assertEquals(listOf("reminder", "month", "2099-02-10", "2099-02-10"),
            listOf(created.getString("mode"), created.getString("unit"), created.getString("anchor"), created.getString("date")))
        assertEquals(2, created.getInt("before"))
        assertEquals(150_000L, created.getLong("amount"))
        assertEquals(setOf("amount"), JSONObject(sent[1].third!!).keys().asSequence().toSet())
        val moved = JSONObject(sent[2].third!!)
        assertEquals(setOf("date", "unit", "every", "until", "anchor"), moved.keys().asSequence().toSet())
        // Число месяца то же — расписание отсчитывается от прежней даты
        assertEquals("2099-02-10", moved.getString("anchor"))
        assertEquals("2099-03-10", moved.getString("date"))
        val again = JSONObject(sent[4].third!!)
        assertNotEquals(future.id, again.getString("id"))
        assertEquals("once", again.getString("unit"))
        assertEquals(1, again.getInt("before"))
        val settled = JSONObject(sent[7].third!!)
        assertEquals("repeat", settled.getJSONObject("target").getString("kind"))
        assertEquals(rent, settled.getJSONObject("target").getString("id"))
        assertEquals("2099-02-10", settled.getJSONObject("target").getString("date"))
        assertEquals(120_000L, settled.getJSONArray("operations").getJSONObject(0).getLong("amount"))
        assertEquals("2099-02-08", settled.getJSONArray("operations").getJSONObject(0).getString("date"))
        assertEquals("2099-02-10", JSONObject(sent[8].third!!).getString("date"))
        // Запланированная операция без суммы не уходит
        assertThrows(IllegalArgumentException::class.java) { api.savePlan(book, reminder.copy(mode = "operation"), reminder, emptyList()) }
    }

    // Карточка счета → что уходит на сервер: как settle и accountFrom в apps/web/src/accounts.ts
    @Test fun accountTermsLikeTheWeb() {
        val today = "2026-11-25"
        val loan = TermsForm(view = "bank-loan", sum = "500000", rate = "18", count = "36", start = today, payFromId = "card")
            .settle("loan", today)
        assertEquals(1807620L, loan.payment)
        assertEquals("2029-11-25", loan.until)
        assertEquals(-50000000L, loan.opening)
        assertEquals(36, loan.rows.size)
        assertEquals("annuity", loan.terms!!.getString("method"))
        assertEquals(36, loan.terms!!.getJSONObject("term").getInt("count"))
        assertEquals(setOf("rate", "day", "until", "payment", "payFromId"), loan.interest!!.keys().asSequence().toSet())
        assertEquals(1800, loan.interest!!.getInt("rate"))
        // Без счета оплаты — только напоминание; у банковского кредита — в сам день платежа
        val remind = TermsForm(view = "bank-loan", sum = "500000", rate = "18", count = "36", start = today).settle("loan", today)
        assertEquals("reminder", remind.interest!!.getString("mode"))
        assertEquals(0, remind.terms!!.getInt("before"))
        // Займ человеку без ставки — все в конце срока
        val lent = TermsForm(view = "person-lent", who = "Аня", sum = "10000", count = "6", start = today).settle("loan", today)
        assertEquals("end", lent.method)
        assertEquals(1000000L, lent.opening)
        assertEquals("Аня", lent.terms!!.getString("who"))
        // Вклад: проценты на этот счет, срок полгода
        val deposit = TermsForm(sum = "300000", rate = "14", count = "6", start = today).settle("deposit", today)
        assertEquals("2027-05-25", deposit.until)
        assertEquals(2143907L, deposit.rows.sumOf { it.interest })
        assertFalse(deposit.interest!!.has("payoutId"))
        assertEquals(3, deposit.terms!!.getInt("before"))
        // Кредитка: день платежа — расписание без ставки
        val card = TermsForm(view = "credit-card", limit = "100000", grace = "55", day = 10).settle("loan", today)
        assertEquals(10000000L, card.terms!!.getLong("limit"))
        assertEquals(0, card.interest!!.getInt("rate"))
        assertEquals("reminder", card.interest!!.getString("mode"))
        // Долги — только вид; неверная ставка не сохраняется
        assertNull(TermsForm(view = "debts").settle("loan", today).interest)
        assertTrue(TermsForm(rate = "1000").settle("deposit", today).invalid)
        assertNull(TermsForm().settle("current", today).terms)
        assertEquals(1650, rateOf("16,5"))
    }
}
