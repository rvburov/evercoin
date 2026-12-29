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
}
