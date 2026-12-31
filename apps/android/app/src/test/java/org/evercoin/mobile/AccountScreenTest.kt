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

// Экран счета, как AccountScreen.tsx: кредит, карта, вклад, вложения и долги — на демо-данных теста, без сервера
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ru-rRU-w390dp-h844dp")
class AccountScreenTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()
    private fun text(id: Int) = ui.activity.getString(id)
    private fun click(node: SemanticsNodeInteraction) { runCatching { node.performScrollTo() }; node.performClick() }
    private fun tap(id: Int) = click(ui.onNodeWithText(text(id)))

    private val today = LocalDate.now()
    private val start = today.minusMonths(2).withDayOfMonth(10).toString()
    private val card = Item("a", Kind.account, 500_000, name = "Card")
    private val food = Item("e", Kind.expense, name = "Food")
    private val cost = Item("li", Kind.expense, name = "Loan interest", system = true, role = "loan-interest")
    private val loan = Item("loan", Kind.account, -1_000_000, name = "Car loan", type = "loan",
        terms = """{"view":"bank-loan","sum":1000000,"start":"$start","method":"annuity"}""",
        interest = """{"rate":1800,"day":10,"since":"$start","until":"${LocalDate.parse(start).plusYears(1)}","payment":91680,"payFromId":"a"}""")
    private val debts = Item("d", Kind.account, 0, name = "Debts", type = "loan", terms = """{"view":"debts"}""")

    private fun show(book: Book, account: Item, actions: AccountActions) {
        ui.activity.setContent {
            CompositionLocalProvider(LocalBook provides book) {
                AccountScreen(androidx.lifecycle.viewmodel.compose.viewModel(), book, account, actions)
            }
        }
        ui.waitForIdle()
    }
    private fun actions(drafts: MutableList<Entry> = mutableListOf(), paid: MutableList<InterestPlan> = mutableListOf(),
                        feeds: MutableList<String> = mutableListOf()) =
        AccountActions({}, null, { feeds += it }, { entry, _ -> drafts += entry }, { paid += it }, {}, null)

    @Test fun loanShowsWhatIsLeftAndTheSchedule() {
        val book = Book(listOf(card, food, cost, loan), emptyList(), id = "b")
        assertTrue(hasScreen(loan))
        val paid = mutableListOf<InterestPlan>()
        val feeds = mutableListOf<String>()
        show(book, loan, actions(paid = paid, feeds = feeds))
        ui.onNodeWithText(text(S.ec_acc_screen_left_to_pay)).assertExists()
        ui.onNodeWithText(money(1_000_000)).assertExists()
        ui.onNodeWithText(text(S.ec_acc_screen_rate)).assertExists()
        // «Внести платеж» — окно платежа со счетом оплаты из условий
        tap(S.ec_acc_screen_pay)
        assertEquals(listOf(card), paid.map { it.payer })
        tap(S.ec_acc_screen_all_ops)
        assertEquals(listOf("loan"), feeds)
        tap(S.ec_acc_schedule_title)
        ui.onNodeWithText(text(S.ec_acc_chart_title)).assertExists()
        ui.onNodeWithText(text(S.ec_acc_schedule_principal)).assertExists()
    }

    @Test fun earlyRepaymentOffersShorterOrLighter() {
        val book = Book(listOf(card, food, cost, loan), emptyList(), id = "b")
        show(book, loan, actions())
        tap(S.ec_acc_screen_early)
        ui.onNodeWithContentDescription(text(S.ec_acc_early_sum)).performTextInput("1000")
        ui.waitForIdle()
        ui.onNodeWithText(text(S.ec_acc_early_shorter)).assertExists()
        ui.onNodeWithText(text(S.ec_acc_early_lighter)).assertExists()
    }

    @Test fun debtsByNameWithWhoInTheOperation() {
        val entries = listOf(Entry("a", "d", 500_000, today.toString(), who = "Anton"),
            Entry("d", "a", 300_000, today.toString(), who = "Garage", whoKind = "org"))
        val book = Book(listOf(card, food, debts), entries, id = "b")
        assertTrue(hasScreen(debts))
        val drafts = mutableListOf<Entry>()
        show(book, debts, actions(drafts))
        ui.onNodeWithText("Anton").assertExists()
        ui.onNodeWithText("Garage").assertExists()
        click(ui.onNodeWithText("Anton"))
        // «Вернул» — окно операции с именем и всей суммой долга
        tap(S.ec_acc_debts_returned)
        assertEquals(listOf(Triple("d", "a", 500_000L)), drafts.map { Triple(it.sourceId, it.targetId, it.amount) })
        assertEquals("Anton", drafts.single().who)
    }

    @Test fun depositAndInvestments() {
        val deposit = Item("dep", Kind.account, 10_000_000, name = "Deposit", type = "deposit",
            terms = """{"start":"$start"}""",
            interest = """{"rate":1600,"day":10,"since":"$start","until":"${LocalDate.parse(start).plusMonths(6)}"}""")
        val invest = Item("inv", Kind.account, 2_500_000, name = "Broker", type = "investment", terms = """{"put":2000000}""")
        val book = Book(listOf(card, food, deposit, invest), emptyList(), id = "b")
        show(book, deposit, actions())
        // «На вкладе» — сверху и в заголовке графика начислений
        ui.onAllNodesWithText(text(S.ec_acc_deposit_on)).assertCountEquals(2)
        ui.onNodeWithText(text(S.ec_acc_screen_close_early)).assertExists()
        show(book, invest, actions())
        ui.onNodeWithText(text(S.ec_acc_invest_worth)).assertExists()
        ui.onNodeWithText("+25 %", substring = true).assertExists()
        tap(S.ec_acc_invest_update)
        ui.onNodeWithText(text(S.ec_acc_invest_update_sum)).assertExists()
    }
}
