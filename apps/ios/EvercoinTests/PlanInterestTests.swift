import Foundation
import XCTest
@testable import EvercoinDomain

// «Запланировано» из карточек счетов, как interestPlan в вебе; те же случаи, что в Android.
// Проценты и долг строки — те же, что в графике платежей счета (payRows сверен с shared/fixtures/domain.json)
final class PlanInterestTests: XCTestCase {
    private let today = "2027-01-20"
    private let card = Item(id: "a", kind: .account, opening: 500_000, name: "Card")
    private let cost = Item(id: "li", kind: .expense, name: "Loan interest", system: true, role: "loan-interest")
    private let gain = Item(id: "di", kind: .income, name: "Interest", system: true, role: "interest")

    private func loan(_ extra: [String: Any] = [:]) -> Item {
        var interest: [String: Any] = ["rate": 1800, "day": 10, "since": "2026-12-10", "until": "2027-12-10", "payment": 91680, "payFromId": "a"]
        interest.merge(extra) { _, new in new }
        return Item(id: "loan", kind: .account, opening: -1_000_000, name: "Loan", type: "loan", interest: interest,
                    terms: ["view": "bank-loan", "start": "2026-12-10", "method": "annuity", "before": 3])
    }

    func testLoanPaymentSplitsLikeTheSchedule() throws {
        let account = loan()
        let book = Book(items: [card, account, cost, gain], entries: [], id: "b")
        let row = try XCTUnwrap(interestPlan(book, account, today: today))
        let rule = PayRule(rate: 1800, day: 10, since: "2026-12-10", until: "2027-12-10", payment: 91680)
        let first = try XCTUnwrap(payRows(-1_000_000, rule, termsOf(account), side: "debt").first)
        XCTAssertEqual(row.date, "2027-01-10")
        XCTAssertEqual(row.date, first.date)
        XCTAssertEqual(row.interest, first.interest)
        XCTAssertEqual(row.principal, first.principal)
        XCTAssertEqual(row.payment, first.interest + first.principal)
        XCTAssertEqual(row.side, "debt")
        XCTAssertEqual(row.mode, "operation")
        XCTAssertEqual(row.payer?.id, "a")
        XCTAssertEqual(row.item?.id, "li")
        XCTAssertFalse(row.isDue(today))
        let parts = interestEntries(row, date: today)
        XCTAssertEqual(parts.map { $0.entry.sourceId + ">" + $0.entry.targetId }, ["a>li", "a>loan"])
        XCTAssertEqual(parts.map(\.forId), ["loan", nil])
        XCTAssertEqual(parts.map(\.entry.amount), [row.interest, row.principal])
        let next = try XCTUnwrap(interestPlan(book, loan(["last": "2027-01-10"]), today: today))
        XCTAssertEqual(next.date, "2027-02-10")
        let remind = try XCTUnwrap(interestPlan(book, loan(["mode": "reminder", "last": "2027-01-10"]), today: today))
        XCTAssertEqual(remind.mode, "reminder")
        XCTAssertTrue(remind.isDue("2027-02-07"))
        XCTAssertFalse(remind.isDue("2027-02-06"))
        // Февраль: процентов в расходах — по одной строке, долг — перевод, не расход
        var february = book
        february.items = [card, next.account, cost, gain]
        let totals = plannedTotals(february, from: "2027-02-01", to: "2027-02-28")
        XCTAssertEqual(totals.income, 0)
        XCTAssertEqual(totals.expense, next.interest)
        // Счета оплаты нет — только напоминание
        var alone = loan()
        alone.interest?.removeValue(forKey: "payFromId")
        XCTAssertEqual(interestPlan(Book(items: [alone, cost], entries: [], id: "b"), alone, today: today)?.mode, "reminder")
    }

    func testDepositInterestComesInWholeRubles() throws {
        let deposit = Item(id: "d", kind: .account, opening: 10_000_000, name: "Deposit", type: "deposit",
                           interest: ["rate": 1200, "day": 5, "since": "2026-12-05"])
        let row = try XCTUnwrap(interestPlan(Book(items: [card, deposit, gain], entries: [], id: "b"), deposit, today: today))
        XCTAssertEqual(row.date, "2027-01-05")
        XCTAssertEqual(row.side, "asset")
        XCTAssertEqual(row.payout?.id, "d")
        XCTAssertNil(row.payer)
        XCTAssertEqual(row.interest % 100, 0)
        XCTAssertGreaterThan(row.interest, 0)
        XCTAssertEqual(interestEntries(row).map { [$0.entry.sourceId, $0.entry.targetId, $0.forId ?? ""] }, [["di", "d", "d"]])
    }
}
