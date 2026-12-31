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

    // Поиск по всей истории — на сервере: строка, вид сообщений, период по часам телефона и следующая страница
    func testChatSearchAsksTheServer() async throws {
        var urls = [URL]()
        let api = API { request in
            XCTAssertEqual(request.httpMethod, "GET")
            urls.append(request.url!)
            return Reply(status: 200, body: Data(#"{"messages":[{"id":"a","who":"me","at":"2026-12-10T09:00:00.000Z","n":7,"body":{"text":"Кофе"}}],"more":true,"rev":3}"#.utf8))
        }
        try await api.resume(saved)
        func query() -> [String: String] {
            let items = URLComponents(url: urls.last!, resolvingAgainstBaseURL: false)?.queryItems ?? []
            return Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
        }
        _ = try await api.chatPage()
        XCTAssertEqual(urls.last?.path, "/api/v1/me/chat")
        XCTAssertEqual(query(), ["limit": "100"])
        let page = try await api.chatPage(search: ChatSearch(q: " кофе 1 860+ ", kind: "sms", span: Span(step: .month, anchor: "2026-12-15")))
        XCTAssertTrue(page.more)
        XCTAssertEqual(page.rows.map(\.id), ["a"])
        let stamp = ISO8601DateFormatter()
        XCTAssertEqual(query(), ["limit": "100", "q": "кофе 1 860+", "kind": "sms",
                                 "from": stamp.string(from: Dates.iso.date(from: "2026-12-01")!),
                                 "to": stamp.string(from: Dates.iso.date(from: "2027-01-01")!)])
        XCTAssertTrue(urls.last!.absoluteString.contains("q=%D0%BA%D0%BE%D1%84%D0%B5%201%20860%2B&"))
        _ = try await api.chatPage(before: page.rows[0], search: ChatSearch(kind: "me"))
        XCTAssertEqual(query(), ["limit": "100", "kind": "me", "beforeAt": "2026-12-10T09:00:00.000Z", "beforeN": "7"])
        XCTAssertFalse(ChatSearch().active)
        XCTAssertFalse(ChatSearch(q: "  ").active)
        XCTAssertTrue(ChatSearch(kind: "bot").active)
    }

    // Демо ищет на устройстве так же, как сервер: без регистра, «ё» и пробелов в суммах; SMS — вместе с ответом
    func testLocalSearchKeepsSmsWithItsReply() {
        func row(_ id: String, _ who: String, _ at: String, _ body: Fields) -> ChatRow {
            ChatRow(raw: ["id": id, "who": who, "at": at, "body": body])
        }
        // Полдень по UTC: тот же день в любом часовом поясе от −11 до +11
        let rows = [
            row("sms-12", "sms", "2026-11-30T12:00:00.000Z", ["sender": "MIR-0001", "text": "Покупка 1 860 р"]),
            row("sms-12-recorded", "bot", "2026-11-30T12:00:00.000Z", ["sms": ["status": "recorded", "reply": ["text": "Записал"]]]),
            row("m1", "me", "2026-12-01T12:00:00Z", ["text": "Ёлка 900"]),
            row("b1", "bot", "2026-12-01T12:00:01.000Z", ["text": "Записал расход"]),
        ]
        func ids(_ search: ChatSearch) -> [String] { searchLocal(rows, search).map(\.id) }
        XCTAssertEqual(ids(ChatSearch(q: "1860")), ["sms-12", "sms-12-recorded"])
        XCTAssertEqual(ids(ChatSearch(q: "mir")), ["sms-12", "sms-12-recorded"])
        XCTAssertEqual(ids(ChatSearch(q: "ЕЛКА")), ["m1"])
        XCTAssertEqual(ids(ChatSearch(q: "записал")), ["sms-12", "sms-12-recorded", "b1"])
        XCTAssertEqual(ids(ChatSearch(q: "записал", kind: "bot")), ["b1"])
        XCTAssertEqual(ids(ChatSearch(kind: "sms")), ["sms-12", "sms-12-recorded"])
        XCTAssertEqual(ids(ChatSearch(kind: "me")), ["m1"])
        XCTAssertEqual(ids(ChatSearch(span: Span(step: .month, anchor: "2026-12-01"))), ["m1", "b1"])
        XCTAssertEqual(chatSearchable("1\u{00a0}860\u{202f}Р"), "1860 р")
    }
}
