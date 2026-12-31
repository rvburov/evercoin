package org.evercoin.mobile

import java.time.LocalDate
import java.time.ZoneId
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

    // Поиск по всей истории — на сервере: строка, вид сообщений, период по часам телефона и следующая страница
    @Test fun chatSearchAsksTheServer() {
        val paths = mutableListOf<String>()
        val api = Api { path, method, _, _ ->
            assertEquals("GET", method)
            paths += path
            Reply(200, """{"messages":[{"id":"a","who":"me","at":"2026-12-10T09:00:00.000Z","n":7,"body":{"text":"Кофе"}}],"more":true,"rev":3}""")
        }
        api.resume(saved)
        val moscow = ZoneId.of("Europe/Moscow")
        assertEquals("/me/chat?limit=100", paths.also { api.chatPage() }.last())
        val search = ChatSearch(" кофе 1 860+ ", "sms", Span(LocalDate.of(2026, 12, 15), Step.month))
        val page = api.chatPage(search = search, zone = moscow)
        assertTrue(page.more)
        assertEquals("a", page.rows.single().id)
        assertEquals("/me/chat?limit=100&q=%D0%BA%D0%BE%D1%84%D0%B5+1+860%2B&kind=sms" +
            "&from=2026-11-30T21%3A00%3A00Z&to=2026-12-31T21%3A00%3A00Z", paths.last())
        api.chatPage(page.rows.first(), ChatSearch(kind = "me"), moscow)
        assertEquals("/me/chat?limit=100&kind=me&beforeAt=2026-12-10T09%3A00%3A00.000Z&beforeN=7", paths.last())
        assertFalse(ChatSearch().active)
        assertFalse(ChatSearch(q = "  ").active)
        assertTrue(ChatSearch(kind = "bot").active)
    }

    // Демо ищет на устройстве так же, как сервер: без регистра, «ё» и пробелов в суммах; SMS — вместе с ответом
    @Test fun localSearchKeepsSmsWithItsReply() {
        fun row(id: String, who: String, at: String, body: String) =
            ChatRow(JSONObject("""{"id":"$id","who":"$who","at":"$at","body":$body}"""))
        val rows = listOf(
            row("sms-12", "sms", "2026-11-30T08:00:00.000Z", """{"sender":"MIR-0001","text":"Покупка 1 860 р"}"""),
            row("sms-12-recorded", "bot", "2026-11-30T08:00:00.000Z", """{"sms":{"status":"recorded","reply":{"text":"Записал"}}}"""),
            row("m1", "me", "2026-12-01T10:00:00.000Z", """{"text":"Ёлка 900"}"""),
            row("b1", "bot", "2026-12-01T10:00:01.000Z", """{"text":"Записал расход"}"""),
        )
        val utc = ZoneId.of("UTC")
        fun ids(search: ChatSearch) = searchLocal(rows, search, utc).map { it.id }
        assertEquals(listOf("sms-12", "sms-12-recorded"), ids(ChatSearch("1860")))
        assertEquals(listOf("sms-12", "sms-12-recorded"), ids(ChatSearch("mir")))
        assertEquals(listOf("m1"), ids(ChatSearch("ЕЛКА")))
        assertEquals(listOf("sms-12", "sms-12-recorded", "b1"), ids(ChatSearch("записал")))
        assertEquals(listOf("b1"), ids(ChatSearch("записал", "bot")))
        assertEquals(listOf("sms-12", "sms-12-recorded"), ids(ChatSearch(kind = "sms")))
        assertEquals(listOf("m1"), ids(ChatSearch(kind = "me")))
        assertEquals(listOf("m1", "b1"), ids(ChatSearch(span = Span(LocalDate.of(2026, 12, 1), Step.month))))
        assertEquals("1860 р", chatSearchable("1\u00a0860\u202fР"))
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
