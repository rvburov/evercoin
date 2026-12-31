package org.evercoin.mobile

import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// Расчеты экрана счета — те же ответы, что в packages/domain/test/terms.test.ts и apps/web/src/accounts.test.ts
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AccountsTest {
    private val loanTerms = Terms("bank-loan", "2026-11-25", "annuity")
    private fun rule(payment: Long? = null, last: String? = null) = PayRule(1800, 25, "2026-11-25", last, "2029-11-25", payment)
    private val pay = monthlyPayment("annuity", 50_000_000, 1800, 36)

    @Test fun prepaymentShortensTheTermOrLowersThePayment() {
        val loan = Item("l", Kind.account, -50_000_000, type = "loan")
        val first = payRows(-50_000_000, rule(pay), loanTerms, "debt").take(8)
        val paid = first.map { Entry("c", "l", it.principal, it.date) }
        val made = prepay(loan, paid, rule(pay, first.last().date), loanTerms, "debt", 5_000_000, first.last().date)
        assertEquals("2029-07-25" to 2_412_681L, made.until to made.shorterSaved)
        assertEquals(1_586_203L to 1_154_271L, made.payment to made.lighterSaved)
    }

    @Test fun pastPaymentsComeFromOperations() {
        val today = "2026-11-25"
        val account = Item("new", Kind.account, 0, type = "loan",
            terms = """{"view":"bank-loan","sum":50000000,"start":"2026-11-25","method":"annuity"}""",
            interest = """{"rate":1800,"day":25,"since":"2026-11-25","until":"2029-11-25","payFromId":"card","payment":1807620,"last":"2026-12-25"}""")
        val card = Item("card", Kind.account, 0)
        val entries = listOf(Entry("new", "card", 50_000_000, today),
            Entry("card", "tile", 700_000, today, forId = "new"), Entry("card", "new", 1_100_000, today))
        val plan = planOf(Book(listOf(card, account), entries, id = "b"), account, today)!!
        assertEquals(PayRow("2026-12-25", 700_000, 1_100_000, 48_900_000), plan.rows[0])
        assertEquals(1, plan.passed)
        assertEquals(48_900_000L, plan.left)
        // Без прошлых платежей — график от сегодняшнего остатка
        val fresh = account.copy(interest = account.interest!!.replace(""","last":"2026-12-25"""", ""))
        val plain = planOf(Book(listOf(card, fresh), entries.take(1), id = "b"), fresh, today)!!
        assertEquals(36, plain.rows.size)
        assertEquals(0, plain.passed)
        assertEquals(15_052_548L, totalOf(plain.rows, "interest"))
    }

    @Test fun creditCardGraceAndMinimum() {
        val card = Item("k", Kind.account, 0, type = "loan")
        val moves = listOf(Entry("k", "food", 1_840_000, "2026-11-20"), Entry("k", "food", 500_000, "2026-12-03"))
        assertEquals("2026-12-25", graceEnd(55, 1, "2026-11-25"))
        assertEquals(1_840_000L, cardDue(card, moves.take(1), 1, "2026-12-25", "2026-11-25"))
        assertEquals(1_840_000L, cardDue(card, moves, 1, "2026-12-25", "2026-12-10"))
        assertEquals(840_000L, cardDue(card, moves + Entry("c", "k", 1_000_000, "2026-12-05"), 1, "2026-12-25", "2026-12-10"))
        assertEquals(8_160_000L, cardFree(10_000_000, -1_840_000))
        assertEquals(92_000L, minPayment(1_840_000, 500))
    }

    @Test fun investmentsCountOnlyTransfers() {
        val invest = Item("i", Kind.account, 0, type = "investment", terms = """{"put":22000000}""")
        val items = listOf(Item("c", Kind.account, 0), invest, Item("growth", Kind.income, role = "growth"),
            Item("fee", Kind.expense), Item("div", Kind.income))
        val moves = listOf(Entry("c", "i", 2_000_000, "2026-11-25"), Entry("growth", "i", 650_000, "2026-11-25"),
            Entry("i", "c", 500_000, "2026-11-26"), Entry("i", "fee", 10_000, "2026-11-26"),
            Entry("div", "c", 30_000, "2026-11-26", forId = "i"))
        val book = Book(items, moves, id = "b")
        assertEquals(23_500_000L, putOf(book, invest))
        assertEquals(30_000L, dividendsOf(book, invest, "2026-11-30"))
        assertEquals(ValuePoint("2026-11", 2_140_000, 23_500_000), valueYear(book, invest, "2026-11-30").last())
        assertTrue(hasScreen(invest))
        assertFalse(hasScreen(items[0]))
    }

    @Test fun debtsByName() {
        val list = debtors("d", listOf(
            Entry("c", "d", 500_000, "2026-11-25", who = "Антон"),
            Entry("d", "c", 200_000, "2026-11-26", who = "антон "),
            Entry("d", "service", 300_000, "2026-11-02", who = "Автосервис", whoKind = "org"),
            Entry("c", "d", 100, "2026-11-02")))
        assertEquals(listOf(Triple("Антон", false, 300_000L), Triple("Автосервис", true, -300_000L)), list.map { Triple(it.name, it.org, it.sum) })
        assertEquals(DebtTotals(400_100, 300_000, 100_100), debtTotals(list, 100_100))
    }

    // «Откуда деньги», как accountFrom в apps/web/src/accounts.ts: операция открытия и остаток без нее
    @Test fun newCreditOrDepositRecordsWhereTheMoneyCameFrom() {
        val today = java.time.LocalDate.now().toString()
        val card = Item("card", Kind.account, 1_000_000)
        val debts = Item("debts", Kind.account, 0, type = "loan", terms = """{"view":"debts"}""")
        val book = Book(listOf(card, debts, Item("e", Kind.expense)), listOf(Entry("card", "e", 100, today)), id = "b")
        val loan = TermsForm(view = "bank-loan", sum = "100000", rate = "18", count = "12", start = today)
        fun move(form: TermsForm, type: String, id: String) = openingMove(form, form.settle(type), type, book, id, "RUB")?.copy(id = "op")
        val took = loan.settle("loan")
        assertTrue(took.fresh)
        // У кредита по умолчанию — последний счет: деньги пришли на него
        assertEquals(Entry("new", "card", 10_000_000, today, id = "op"), move(loan, "loan", "new"))
        assertNull(move(loan.copy(moneyId = ""), "loan", "new"))
        // У вклада по умолчанию не записывается; выбрали карту — перевод с нее
        val deposit = TermsForm(view = "deposit", sum = "50000", rate = "16", count = "6", start = today)
        assertNull(move(deposit, "deposit", "dep"))
        assertEquals(Entry("card", "dep", 5_000_000, today, id = "op"), move(deposit.copy(moneyId = "card"), "deposit", "dep"))
        // Долг из «Долгов» в отдельный счет: имя уходит в операцию, у организации — whoKind
        val lent = TermsForm(view = "org-lent", who = "Garage", sum = "3000", start = today, moneyId = "debts")
        assertEquals(Entry("debts", "split", 300_000, today, id = "op", who = "Garage", whoKind = "org"), move(lent, "loan", "split"))
        // Платежи по графику уже были: деньги давно пришли, операции нет
        val old = loan.copy(start = java.time.LocalDate.now().minusMonths(3).toString())
        assertNull(move(old, "loan", "new"))
    }
}
