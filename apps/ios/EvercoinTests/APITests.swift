import Foundation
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
                XCTAssertEqual(Set(data.keys), Set(["name", "included"]))
            }
            return Reply(status: 200, body: Data())
        }
        _ = try await api.authenticate(.login, login: "a", password: "b", code: "")
        try await api.update(book, .item(id, .account, "A", true, -300, "GBP", false, true))
        try await api.update(book, .item(id, .account, "B", false, 0, "RUB", true, false))
        try await api.update(book, .budget(id, 0))
        XCTAssertNil(catalogAmount("-1", signed: false))
        XCTAssertEqual(catalogAmount("-1,23", signed: true), -123)
        XCTAssertEqual(catalogAmount("0.00", signed: false), 0)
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
                XCTAssertEqual((json["repeat"] as? [String: Any])?["days"] as? [Int], [4])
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
        XCTAssertEqual(book.plans.count, 1)
        XCTAssertEqual(Statement(items: book.items, entries: book.entries, month: "2026-01", rates: book.rates).balance, 28800)
        let entry = Entry(sourceId: "a", targetId: "e", amount: 123, date: "2026-01-01")
        try await api.write(book, Change(entry: entry, frequency: "week"))
        try await api.logout()
        do {
            _ = try await api.load()
            XCTFail("Missing session")
        } catch let error as APIFailure { XCTAssertEqual(error.key, "app.sessionEnded") }
    }
}
