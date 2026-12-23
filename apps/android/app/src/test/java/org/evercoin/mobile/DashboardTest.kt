package org.evercoin.mobile

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.evercoin.mobile.R.string as S

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ru-rRU-w390dp-h844dp")
class DashboardTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    private fun tap(id: Int) = ui.onNodeWithText(ui.activity.getString(id)).performClick()

    @Test fun openLegacyDemoWithoutChangingStoredAmount() {
        val day = java.time.LocalDate.now()
        val prefs = ui.activity.getSharedPreferences("demo-v1", 0)
        prefs.edit().putString("journal", """[["card","food",375,"$day"]]""").commit()
        try {
            tap(S.ec_auth_view_demo)
            tap(S.ec_nav_feed)
            ui.onNodeWithText(money(-375, true)).assertExists()
        } finally { prefs.edit().clear().commit() }
    }

    @Test fun cancelThenSaveExpenseAndReopen() {
        tap(S.ec_auth_view_demo)
        val date = java.time.LocalDate.now()
        val before = Statement(demoItems, demoEntries(date.toString()), java.time.YearMonth.from(date)).balance
        val amount = money(-12_345, exact = true)
        fun enter() {
            ui.onNodeWithContentDescription(ui.activity.getString(S.ec_nav_add_operation)).performClick()
            "123,45".forEach { ui.onNodeWithText(it.toString()).performClick() }
        }
        enter()
        tap(S.ec_common_cancel)
        ui.onNodeWithText(money(before)).assertExists()
        tap(S.ec_nav_feed)
        ui.onNodeWithText(amount).assertDoesNotExist()
        enter()
        tap(S.ec_common_add)
        ui.onNodeWithText(amount).assertExists()
        ui.onNodeWithText(money(before - 12_345)).assertExists()
        ui.onNodeWithText(amount).performClick()
        tap(S.ec_common_delete)
        ui.onAllNodesWithText(ui.activity.getString(S.ec_common_delete)).onLast().performClick()
        ui.onNodeWithText(amount).assertDoesNotExist()
        ui.activityRule.scenario.recreate()
        ui.waitForIdle()
        ui.onNodeWithText(money(before)).assertExists()
    }
}
