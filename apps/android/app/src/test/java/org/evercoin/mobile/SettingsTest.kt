package org.evercoin.mobile

import android.app.Application
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ApplicationProvider
import java.time.LocalDate
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.evercoin.mobile.R.string as S

// Этапы 5 и 6 сверки с макетом: код-пароль, язык, «Помощь», «Что запомнил», помощник в демо, главная
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ru-rRU-w390dp-h844dp")
class SettingsTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    private fun text(id: Int) = ui.activity.getString(id)
    // Строка внизу после прокрутки уходит под нижнее меню: нажимать ее действием, а не касанием
    private fun click(node: SemanticsNodeInteraction) {
        runCatching { node.performScrollTo() }
        if (runCatching { node.performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.OnClick) }.isFailure) node.performClick()
        ui.waitForIdle()
    }
    private fun tap(id: Int) = click(ui.onNodeWithText(text(id)))
    private fun settings() { tap(S.ec_auth_view_demo); tap(S.ec_nav_settings) }
    private fun keys(code: String) = code.forEach { click(ui.onNodeWithText(it.toString())) }
    // Код проверяется вне главного потока: ждать, пока появится текст
    private fun await(value: String) = ui.waitUntil(10_000) { ui.onAllNodesWithText(value).fetchSemanticsNodes().isNotEmpty() }

    // Код, язык и демо хранятся на устройстве: следующий тест начинает с чистого
    @org.junit.After fun clean() {
        runCatching { androidx.lifecycle.ViewModelProvider(ui.activity)[MobileSession::class.java].lock.apply { remove("demo"); remove("account") } }
        for (context in listOf(ApplicationProvider.getApplicationContext<Application>(), ui.activity))
            for (name in listOf("lock-v1", "app", "demo-v1")) context.getSharedPreferences(name, 0).edit().clear().commit()
    }

    @Test fun lockCountsTriesAndPauses() {
        var now = 1_000_000L
        val lock = Lock(ApplicationProvider.getApplicationContext<Application>()) { now }
        assertTrue(lock.set("probe", "1234"))
        assertTrue(lock.check("probe", "1234").ok)
        repeat(4) { assertEquals(4 - it, lock.check("probe", "0000").left) }
        // Пятая ошибка — пауза 30 с; во время паузы даже верный код не проверяется
        assertEquals(30_000L, lock.check("probe", "0000").pause)
        assertFalse(lock.check("probe", "1234").ok)
        now += 30_001
        repeat(4) { lock.check("probe", "0000") }
        assertEquals(60_000L, lock.check("probe", "0000").pause)
        now += 60_001
        assertTrue(lock.check("probe", "1234").ok)
        assertTrue(lock.remove("probe"))
        assertFalse(lock.has("probe"))
    }

    @Test fun passcodeClosesTheAppAfterLeaving() {
        settings()
        tap(S.ec_settings_passcode_title)
        tap(S.ec_passcode_set_button)
        keys("1234")
        ui.onNodeWithText(text(S.ec_passcode_repeat)).assertExists()
        keys("1234")
        await(text(S.ec_passcode_on))
        // «3 минуты без кода» выключено — код спросят сразу после возврата
        tap(S.ec_passcode_grace)
        ui.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        ui.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        ui.waitForIdle()
        ui.onNodeWithText(text(S.ec_lock_closed)).assertExists()
        keys("0000")
        await(plural(4))
        keys("1234")
        ui.waitUntil(10_000) { ui.onAllNodesWithText(text(S.ec_lock_closed)).fetchSemanticsNodes().isEmpty() }
        ui.onNodeWithText(text(S.ec_passcode_on)).assertExists()
    }

    private fun plural(count: Int) = text(S.ec_lock_wrong_few).replace("{{count}}", count.toString())

    @Test fun chosenLanguageWinsOverTheSystem() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        context.getSharedPreferences("app", 0).edit().putString("language", "en").commit()
        assertEquals("Settings", context.localized().getString(S.ec_nav_settings))
        context.getSharedPreferences("app", 0).edit().putString("language", "ru").commit()
        assertEquals("Настройки", context.localized().getString(S.ec_nav_settings))
    }

    @Test fun memoryShowsShopsAndFinds() {
        settings()
        tap(S.ec_nav_assistant)
        tap(S.ec_memory_all)
        ui.onNodeWithText("MIR-0001", substring = true).assertExists()
        click(ui.onNodeWithText(text(S.ec_food)))
        ui.onNodeWithText(text(S.ec_demo_memory_places__r_y_n_o_k), substring = true).assertExists()
        ui.onNodeWithText(text(S.ec_memory_list_hint_expense)).assertExists()
    }

    @Test fun helpTopicOpensTheScreen() {
        settings()
        tap(S.ec_help_title)
        tap(S.ec_help_topic_search_title)
        ui.onNodeWithText(text(S.ec_tour_search_text)).assertExists()
        tap(S.ec_help_open)
        ui.onNodeWithText(text(S.ec_feed_search_and_filter)).assertExists()
    }

    @Test fun demoAssistantRecordsAPhrase() {
        settings()
        tap(S.ec_nav_assistant)
        click(ui.onNodeWithText(text(S.ec_settings_center_assistant)))
        ui.onNodeWithContentDescription(text(S.ec_nav_assistant)).performClick()
        ui.waitForIdle()
        ui.onNodeWithText(text(S.ec_assistant_write_message)).performTextInput("Кофе 350 с карты")
        tap(S.ec_nav_send)
        ui.onNodeWithText(text(S.ec_assistant_recorded_expense)).assertExists()
        ui.onAllNodesWithText("−" + money(35_000, true), substring = true).onFirst().assertExists()
    }

    // Поиск по переписке в демо: поле ввода скрыто, отбор по виду сообщений, «Ничего не нашлось», сброс
    @Test fun demoChatSearchFiltersByKind() {
        // Своя фраза: демо-переписка соседних тестов может остаться на устройстве
        val phrase = "Кофе 410 с карты"
        settings()
        tap(S.ec_nav_assistant)
        click(ui.onNodeWithText(text(S.ec_settings_center_assistant)))
        ui.onNodeWithContentDescription(text(S.ec_nav_assistant)).performClick()
        ui.waitForIdle()
        ui.onNodeWithText(text(S.ec_assistant_write_message)).performTextInput(phrase)
        tap(S.ec_nav_send)
        ui.onNodeWithText(text(S.ec_assistant_find_label)).performTextInput("КОФЕ 410")
        ui.waitForIdle()
        ui.onNodeWithText(text(S.ec_assistant_write_message)).assertDoesNotExist()
        ui.onAllNodesWithText(phrase).assertCountEquals(1)
        click(ui.onAllNodesWithText(text(S.ec_assistant_find_sms)).onLast())
        ui.onNodeWithText(phrase).assertDoesNotExist()
        ui.onNodeWithText(text(S.ec_assistant_find_none)).assertExists()
        click(ui.onAllNodesWithText(text(S.ec_assistant_find_me)).onLast())
        ui.onNodeWithText(phrase).assertExists()
        click(ui.onAllNodesWithText(text(S.ec_assistant_find_all)).onLast())
        click(ui.onNodeWithContentDescription(text(S.ec_assistant_find_clear)))
        ui.onNodeWithText(text(S.ec_assistant_write_message)).assertExists()
    }

    @Test fun tileShowsItsFeedAndHoldEditsHome() {
        tap(S.ec_auth_view_demo)
        click(ui.onNodeWithText(text(S.ec_food)))
        ui.onNodeWithContentDescription(text(S.ec_feed_remove_filter)).assertExists()
        tap(S.ec_nav_home)
        val tile = ui.onNodeWithText(text(S.ec_cafe))
        tile.performTouchInput { down(center) }
        ui.mainClock.advanceTimeBy(1500)
        tile.performTouchInput { up() }
        ui.waitForIdle()
        ui.onNodeWithText(text(S.ec_common_done)).assertExists()
        tap(S.ec_common_done)
        ui.onNodeWithText(text(S.ec_common_done)).assertDoesNotExist()
    }

    @Test fun dropsAndOrder() {
        val salary = demoItems.first { it.id == "salary" }
        val card = demoItems.first { it.id == "card" }
        val food = demoItems.first { it.id == "food" }
        assertTrue(dropPair(salary, card))
        assertTrue(dropPair(card, food))
        assertTrue(dropPair(card, demoItems.first { it.id == "cash" }))
        assertFalse(dropPair(food, card))
        assertFalse(dropPair(salary, food))
        assertFalse(dropPair(card, card))
        assertEquals(listOf("b", "c", "a", "d"), moveTile(listOf("a", "b", "c", "d"), "a", "c"))
        assertEquals(listOf("d", "a", "b", "c"), moveTile(listOf("a", "b", "c", "d"), "d", "a"))
    }

    private fun words(): DemoWords {
        val context = ApplicationProvider.getApplicationContext<Application>()
        return DemoWords(context::getString, { key, count ->
            val form = pluralForm(count, "ru")
            context.getString(pluralKeys.getValue(key)[listOf("one", "few", "many", "other").indexOf(form)]).replace("{{count}}", count.toString())
        }, "ru")
    }

    private fun names(): Map<String, String> {
        val context = ApplicationProvider.getApplicationContext<Application>()
        return mapOf("salary" to S.ec_salary, "bonus" to S.ec_bonus, "freelance" to S.ec_freelance, "cashback" to S.ec_cashback,
            "card" to S.ec_card, "cash" to S.ec_cash, "savings" to S.ec_savings, "credit-card" to S.ec_credit_card, "food" to S.ec_food,
            "cafe" to S.ec_cafe, "connection" to S.ec_connection, "home" to S.ec_home, "fuel" to S.ec_fuel, "service" to S.ec_service,
            "transport" to S.ec_transport, "fun" to S.ec_fun, "travel" to S.ec_travel, "study" to S.ec_study, "programs" to S.ec_programs,
            "household" to S.ec_household).mapValues { context.getString(it.value) }
    }

    @Test fun demoRepliesLikeTheWeb() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val today = LocalDate.of(2026, 12, 30)
        val book = Book(demoItems, demoEntries(today.toString()), memories = demoMemories(context::getString))
        val recorded = demoReply(book, names(), emptyList(), "Кофе 350 с карты", today, words())
        assertEquals("recorded", recorded.body.getJSONObject("card").getString("status"))
        assertEquals("card" to "cafe", recorded.entry!!.sourceId to recorded.entry!!.targetId)
        assertEquals(35_000L, recorded.entry!!.amount)
        // Магазин впервые: вопрос с вариантами, ответ — запись и «Запомнил»
        val ask = demoReply(book, names(), emptyList(), "Потратил 500 в Лукоморье с карты", today, words())
        assertEquals("ask", ask.body.getJSONObject("card").getString("status"))
        assertTrue(ask.body.getJSONObject("card").getJSONArray("options").length() > 1)
        val history = listOf(chatRow("bot", ask.body))
        val answered = demoReply(book, names(), history, text(S.ec_food), today, words())
        assertEquals("food", answered.entry!!.targetId)
        assertEquals("food", answered.learned!!.itemId)
        assertEquals(answered.learned!!.id, answered.body.getJSONObject("card").getJSONArray("learned").getString(0))
        val balance = demoReply(book, names(), emptyList(), "Сколько на карте?", today, words())
        assertTrue(balance.body.getJSONObject("card").getJSONObject("total").getString("value").isNotEmpty())
        val most = demoReply(book, names(), emptyList(), "На что я трачу больше всего?", today, words())
        assertTrue(most.body.getJSONObject("card").getJSONObject("rank").getJSONArray("rows").length() > 1)
        val unknown = demoReply(book, names(), emptyList(), "Привет", today, words())
        assertEquals(text(S.ec_assistant_not_understood), unknown.body.getString("text"))
        assertTrue(JSONObject(unknown.body.toString()).optJSONObject("card") == null)
    }
}
