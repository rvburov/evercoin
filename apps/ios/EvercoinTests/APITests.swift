import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import EvercoinDomain

final class APITests: XCTestCase {
    func testAccountChanges() async throws {
        let id = "00000000-0000-4000-8000-000000000001"
        let book = Book(items: [], entries: [], id: id)
        let api = API { request in
            let data = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
            let path = request.url!.path
            if path.hasSuffix("/auth/login") {
                return Reply(status: 200, body: Data(#"{"status":"ok","user":{"id":7}}"#.utf8), cookie: "evercoin_session=test")
            }
            if path.hasSuffix("/items") {
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertEqual(data["opening"] as? Int, -300)
                XCTAssertEqual(data["accountType"] as? String, "cash")
            } else if path.contains("/budgets/") {
                XCTAssertEqual(request.httpMethod, "PUT")
                XCTAssertEqual(data["amount"] as? Int, 0)
            } else {
                XCTAssertTrue(path.hasSuffix("/items/" + id))
                XCTAssertEqual(request.httpMethod, "PATCH")
                XCTAssertEqual(Set(data.keys), Set(["name", "icon", "included", "accountType"]))
            }
            return Reply(status: 200, body: Data())
        }
        _ = try await api.authenticate(.login, login: "a", password: "b", code: "")
        try await api.update(book, .item(ItemEdit(id: id, kind: .account, name: "A", create: true, amount: -300, currency: "GBP",
                                                  included: false, type: "cash", icon: "wallet")))
        try await api.update(book, .item(ItemEdit(id: id, kind: .account, name: "B", create: false, type: "cash", icon: "wallet")))
        try await api.update(book, .budget(id, 0))
        XCTAssertNil(catalogAmount("-1", signed: false))
        XCTAssertEqual(catalogAmount("-1,23", signed: true), -123)
        XCTAssertEqual(catalogAmount("0.00", signed: false), 0)
    }

    // Перенос остатка с «Отменить», удаление и возврат метки, статья метки
    func testCloseAndTags() async throws {
        let id = "00000000-0000-4000-8000-000000000001"
        let other = "00000000-0000-4000-8000-000000000002"
        let book = Book(items: [], entries: [], id: id)
        var sent: [(String, String, [String: Any])] = []
        let api = API { request in
            let path = request.url!.path
            if path.hasSuffix("/auth/login") {
                return Reply(status: 200, body: Data(#"{"status":"ok","user":{"id":7}}"#.utf8), cookie: "evercoin_session=test")
            }
            let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
            sent.append((request.httpMethod!, path + (request.url!.query.map { "?" + $0 } ?? ""), body))
            if path.hasSuffix("/close") { return Reply(status: 200, body: Data(#"{"item":{"rev":42},"operation":{}}"#.utf8)) }
            if request.httpMethod == "DELETE" { return Reply(status: 200, body: Data(#"{"rev":43}"#.utf8)) }
            return Reply(status: 200, body: Data("{}".utf8))
        }
        _ = try await api.authenticate(.login, login: "a", password: "b", code: "")
        let rev = try await api.close(book, account: id, target: other, operation: other, rest: -1500, date: "2026-12-30", note: "x")
        XCTAssertEqual(rev, 42)
        XCTAssertEqual(sent[0].1, "/api/v1/books/\(id)/items/\(id)/close")
        XCTAssertEqual(sent[0].2["expectedRest"] as? Int, -1500)
        try await api.undoClose(book, account: id, operation: other, rev: rev)
        XCTAssertEqual(sent[1].2["rev"] as? Int, 42)
        let tag = try await api.deleteTag(book, id)
        XCTAssertEqual(tag, 43)
        XCTAssertEqual(sent[2].1, "/api/v1/books/\(id)/tags/\(id)?undo=1")
        try await api.restoreTag(book, id, rev: tag)
        XCTAssertTrue(sent[3].1.hasSuffix("/restore"))
        try await api.update(book, .bindTag(id, nil))
        XCTAssertTrue(sent[4].2["itemId"] is NSNull)
        // Расход с цветом: цвет уходит, тип счета — нет
        try await api.update(book, .item(ItemEdit(id: id, kind: .expense, name: "Food", create: true, amount: 500, icon: "cart", color: "s3")))
        XCTAssertEqual(sent[5].2["color"] as? String, "s3")
        XCTAssertNil(sent[5].2["accountType"])
        XCTAssertNil(sent[5].2["hint"])
        // «Для помощника»: подсказка уходит, только если менялась; записи памяти — после статьи
        let shop = MemoryEntry(id: other, kind: .expense, name: "SHOKOLADNITSA", itemId: id, manual: true)
        try await api.update(book, .item(ItemEdit(id: id, kind: .expense, name: "Food", create: false, icon: "cart", color: "s3",
                                                  hint: "Обеды на работе", memories: (save: [shop], forget: [id]))))
        XCTAssertEqual(sent[6].0, "PATCH")
        XCTAssertEqual(sent[6].2["hint"] as? String, "Обеды на работе")
        XCTAssertEqual(sent[7].1, "/api/v1/books/\(id)/memories")
        XCTAssertEqual((sent[7].2["save"] as? [[String: Any]])?.first?["name"] as? String, "SHOKOLADNITSA")
        XCTAssertEqual(sent[7].2["forget"] as? [String], [id])
        try await api.update(book, .item(ItemEdit(id: id, kind: .expense, name: "Food", create: false, icon: "cart", color: "s3",
                                                  memories: (save: [], forget: []))))
        XCTAssertEqual(sent.count, 9)
    }

    func testAccountIsolationAndBook() async throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../shared/fixtures/mobile.json")
        let fixture = try Data(contentsOf: url)
        let id = "00000000-0000-4000-8000-000000000001"
        let cookie = "evercoin_session=fixture"
        let api = API { request in
            let path = request.url!.path
            XCTAssertEqual(request.url?.scheme, "https")
            XCTAssertEqual(request.url?.host, "evercoin.duckdns.org")
            if !path.contains("/auth/") {
                XCTAssertEqual(request.value(forHTTPHeaderField: "Cookie"), cookie)
                XCTAssertEqual(request.value(forHTTPHeaderField: "x-evercoin-user"), "7")
            }
            switch path {
            case "/api/v1/auth/login":
                return Reply(status: 200, body: Data(#"{"status":"totp_required","loginToken":"fixture"}"#.utf8))
            case "/api/v1/auth/totp":
                return Reply(status: 200, body: Data(#"{"status":"ok","user":{"id":7}}"#.utf8), cookie: cookie)
            case "/api/v1/books":
                return Reply(status: 200, body: Data("[{\"id\":\"\(id)\"}]".utf8))
            case "/api/v1/books/\(id)/changes":
                XCTAssertEqual(request.url?.query, "since=0")
                return Reply(status: 200, body: fixture)
            case "/api/v1/me/settings":
                return Reply(status: 200, body: Data(#"{"currency":"RUB"}"#.utf8))
            case "/api/v1/rates":
                return Reply(status: 200, body: Data(#"{"rates":[{"date":"2026-01-01","values":{"RUB":90,"USD":1}}]}"#.utf8))
            case "/api/v1/books/\(id)/operations":
                let json = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
                XCTAssertEqual(json["amount"] as? Int, 123)
                let rule = try XCTUnwrap(json["repeat"] as? [String: Any])
                XCTAssertEqual(rule["days"] as? [Int], [3])
                XCTAssertEqual(rule["every"] as? Int, 2)
                XCTAssertNil(rule["anchor"])
                XCTAssertEqual(request.httpMethod, "POST")
                return Reply(status: 201, body: Data())
            case "/api/v1/auth/logout": return Reply(status: 204, body: Data())
            default: XCTFail(path); throw URLError(.badURL)
            }
        }
        let first = try await api.authenticate(.login, login: "test", password: "test", code: "")
        XCTAssertEqual(first.0, .totp)
        let second = try await api.authenticate(.totp, login: "", password: "", code: "123456")
        XCTAssertEqual(second.0, .ready)
        let book = try await api.load()
        XCTAssertEqual(book.entries.count, 2)
        XCTAssertEqual(book.plans.count, 2)
        // Подсказка помощнику и статья приложения: в ней раздела «Для помощника» нет
        XCTAssertEqual(book.items.first { $0.id == "e" }?.hint, "Продукты и обеды")
        XCTAssertEqual(book.items.first { $0.id == "e" }?.system, false)
        XCTAssertEqual(book.items.first { $0.id == "i" }?.system, true)
        XCTAssertEqual(Statement(items: book.items, entries: book.entries, month: "2026-01", rates: book.rates).balance, 28800)
        let entry = Entry(sourceId: "a", targetId: "e", amount: 123, date: "2026-01-01")
        try await api.write(book, Change(entry: entry, repeatRule: Schedule(unit: "week", every: 2, days: [3])))
        try await api.logout()
        do {
            _ = try await api.load()
            XCTFail("Missing session")
        } catch let error as APIFailure { XCTAssertEqual(error.key, "app.sessionEnded") }
    }

    func testRepeatEditsSendOnlyChangesAndUndoRestoresTheSameOperation() async throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../shared/fixtures/mobile.json")
        let fixture = try Data(contentsOf: url)
        let id = "00000000-0000-4000-8000-000000000001"
        final class Log: @unchecked Sendable { var rows: [(String, String, [String: Any])] = [] }
        let log = Log()
        let api = API { request in
            let path = request.url!.path + (request.url?.query.map { "?" + $0 } ?? "")
            switch path {
            case "/api/v1/auth/login":
                return Reply(status: 200, body: Data(#"{"status":"ok","user":{"id":7}}"#.utf8), cookie: "evercoin_session=test")
            case "/api/v1/books": return Reply(status: 200, body: Data("[{\"id\":\"\(id)\"}]".utf8))
            case "/api/v1/books/\(id)/changes?since=0": return Reply(status: 200, body: fixture)
            case "/api/v1/me/settings": return Reply(status: 200, body: Data(#"{"currency":"RUB"}"#.utf8))
            case "/api/v1/rates": return Reply(status: 200, body: Data(#"{"rates":[]}"#.utf8))
            default:
                let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
                log.rows.append((request.httpMethod ?? "", path, body))
                return Reply(status: 200, body: Data((path.hasSuffix("?undo=1") ? #"{"rev":42}"# : "{}").utf8))
            }
        }
        _ = try await api.authenticate(.login, login: "a", password: "b", code: "")
        let book = try await api.load()
        let head = try XCTUnwrap(book.entries.first { $0.id == "00000000-0000-4000-8000-000000000011" })
        let rule = "00000000-0000-4000-8000-000000000020"
        XCTAssertEqual(head.repeatRuleId, rule)
        XCTAssertEqual(book.ownRepeat(head), Schedule(unit: "week", every: 2, days: [5, 1], until: "2099-12-31"))
        XCTAssertTrue(book.inRepeat(head))
        XCTAssertFalse(book.inRepeat(try XCTUnwrap(book.entries.first { $0.id != head.id })))
        XCTAssertEqual(book.tagOwner("t"), "e")

        let changed = Entry(sourceId: head.sourceId, targetId: head.targetId, amount: 300, date: head.date, id: head.id,
                        note: head.note, tagIds: head.tagIds, origin: head.origin, repeatRuleId: head.repeatRuleId)
        // «Эту и следующие»: только измененная сумма и scope
        try await api.write(book, Change(entry: changed, edit: true, repeatRule: book.ownRepeat(head), before: head, scope: "following"))
        // Повтор сняли в окне «Повтор»: repeat null, без scope
        try await api.write(book, Change(entry: head, edit: true, before: head, repeatChanged: true))
        // Ничего не поменяли — запроса нет
        try await api.write(book, Change(entry: head, edit: true, repeatRule: book.ownRepeat(head), before: head))
        let tag = NewTag(id: "00000000-0000-4000-8000-000000000030", name: "Kiosk", itemId: nil)
        let entry = Entry(sourceId: "a", targetId: "e", amount: 100, date: "2026-01-05", tagIds: [tag.id])
        try await api.write(book, Change(entry: entry, tags: [tag]))
        let rev = try await api.delete(book, head)
        XCTAssertEqual(rev, 42)
        try await api.restore(book, head.id, rev: rev)
        try await api.deleteRepeat(book, rule)

        let ops = "/api/v1/books/\(id)/operations"
        XCTAssertEqual(log.rows.map { $0.0 + " " + $0.1 }, [
            "PATCH \(ops)/\(head.id)", "PATCH \(ops)/\(head.id)", "POST /api/v1/books/\(id)/tags", "POST \(ops)",
            "DELETE \(ops)/\(head.id)?undo=1", "POST \(ops)/\(head.id)/restore", "DELETE /api/v1/books/\(id)/repeats/\(rule)"])
        XCTAssertEqual(Set(log.rows[0].2.keys), ["amount", "scope"])
        XCTAssertEqual(log.rows[0].2["scope"] as? String, "following")
        XCTAssertEqual(Set(log.rows[1].2.keys), ["repeat"])
        XCTAssertTrue(log.rows[1].2["repeat"] is NSNull)
        XCTAssertEqual(log.rows[2].2["name"] as? String, "Kiosk")
        XCTAssertEqual(log.rows[3].2["tagIds"] as? [String], [tag.id])
        XCTAssertEqual(log.rows[5].2["rev"] as? Int, 42)
    }
}
