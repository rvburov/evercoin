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
        api.item(book, id, Kind.account, "Cash", true, -300L, "GBP", false, true)
        api.item(book, id, Kind.account, "New", false, 0, "RUB", true, true)
        api.budget(book, id, 0)
        api.archive(book, Item(id, Kind.expense, archived = true))
        api.tag(book, id, "Blue", true)
        api.currency("USD")
        assertEquals("POST /books/$id/items", sent[0].first)
        assertEquals(-300L, sent[0].second.getLong("opening"))
        assertEquals("cash", sent[0].second.getString("accountType"))
        assertEquals(setOf("name", "included"), sent[1].second.keys().asSequence().toSet())
        assertTrue(sent[2].first.startsWith("PUT /books/$id/items/$id/budgets/"))
        assertEquals(0L, sent[2].second.getLong("amount"))
        assertFalse(sent[3].second.getBoolean("archived"))
        assertEquals("Blue", sent[4].second.getString("name"))
        assertEquals("PATCH /me/settings", sent[5].first)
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
}
