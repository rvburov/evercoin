import XCTest
import Foundation
@testable import EvercoinDomain

// Код-пароль и помощник в демо: те же случаи, что в SettingsTest у Android
final class SettingsTests: XCTestCase {
    private lazy var strings: [String: String] = {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../Evercoin/Localizable.xcstrings")
        let catalog = try! JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        var values: [String: String] = [:]
        for (key, value) in catalog["strings"] as! [String: Any] {
            let ru = ((value as? [String: Any])?["localizations"] as? [String: Any])?["ru"] as? [String: Any]
            values[key] = (ru?["stringUnit"] as? [String: Any])?["value"] as? String
        }
        return values
    }()
    private func text(_ key: String) -> String { strings[key] ?? key }
    private func words() -> DemoWords {
        DemoWords(text: text, plural: { key, count in
            self.text(key + "_" + pluralForm(count, "ru")).replacingOccurrences(of: "{{count}}", with: String(count))
        }, money: { value, _, currency in String(value / 100) + " " + currency }, lang: "ru")
    }
    private var names: [String: String] { Dictionary(uniqueKeysWithValues: demoItems.map { ($0.id, text($0.id)) }) }

    func testLockCountsTriesAndPauses() {
        let store = UserDefaults(suiteName: "lock-test-" + UUID().uuidString)!
        var now: Int64 = 1_000_000
        // Хеш в тесте — простой: здесь проверяется счет попыток, а PBKDF2 считает приложение
        let lock = Lock(store: store, hash: { pin, salt in Data(pin.utf8) + salt }, now: { now })
        XCTAssertFalse(lock.set("probe", "12a4"))
        XCTAssertTrue(lock.set("probe", "1234"))
        XCTAssertTrue(lock.has("probe"))
        XCTAssertTrue(lock.check("probe", "1234").ok)
        for i in 0..<4 { XCTAssertEqual(lock.check("probe", "0000").left, 4 - i) }
        // Пятая ошибка — пауза 30 с; во время паузы даже верный код не проверяется
        XCTAssertEqual(lock.check("probe", "0000").pause, 30_000)
        XCTAssertFalse(lock.check("probe", "1234").ok)
        now += 30_001
        for _ in 0..<4 { _ = lock.check("probe", "0000") }
        XCTAssertEqual(lock.check("probe", "0000").pause, 60_000)
        now += 60_001
        XCTAssertTrue(lock.check("probe", "1234").ok)
        XCTAssertTrue(lock.grace("probe"))
        lock.setGrace("probe", false)
        XCTAssertFalse(lock.grace("probe"))
        lock.remove("probe")
        XCTAssertFalse(lock.has("probe"))
        XCTAssertTrue(lock.grace("probe"))
    }

    func testDemoRepliesLikeTheWeb() {
        let today = "2026-12-30"
        var book = Book(items: demoItems, entries: demoEntries(today))
        book.memories = demoMemories(text)
        let recorded = demoReply(book, names: names, history: [], text: "Кофе 350 с карты", today: today, words: words())
        XCTAssertEqual(recorded.body.child("card").string("status"), "recorded")
        XCTAssertEqual(recorded.entry?.sourceId, "card")
        XCTAssertEqual(recorded.entry?.targetId, "cafe")
        XCTAssertEqual(recorded.entry?.amount, 35_000)
        XCTAssertEqual(recorded.entry?.origin, "assistant")
        // Магазин впервые: вопрос с вариантами, ответ — запись и «Запомнил»
        let ask = demoReply(book, names: names, history: [], text: "Потратил 500 в Лукоморье с карты", today: today, words: words())
        XCTAssertEqual(ask.body.child("card").string("status"), "ask")
        XCTAssertGreaterThan(ask.body.child("card").rows("options").count, 1)
        XCTAssertEqual(ask.body.child("card").rows("options").last?.string("pick"), "expense")
        let answered = demoReply(book, names: names, history: [ChatRow.new("bot", ask.body)], text: text("food"), today: today, words: words())
        XCTAssertEqual(answered.entry?.targetId, "food")
        XCTAssertEqual(answered.learned?.itemId, "food")
        XCTAssertEqual(answered.body.child("card")["learned"] as? [String], [answered.learned!.id])
        let balance = demoReply(book, names: names, history: [], text: "Сколько на карте?", today: today, words: words())
        XCTAssertFalse(balance.body.child("card").child("total").string("value").isEmpty)
        // «на карте» — общий остаток: счет называется «Дебетовая карта», как и в вебе
        XCTAssertEqual(balance.body.child("card").rows("rows").count, 4)
        let most = demoReply(book, names: names, history: [], text: "На что я трачу больше всего?", today: today, words: words())
        XCTAssertGreaterThan(most.body.child("card").child("rank").rows("rows").count, 1)
        XCTAssertEqual(most.body.child("card").child("stats").string("kind"), "expense")
        let month = demoReply(book, names: names, history: [], text: "Что было в ноябре?", today: today, words: words())
        XCTAssertEqual(month.body.child("card").rows("plate").count, 4)
        XCTAssertEqual(month.body.child("card").child("stats").string("from"), "2026-11-01")
        let unknown = demoReply(book, names: names, history: [], text: "Привет", today: today, words: words())
        XCTAssertEqual(unknown.body.string("text"), text("assistant.notUnderstood"))
        XCTAssertNil(unknown.body["card"])
    }
}
