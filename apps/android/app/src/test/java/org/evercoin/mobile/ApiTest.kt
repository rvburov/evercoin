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
                    assertEquals("week", JSONObject(body).getJSONObject("repeat").getString("unit"))
                    Reply(201, "{}")
                }
                else -> error(path)
            }
        }
        assertEquals(AuthStep.totp, api.authenticate(AuthStep.login, "test", "test", ""))
        assertEquals(AuthStep.ready, api.authenticate(AuthStep.totp, "", "", "123456"))
        val book = api.load()
        assertEquals(2, book.entries.size)
        assertEquals(1, book.plans.size)
        assertEquals(28800L, Statement(book.items, book.entries, YearMonth.of(2026, 1), book.currency, book.rates).balance)
        api.write(book, Entry("a", "e", 123, "2026-01-01"), false, "week")
        expired = true
        assertThrows(ApiFailure::class.java) { api.load(id) }
        assertThrows(IllegalStateException::class.java) { api.load() }
    }
}
