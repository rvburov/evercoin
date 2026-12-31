import Foundation
import XCTest
@testable import EvercoinDomain

// Расчеты экрана счета — те же ответы, что в packages/domain/test/terms.test.ts, apps/web/src/accounts.test.ts и AccountsTest в Android
final class AccountsTests: XCTestCase {
    private let loanTerms = LoanTerms(view: "bank-loan", start: "2026-11-25", method: "annuity")
    private func rule(_ payment: Int64? = nil, last: String? = nil) -> PayRule {
        PayRule(rate: 1800, day: 25, since: "2026-11-25", last: last, until: "2029-11-25", payment: payment)
    }
    private var pay: Int64 { monthlyPayment("annuity", sum: 50_000_000, rate: 1800, n: 36) }

    func testPrepaymentShortensTheTermOrLowersThePayment() throws {
        let loan = Item(id: "l", kind: .account, opening: -50_000_000, type: "loan")
        let first = Array(payRows(-50_000_000, rule(pay), loanTerms, side: "debt").prefix(8))
        let paid = first.map { Entry(sourceId: "c", targetId: "l", amount: $0.principal, date: $0.date) }
        let last = try XCTUnwrap(first.last).date
        let made = prepay(loan, paid, rule(pay, last: last), loanTerms, side: "debt", extra: 5_000_000, date: last)
        XCTAssertEqual(made.until, "2029-07-25")
        XCTAssertEqual(made.shorterSaved, 2_412_681)
        XCTAssertEqual(made.payment, 1_586_203)
        XCTAssertEqual(made.lighterSaved, 1_154_271)
    }

    func testPastPaymentsComeFromOperations() throws {
        let today = "2026-11-25"
        var interest: [String: Any] = ["rate": 1800, "day": 25, "since": today, "until": "2029-11-25", "payFromId": "card",
                                       "payment": 1_807_620, "last": "2026-12-25"]
        let terms: [String: Any] = ["view": "bank-loan", "sum": 50_000_000, "start": today, "method": "annuity"]
        let account = Item(id: "new", kind: .account, type: "loan", interest: interest, terms: terms)
        let card = Item(id: "card", kind: .account)
        let entries = [Entry(sourceId: "new", targetId: "card", amount: 50_000_000, date: today),
                       Entry(sourceId: "card", targetId: "tile", amount: 700_000, date: today, forId: "new"),
                       Entry(sourceId: "card", targetId: "new", amount: 1_100_000, date: today)]
        let plan = try XCTUnwrap(planOf(Book(items: [card, account], entries: entries, id: "b"), account, today: today))
        XCTAssertEqual(plan.rows[0], PayRow(date: "2026-12-25", interest: 700_000, principal: 1_100_000, left: 48_900_000))
        XCTAssertEqual(plan.passed, 1)
        XCTAssertEqual(plan.left, 48_900_000)
        // Без прошлых платежей — график от сегодняшнего остатка
        interest["last"] = nil
        let fresh = Item(id: "new", kind: .account, type: "loan", interest: interest, terms: terms)
        let plain = try XCTUnwrap(planOf(Book(items: [card, fresh], entries: Array(entries.prefix(1)), id: "b"), fresh, today: today))
        XCTAssertEqual(plain.rows.count, 36)
        XCTAssertEqual(plain.passed, 0)
        XCTAssertEqual(totalOf(plain.rows, "interest"), 15_052_548)
    }

    func testCreditCardGraceAndMinimum() {
        let card = Item(id: "k", kind: .account, type: "loan")
        let moves = [Entry(sourceId: "k", targetId: "food", amount: 1_840_000, date: "2026-11-20"),
                     Entry(sourceId: "k", targetId: "food", amount: 500_000, date: "2026-12-03")]
        XCTAssertEqual(graceEnd(55, monthStart: 1, today: "2026-11-25"), "2026-12-25")
        XCTAssertEqual(cardDue(card, Array(moves.prefix(1)), monthStart: 1, date: "2026-12-25", today: "2026-11-25"), 1_840_000)
        XCTAssertEqual(cardDue(card, moves, monthStart: 1, date: "2026-12-25", today: "2026-12-10"), 1_840_000)
        let paid = moves + [Entry(sourceId: "c", targetId: "k", amount: 1_000_000, date: "2026-12-05")]
        XCTAssertEqual(cardDue(card, paid, monthStart: 1, date: "2026-12-25", today: "2026-12-10"), 840_000)
        XCTAssertEqual(cardFree(10_000_000, -1_840_000), 8_160_000)
        XCTAssertEqual(minPayment(1_840_000, 500), 92_000)
    }

    func testInvestmentsCountOnlyTransfers() {
        let invest = Item(id: "i", kind: .account, type: "investment", terms: ["put": 22_000_000])
        let items = [Item(id: "c", kind: .account), invest, Item(id: "growth", kind: .income, role: "growth"),
                     Item(id: "fee", kind: .expense), Item(id: "div", kind: .income)]
        let moves = [Entry(sourceId: "c", targetId: "i", amount: 2_000_000, date: "2026-11-25"),
                     Entry(sourceId: "growth", targetId: "i", amount: 650_000, date: "2026-11-25"),
                     Entry(sourceId: "i", targetId: "c", amount: 500_000, date: "2026-11-26"),
                     Entry(sourceId: "i", targetId: "fee", amount: 10_000, date: "2026-11-26"),
                     Entry(sourceId: "div", targetId: "c", amount: 30_000, date: "2026-11-26", forId: "i")]
        let book = Book(items: items, entries: moves, id: "b")
        XCTAssertEqual(putOf(book, invest), 23_500_000)
        XCTAssertEqual(dividendsOf(book, invest, today: "2026-11-30"), 30_000)
        XCTAssertEqual(valueYear(book, invest, today: "2026-11-30").last, ValuePoint(month: "2026-11", now: 2_140_000, put: 23_500_000))
        XCTAssertTrue(hasScreen(invest))
        XCTAssertFalse(hasScreen(items[0]))
    }

    func testDebtsByName() {
        let list = debtors("d", [
            Entry(sourceId: "c", targetId: "d", amount: 500_000, date: "2026-11-25", who: "Антон"),
            Entry(sourceId: "d", targetId: "c", amount: 200_000, date: "2026-11-26", who: "антон "),
            Entry(sourceId: "d", targetId: "service", amount: 300_000, date: "2026-11-02", who: "Автосервис", whoKind: "org"),
            Entry(sourceId: "c", targetId: "d", amount: 100, date: "2026-11-02")])
        XCTAssertEqual(list.map(\.name), ["Антон", "Автосервис"])
        XCTAssertEqual(list.map(\.org), [false, true])
        XCTAssertEqual(list.map(\.sum), [300_000, -300_000])
        XCTAssertEqual(debtTotals(list, 100_100), DebtTotals(mine: 400_100, theirs: 300_000, rest: 100_100))
    }

    // «Откуда деньги», как accountFrom в apps/web/src/accounts.ts и AccountsTest в Android
    func testNewCreditOrDepositRecordsWhereTheMoneyCameFrom() {
        let today = Dates.day()
        let card = Item(id: "card", kind: .account, opening: 1_000_000)
        let debts = Item(id: "debts", kind: .account, type: "loan", terms: ["view": "debts"])
        let book = Book(items: [card, debts, Item(id: "e", kind: .expense)], entries: [Entry(sourceId: "card", targetId: "e", amount: 100, date: today)])
        func move(_ form: TermsForm, _ type: String, _ id: String) -> Entry? {
            var made = openingMove(form, form.settle(type), type: type, book: book, id: id, currency: "RUB")
            made?.id = "op"
            return made
        }
        func form(_ view: String, sum: String, rate: String = "", count: String = "", start: String = Dates.day(), money: String? = nil) -> TermsForm {
            var form = TermsForm(moneyId: money)
            form.view = view
            form.sum = sum
            form.rate = rate
            form.count = count
            form.start = start
            return form
        }
        let loan = form("bank-loan", sum: "100000", rate: "18", count: "12")
        XCTAssertTrue(loan.settle("loan").fresh)
        // У кредита по умолчанию — последний счет: деньги пришли на него
        XCTAssertEqual(move(loan, "loan", "new"), Entry(sourceId: "new", targetId: "card", amount: 10_000_000, date: today, id: "op"))
        XCTAssertNil(move(form("bank-loan", sum: "100000", rate: "18", count: "12", money: ""), "loan", "new"))
        // У вклада по умолчанию не записывается; выбрали карту — перевод с нее
        XCTAssertNil(move(form("deposit", sum: "50000", rate: "16", count: "6"), "deposit", "dep"))
        XCTAssertEqual(move(form("deposit", sum: "50000", rate: "16", count: "6", money: "card"), "deposit", "dep"),
                       Entry(sourceId: "card", targetId: "dep", amount: 5_000_000, date: today, id: "op"))
        // Долг из «Долгов» в отдельный счет: имя уходит в операцию, у организации — whoKind
        var lent = form("org-lent", sum: "3000", money: "debts")
        lent.who = "Garage"
        XCTAssertEqual(move(lent, "loan", "split"), Entry(sourceId: "debts", targetId: "split", amount: 300_000, date: today, id: "op", who: "Garage", whoKind: "org"))
        // Платежи по графику уже были: деньги давно пришли, операции нет
        XCTAssertNil(move(form("bank-loan", sum: "100000", rate: "18", count: "12", start: monthLater(today, -3)), "loan", "new"))
    }
}
