import XCTest
import Foundation
@testable import EvercoinDomain

final class LedgerTests: XCTestCase {
    func testPeriodBoundaries() throws {
        let week = Span(try XCTUnwrap(Dates.iso.date(from: "2025-01-01")), .week)
        XCTAssertEqual(week.first, "2024-12-30")
        XCTAssertEqual(week.last, "2025-01-05")
        XCTAssertEqual(week.plan(3100), 700)
        XCTAssertEqual(Span(try XCTUnwrap(Dates.iso.date(from: "2024-02-29")), .day).plan(2900), 100)
        let rows = ["2024-12-29", "2024-12-30", "2025-01-05", "2025-01-06"].map {
            Entry(sourceId: "a", targetId: "e", amount: 100, date: $0)
        }
        let result = Statement(items: [Item(id: "a", kind: .account, opening: 1000), Item(id: "e", kind: .expense)],
                               entries: rows, month: "2025-01", range: week)
        XCTAssertEqual(result.expense, 200)
        XCTAssertEqual(result.balance, 700)
    }

    func testLegacyDemoUpgrade() throws {
        let old = Data(#"[{"sourceId":"card","targetId":"food","amount":375,"date":"2026-01-02"}]"#.utf8)
        let rows = try JSONDecoder().decode([Entry].self, from: old)
        XCTAssertEqual(rows.first?.amount, 375)
        XCTAssertEqual(rows.first?.note, "")
        let saved = try JSONEncoder().encode(rows)
        XCTAssertEqual(try JSONDecoder().decode([Entry].self, from: saved), rows)
    }

    func testForeignTransfer() {
        let rates = [Rate(date: "2026-02-01", values: ["RUB": 90, "USD": 1]),
                     Rate(date: "2026-02-28", values: ["RUB": 95, "USD": 1])]
        XCTAssertEqual(convert(9000, from: "RUB", to: "USD", date: "2026-02-03", rates: rates), 100)
        XCTAssertNil(convert(9000, from: "RUB", to: "EUR", date: "2026-02-03", rates: rates))
        let items = [Item(id: "card", kind: .account, opening: 9000), Item(id: "usd", kind: .account, currency: "USD")]
        let transfer = Entry(sourceId: "card", targetId: "usd", amount: 9000, date: "2026-02-03", targetAmount: 98)
        let statement = Statement(items: items, entries: [transfer], month: "2026-02", rates: rates)
        XCTAssertEqual(statement.balance, 9310)
        XCTAssertEqual(statement.income, 0)
        XCTAssertEqual(statement.expense, 0)
    }

    func testSharedBalances() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../shared/fixtures/domain.json")
        let data = try Data(contentsOf: url)
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let ledger = try XCTUnwrap(root["ledger"] as? [String: Any])
        let entries = try JSONDecoder().decode([Entry].self, from: JSONSerialization.data(withJSONObject: ledger["entries"]!))
        let items = (ledger["items"] as! [[String: Any]]).map {
            Item(id: $0["id"] as! String, kind: Kind(rawValue: $0["kind"] as! String)!,
                 opening: $0["opening"] as! Int64, included: $0["included"] as! Bool,
                 currency: $0["currency"] as? String ?? "RUB")
        }
        let cases = try XCTUnwrap(root["balance"] as? [String: [[String: Any]]])
        for key in ["accountBalance", "itemTotal", "totalBalance", "totals"] {
            for row in try XCTUnwrap(cases[key]) {
                let args = row["args"] as! [Any]
                let id = args[0] as! String
                let end = (args[1] as? [String])?.last ?? (args[1] as? String) ?? "9999-12-31"
                let filtered = entries.filter { $0.date <= end }
                let view = Statement(items: items, entries: filtered, month: String(end.prefix(7)), currency: id)
                switch key {
                case "totals":
                    let expected = row["expected"] as! [String: Int64]
                    XCTAssertEqual(view.income, expected["income"])
                    XCTAssertEqual(view.expense, expected["expense"])
                case "totalBalance": XCTAssertEqual(view.balance, row["expected"] as? Int64)
                case "itemTotal": XCTAssertEqual(itemTotal(id, filtered), row["expected"] as? Int64)
                default: XCTAssertEqual(view.value(items.first { $0.id == id }!), row["expected"] as? Int64)
                }
            }
        }
    }

    func testAmountAndDirections() {
        XCTAssertEqual(cents("12,34"), 1234)
        XCTAssertEqual(cents("0.01"), 1)
        XCTAssertEqual(cents("999999999.99"), maxCents)
        for invalid in ["0", "-1", "", "3.001", "1e7", "1000000000", "1.2,3"] {
            XCTAssertNil(cents(invalid))
        }
        for (source, target, amount, date) in [
            ("card", "card", 100, "2026-12-01"), ("salary", "food", 100, "2026-12-01"),
            ("card", "cash", 0, "2026-12-01"), ("card", "food", 100, "2026-02-29")
        ] {
            XCTAssertFalse(Entry(sourceId: source, targetId: target, amount: Int64(amount), date: date).valid())
        }
    }

    func testDemoScenario() throws {
        let date = "2026-12-01"
        let seed = demoEntries(date)
        let start = Statement(entries: seed, month: "2026-12")
        let added = [Entry(sourceId: "card", targetId: "food", amount: 101, date: date),
                     Entry(sourceId: "salary", targetId: "cash", amount: 500, date: date),
                     Entry(sourceId: "cash", targetId: "card", amount: 300, date: date)]
        XCTAssertTrue(added.allSatisfy { $0.valid() })
        let journal = try JSONDecoder().decode([Entry].self, from: JSONEncoder().encode(seed + added))
        let end = Statement(entries: journal, month: "2026-12")
        XCTAssertEqual(end.balance, start.balance + 399)
        XCTAssertEqual(end.income, start.income + 500)
        XCTAssertEqual(end.expense, start.expense + 101)
        XCTAssertEqual(end.rows.first, added.last)
        let next = Statement(entries: journal, month: "2027-01")
        XCTAssertEqual(next.balance, end.balance)
        XCTAssertTrue(next.rows.isEmpty)
    }

    func testSharedRepeatDates() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../shared/fixtures/domain.json")
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap((root["repeat"] as? [String: Any])?["nextDates"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)
        for row in cases {
            let args = try XCTUnwrap(row["args"] as? [Any])
            let json = try XCTUnwrap(args[1] as? [String: Any])
            let rule = Schedule(unit: json["unit"] as! String, every: json["every"] as! Int, days: json["days"] as? [Int],
                                anchor: json["anchor"] as? String, until: json["until"] as? String)
            let after = args.count > 3 ? args[3] as? String : nil
            XCTAssertEqual(nextDates(args[0] as! String, rule, args[2] as! Int, after: after), row["expected"] as? [String], "\(row)")
        }
    }

    func testRepeatTexts() {
        XCTAssertEqual([1, 2, 5, 11, 12, 21, 22, 25].map { pluralForm($0, "ru") }, ["one", "few", "many", "many", "many", "one", "few", "many"])
        XCTAssertEqual([1, 2].map { pluralForm($0, "en") }, ["one", "other"])
        let months = "января,февраля,марта,апреля,мая,июня,июля,августа,сентября,октября,ноября,декабря".components(separatedBy: ",")
        let and = "{{list}} и {{last}}"
        XCTAssertEqual(datesText(["2026-11-25", "2026-11-26", "2026-11-27"], "2026", months, and), "25, 26 и 27 ноября")
        XCTAssertEqual(datesText(["2026-11-29", "2026-12-06", "2026-12-13"], "2026", months, and), "29 ноября, 6 и 13 декабря")
        XCTAssertEqual(datesText(["2028-11-24", "2030-11-24"], "2026", months, and), "24 ноября 2028 и 2030")
        XCTAssertEqual(datesText(["2026-12-30", "2027-01-06"], "2026", months, and), "30 декабря, 6 января 2027")
        XCTAssertEqual(startSchedule("week", "2026-12-30"), Schedule(unit: "week", days: [3]))
        XCTAssertEqual(startSchedule("month", "2026-12-30"), Schedule(unit: "month", anchor: "2026-12-30"))
        XCTAssertEqual(weekdayOf("2026-12-27"), 7)
        XCTAssertEqual(addDays("2026-12-31", 1), "2027-01-01")
    }
}
