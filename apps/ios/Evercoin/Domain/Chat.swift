import Foundation

typealias Fields = [String: Any]
extension Dictionary where Key == String, Value == Any {
    func string(_ key: String) -> String { self[key] as? String ?? "" }
    func child(_ key: String) -> Fields { self[key] as? Fields ?? [:] }
    func rows(_ key: String) -> [Fields] { self[key] as? [Fields] ?? [] }
}

struct ChatRow: Identifiable {
    let raw: Fields
    var id: String { raw.string("id") }
    var who: String { raw.string("who") }
    var at: String { raw.string("at") }
    var body: Fields { raw.child("body") }
    var reply: Fields { body.child("sms")["reply"] as? Fields ?? body }
    var card: Fields { reply.child("card") }
    var action: Fields { reply.child("action") }
    var key: String { action["id"] as? String ?? reply.string("actionId") }
    var state: String { action.string("state") }
    var kind: String { state.isEmpty && !key.isEmpty ? (action["kind"] as? String ?? reply.string("kind")) : "" }
    var title: String { card["title"] as? String ?? reply.string("title") }
    var entry: String { reply["entryId"] as? String ?? card.string("op") }
    var choices: [Fields] { card.rows("choose") }
    var options: [Fields] { card.rows("options") }
    var lines: [String] {
        var values = [reply.string("text"), card.string("sum"), card.string("note")]
        func append(_ row: Fields) {
            let keys = ["label", "name", "title", "sub", "was", "now", "sum", "alt", "value", "total"]
            values.append(keys.map { row.string($0) }.filter { !$0.isEmpty }.joined(separator: " · "))
        }
        for key in ["cond", "basis"] { values += card[key] as? [String] ?? [] }
        append(card.child("total"))
        for key in ["plate", "rows", "diff", "steps"] { card.rows(key).forEach(append) }
        append(card.child("rank"))
        card.child("rank").rows("rows").forEach(append)
        values.append(card.string("rest"))
        if card.isEmpty {
            reply.rows("rows").forEach(append)
            for fact in reply["facts"] as? [Any] ?? [] {
                values.append((fact as? [String])?.joined(separator: " · ") ?? (fact as? String ?? ""))
            }
        }
        let file = body.child("file")
        values.append(file["name"] as? String ?? file.string("kind"))
        var seen = Set<String>()
        return values.filter { !$0.isEmpty && $0 != title && seen.insert($0).inserted }
    }

    var history: Fields {
        let text = ([title] + lines).joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        var short = String(text.prefix(600))
        while short.utf16.count > 600 { short.removeLast() }
        return ["role": who == "me" ? "user" : "assistant", "text": short]
    }

    func close(_ state: String) -> ChatRow {
        var updated = raw, message = body, control = action
        control["state"] = state
        message["action"] = control
        updated["body"] = message
        return ChatRow(raw: updated)
    }

    static func new(_ who: String, _ body: Fields) -> ChatRow {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return ChatRow(raw: ["id": UUID().uuidString.lowercased(), "who": who, "at": formatter.string(from: Date()), "body": body])
    }
}

struct ChatPage {
    var rows: [ChatRow] = []
    var more = false
    var pending = false
}

// Поиск по переписке (ChatSearch в apps/web/src/chat.ts): строка, вид сообщений и период из окна «Листать по»
struct ChatSearch: Equatable {
    var q = ""
    // all; sms — SMS банка и ответы по ним, me — свои, bot — ответы помощника
    var kind = "all"
    var span: Span? = nil
    var active: Bool { !q.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || kind != "all" || span != nil }
}
let chatKinds = ["all", "sms", "me", "bot"]
let chatQueryMax = 100

// Как на сервере: без регистра и «ё», «1860» находит «−1 860 ₽»
func chatSearchable(_ text: String) -> String {
    text.lowercased().replacingOccurrences(of: "ё", with: "е")
        .replacingOccurrences(of: "(\\d)[\\s\u{00a0}\u{202f}]+(?=\\d)", with: "$1", options: .regularExpression)
        .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        .trimmingCharacters(in: .whitespaces)
}

// SMS и ответ по ней: «sms-12» и «sms-12-recorded», в демо «sms-demo-1»
private func smsRoot(_ id: String) -> String {
    id.range(of: "^sms-(?:demo-)?\\d+", options: .regularExpression).map { String(id[$0]) } ?? ""
}

extension ChatRow {
    // День сообщения по часам телефона: ГГГГ-ММ-ДД
    var day: String? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return (formatter.date(from: at) ?? ISO8601DateFormatter().date(from: at)).map { Dates.iso.string(from: $0) }
    }
}

// Поиск без сервера — в демо, по переписке на устройстве. SMS находится вместе с ответом по ней
func searchLocal(_ rows: [ChatRow], _ search: ChatSearch) -> [ChatRow] {
    let q = chatSearchable(search.q)
    let base = rows.filter { row in
        let sms = !smsRoot(row.id).isEmpty
        let kind: Bool
        switch search.kind {
        case "sms": kind = sms
        case "me": kind = row.who == "me"
        case "bot": kind = row.who == "bot" && !sms
        default: kind = true
        }
        guard kind else { return false }
        guard let span = search.span else { return true }
        guard let day = row.day else { return false }
        return day >= span.first && day <= span.last
    }
    guard !q.isEmpty else { return base }
    let found = Set(base.filter { row in
        chatSearchable(([row.body.string("sender"), row.title] + row.lines).joined(separator: " ")).contains(q)
    }.map(\.id))
    let roots = Set(found.map(smsRoot).filter { !$0.isEmpty })
    return base.filter { found.contains($0.id) || roots.contains(smsRoot($0.id)) }
}
struct ChatCommand {
    var text = ""
    var source: ChatRow? = nil
    var verb = ""
    var fields: Fields = [:]
    var attachment: Fields? = nil
    var second: String? = nil
}
struct Member: Decodable {
    let name, login: String
}

extension API {
    private func object(_ reply: Reply) throws -> Fields {
        guard let fields = try JSONSerialization.jsonObject(with: reply.body) as? Fields else { throw APIFailure(key: "common.failed") }
        return fields
    }

    // Страница переписки раньше before; с поиском — найденное по всей истории,
    // период — с полуночи первого дня до полуночи после последнего по часам телефона
    func chatPage(before: ChatRow? = nil, search: ChatSearch = ChatSearch()) async throws -> ChatPage {
        // Только буквы и цифры ASCII: кириллица и «+» в запросе — кодами
        let plain = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
        func encode(_ value: String) -> String { value.addingPercentEncoding(withAllowedCharacters: plain) ?? "" }
        var query = "limit=100"
        let q = String(search.q.trimmingCharacters(in: .whitespacesAndNewlines).prefix(chatQueryMax))
        if !q.isEmpty { query += "&q=" + encode(q) }
        if search.kind != "all" { query += "&kind=" + search.kind }
        if let span = search.span, let first = Dates.iso.date(from: span.first), let last = Dates.iso.date(from: addDays(span.last, 1)) {
            let stamp = ISO8601DateFormatter()
            query += "&from=" + encode(stamp.string(from: first)) + "&to=" + encode(stamp.string(from: last))
        }
        if let before, let n = before.raw["n"] as? Int { query += "&beforeAt=" + encode(before.at) + "&beforeN=\(n)" }
        let page = try object(await request("/me/chat?" + query))
        return ChatPage(rows: page.rows("messages").map(ChatRow.init(raw:)), more: page["more"] as? Bool ?? false)
    }

    func saveChat(_ changes: [ChatRow]) async throws {
        let rows = changes.filter { !$0.id.hasPrefix("sms-") }.map(\.raw)
        guard !rows.isEmpty else { return }
        _ = try await request("/me/chat", method: "PUT", body: ["messages": rows])
    }

    func talk(_ book: Book, _ history: [ChatRow], _ command: ChatCommand) async throws -> [ChatRow] {
        let invalid = APIFailure(key: "common.tryAgain")
        guard !book.demo else { throw invalid }
        let last = history.last { $0.who == "bot" }
        let question = last?.kind == "ask" && last?.key.isEmpty == false ? last : nil
        var changes = [ChatRow]()
        var payload = command.fields
        let path: String
        if let source = command.source {
            let allowed = ["confirm": ["confirm", "cancel"], "ask": ["answer", "cancel"], "undo": ["undo"]]
            guard source.state.isEmpty, allowed[source.kind]?.contains(command.verb) == true else { throw invalid }
            path = try "/ai/actions/" + uuid(source.key) + "/" + command.verb
        } else {
            guard !command.text.isEmpty || command.attachment != nil, command.text.utf16.count <= 4000 else { throw invalid }
            path = try "/books/" + uuid(book.id) + "/assistant"
            payload = ["text": command.text, "history": history.suffix(8).map(\.history)]
            if let question { payload["answerTo"] = try uuid(question.key) }
            if let second = command.second { payload["second"] = second }
            var mine: Fields = ["text": command.text]
            if let file = command.attachment {
                var meta = try object(await request("/me/chat/files", method: "POST", body: file))
                guard meta.string("id") == file.string("id") else { throw invalid }
                for key in ["name", "kind", "w", "h"] { meta[key] = file[key] }
                mine["file"] = meta
                payload["file"] = try uuid(meta.string("id"))
            }
            changes.append(.new("me", mine))
        }
        let answer: Fields
        do { answer = try object(await request(path, method: "POST", body: payload)) }
        catch let failure as APIFailure { throw failure }
        catch { throw APIFailure(key: "mobile.chatUncertain") }
        if let old = command.source ?? (answer["answered"] as? Bool == true ? question : nil) {
            changes.append(old.close(command.verb == "undo" ? "undone" : command.verb == "cancel" ? "cancelled" : "done"))
        }
        var response = answer.filter { ["title", "text", "facts", "rows", "card"].contains($0.key) }
        response["entryId"] = answer["operationId"]
        if let id = answer["actionId"] as? String {
            let kind = answer.string("kind")
            let action = ["ask", "confirm", "file"].contains(kind) ? kind : (answer["undo"] as? Bool == true ? "undo" : "list")
            response["action"] = ["id": try uuid(id), "kind": action]
        }
        if try JSONSerialization.data(withJSONObject: response).count > 30000 { response.removeValue(forKey: "rows") }
        changes.append(.new("bot", response))
        return changes
    }

    func transcribe(_ audio: Data) async throws -> (String, String?) {
        guard (100...5242880).contains(audio.count) else { throw APIFailure(key: "errors.ai.audio") }
        let result = try object(await request("/ai/transcribe", method: "POST", audio: audio))
        return (result.string("text"), result["second"] as? String)
    }

    func member() async throws -> Member {
        try JSONDecoder().decode(Member.self, from: await request("/me").body)
    }

    func export(_ book: Book, format: String, action: String?) async throws -> Data {
        guard ["csv", "json"].contains(format) else { throw APIFailure(key: "mobile.exportFailure") }
        let path: String
        if let action { path = try "/ai/actions/" + uuid(action) + "/file" }
        else { path = try "/books/" + uuid(book.id) + "/export." + format }
        return try await request(path).body
    }

    func preference(_ key: String, _ value: Any) async throws {
        _ = try await request("/me/settings", method: "PATCH", body: [key: value])
    }

    func profile(_ name: String, login: String, original: String, password: String) async throws {
        var fields = ["name": name]
        if login != original { fields["login"] = login; fields["currentPassword"] = password }
        _ = try await request("/me/profile", method: "PATCH", body: fields)
    }

    func changePassword(_ current: String, _ next: String) async throws {
        _ = try await request("/me/password", method: "POST", body: ["currentPassword": current, "password": next])
    }

    func template(_ book: Book, key: String) async throws {
        guard ["base", "family", "business", "full", "student"].contains(key) else { throw APIFailure(key: "common.tryAgain") }
        _ = try await request("/books/" + uuid(book.id) + "/templates/" + key + "/apply", method: "POST", body: [:])
    }

    func skip(_ book: Book, row: Entry) async throws {
        guard book.rules.contains(row.id) else { throw APIFailure(key: "common.tryAgain") }
        _ = try await request("/books/" + uuid(book.id) + "/repeats/" + uuid(row.id) + "/done", method: "POST", body: ["date": row.date])
    }
}
