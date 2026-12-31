package org.evercoin.mobile

import com.google.gson.JsonParser
import java.time.LocalDate
import org.junit.Assert.*
import org.junit.Test

// Память помощника и разбор фраз в демо: те же примеры, что у веба и сервера
class MemoryTest {
    private fun read(name: String) = javaClass.getResourceAsStream("/$name")!!.bufferedReader().use { JsonParser.parseReader(it).asJsonObject }

    @Test fun sharedMemoryKeys() {
        val memory = read("domain.json")["memory"].asJsonObject
        for (case in memory["memoryKey"].asJsonArray.map { it.asJsonObject }) {
            val args = case["args"].asJsonArray
            assertEquals(args.toString(), case["expected"].asString, memoryKey(args[0].asString, Kind.valueOf(args[1].asString)))
        }
        for (case in memory["cardIn"].asJsonArray.map { it.asJsonObject }) {
            val expected = case["expected"].takeUnless { it.isJsonNull }?.asString
            assertEquals(case.toString(), expected, cardIn(case["args"].asJsonArray[0].asString))
        }
    }

    private fun shop(id: String, name: String, item: String, kind: Kind = Kind.expense, names: List<String> = listOf(name)) =
        MemoryEntry(id, kind, name, names, item)
    private val shops = listOf(shop("m", "МАГНИТ", "food"), shop("mk", "Магнит Косметик", "beauty"),
        shop("l", "LENTA", "food"), shop("v", "VKUSNOITOCHKA", "cafe"))

    // Карточка статьи: на сервер уходит только разница, как withEdit в вебе
    @Test fun cardEditsSendOnlyTheDifference() {
        val moved = shops[1].copy(itemId = "food")
        val added = shop("n", "ПЕРЕКРЕСТОК", "food")
        val after = applyMemories(shops, listOf(moved, added), listOf("l"))
        assertEquals(listOf("m", "mk", "v", "n"), after.map { it.id })
        assertEquals("food", after[1].itemId)
        val (save, forget) = memoryDiff(shops, after)
        assertEquals(listOf("mk", "n"), save.map { it.id })
        assertEquals(listOf("l"), forget)
        assertEquals(emptyList<MemoryEntry>() to emptyList<String>(), memoryDiff(shops, shops))
    }

    // packages/domain/test/memory.test.ts
    @Test fun memoryLikeTheDomain() {
        fun ids(text: String) = matchMemories(text, Kind.expense, shops).map { it.id }
        assertEquals(listOf("l"), ids("MIR-0001 19:25 Покупка 470р LENTA-1201 Баланс: 12 000р"))
        assertEquals(listOf("v"), ids("обед вкусно и точка 450"))
        assertEquals(emptyList<String>(), ids("купил в Ленте"))
        assertEquals(listOf("mk"), ids("Покупка 300р MAGNIT KOSMETIK"))
        assertEquals(listOf("m"), ids("Покупка 300р MAGNIT MM 12"))
        val cards = listOf(shop("a", "MIR-0001", "credit", Kind.account), shop("b", "MIR-0002", "debit", Kind.account),
            shop("c", "*4321", "debit", Kind.account))
        assertEquals("a", findMemory("МИР 0001", Kind.account, cards)?.id)
        assertEquals("b", findMemory("*0002", Kind.account, cards)?.id)
        assertEquals("c", findMemory("СЧЕТ4321", Kind.account, cards)?.id)
        assertNull(findMemory("VISA0001", Kind.account, cards))
        assertEquals(emptyList<MemoryEntry>(), matchMemories("Списание 4321р", Kind.account, cards))
        assertEquals("СЧЕТ4321", cardIn("СЧЕТ4321 10:02 Перевод 5000р"))
        assertEquals("*1234", cardIn("Покупка, карта *1234. 250 RUB"))
        assertNull(cardIn("Оплата картой 1000р в магазине"))
        assertNull(cardIn("Оплата 1200 руб 12.12.2026"))

        val (save, forget) = saveMemory(shops, shop("n", "Лента", "home"))
        assertEquals(listOf("l"), forget)
        assertEquals(listOf("n"), save.map { it.id })
        val kebab = listOf(shop("x", "KEBAB", "cafe", names = listOf("KEBAB", "KEBAB HOUSE")))
        val (kept, gone) = saveMemory(kebab, shop("n", "Кебаб", "food", names = emptyList()))
        assertEquals(emptyList<String>(), gone)
        assertEquals("KEBAB HOUSE", kept[1].name)
        assertEquals(listOf("KEBAB HOUSE"), kept[1].names)

        val create = { row: MemoryEntry -> row.copy(id = "new") }
        assertEquals("l" to "home", learnMemory(shops, Kind.expense, "ЛЕНТА 12", "home", create = create)?.let { it.id to it.itemId })
        assertEquals(listOf("KEBAB"), learnMemory(shops, Kind.expense, "KEBAB", "cafe", create = create)?.names)
        assertNull(learnMemory(shops, Kind.expense, " — ", "cafe", create = create))
    }

    // Статьи демо веба по порядку (apps/web/src/data.ts): в демо телефона их меньше
    private val book = listOf(
        Named("salary", Kind.income, "Зарплата"),
        Named("bonus", Kind.income, "Премия"),
        Named("freelance", Kind.income, "Подработка"),
        Named("cashback", Kind.income, "Кэшбэк"),
        Named("interest", Kind.income, "Проценты"),
        Named("card", Kind.account, "Дебетовая карта"),
        Named("cash", Kind.account, "Наличные"),
        Named("savings", Kind.account, "Накопления"),
        Named("credit-card", Kind.account, "Кредитная карта"),
        Named("deposit", Kind.account, "Вклад"),
        Named("loan", Kind.account, "Кредит"),
        Named("food", Kind.expense, "Продукты"),
        Named("cafe", Kind.expense, "Кафе и рестораны"),
        Named("connection", Kind.expense, "Связь"),
        Named("home", Kind.expense, "ЖКХ"),
        Named("fuel", Kind.expense, "Топливо"),
        Named("service", Kind.expense, "Обслуживание авто"),
        Named("transport", Kind.expense, "Транспорт"),
        Named("fun", Kind.expense, "Развлечения"),
        Named("travel", Kind.expense, "Путешествия"),
        Named("study", Kind.expense, "Обучение"),
        Named("programs", Kind.expense, "Подписки"),
        Named("household", Kind.expense, "Для дома"),
        Named("tech", Kind.expense, "Техника"),
        Named("clothes", Kind.expense, "Одежда"),
        Named("health", Kind.expense, "Здоровье"),
        Named("sport", Kind.expense, "Спорт"),
        Named("beauty", Kind.expense, "Красота"),
        Named("gifts", Kind.expense, "Подарки"),
        Named("tax", Kind.expense, "Налоги"),
        Named("loan-interest", Kind.expense, "Проценты по кредиту"),
    )

    @Test fun sharedPhrases() {
        val today = LocalDate.parse("2026-12-30")
        val phrases = read("phrases.json")["phrases"].asJsonArray.map { it.asJsonObject }
        assertEquals(setOf("expense", "income", "transfer", "question"), phrases.map { it["kind"].asString }.toSet())
        for (phrase in phrases) {
            val text = phrase["text"].asString
            val question = QUESTION.containsMatchIn(normalize(text))
            if (phrase["kind"].asString == "question") { assertTrue(text, question); continue }
            assertFalse(text, question)
            val draft = parse(text, book, emptyList(), today).copy(place = "")
            assertEquals(text, Draft(phrase["kind"].asString, phrase["amount"].asLong, phrase["source"].asString,
                phrase["target"].asString, today.plusDays(phrase["date"]?.asLong ?: 0).toString()), draft)
        }
    }

    // apps/web/src/phrases.test.ts: магазин из памяти и новый магазин
    @Test fun placesInPhrases() {
        val today = LocalDate.parse("2026-12-30")
        val known = listOf(MemoryEntry("m", Kind.expense, "Хозмаркет", emptyList(), "food"))
        val draft = parse("хозмаркет 2300", book, known, today)
        assertEquals(Triple(230000L, "food", "Хозмаркет"), Triple(draft.amount, draft.targetId, draft.place))
        assertEquals("" to "Лукоморье", parse("Вчера в Лукоморье 450", book, emptyList(), today).let { it.targetId to it.place })
        assertEquals("" to "Лукоморье", parse("Лукоморье 450 с карты", book, emptyList(), today).let { it.targetId to it.place })
        assertEquals("Лукоморье", parse("Лукоморье 450 наличными", book, emptyList(), today).place)
        val asked = listOf(known[0].copy(itemId = null, ask = true))
        assertEquals("" to "Хозмаркет", parse("хозмаркет 2300", book, asked, today).let { it.targetId to it.place })
        assertEquals("", parse("что то непонятное про вчерашний поход 450", book, emptyList(), today).place)
        // Ответ на уточнение дополняет черновик
        val ask = parse("Перевел 1000", book, emptyList(), today)
        assertEquals("card" to "savings", complete(ask, "с карты на накопления", book).let { it.sourceId to it.targetId })
        assertEquals(50000L, complete(parse("кофе", book, emptyList(), today), "500 картой", book).amount)
    }
}
