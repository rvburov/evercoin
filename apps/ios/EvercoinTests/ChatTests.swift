import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import EvercoinDomain

final class ChatTests: XCTestCase {
    let id = "00000000-0000-4000-8000-000000000008"
    let saved = Data(#"{"cookie":"evercoin_session=fixture","user":2}"#.utf8)

    func testHistoryRetryAndConfirm() async throws {
        var posts = 0, saves = 0
        let book = Book(items: [], entries: [], id: id)
        let api = API { [id] request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "x-evercoin-user"), "2")
            let path = request.url!.path
            let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! Fields
            switch path {
            case "/api/v1/books/\(id)/assistant":
                posts += 1
                XCTAssertEqual(body.string("text"), "hello")
                return Reply(status: 200, body: Data(#"{"kind":"confirm","title":"Offer","actionId":"\#(id)","card":{"rows":[{"name":"Coffee","sum":"35"}]}}"#.utf8))
            case "/api/v1/me/chat":
                XCTAssertEqual(request.httpMethod, "PUT")
                XCTAssertEqual(body.rows("messages").count, 2)
                saves += 1
                if saves == 1 { throw URLError(.timedOut) }
                return Reply(status: 200, body: Data())
            case "/api/v1/ai/actions/\(id)/confirm":
                return Reply(status: 200, body: Data(#"{"kind":"done","undo":true,"actionId":"\#(id)","text":"ok"}"#.utf8))
            default: XCTFail(path); throw URLError(.badURL)
            }
        }
        try await api.resume(saved)
        let rows = try await api.talk(book, [], ChatCommand(text: "hello"))
        XCTAssertEqual(rows.last?.lines.last, "Coffee · 35")
        do { try await api.saveChat(rows); XCTFail() } catch is URLError {}
        try await api.saveChat(rows)
        XCTAssertEqual(posts, 1)
        let next = try await api.talk(book, rows, ChatCommand(source: rows.last, verb: "confirm"))
        XCTAssertEqual(next.first?.state, "done")
        XCTAssertEqual(next.last?.kind, "undo")
        do { _ = try await api.talk(book, rows, ChatCommand(source: next.first, verb: "confirm")); XCTFail() }
        catch is APIFailure {}
    }

    func testRejectForeignCredentialsAndSkipOnlyRepeat() async throws {
        let api = API { [id] request in
            XCTAssertEqual(request.url?.path, "/api/v1/books/\(id)/repeats/\(id)/done")
            let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! Fields
            XCTAssertEqual(body.string("date"), "2027-01-01")
            return Reply(status: 200, body: Data())
        }
        do { try await api.resume(Data(#"{"cookie":"evercoin_session=x;bad=1","user":2}"#.utf8)); XCTFail() }
        catch is APIFailure {}
        try await api.resume(saved)
        let row = Entry(sourceId: "a", targetId: "b", amount: 123, date: "2027-01-01", id: id)
        var book = Book(items: [], entries: [], id: id)
        do { try await api.skip(book, row: row); XCTFail() } catch is APIFailure {}
        book.rules.insert(id)
        try await api.skip(book, row: row)
        do { _ = try await api.export(book, format: "../login", action: nil); XCTFail() } catch is APIFailure {}
    }
}
