package org.evercoin.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ChatTest {
    private val id = "00000000-0000-4000-8000-000000000008"
    private val book = Book(emptyList(), emptyList(), id)
    private val saved = """{"session":"evercoin_session=test","user":2}"""

    @Test fun chatDoesNotRepeatAnActionWhenHistoryWriteFails() {
        var posts = 0
        var saves = 0
        val api = Api { path, method, body, headers ->
            assertEquals("2", headers["x-evercoin-user"])
            when (path) {
                "/books/$id/assistant" -> {
                    posts++
                    assertEquals("hello", JSONObject(body!!).getString("text"))
                    Reply(200, """{"kind":"confirm","title":"test","actionId":"$id","card":{"title":"Offer","rows":[{"name":"Coffee","sum":"35"}]}}""")
                }
                "/me/chat" -> {
                    assertEquals("PUT", method)
                    assertEquals(2, JSONObject(body!!).getJSONArray("messages").length())
                    if (++saves == 1) throw java.io.IOException()
                    Reply(200, "{}")
                }
                "/ai/actions/$id/confirm" -> Reply(200, """{"kind":"done","undo":true,"actionId":"$id","text":"ok"}""")
                else -> error(path)
            }
        }
        api.resume(saved)
        val rows = api.talk(book, emptyList(), ChatCommand("hello"))
        assertEquals("confirm", rows.last().kind)
        assertEquals("Coffee · 35", rows.last().lines.last())
        assertThrows(java.io.IOException::class.java) { api.saveChat(rows) }
        api.saveChat(rows)
        assertEquals(1, posts)
        val next = api.talk(book, rows, ChatCommand(source = rows.last(), verb = "confirm"))
        assertEquals("done", next.first().state)
        assertEquals("undo", next.last().kind)
        assertThrows(IllegalArgumentException::class.java) { api.talk(book, rows, ChatCommand(source = next.first(), verb = "confirm")) }
    }

    @Test fun onlyRepeatCanBeSkipped() {
        var calls = 0
        val api = Api { path, _, body, _ ->
            assertEquals("/books/$id/repeats/$id/done", path)
            assertEquals("2027-01-01", JSONObject(body!!).getString("date"))
            calls++
            Reply(200, "{}")
        }
        api.resume(saved)
        val entry = Entry("a", "b", 12, "2027-01-01", id = id)
        assertThrows(IllegalArgumentException::class.java) { api.skip(book, entry) }
        api.skip(book.copy(rules = setOf(id)), entry)
        assertEquals(1, calls)
        assertThrows(IllegalArgumentException::class.java) { api.export(book, "../login") }
        assertThrows(IllegalArgumentException::class.java) { api.resume(saved.replace("=test", "=test;other")) }
    }
}
