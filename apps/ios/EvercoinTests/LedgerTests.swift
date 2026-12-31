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

    // Периоды веба и сервера (packages/domain/src/period.ts) на общих примерах
    func testSharedPeriods() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../shared/fixtures/domain.json")
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let period = try XCTUnwrap(root["period"] as? [String: [[String: Any]]])
        func span(_ value: Any) -> Span {
            let json = value as! [String: Any]
            let custom = json["custom"] as? [String]
            return Span(step: Step(rawValue: json["step"] as! String)!, anchor: json["anchor"] as! String,
                        custom: custom.map { ($0[0], $0[1]) })
        }
        func check(_ name: String, _ result: (Span, [Any]) -> Span) {
            for row in period[name]! {
                let args = row["args"] as! [Any]
                XCTAssertEqual(result(span(args[0]), args), span(row["expected"]!), "\(name) \(row)")
            }
        }
        for row in period["weekRange"]! {
            let value = Span(step: .week, anchor: (row["args"] as! [String])[0])
            XCTAssertEqual([value.first, value.last], row["expected"] as! [String])
        }
        for row in period["monthRange"]! {
            let value = Span(step: .month, anchor: (row["args"] as! [String])[0] + "-01")
            XCTAssertEqual([value.first, value.last], row["expected"] as! [String])
        }
        for row in period["spanRange"]! {
            let value = span((row["args"] as! [Any])[0])
            XCTAssertEqual([value.first, value.last], row["expected"] as! [String])
        }
        check("shiftSpan") { value, args in value.shift(args[1] as! Int) }
        check("withStep") { value, args in value.withStep(Step(rawValue: args[1] as! String)!) }
        check("withMonth") { value, args in value.withMonth(args[1] as! String) }
        check("reveal") { value, args in value.reveal(args[1] as! String) }
        check("fromRange") { value, args in Span.fromRange(value, args[1] as! String, args[2] as! String, today: args.count > 3 ? args[3] as? String : nil) }
        for row in period["prorate"]! {
            let args = row["args"] as! [Any]
            let range = args[1] as! [String]
            let value = Span(step: .day, anchor: range[0], custom: (range[0], range[1]))
            XCTAssertEqual(value.plan(Int64(args[0] as! Int)), Int64(row["expected"] as! Int), "\(row)")
        }
        // Части статистики: месяц — недели с понедельника, свой период больше 14 дней — недели
        let month = try XCTUnwrap(Span(step: .month, anchor: "2026-12-02").parts())
        XCTAssertEqual(month.0, .week)
        XCTAssertEqual(month.1.first?.0, "2026-12-01")
        XCTAssertEqual(month.1.first?.1, "2026-12-06")
        XCTAssertEqual(month.1.last?.0, "2026-12-28")
        XCTAssertEqual(Span(step: .month, anchor: "2026-12-02", custom: ("2026-11-10", "2026-12-20")).parts()?.0, .week)
        XCTAssertNil(Span(step: .day, anchor: "2026-12-02").parts())
    }

    // Статистика: доли статей с метками, кольцо и суммы частей периода
    func testReport() {
        let items = demoItems
        let day = "2026-12-02"
        var entries = demoEntries(day)
        entries.append(Entry(sourceId: "card", targetId: "food", amount: 10000, date: day, tagIds: ["t"]))
        let rows = categoryRows(items, entries, kind: .expense, from: "2026-12-01", to: "2026-12-31", currency: "RUB", rates: [])
        XCTAssertEqual(rows.first?.item.id, "food")
        XCTAssertEqual(rows.first?.amount, 2_150_000)
        XCTAssertEqual(rows.first?.count, 2)
        XCTAssertEqual(rows.first?.tags["t"], TagSum(amount: 10000, count: 1))
        XCTAssertEqual(rows.first?.untagged, 2_140_000)
        let ring = slices(rows)
        XCTAssertEqual(ring.count, 8)
        XCTAssertEqual(ring.last?.id, "rest")
        XCTAssertEqual(ring.reduce(0) { $0 + $1.value }, rows.reduce(0) { $0 + $1.amount })
        let sums = periodSums(items, entries, from: day, to: day, currency: "RUB", rates: [])
        XCTAssertEqual(sums.income, 11_000_000 + 400_000)
        XCTAssertEqual(weekNumber("2026-12-31"), 53)
        XCTAssertEqual(weekNumber("2027-01-01"), 53)
        XCTAssertEqual(weekNumber("2026-01-01"), 1)
        XCTAssertEqual(amountOf("1 200,5"), 120050)
        XCTAssertNil(amountOf("12abc"))
        XCTAssertNil(amountOf(""))
    }

    // Проценты и графики (packages/domain/src/interest.ts, terms.ts) на общих примерах
    func testSharedInterestAndTerms() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../shared/fixtures/domain.json")
        let root = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        let interest = root["interest"] as! [String: Any]
        let ledger = interest["ledger"] as! [String: Any]
        let openings = Dictionary(uniqueKeysWithValues: (ledger["items"] as! [[String: Any]]).map { ($0["id"] as! String, ($0["opening"] as! NSNumber).int64Value) })
        let moves = (ledger["entries"] as! [[String: Any]]).map {
            Entry(sourceId: $0["sourceId"] as! String, targetId: $0["targetId"] as! String, amount: ($0["amount"] as! NSNumber).int64Value, date: $0["date"] as! String)
        }
        for case let item as [String: Any] in interest["accrualDates"] as! [Any] {
            let args = item["args"] as! [Any]
            XCTAssertEqual(accrualDates(args[0] as! Int, after: args[1] as! String, upTo: args[2] as! String, until: args[3] as? String),
                           item["expected"] as! [String])
        }
        for case let item as [String: Any] in interest["interestFor"] as! [Any] {
            let args = item["args"] as! [Any]
            let id = args[0] as! String
            XCTAssertEqual(interestFor(id, opening: openings[id]!, moves, rate: args[1] as! Int, side: args[2] as! String,
                                       from: args[3] as! String, to: args[4] as! String), (item["expected"] as! NSNumber).int64Value, "\(args)")
        }
        let terms = root["terms"] as! [String: Any]
        for case let item as [String: Any] in terms["payRows"] as! [Any] {
            let args = item["args"] as! [Any]
            let rule = args[1] as! [String: Any], own = args[2] as! [String: Any]
            let rows = payRows((args[0] as! NSNumber).int64Value,
                               PayRule(rate: rule["rate"] as! Int, day: rule["day"] as! Int, since: rule["since"] as! String,
                                       last: rule["last"] as? String, until: rule["until"] as? String, payment: (rule["payment"] as? NSNumber)?.int64Value),
                               LoanTerms(view: own["view"] as? String, start: own["start"] as? String, method: own["method"] as? String,
                                         rateUnit: own["rateUnit"] as? String), side: args[3] as! String, grows: args[4] as! Bool)
            let expected = item["expected"] as! [Any]
            XCTAssertEqual(rows.count, expected[0] as! Int, "\(args)")
            XCTAssertEqual(rows.first?.pay, (expected[1] as! NSNumber).int64Value, "\(args)")
            XCTAssertEqual(rows.last?.date, expected[2] as? String)
            XCTAssertEqual(rows.last?.pay, (expected[3] as! NSNumber).int64Value, "\(args)")
            XCTAssertEqual(rows.reduce(0) { $0 + $1.interest }, (expected[4] as! NSNumber).int64Value, "\(args)")
        }
        for case let item as [String: Any] in terms["monthlyPayment"] as! [Any] {
            let args = item["args"] as! [Any]
            XCTAssertEqual(monthlyPayment(args[0] as! String, sum: (args[1] as! NSNumber).int64Value, rate: args[2] as! Int, n: args[3] as! Int),
                           (item["expected"] as! NSNumber).int64Value)
        }
        for case let item as [String: Any] in terms["termEnd"] as! [Any] {
            let args = item["args"] as! [Any]
            let term = args[1] as! [String: Any]
            XCTAssertEqual(termEnd(args[0] as! String, count: term["count"] as! Int, unit: term["unit"] as! String, day: args[2] as? Int),
                           item["expected"] as? String)
        }
    }

    // Карточка счета → что уходит на сервер: как settle и accountFrom в apps/web/src/accounts.ts
    func testAccountTermsLikeTheWeb() {
        let today = "2026-11-25"
        var form = TermsForm()
        form.sum = "500000"; form.rate = "18"; form.count = "36"; form.start = today; form.payFromId = "card"
        let loan = form.settle("loan", today: today)
        XCTAssertEqual(loan.payment, 1_807_620)
        XCTAssertEqual(loan.until, "2029-11-25")
        XCTAssertEqual(loan.opening, -50_000_000)
        XCTAssertEqual(loan.rows.count, 36)
        XCTAssertEqual(loan.terms?["method"] as? String, "annuity")
        XCTAssertEqual(Set(loan.interest!.keys), ["rate", "day", "until", "payment", "payFromId"])
        form.payFromId = nil
        let remind = form.settle("loan", today: today)
        XCTAssertEqual(remind.interest?["mode"] as? String, "reminder")
        XCTAssertEqual(remind.terms?["before"] as? Int, 0)
        var lent = TermsForm()
        lent.view = "person-lent"; lent.who = "Аня"; lent.sum = "10000"; lent.count = "6"; lent.start = today
        let given = lent.settle("loan", today: today)
        XCTAssertEqual(given.method, "end")
        XCTAssertEqual(given.opening, 1_000_000)
        var deposit = TermsForm()
        deposit.sum = "300000"; deposit.rate = "14"; deposit.count = "6"; deposit.start = today
        let saved = deposit.settle("deposit", today: today)
        XCTAssertEqual(saved.until, "2027-05-25")
        XCTAssertEqual(saved.rows.reduce(0) { $0 + $1.interest }, 2_143_907)
        XCTAssertNil(saved.interest?["payoutId"])
        var card = TermsForm()
        card.view = "credit-card"; card.limit = "100000"; card.grace = "55"; card.day = 10
        let limit = card.settle("loan", today: today)
        XCTAssertEqual(limit.terms?["limit"] as? Int64, 10_000_000)
        XCTAssertEqual(limit.interest?["mode"] as? String, "reminder")
        var debts = TermsForm()
        debts.view = "debts"
        XCTAssertNil(debts.settle("loan", today: today).interest)
        var wrong = TermsForm()
        wrong.rate = "1000"
        XCTAssertTrue(wrong.settle("deposit", today: today).invalid)
        XCTAssertNil(TermsForm().settle("current", today: today).terms)
        XCTAssertEqual(rateOf("16,5"), 1650)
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

    // Подсказки окна операции, как partyNote и rateText в OperationComposer.tsx
    func testComposerNotesCountTheMonthWithoutTheEditedOperation() {
        let month = "2026-12"
        let items = [Item(id: "cash", kind: .account, opening: 300_000),
                     Item(id: "visa", kind: .account, type: "loan", terms: ["view": "credit-card", "limit": NSNumber(value: 5_000_000)]),
                     Item(id: "food", kind: .expense, plan: 1_000_000), Item(id: "salary", kind: .income, plan: 5_000_000)]
        let edited = Entry(sourceId: "cash", targetId: "food", amount: 200_000, date: month + "-10", id: "e2")
        let entries = [Entry(sourceId: "cash", targetId: "food", amount: 700_000, date: month + "-03", id: "e1"), edited,
                       Entry(sourceId: "visa", targetId: "food", amount: 4_000_000, date: month + "-04", id: "e3"),
                       Entry(sourceId: "salary", targetId: "cash", amount: 6_000_000, date: month + "-05", id: "e4"),
                       Entry(sourceId: "cash", targetId: "food", amount: 900_000, date: "2026-11-20", id: "e0")]
        let book = Book(items: items, entries: entries)
        // Своя сумма не считается дважды: в месяце 700 000 + 4 000 000 без правимой; с ней — сверх плана
        XCTAssertEqual(partyNote(book, items[2], source: false, amount: 200_000, inMain: 200_000, date: month + "-10", editing: edited),
                       .month(spent: 4_700_000, plan: 1_000_000, over: true))
        // Новая операция: прежняя 200 000 уже в месяце
        XCTAssertEqual(partyNote(book, items[2], source: false, amount: 0, inMain: 0, date: month + "-12", editing: nil),
                       .month(spent: 4_900_000, plan: 1_000_000, over: true))
        // Доход сверх плана не красный
        XCTAssertEqual(partyNote(book, items[3], source: true, amount: 100, inMain: 100, date: month + "-12", editing: nil),
                       .month(spent: 6_000_000, plan: 5_000_000, over: false))
        // Остаток счета: 300 000 − 700 000 − 200 000 + 6 000 000 − 900 000
        XCTAssertEqual(partyNote(book, items[0], source: true, amount: 0, inMain: 0, date: month + "-12", editing: nil), .rest(4_500_000))
        // Карта с лимитом 50 000: долг 40 000, свободно 10 000; трата 15 000 — не хватает 5 000
        XCTAssertEqual(partyNote(book, items[1], source: true, amount: 1_500_000, inMain: 1_500_000, date: month + "-12", editing: nil),
                       .card(free: 1_000_000, limit: 5_000_000, lack: 500_000))
        XCTAssertEqual(partyNote(book, items[1], source: false, amount: 1_500_000, inMain: 1_500_000, date: month + "-12", editing: nil),
                       .card(free: 1_000_000, limit: 5_000_000, lack: 0))
        // Курс: дешевле валюта списания — сколько ее за 1 зачисленной, и наоборот
        XCTAssertEqual(fxRate(spent: 900_000, got: 10_000)?.value ?? 0, 90, accuracy: 1e-9)
        XCTAssertEqual(fxRate(spent: 900_000, got: 10_000)?.forward, true)
        XCTAssertEqual(fxRate(spent: 10_000, got: 900_000)?.value ?? 0, 90, accuracy: 1e-9)
        XCTAssertEqual(fxRate(spent: 10_000, got: 900_000)?.forward, false)
        XCTAssertNil(fxRate(spent: 0, got: 100))
    }

    // Автопрокрутка главной при переносе плитки: у нижнего края вниз, у верхнего вверх, на концах стоит
    func testAutoScrollStepNearEdges() throws {
        let viewport = CGRect(x: 0, y: 100, width: 390, height: 600)
        // Содержимое 1600, прокручено на 200: ехать есть куда на 1000
        let content = CGRect(x: 0, y: -100, width: 390, height: 1600)
        XCTAssertEqual(try XCTUnwrap(autoScrollStep(finger: 690, viewport: viewport, content: content)), 214 / 1000, accuracy: 1e-9)
        XCTAssertEqual(try XCTUnwrap(autoScrollStep(finger: 120, viewport: viewport, content: content)), 186 / 1000, accuracy: 1e-9)
        XCTAssertNil(autoScrollStep(finger: 400, viewport: viewport, content: content))
        // Уже внизу и уже вверху — стоит; содержимое короче экрана — тоже
        XCTAssertNil(autoScrollStep(finger: 690, viewport: viewport, content: content.offsetBy(dx: 0, dy: -800)))
        XCTAssertNil(autoScrollStep(finger: 120, viewport: viewport, content: content.offsetBy(dx: 0, dy: 200)))
        XCTAssertNil(autoScrollStep(finger: 690, viewport: viewport, content: CGRect(x: 0, y: 100, width: 390, height: 500)))
        // Почти внизу — до самого низа, не дальше
        XCTAssertEqual(try XCTUnwrap(autoScrollStep(finger: 690, viewport: viewport, content: content.offsetBy(dx: 0, dy: -795))), 1, accuracy: 1e-9)
    }
}
