package org.evercoin.mobile

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.evercoin.mobile.R.string as S

// Этап 4 сверки с макетом: «Листать по», статистика и фильтр ленты на демоданных
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ru-rRU-w390dp-h844dp")
class PeriodTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    private fun text(id: Int) = ui.activity.getString(id)
    private fun tap(id: Int) = ui.onNodeWithText(text(id)).performClick()
    private val today = LocalDate.now()
    private val ru = Locale.forLanguageTag("ru-RU")
    private val month = today.format(DateTimeFormatter.ofPattern("LLLL yyyy", ru)).replaceFirstChar { it.titlecase(ru) }

    private fun demo() {
        ui.activity.getSharedPreferences("demo-v1", 0).edit().clear().commit()
        tap(S.ec_auth_view_demo)
    }

    @Test fun titleOpensBrowseByAndArrowsReturnToToday() {
        demo()
        ui.onNodeWithText(month).performClick()
        ui.onNodeWithText(text(S.ec_plate_browse_by)).assertExists()
        // Текущий период: строки «Сегодня» нет; у шага серым — то, что появится в плашке
        ui.onNodeWithText(text(S.ec_plate_today)).assertDoesNotExist()
        ui.onNodeWithText(text(S.ec_plate_custom_hint)).assertExists()
        ui.onNodeWithText(text(S.ec_period_step_week)).performClick()
        val week = Span(today, Step.week)
        val title = rangeLabel(week.first, week.last, ru, today)
        ui.onNodeWithText(title).assertExists()
        ui.onNodeWithContentDescription(text(S.ec_period_prev_week)).performClick()
        val before = Span(today, Step.week).shift(-1)
        ui.onNodeWithText(rangeLabel(before.first, before.last, ru, today)).performClick()
        ui.onNodeWithText(text(S.ec_plate_today)).performClick()
        ui.onNodeWithText(title).assertExists()
    }

    @Test fun statsShowsCategoriesTagsShareAndPartsTable() {
        demo()
        tap(S.ec_nav_stats)
        ui.onNodeWithText(text(S.ec_stats_categories)).assertExists()
        val spent = demoEntries(today.toString()).filter { e -> demoItems.first { it.id == e.targetId }.kind == Kind.expense }
        val food = spent.first { it.targetId == "food" }.amount
        val share = sharePercent(food, spent.sumOf { it.amount }, ru)
        ui.onNodeWithText("1 операция · $share").assertExists()
        ui.onNodeWithText(money(spent.sumOf { it.amount })).assertExists()
        ui.onNode(hasText(text(S.ec_plate_income)) and SemanticsMatcher.expectValue(
            androidx.compose.ui.semantics.SemanticsProperties.Role, androidx.compose.ui.semantics.Role.RadioButton)).performClick()
        ui.onNodeWithText(text(S.ec_salary)).assertExists()
        ui.onNodeWithText(text(S.ec_food)).assertDoesNotExist()
        // Месяц — график и таблица по неделям, внизу итог месяца
        ui.onNodeWithText(text(S.ec_stats_by_weeks)).performScrollTo().assertExists()
        ui.onNodeWithText(text(S.ec_stats_total_month).replace("{{month}}", today.format(DateTimeFormatter.ofPattern("LLLL", ru))))
            .performScrollTo().assertExists()
    }

    @Test fun feedFilterByAmountAndItem() {
        demo()
        tap(S.ec_nav_feed)
        ui.onNodeWithContentDescription(text(S.ec_feed_search_and_filter)).performClick()
        ui.onNodeWithText(text(S.ec_feed_amount_from)).performTextInput("10 000")
        // Не меньше 10 000 ₽: зарплата, премия, перевод в накопления и продукты
        ui.onNodeWithText("Показать 4 операции").performClick()
        ui.onNodeWithText(money(-2_140_000, true)).assertExists()
        ui.onNodeWithText(money(-980_000, true)).assertDoesNotExist()
        ui.onNodeWithContentDescription(text(S.ec_feed_search_and_filter)).performClick()
        ui.onNodeWithText(text(S.ec_common_reset)).performClick()
        // Кнопка статьи в окне фильтра; строка ленты под окном тоже называется «Кафе»
        ui.onAllNodesWithText(text(S.ec_cafe)).onLast().performClick()
        ui.onNodeWithText("Показать 1 операцию").performClick()
        ui.onNodeWithText(money(-980_000, true)).assertExists()
        ui.onNodeWithText(money(-2_140_000, true)).assertDoesNotExist()
        ui.onNodeWithContentDescription(text(S.ec_feed_remove_filter)).performClick()
        ui.onNodeWithText(money(-2_140_000, true)).assertExists()
    }
}
