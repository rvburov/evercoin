import Foundation
import XCTest
@testable import EvercoinDomain

// «Запланировано», как apps/web/src/plans.ts и scheduleAt в packages/domain; те же случаи, что в Android.
// Запросы «Запланировано» к серверу проверяет ApiTest в Android
final class PlansTests: XCTestCase {
    func testDatesTotalsAndScheduleLikeTheWeb() {
        let items = [Item(id: "a", kind: .account), Item(id: "usd", kind: .account, currency: "USD"),
                     Item(id: "e", kind: .expense), Item(id: "i", kind: .income)]
        let rent = Plan(id: "p1", sourceId: "a", targetId: "e", amount: 3_000_000,
                        repeatRule: Schedule(unit: "month", anchor: "2027-01-10"), date: "2027-01-10")
        let salary = Plan(id: "p2", sourceId: "i", targetId: "a", amount: 10_000_000,
                          repeatRule: Schedule(unit: "week", every: 2, days: [5]), date: "2027-01-01")
        let trip = Plan(id: "p3", sourceId: "usd", targetId: "e", amount: 10_000, date: "2027-01-20", op: "p3")
        let note = Plan(id: "p4", sourceId: "a", targetId: "e", amount: 0, mode: "reminder", before: 3,
                        repeatRule: Schedule(unit: "month", anchor: "2027-01-05"), date: "2027-01-05")
        XCTAssertEqual(datesOf(rent, from: "2027-01-01", to: "2027-01-31"), ["2027-01-10"])
        XCTAssertEqual(datesOf(salary, from: "2027-01-01", to: "2027-01-31"), ["2027-01-01", "2027-01-15", "2027-01-29"])
        XCTAssertEqual(datesOf(salary, from: "2027-01-02", to: "2027-01-31"), ["2027-01-15", "2027-01-29"])
        XCTAssertEqual(datesOf(trip, from: "2027-02-01", to: "2027-02-28"), [])
        var short = rent
        short.repeatRule?.until = "2027-03-01"
        XCTAssertEqual(datesOf(short, from: "2027-01-01", to: "2027-06-30"), ["2027-01-10", "2027-02-10"])
        // Доход 3 раза, аренда раз, поездка в долларах по последнему курсу, напоминание не считается
        var book = Book(items: items, entries: [], id: "b", rates: [Rate(date: "2026-12-31", values: ["RUB": 100, "USD": 1])])
        book.planned = [rent, salary, trip, note]
        let totals = plannedTotals(book, from: "2027-01-01", to: "2027-01-31")
        XCTAssertEqual(totals.income, 30_000_000)
        XCTAssertEqual(totals.expense, 4_000_000)
        XCTAssertEqual(planRows(book.planned, "operation").map(\.id), ["p2", "p1", "p3"])
        XCTAssertEqual(planRows(book.planned, "reminder").map(\.id), ["p4"])
        XCTAssertEqual(note.remindDate, "2027-01-02")
        XCTAssertTrue(note.isDue("2027-01-02"))
        XCTAssertFalse(note.isDue("2027-01-01"))
        XCTAssertFalse(rent.isDue("2027-01-10"))
        XCTAssertEqual(trip.target, "future")
        XCTAssertEqual(rent.target, "repeat")

        // Новая ближайшая дата: число месяца и день недели — от нее; совпала с расписанием — прежнее число
        XCTAssertEqual(scheduleAt(Schedule(unit: "month", anchor: "2026-12-31"), "2027-01-31").anchor, "2026-12-31")
        XCTAssertEqual(scheduleAt(Schedule(unit: "month", anchor: "2026-12-15"), "2027-02-28").anchor, "2027-02-28")
        XCTAssertEqual(scheduleAt(Schedule(unit: "month", anchor: "2026-12-31"), "2027-02-28").anchor, "2026-12-31")
        XCTAssertEqual(scheduleAt(Schedule(unit: "week", days: [1, 3]), "2027-01-06").days, [1, 3])
        XCTAssertEqual(scheduleAt(Schedule(unit: "week", days: [1, 3]), "2027-01-07").days, [4])
        XCTAssertNil(scheduleAt(Schedule(unit: "day", anchor: "2027-01-01"), "2027-01-07").anchor)
        XCTAssertEqual(planDate(Schedule(unit: "month", anchor: "2027-01-10"), "2027-01-05", today: "2027-01-05"), "2027-01-10")
        XCTAssertEqual(planDate(Schedule(unit: "month", anchor: "2026-11-03"), "2027-01-05", today: "2027-01-05"), "2027-02-03")
        XCTAssertEqual(planDate(Schedule(unit: "week", days: [5]), "2027-01-05", today: "2027-01-05"), "2027-01-08")
        XCTAssertEqual(planDate(Schedule(unit: "day"), "2027-01-20", today: "2027-01-05"), "2027-01-20")
    }
}
