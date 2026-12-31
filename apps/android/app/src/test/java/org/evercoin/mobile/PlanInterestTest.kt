package org.evercoin.mobile

import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.evercoin.mobile.R.string as S

// «Запланировано» из карточек счетов, как interestPlan и PaymentSheet в вебе.
// Проценты и долг строки — те же, что в графике платежей счета (payRows сверен с shared/fixtures/domain.json)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ru-rRU-w390dp-h844dp")
class PlanInterestTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()
    private fun text(id: Int) = ui.activity.getString(id)

    private val today = "2027-01-20"
    private val loanTerms = """{"view":"bank-loan","start":"2026-12-10","method":"annuity","before":3}"""
    private fun loan(extra: String = "") = Item("loan", Kind.account, -1_000_000, name = "Loan", type = "loan", terms = loanTerms,
        interest = """{"rate":1800,"day":10,"since":"2026-12-10","until":"2027-12-10","payment":91680,"payFromId":"a"$extra}""")
    private val card = Item("a", Kind.account, 500_000, name = "Card")
    private val cost = Item("li", Kind.expense, name = "Loan interest", system = true, role = "loan-interest")
    private val gain = Item("di", Kind.income, name = "Interest", system = true, role = "interest")

    @Test fun loanPaymentSplitsLikeTheSchedule() {
        val account = loan()
        val book = Book(listOf(card, account, cost, gain), emptyList(), id = "b")
        val row = interestPlan(book, account, today)!!
        val rule = PayRule(1800, 10, "2026-12-10", until = "2027-12-10", payment = 91_680)
        val first = payRows(-1_000_000, rule, termsOf(account), "debt").first()
        // Платеж 10 января прошел, а записан не был — строка на него
        assertEquals("2027-01-10", row.date)
        assertEquals(first.date, row.date)
        assertEquals(first.interest, row.interest)
        assertEquals(first.principal, row.principal)
        assertEquals(first.interest + first.principal, row.payment)
        assertEquals("debt", row.side)
        assertEquals("operation", row.mode)
        assertEquals(card, row.payer)
        assertEquals(cost, row.item)
        assertEquals(S.ec_plans_payment, interestName(row))
        assertFalse(row.isDue(today))
        // Проценты — расход за кредит, долг — перевод на кредит
        val parts = interestEntries(row, today)
        assertEquals(listOf("a" to "li", "a" to "loan"), parts.map { it.first.sourceId to it.first.targetId })
        assertEquals(listOf("loan", null), parts.map { it.second })
        assertEquals(listOf(row.interest, row.principal), parts.map { it.first.amount })
        // Записан — следующий платеж 10 февраля
        val next = interestPlan(book, loan(""","last":"2027-01-10""""), today)!!
        assertEquals("2027-02-10", next.date)
        // Напомнить за 3 дня
        val remind = interestPlan(book, loan(""","mode":"reminder","last":"2027-01-10""""), today)!!
        assertEquals("reminder", remind.mode)
        assertTrue(remind.isDue("2027-02-07"))
        assertFalse(remind.isDue("2027-02-06"))
        // Февраль: процентов в расходах — по одной строке, долг — перевод, не расход
        val (income, expense) = plannedTotals(book.copy(items = listOf(card, next.account, cost, gain)), "2027-02-01", "2027-02-28")
        assertEquals(0L, income)
        assertEquals(next.interest, expense)
        // Счета оплаты нет — только напоминание
        val alone = loan().copy(interest = JSONObject(loan().interest!!).apply { remove("payFromId") }.toString())
        assertEquals("reminder", interestPlan(book.copy(items = listOf(alone, cost)), alone, today)!!.mode)
    }

    @Test fun depositInterestComesInWholeRubles() {
        val deposit = Item("d", Kind.account, 10_000_000, name = "Deposit", type = "deposit",
            interest = """{"rate":1200,"day":5,"since":"2026-12-05"}""")
        val book = Book(listOf(card, deposit, gain), emptyList(), id = "b")
        val row = interestPlan(book, deposit, today)!!
        assertEquals("2027-01-05", row.date)
        assertEquals("asset", row.side)
        assertEquals(deposit, row.payout)
        assertNull(row.payer)
        assertEquals(0L, row.interest % 100)
        assertTrue(row.interest > 0)
        assertEquals(S.ec_plans_interest_deposit, interestName(row))
        assertEquals(listOf(Triple("di", "d", "d")), interestEntries(row).map { Triple(it.first.sourceId, it.first.targetId, it.second) })
    }

    // Окно «Платеж по кредиту»: правка процентов пересчитывает долг, «Записать» — две операции с теми же UUID при повторе
    @Test fun paymentWindowRecalculatesTheOtherPart() {
        val account = loan()
        val book = Book(listOf(card, account, cost), emptyList(), id = "b")
        val row = interestPlan(book, account, today)!!
        val saved = mutableListOf<List<Pair<Entry, String?>>>()
        var skipped = false
        ui.activity.setContent {
            CompositionLocalProvider(LocalBook provides book) { PaymentSheet(book, row, { skipped = true }, {}) { saved += it } }
        }
        ui.waitForIdle()
        ui.onNodeWithText(text(S.ec_plans_payment)).assertExists()
        val interest = ui.onNodeWithContentDescription("Loan interest: " + text(S.ec_plans_pay_interest))
        interest.performTextReplacement("100")
        ui.onNodeWithText(text(S.ec_plans_record)).performClick()
        ui.onNodeWithText(text(S.ec_plans_record)).performClick()
        assertEquals(2, saved.size)
        assertEquals(saved[0].map { it.first.id }, saved[1].map { it.first.id })
        assertEquals(listOf(10_000L, row.payment!! - 10_000), saved[0].map { it.first.amount })
        // Правка платежа меняет долг, правка долга — проценты
        ui.onNodeWithContentDescription("Card: " + text(S.ec_plans_pay_from)).performTextReplacement("150")
        ui.onNodeWithText(text(S.ec_plans_record)).performClick()
        assertEquals(listOf(10_000L, 5_000L), saved.last().map { it.first.amount })
        ui.onNodeWithContentDescription("Loan: " + text(S.ec_plans_pay_debt)).performTextReplacement("60")
        ui.onNodeWithText(text(S.ec_plans_record)).performClick()
        assertEquals(listOf(9_000L, 6_000L), saved.last().map { it.first.amount })
        // Части не сходятся с платежом — ошибка, ничего не уходит
        ui.onNodeWithContentDescription("Card: " + text(S.ec_plans_pay_from)).performTextReplacement("")
        ui.onNodeWithText(text(S.ec_plans_record)).performClick()
        ui.onNodeWithText(text(S.ec_plans_payment_error)).assertExists()
        assertEquals(4, saved.size)
        ui.onNodeWithText(text(S.ec_plans_skip)).performClick()
        assertTrue(skipped)
    }

    @Test fun settlementSendsBothPartsAndInterestDone() {
        val sent = mutableListOf<Triple<String, String, String?>>()
        val api = Api { path, method, body, _ ->
            if (path == "/auth/login") Reply(200, """{"status":"ok","user":{"id":7}}""", "evercoin_session=fixture")
            else { sent += Triple(method, path, body); Reply(200, "{}") }
        }
        api.authenticate(AuthStep.login, "test", "test", "")
        val id = "00000000-0000-4000-8000-000000000001"
        val account = "00000000-0000-4000-8000-000000000050"
        val book = Book(emptyList(), emptyList(), id = id)
        val parts = listOf(Entry("a", "li", 1_500, today, id = "00000000-0000-4000-8000-000000000051") to account,
            Entry("a", account, 8_000, today, id = "00000000-0000-4000-8000-000000000052") to null)
        api.settleAll(book, parts, Settle("partial", account, "2027-01-10"))
        api.interestDone(book, account, "2027-01-10")
        assertEquals(listOf("POST /books/$id/settlements", "POST /books/$id/items/$account/interest/done"),
            sent.map { it.first + " " + it.second })
        val body = JSONObject(sent[0].third!!)
        assertEquals("partial", body.getJSONObject("target").getString("kind"))
        val operations = body.getJSONArray("operations")
        assertEquals(account, operations.getJSONObject(0).getString("forId"))
        assertFalse(operations.getJSONObject(1).has("forId"))
        assertEquals(8_000L, operations.getJSONObject(1).getLong("amount"))
        assertEquals("2027-01-10", JSONObject(sent[1].third!!).getString("date"))
    }
}
