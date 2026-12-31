import XCTest
import Foundation
@testable import EvercoinDomain

// Память помощника и разбор фраз в демо: те же примеры, что у веба и сервера
final class MemoryTests: XCTestCase {
    private func read(_ name: String) throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../shared/fixtures/" + name)
        return try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
    }

    func testSharedMemoryKeys() throws {
        let memory = try read("domain.json")["memory"] as! [String: Any]
        for case let row as [String: Any] in memory["memoryKey"] as! [Any] {
            let args = row["args"] as! [String]
            XCTAssertEqual(memoryKey(args[0], Kind(rawValue: args[1])!), row["expected"] as? String, args[0])
        }
        for case let row as [String: Any] in memory["cardIn"] as! [Any] {
            let args = row["args"] as! [String]
            XCTAssertEqual(cardIn(args[0]), row["expected"] as? String, args[0])
        }
    }

    private func shop(_ id: String, _ name: String, _ item: String, _ kind: Kind = .expense, names: [String]? = nil) -> MemoryEntry {
        MemoryEntry(id: id, kind: kind, name: name, names: names, itemId: item)
    }
    private lazy var shops = [shop("m", "МАГНИТ", "food"), shop("mk", "Магнит Косметик", "beauty"),
                              shop("l", "LENTA", "food"), shop("v", "VKUSNOITOCHKA", "cafe")]

    // packages/domain/test/memory.test.ts
    // Карточка статьи: на сервер уходит только разница, как withEdit в вебе
    func testCardEditsSendOnlyTheDifference() {
        let shops = [("m", "МАГНИТ", "food"), ("mk", "Магнит Косметик", "beauty"), ("l", "LENTA", "food")]
            .map { MemoryEntry(id: $0.0, kind: .expense, name: $0.1, itemId: $0.2) }
        var moved = shops[1]
        moved.itemId = "food"
        let added = MemoryEntry(id: "n", kind: .expense, name: "ПЕРЕКРЕСТОК", itemId: "food")
        let after = applyMemories(shops, save: [moved, added], forget: ["l"])
        XCTAssertEqual(after.map(\.id), ["m", "mk", "n"])
        XCTAssertEqual(after[1].itemId, "food")
        let diff = memoryDiff(shops, after)
        XCTAssertEqual(diff.save.map(\.id), ["mk", "n"])
        XCTAssertEqual(diff.forget, ["l"])
        XCTAssertTrue(memoryDiff(shops, shops).save.isEmpty && memoryDiff(shops, shops).forget.isEmpty)
    }

    func testMemoryLikeTheDomain() {
        let ids = { (text: String) in matchMemories(text, .expense, self.shops).map(\.id) }
        XCTAssertEqual(ids("MIR-0001 19:25 Покупка 470р LENTA-1201 Баланс: 12 000р"), ["l"])
        XCTAssertEqual(ids("обед вкусно и точка 450"), ["v"])
        XCTAssertEqual(ids("купил в Ленте"), [])
        XCTAssertEqual(ids("Покупка 300р MAGNIT KOSMETIK"), ["mk"])
        XCTAssertEqual(ids("Покупка 300р MAGNIT MM 12"), ["m"])
        let cards = [shop("a", "MIR-0001", "credit", .account), shop("b", "MIR-0002", "debit", .account), shop("c", "*4321", "debit", .account)]
        XCTAssertEqual(findMemory("МИР 0001", .account, cards)?.id, "a")
        XCTAssertEqual(findMemory("*0002", .account, cards)?.id, "b")
        XCTAssertEqual(findMemory("СЧЕТ4321", .account, cards)?.id, "c")
        XCTAssertNil(findMemory("VISA0001", .account, cards))
        XCTAssertEqual(matchMemories("Списание 4321р", .account, cards), [])
        XCTAssertEqual(cardIn("СЧЕТ4321 10:02 Перевод 5000р"), "СЧЕТ4321")
        XCTAssertEqual(cardIn("Покупка, карта *1234. 250 RUB"), "*1234")
        XCTAssertNil(cardIn("Оплата картой 1000р в магазине"))
        XCTAssertNil(cardIn("Оплата 1200 руб 12.12.2026"))

        let plan = saveMemory(shops, shop("n", "Лента", "home"))
        XCTAssertEqual(plan.forget, ["l"])
        XCTAssertEqual(plan.save.map(\.id), ["n"])
        let kebab = saveMemory([shop("x", "KEBAB", "cafe", names: ["KEBAB", "KEBAB HOUSE"])], shop("n", "Кебаб", "food", names: []))
        XCTAssertEqual(kebab.forget, [])
        XCTAssertEqual(kebab.save[1].name, "KEBAB HOUSE")
        XCTAssertEqual(kebab.save[1].names, ["KEBAB HOUSE"])

        let create = { (row: MemoryEntry) in MemoryEntry(id: "new", kind: row.kind, name: row.name, names: row.names, itemId: row.itemId) }
        let known = learnMemory(shops, kind: .expense, name: "ЛЕНТА 12", itemId: "home", create: create)
        XCTAssertEqual(known?.id, "l")
        XCTAssertEqual(known?.itemId, "home")
        XCTAssertEqual(learnMemory(shops, kind: .expense, name: "KEBAB", itemId: "cafe", create: create)?.names, ["KEBAB"])
        XCTAssertNil(learnMemory(shops, kind: .expense, name: " — ", itemId: "cafe", create: create))
    }

    // Статьи демо веба по порядку (apps/web/src/data.ts): в демо телефона их меньше
    private let book: [Named] = [
        ("salary", Kind.income, "Зарплата"), ("bonus", .income, "Премия"), ("freelance", .income, "Подработка"),
        ("cashback", .income, "Кэшбэк"), ("interest", .income, "Проценты"),
        ("card", .account, "Дебетовая карта"), ("cash", .account, "Наличные"), ("savings", .account, "Накопления"),
        ("credit-card", .account, "Кредитная карта"), ("deposit", .account, "Вклад"), ("loan", .account, "Кредит"),
        ("food", .expense, "Продукты"), ("cafe", .expense, "Кафе и рестораны"), ("connection", .expense, "Связь"),
        ("home", .expense, "ЖКХ"), ("fuel", .expense, "Топливо"), ("service", .expense, "Обслуживание авто"),
        ("transport", .expense, "Транспорт"), ("fun", .expense, "Развлечения"), ("travel", .expense, "Путешествия"),
        ("study", .expense, "Обучение"), ("programs", .expense, "Подписки"), ("household", .expense, "Для дома"),
        ("tech", .expense, "Техника"), ("clothes", .expense, "Одежда"), ("health", .expense, "Здоровье"),
        ("sport", .expense, "Спорт"), ("beauty", .expense, "Красота"), ("gifts", .expense, "Подарки"),
        ("tax", .expense, "Налоги"), ("loan-interest", .expense, "Проценты по кредиту"),
    ].map { Named(id: $0.0, kind: $0.1, name: $0.2) }

    func testSharedPhrases() throws {
        let today = "2026-12-30"
        let phrases = try read("phrases.json")["phrases"] as! [[String: Any]]
        XCTAssertEqual(Set(phrases.map { $0["kind"] as! String }), ["expense", "income", "transfer", "question"])
        for phrase in phrases {
            let text = phrase["text"] as! String
            let question = questionWords.matches(normalize(text))
            if phrase["kind"] as! String == "question" { XCTAssertTrue(question, text); continue }
            XCTAssertFalse(question, text)
            var draft = parse(text, items: book, memories: [], today: today)
            draft.place = ""
            let shift = (phrase["date"] as? NSNumber)?.intValue ?? 0
            XCTAssertEqual(draft, Draft(kind: phrase["kind"] as! String, amount: (phrase["amount"] as! NSNumber).int64Value,
                                        sourceId: phrase["source"] as! String, targetId: phrase["target"] as! String,
                                        date: addDays(today, shift)), text)
        }
    }

    // apps/web/src/phrases.test.ts: магазин из памяти и новый магазин
    func testPlacesInPhrases() {
        let today = "2026-12-30"
        let known = [MemoryEntry(id: "m", kind: .expense, name: "Хозмаркет", names: [], itemId: "food")]
        let draft = parse("хозмаркет 2300", items: book, memories: known, today: today)
        XCTAssertEqual([String(draft.amount), draft.targetId, draft.place], ["230000", "food", "Хозмаркет"])
        XCTAssertEqual(parse("Вчера в Лукоморье 450", items: book, memories: [], today: today).place, "Лукоморье")
        XCTAssertEqual(parse("Лукоморье 450 с карты", items: book, memories: [], today: today).place, "Лукоморье")
        XCTAssertEqual(parse("Лукоморье 450 наличными", items: book, memories: [], today: today).place, "Лукоморье")
        var asked = known[0]
        asked.itemId = nil
        asked.ask = true
        let ask = parse("хозмаркет 2300", items: book, memories: [asked], today: today)
        XCTAssertEqual([ask.targetId, ask.place], ["", "Хозмаркет"])
        XCTAssertEqual(parse("что то непонятное про вчерашний поход 450", items: book, memories: [], today: today).place, "")
        let move = complete(parse("Перевел 1000", items: book, memories: [], today: today), "с карты на накопления", items: book)
        XCTAssertEqual([move.sourceId, move.targetId], ["card", "savings"])
        XCTAssertEqual(complete(parse("кофе", items: book, memories: [], today: today), "500 картой", items: book).amount, 50000)
    }
}
