package org.evercoin.mobile

import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import java.time.LocalDate
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.evercoin.mobile.R.string as S

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ru-rRU-w390dp-h844dp")
class OperationTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    private fun text(id: Int) = ui.activity.getString(id)
    // Кнопка в прокрутке — сначала к ней; нижнее меню и окна не прокручиваются
    private fun click(node: SemanticsNodeInteraction) { runCatching { node.performScrollTo() }; node.performClick() }
    private fun tap(id: Int) = click(ui.onNodeWithText(text(id)))

    // Рабочая книга без сети: окно операции получает ее через LocalBook
    private val head = Entry("a", "e", 10_000, LocalDate.now().minusDays(3).toString(), id = "00000000-0000-4000-8000-000000000011",
        repeatRuleId = "00000000-0000-4000-8000-000000000020")
    private val book = Book(listOf(Item("a", Kind.account, 100_000, name = "Card"), Item("e", Kind.expense, name = "Food")),
        listOf(head), id = "00000000-0000-4000-8000-000000000001",
        schedules = mapOf(head.repeatRuleId!! to Schedule("month", 1, null, head.date)))

    private fun open(initial: String, original: Entry?, changes: MutableList<Change>) {
        ui.activity.setContent {
            CompositionLocalProvider(LocalBook provides book) { Composer(initial, original, {}) { changes += it } }
        }
        ui.waitForIdle()
    }

    @Test fun swipeDeletesInDemoAndUndoReturnsTheRow() {
        val prefs = ui.activity.getSharedPreferences("demo-v1", 0)
        try {
            tap(S.ec_auth_view_demo)
            tap(S.ec_nav_feed)
            // Верхняя строка дня: внизу экрана строку закрывает нижнее меню
            val amount = money(-215_000, true)
            ui.onNodeWithText(amount).performTouchInput { swipeLeft() }
            ui.waitForIdle()
            ui.onNodeWithText(amount).assertDoesNotExist()
            ui.onNodeWithText(text(S.ec_app_operation_deleted)).assertExists()
            ui.onNodeWithText(text(S.ec_app_undo)).performClick()
            ui.waitForIdle()
            ui.onNodeWithText(amount).assertExists()
            ui.onNodeWithText(text(S.ec_app_operation_restored)).assertExists()
        } finally { prefs.edit().clear().commit() }
    }

    @Test fun repeatWindowSendsTheChosenSchedule() {
        val changes = mutableListOf<Change>()
        open("e", null, changes)
        click(ui.onNodeWithText("5"))
        click(ui.onNodeWithText(text(S.ec_composer_repeat)))
        tap(S.ec_period_step_week)
        ui.onNodeWithText(text(S.ec_repeat_next_other).substringBefore(":"), substring = true).assertExists()
        ui.onNodeWithContentDescription(text(S.ec_repeat_more)).performClick()
        tap(S.ec_common_done)
        ui.onNodeWithText(text(S.ec_repeat_every_n_week_few).replace("{{count}}", "2"), substring = true).assertExists()
        tap(S.ec_common_add)
        val weekday = LocalDate.now().dayOfWeek.value
        assertEquals(Schedule("week", 2, listOf(weekday)), changes.single().repeat)
        assertFalse(changes.single().edit)
    }

    @Test fun editingARepeatAsksOnlyThisOrFollowing() {
        val changes = mutableListOf<Change>()
        open("a", head, changes)
        ui.onNodeWithText(text(S.ec_repeat_every_one_month), substring = true).assertExists()
        click(ui.onNodeWithText("0"))
        tap(S.ec_common_save)
        assertTrue(changes.isEmpty())
        ui.onNodeWithText(text(S.ec_composer_scope_q)).assertExists()
        tap(S.ec_composer_scope_following)
        val change = changes.single()
        assertEquals("following", change.scope)
        assertEquals(100_000L, change.entry.amount)
        assertFalse(change.repeatChanged)
        assertEquals(head, change.before)
    }

    @Test fun deleteInTheWindowOfARepeatRemovesOnlyTheRepeat() {
        val changes = mutableListOf<Change>()
        open("a", head, changes)
        tap(S.ec_common_delete)
        ui.onNodeWithText(text(S.ec_composer_delete_repeat_q)).assertExists()
        ui.onAllNodesWithText(text(S.ec_common_delete)).onLast().performClick()
        assertEquals(head.repeatRuleId, changes.single().dropRepeat)
        assertFalse(changes.single().delete)
    }

    // Под статьей — месяц и план, под счетом — остаток; проценты и черновик помощника — с пояснением
    @Test fun windowShowsPartyNotesInterestLockAndAssistantDraft() {
        val changes = mutableListOf<Change>()
        val month = text(S.ec_format_months_in).split(',')[LocalDate.now().monthValue - 1]
        open("e", null, changes)
        ui.onNodeWithText(text(S.ec_composer_account_note).replace("{{role}}", text(S.ec_sheets_from_account))
            .replace("{{sum}}", money(90_000))).assertExists()
        // Операция трех дней назад могла попасть в прошлый месяц
        val spent = if (head.date.take(7) == LocalDate.now().toString().take(7)) 10_000L else 0L
        ui.onNodeWithText(text(S.ec_composer_in_month).replace("{{month}}", month).replace("{{spent}}", money(spent))).assertExists()
        ui.onNodeWithText(text(S.ec_composer_interest_locked)).assertDoesNotExist()
        ui.onNodeWithText(text(S.ec_composer_draft)).assertDoesNotExist()
        open("a", head.copy(id = "00000000-0000-4000-8000-000000000012", origin = "interest", repeatRuleId = null), changes)
        ui.onNodeWithText(text(S.ec_composer_interest_locked)).assertExists()
        // Стороны не открывают выбор: окно на месте, стрелки выбора нет
        click(ui.onNodeWithText("Food"))
        ui.onNodeWithText(text(S.ec_composer_interest_locked)).assertExists()
        ui.onNodeWithText("Food  ⌄").assertDoesNotExist()
        open("a", head.copy(id = "00000000-0000-4000-8000-000000000013", origin = "assistant", repeatRuleId = null), changes)
        ui.onNodeWithText(text(S.ec_composer_draft)).assertExists()
    }

    // Подсказки окна операции, как partyNote и rateText в OperationComposer.tsx; условия карты — JSON, нужен Robolectric
    @Test fun composerNotesCountTheMonthWithoutTheEditedOperation() {
        val month = "2026-12"
        val card = """{"view":"credit-card","limit":5000000}"""
        val items = listOf(Item("cash", Kind.account, 300_000), Item("visa", Kind.account, 0, type = "loan", terms = card),
            Item("food", Kind.expense, plan = 1_000_000), Item("salary", Kind.income, plan = 5_000_000))
        val edited = Entry("cash", "food", 200_000, "$month-10", id = "e2")
        val entries = listOf(Entry("cash", "food", 700_000, "$month-03", id = "e1"), edited,
            Entry("visa", "food", 4_000_000, "$month-04", id = "e3"), Entry("salary", "cash", 6_000_000, "$month-05", id = "e4"),
            Entry("cash", "food", 900_000, "2026-11-20", id = "e0"))
        val book = Book(items, entries)
        val food = items[2]
        // Своя сумма не считается дважды: в месяце 700 000 + 4 000 000 без правимой; с ней — сверх плана
        assertEquals(PartyNote.Month(4_700_000, 1_000_000, true), partyNote(book, food, false, 200_000, 200_000, "$month-10", edited))
        // Новая операция: прежняя 200 000 уже в месяце
        assertEquals(4_900_000L, (partyNote(book, food, false, 0, 0, "$month-12", null) as PartyNote.Month).spent)
        // Доход сверх плана не красный
        assertFalse((partyNote(book, items[3], true, 100, 100, "$month-12", null) as PartyNote.Month).over)
        // Остаток счета: 300 000 − 700 000 − 200 000 + 6 000 000 − 900 000
        assertEquals(PartyNote.Rest(4_500_000), partyNote(book, items[0], true, 0, 0, "$month-12", null))
        // Карта с лимитом 50 000: долг 40 000, свободно 10 000; трата 15 000 — не хватает 5 000
        assertEquals(PartyNote.Card(1_000_000, 5_000_000, 500_000), partyNote(book, items[1], true, 1_500_000, 1_500_000, "$month-12", null))
        assertEquals(0L, (partyNote(book, items[1], false, 1_500_000, 1_500_000, "$month-12", null) as PartyNote.Card).lack)
        // Курс: дешевле валюта списания — сколько ее за 1 зачисленной, и наоборот
        assertEquals(90.0, fxRate(900_000, 10_000)!!.first, 1e-9)
        assertTrue(fxRate(900_000, 10_000)!!.second)
        assertEquals(90.0, fxRate(10_000, 900_000)!!.first, 1e-9)
        assertFalse(fxRate(10_000, 900_000)!!.second)
        assertNull(fxRate(0, 100))
    }
}
