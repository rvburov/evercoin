import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct Book {
    var items: [Item]
    var entries: [Entry]
    var id = ""
    var name = "Evercoin Demo"
    var currency = "RUB"
    var rates: [Rate] = []
    var tags: [String: String] = [:]
    var plans: [Entry] = []
    var rules: Set<String> = []
    var plannedInFeed = false
    var useAssistant = false
    var colorOver = true
    var defaultStep: Step = .month
    // Расписания живых повторов и статьи меток (метка без статьи — общая)
    var schedules: [String: Schedule] = [:]
    var tagOwners: [String: String] = [:]
    // Что запомнил помощник: магазины, отправители и карты; настройки человека с сервера
    var memories: [MemoryEntry] = []
    var prefs = Prefs()
    // «Запланировано»: повторы, разовые операции на потом и напоминания; время записи из настроек
    var planned: [Plan] = []
    var planTime = defaultPlanTime
    var active: [Item] { items.filter { !$0.archived } }
    var demo: Bool { id.isEmpty }

    // Повтор, начатый операцией: его показывают и меняют в ее окне
    func ownRepeat(_ entry: Entry) -> Schedule? {
        guard entry.origin != "repeat", let id = entry.repeatRuleId, let rule = schedules[id], rule.unit != "once" else { return nil }
        return rule
    }
    // Операция из повтора или начавшая его: правка спрашивает «Только эту / Эту и следующие»
    func inRepeat(_ entry: Entry) -> Bool {
        ownRepeat(entry) != nil || (entry.origin == "repeat" && entry.repeatRuleId.map { schedules[$0] != nil } == true)
    }
    // Статья метки, если она еще есть и это доход или расход
    func tagOwner(_ tag: String) -> String? {
        guard let id = tagOwners[tag], items.contains(where: { $0.id == id && $0.kind != .account }) else { return nil }
        return id
    }
}

// Настройки как в /me/settings; в демо они хранятся на устройстве
extension Book {
    func withSettings(_ settings: Fields) -> Book {
        var next = self
        if let value = settings["plannedInFeed"] as? Bool { next.plannedInFeed = value }
        if let value = settings["colorOverspend"] as? Bool { next.colorOver = value }
        if let value = settings["repeatTime"] as? String { next.planTime = value }
        if let value = settings["center"] as? String { next.useAssistant = value == "assistant" }
        if let value = settings["period"] as? String, let step = Step(rawValue: value) { next.defaultStep = step }
        if let value = settings["language"] as? String { next.prefs.language = value }
        if let value = settings["startDate"] as? String { next.prefs.startDate = value }
        if let value = settings["voiceOnOpen"] as? Bool { next.prefs.voiceOnOpen = value }
        if let value = settings["memoryCards"] as? Bool { next.prefs.memoryCards = value }
        if let value = settings["confirm"] as? [String: Bool] { next.prefs.confirm = value }
        return next
    }
}

struct NewTag: Equatable {
    let id: String
    let name: String
    let itemId: String?
}

// Запись из окна операции. before — операция до правки: уходят только измененные поля.
// repeatRule — расписание новой операции или новое у правки (repeatChanged, nil — остановить).
// dropRepeat — удалить только повтор с этим id. tags — новые метки, созданные в окне
struct Change {
    let entry: Entry
    var edit = false
    var delete = false
    var repeatRule: Schedule? = nil
    var before: Entry? = nil
    var repeatChanged = false
    var scope = "one"
    var tags: [NewTag] = []
    var dropRepeat: String? = nil
    // Записана по напоминанию или «Записать сейчас»: вместе с ней отмечается дата строки «Запланировано»
    var settle: Settle? = nil
    // Не платеж по графику, а операция с экрана счета: дату напоминания не закрывает
    var settled = false
}

// Запись из окна «Запланировано»: новая строка, правка или удаление; record — сразу записать операцию сегодня
struct PlanChange {
    let plan: Plan
    let old: Plan?
    var delete = false
    var tags: [NewTag] = []
    var record: Change? = nil
}

// Настройки человека (/me/settings), которые телефон показывает и меняет
struct Prefs: Equatable {
    var language = "ru"
    var startDate = "2025-01-01"
    var voiceOnOpen = false
    var memoryCards = true
    var aiProvider = ""
    var confirm: [String: Bool] = [:]
}

// Что помощник делает только после «Подтвердить»: как CONFIRM_KEYS в apps/web/src/data.ts.
// Правка, удаление и объединение меток подтверждаются всегда
let confirmKeys = ["record", "editOne", "editMany", "deleteOps", "itemNew", "itemEdit", "itemDelete", "tagEdit",
                   "tagMerge", "repeat", "settings", "template"]
let confirmRequired: Set<String> = ["editOne", "editMany", "deleteOps", "itemDelete", "tagMerge", "template"]
let apiRoot = "https://evercoin.duckdns.org/api/v1"
let aiProviders = ["deepseek", "openai", "anthropic", "google"]

enum AuthStep: String { case login, register, reset, totp, ready }
struct APIFailure: Error { let key: String }
struct Reply {
    let status: Int
    let body: Data
    var cookie: String? = nil
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private struct Snapshot: Decodable {
    struct Header: Decodable { let id, name: String; let timezone: String? }
    struct Row: Decodable {
        let id, name, icon: String
        let kind: Kind
        let budget, opening: Int64
        let included, archived, deleted: Bool
        let currency, color, accountType: String?
        let position: Int?
        let hint, system: String?
    }
    struct Memory: Decodable {
        let id, kind, name: String
        let names: [String]?
        let itemId, createdAt: String?
        let ask, manual, deleted: Bool?
    }
    struct Tag: Decodable { let id, name: String; let itemId: String?; let deleted: Bool }
    // Операция и повтор: у повтора есть расписание, у операции — repeatRuleId
    struct Operation: Decodable {
        let sourceId, targetId, id, note: String
        let date, nextDate, origin, createdAt, repeatRuleId, place, card, forId, who, whoKind: String?
        let unit, anchor, until, mode, time: String?
        let every, before: Int?
        let days: [Int]?
        let amount: Int64
        let targetAmount: Int64?
        let tagIds: [String]
        let deleted: Bool

        func entry(_ day: String) -> Entry {
            Entry(sourceId: sourceId, targetId: targetId, amount: amount, date: day,
                  targetAmount: targetAmount, id: id, note: note, tagIds: tagIds, origin: origin ?? "manual",
                  repeatRuleId: repeatRuleId, place: place, card: card, forId: forId, who: who, whoKind: whoKind)
        }
    }
    let book: Header
    let items: [Row]
    let operations, repeats: [Operation]
    let tags: [Tag]
    let memories: [Memory]?
}

// A session is scoped to one account in memory. No shared cookie store or URL cache.
actor API {
    typealias Send = (URLRequest) async throws -> Reply
    private let send: Send
    private var cookie: String?
    private var user: Int?
    private var challenge: String?
    private var setup = false
    private let invalid = APIFailure(key: "auth.genericError")

    init(send: Send? = nil) {
        if let send { self.send = send; return }
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.timeoutIntervalForRequest = 30
        let session = URLSession(configuration: config)
        self.send = { request in
            let (data, raw) = try await session.data(for: request, delegate: NoRedirect())
            guard let response = raw as? HTTPURLResponse else { throw APIFailure(key: "app.noServer") }
            let cookie = response.value(forHTTPHeaderField: "Set-Cookie")?.split(separator: ";").first.map(String.init)
            return Reply(status: response.statusCode, body: data, cookie: cookie)
        }
    }

    private struct Credentials: Codable { let user: Int; let cookie: String }

    func credentials() throws -> Data {
        guard let user, let cookie else { throw invalid }
        return try JSONEncoder().encode(Credentials(user: user, cookie: cookie))
    }

    func resume(_ data: Data) throws {
        let saved = try JSONDecoder().decode(Credentials.self, from: data)
        guard saved.user > 0, saved.cookie.range(of: "^evercoin_session=[a-zA-Z0-9_-]+$", options: .regularExpression) != nil else { throw invalid }
        clear()
        user = saved.user
        cookie = saved.cookie
    }

    private func clear() { user = nil; cookie = nil; challenge = nil; setup = false }

    func request(_ path: String, method: String = "GET", body: [String: Any]? = nil,
                         signed: Bool = true, audio: Data? = nil) async throws -> Reply {
        guard let url = URL(string: apiRoot + path) else { throw invalid }
        var request = URLRequest(url: url)
        request.httpMethod = method
        if signed {
            guard let cookie, let user else { throw APIFailure(key: "app.sessionEnded") }
            request.setValue(cookie, forHTTPHeaderField: "Cookie")
            request.setValue(String(user), forHTTPHeaderField: "x-evercoin-user")
        }
        if path.hasSuffix("/assistant") || audio != nil { request.timeoutInterval = 150 }
        if let audio {
            request.httpBody = audio
            request.setValue("audio/mp4", forHTTPHeaderField: "Content-Type")
        } else if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let reply = try await send(request)
        if signed && reply.status == 401 { clear(); throw APIFailure(key: "app.sessionEnded") }
        guard (200..<300).contains(reply.status) else {
            struct Failure: Decodable { let error: String }
            guard let error = try? JSONDecoder().decode(Failure.self, from: reply.body).error,
                  error.hasPrefix("auth.") || error.hasPrefix("ledger.") || error.hasPrefix("ai.") || error.hasPrefix("files.") else { throw invalid }
            throw APIFailure(key: "errors." + error)
        }
        return reply
    }

    func authenticate(_ step: AuthStep, login: String, password: String, code: String) async throws -> (AuthStep, String?) {
        struct Auth: Decodable {
            struct User: Decodable { let id: Int }
            let status: String
            let user: User?
            let loginToken: String?
        }
        var values: [String: String] = [:]
        if step == .totp {
            guard let challenge else { throw invalid }
            values["loginToken"] = challenge
        } else {
            clear()
            values = ["login": login.trimmingCharacters(in: .whitespacesAndNewlines), "password": password]
        }
        if step != .login { values["code"] = code.trimmingCharacters(in: .whitespacesAndNewlines) }
        let route = setup ? "totp/enable" : step.rawValue
        let response = try await request("/auth/" + route, method: "POST", body: values, signed: false)
        if step == .reset { return (.login, nil) }
        let result = try JSONDecoder().decode(Auth.self, from: response.body)
        if result.status == "ok" {
            guard let id = result.user?.id, let token = response.cookie,
                  token.range(of: "^evercoin_session=[a-zA-Z0-9_-]+$", options: .regularExpression) != nil else { throw invalid }
            clear()
            user = id
            cookie = token
            return (.ready, nil)
        }
        guard let token = result.loginToken else { throw invalid }
        challenge = token
        if result.status == "totp_setup_required" {
            struct Secret: Decodable { let secret: String }
            let reply = try await request("/auth/totp/setup", method: "POST", body: ["loginToken": token], signed: false)
            let secret = try JSONDecoder().decode(Secret.self, from: reply.body).secret
            setup = true
            return (.totp, secret)
        }
        guard result.status == "totp_required" else { throw invalid }
        return (.totp, nil)
    }

    func logout() async throws {
        defer { clear() }
        if cookie != nil { _ = try await request("/auth/logout", method: "POST", body: [:]) }
    }

    func uuid(_ value: String) throws -> String {
        guard let id = UUID(uuidString: value) else { throw invalid }
        return id.uuidString.lowercased()
    }

    func load(_ expected: String? = nil) async throws -> Book {
        struct Reference: Decodable { let id: String }
        struct Settings: Decodable {
            let currency: String
            let center, period, language, startDate, aiProvider, repeatTime: String?
            let plannedInFeed, colorOverspend, voiceOnOpen, memoryCards: Bool?
            let confirm: [String: Bool]?
        }
        struct Rates: Decodable { let rates: [Rate] }
        let decoder = JSONDecoder()
        var selected = expected
        if selected == nil {
            selected = try decoder.decode([Reference].self, from: await request("/books").body).first?.id
        }
        guard let id = selected else { throw invalid }
        let prefix = try "/books/" + uuid(id)
        let raw = try await request(prefix + "/changes?since=0").body
        let snapshot = try decoder.decode(Snapshot.self, from: raw)
        // Проценты и условия счета — как пришли: телефон меняет только свои поля
        let objects = ((try? JSONSerialization.jsonObject(with: raw)) as? [String: Any])?["items"] as? [[String: Any]] ?? []
        let conditions = Dictionary(objects.compactMap { row in (row["id"] as? String).map { ($0, row) } }) { first, _ in first }
        guard snapshot.book.id == id else { throw invalid }
        let settings = try decoder.decode(Settings.self, from: await request("/me/settings").body)
        let currency = settings.currency
        let items = snapshot.items.filter { !$0.deleted }.map {
            Item(id: $0.id, kind: $0.kind, opening: $0.opening, plan: $0.budget, included: $0.included,
                 currency: $0.currency ?? "RUB", name: $0.name, archived: $0.archived, icon: $0.icon, color: $0.color,
                 type: $0.accountType ?? "current", interest: conditions[$0.id]?["interest"] as? [String: Any],
                 terms: conditions[$0.id]?["terms"] as? [String: Any], position: $0.position ?? 0,
                 hint: $0.hint ?? "", system: $0.system != nil, role: $0.system)
        }.enumerated().sorted { ($0.element.position, $0.offset) < ($1.element.position, $1.offset) }.map(\.element)
        let ids = Set(items.map(\.id))
        guard ids.count == items.count else { throw invalid }
        let formatter = Dates.iso.copy() as! DateFormatter
        formatter.timeZone = snapshot.book.timezone.flatMap { TimeZone(identifier: $0) } ?? .current
        let today = formatter.string(from: Date())
        var entries = [Entry]()
        let live = snapshot.repeats.filter { !$0.deleted }
        var plans = [Entry]()
        let rules = Set(live.map(\.id))
        var schedules: [String: Schedule] = [:]
        for row in live {
            guard let unit = row.unit else { continue }
            schedules[row.id] = Schedule(unit: unit, every: row.every ?? 1, days: row.days, anchor: row.anchor, until: row.until)
        }
        let operations = snapshot.operations.filter { !$0.deleted }.sorted { ($0.createdAt ?? "") < ($1.createdAt ?? "") }
        var future = [Entry]()
        for row in operations {
            guard let day = row.date, ids.contains(row.sourceId), ids.contains(row.targetId) else { throw invalid }
            if day > today { future.append(row.entry(day)) } else { entries.append(row.entry(day)) }
        }
        // Как plansOfSnap в вебе: будущая операция, с которой начнется повтор, — его ближайшая дата
        var ahead: [String: Entry] = [:]
        for row in future { if let rule = row.repeatRuleId, ahead[rule].map({ row.date < $0.date }) ?? true { ahead[rule] = row } }
        var planned = live.compactMap { row -> Plan? in
            let op = ahead[row.id]
            let date: String
            if let op, row.nextDate.map({ op.date < $0 }) ?? true { date = op.date }
            else if let next = row.nextDate { date = next }
            else { return nil }
            return Plan(id: row.id, sourceId: row.sourceId, targetId: row.targetId, amount: row.amount,
                        targetAmount: row.targetAmount.flatMap { $0 > 0 ? $0 : nil }, note: row.note, tagIds: row.tagIds,
                        mode: row.mode ?? "operation", before: row.before ?? 0,
                        repeatRule: row.unit == "once" ? nil : schedules[row.id], date: date, time: row.time ?? defaultPlanTime,
                        op: op?.date == date ? op?.id : nil, who: row.who, whoKind: row.whoKind)
        }
        // Разовая операция на потом, записанная до «Запланировано» или помощником
        planned += future.filter { $0.repeatRuleId == nil }.map {
            Plan(id: $0.id, sourceId: $0.sourceId, targetId: $0.targetId, amount: $0.amount, targetAmount: $0.targetAmount,
                 note: $0.note, tagIds: $0.tagIds, date: $0.date, op: $0.id, who: $0.who, whoKind: $0.whoKind)
        }
        planned = planned.filter { ids.contains($0.sourceId) && ids.contains($0.targetId) }.enumerated()
            .sorted { ($0.element.date, $0.offset) < ($1.element.date, $1.offset) }.map(\.element)
        // В ленте и карточках — только то, что запишется само: напоминания денег не меняют
        plans = planned.filter { !$0.reminder }.map { $0.entry() }
        var rates = [Rate]()
        if items.contains(where: { $0.kind == .account && $0.currency != currency }) {
            rates = try decoder.decode(Rates.self, from: await request("/rates").body).rates.sorted { $0.date < $1.date }
        }
        var tags: [String: String] = [:]
        var owners: [String: String] = [:]
        for tag in snapshot.tags where !tag.deleted {
            tags[tag.id] = tag.name
            if let item = tag.itemId { owners[tag.id] = item }
        }
        return Book(items: items, entries: entries, id: id, name: snapshot.book.name, currency: currency,
                    rates: rates, tags: tags, plans: plans, rules: rules,
                    plannedInFeed: settings.plannedInFeed ?? false, useAssistant: settings.center == "assistant",
                    colorOver: settings.colorOverspend ?? true, defaultStep: Step(rawValue: settings.period ?? "") ?? .month,
                    schedules: schedules, tagOwners: owners,
                    memories: (snapshot.memories ?? []).filter { $0.deleted != true }.compactMap { row in
                        Kind(rawValue: row.kind).map { MemoryEntry(id: row.id, kind: $0, name: row.name, names: row.names ?? [],
                                                                  itemId: row.itemId, ask: row.ask ?? false, manual: row.manual ?? false,
                                                                  createdAt: row.createdAt ?? "") }
                    },
                    prefs: Prefs(language: settings.language ?? "ru", startDate: settings.startDate ?? "2025-01-01",
                                 voiceOnOpen: settings.voiceOnOpen ?? false, memoryCards: settings.memoryCards ?? true,
                                 aiProvider: settings.aiProvider ?? "", confirm: settings.confirm ?? [:]),
                    planned: planned, planTime: settings.repeatTime ?? defaultPlanTime)
    }

    func update(_ book: Book, _ change: CatalogChange) async throws {
        let prefix = try "/books/" + uuid(book.id)
        switch change {
        case let .currency(code):
            _ = try await request("/me/settings", method: "PATCH", body: ["currency": code])
        case let .tag(raw, name, create):
            let id = try uuid(raw)
            if create { _ = try await request(prefix + "/tags", method: "POST", body: ["id": id, "name": name]) }
            else { _ = try await request(prefix + "/tags/" + id, method: "PATCH", body: ["name": name]) }
        case let .archive(item):
            _ = try await request(prefix + "/items/" + uuid(item.id), method: "PATCH", body: ["archived": !item.archived])
        case let .budget(raw, amount):
            guard amount >= 0 else { throw invalid }
            let path = try prefix + "/items/" + uuid(raw) + "/budgets/" + String(Dates.day().prefix(7))
            _ = try await request(path, method: "PUT", body: ["amount": amount])
        case let .item(edit):
            let id = try uuid(edit.id)
            // Новая статья или правка: название, иконка, цвет; у счета — валюта, тип и «Учитывать в общем балансе»
            var fields: [String: Any] = ["name": edit.name, "icon": edit.icon]
            if edit.kind == .account {
                fields["included"] = edit.included
                fields["accountType"] = edit.type
            } else { fields["color"] = edit.color ?? NSNull() }
            if let terms = edit.terms {
                fields["interest"] = terms.interest ?? NSNull()
                fields["terms"] = terms.terms ?? NSNull()
            }
            if let hint = edit.hint { fields["hint"] = hint }
            if edit.create {
                fields["id"] = id
                fields["kind"] = edit.kind.rawValue
                if edit.kind == .account {
                    fields["currency"] = edit.currency
                    fields["opening"] = edit.amount
                } else { fields["budget"] = edit.amount }
                _ = try await request(prefix + "/items", method: "POST", body: fields)
                if let move = edit.move {
                    var next = book
                    next.items.append(Item(id: edit.id, kind: edit.kind, opening: edit.amount, included: edit.included, currency: edit.currency,
                                           name: edit.name, icon: edit.icon, type: edit.type))
                    try await write(next, Change(entry: move, settled: true))
                }
            } else { _ = try await request(prefix + "/items/" + id, method: "PATCH", body: fields) }
            // «Для помощника»: записи памяти — после статьи, новой статье они уже могут принадлежать
            if let change = edit.memories, !change.save.isEmpty || !change.forget.isEmpty {
                try await memories(book, save: change.save, forget: change.forget)
            }
        case let .bindTag(raw, item):
            // Статья метки: nil — общая, видна у всех статей
            _ = try await request(prefix + "/tags/" + uuid(raw), method: "PATCH", body: ["itemId": try item.map(uuid) ?? NSNull()])
        }
    }

    // Ответ как словарь: у ключей ИИ и SMS поля читает экран
    func json(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> [String: Any] {
        let reply = try await request(path, method: method, body: body)
        return (try? JSONSerialization.jsonObject(with: reply.body)) as? [String: Any] ?? [:]
    }

    // Порядок плиток: новое место у статей, которые сдвинулись
    func reorder(_ book: Book, _ positions: [String: Int]) async throws {
        for (id, position) in positions.sorted(by: { $0.key < $1.key }) {
            _ = try await request("/books/" + uuid(book.id) + "/items/" + uuid(id), method: "PATCH", body: ["position": position])
        }
    }

    // Память помощника: сохранить и забыть. Названия, ушедшие к другой записи, сервер снимает сам
    func memories(_ book: Book, save: [MemoryEntry], forget: [String] = []) async throws {
        let rows: [[String: Any]] = try save.map { entry in
            ["id": try uuid(entry.id), "kind": entry.kind.rawValue, "name": entry.name, "names": entry.names,
             "itemId": try entry.itemId.map(uuid) ?? NSNull(), "ask": entry.ask, "manual": entry.manual]
        }
        _ = try await request("/books/" + uuid(book.id) + "/memories", method: "POST",
                              body: ["save": rows, "forget": try forget.map(uuid)])
    }

    // Ключи ИИ: проверка у сервиса, сохранение, модель, отключение
    private func provider(_ id: String) throws -> String {
        guard aiProviders.contains(id) else { throw invalid }
        return id
    }
    func ai() async throws -> [String: Any] { try await json("/ai") }
    func aiCheck(_ id: String, key: String) async throws -> [String: Any] {
        try await json("/ai/check", method: "POST", body: ["provider": try provider(id), "key": key])
    }
    func aiSave(_ id: String, key: String, model: String) async throws {
        _ = try await request("/ai/keys/" + provider(id), method: "PUT", body: ["key": key, "model": model])
    }
    func aiModels(_ id: String) async throws -> [String: Any] { try await json("/ai/keys/" + provider(id) + "/models") }
    func aiModel(_ id: String, model: String) async throws {
        _ = try await request("/ai/keys/" + provider(id), method: "PATCH", body: ["model": model])
    }
    func aiRemove(_ id: String) async throws { _ = try await request("/ai/keys/" + provider(id), method: "DELETE") }

    // Импорт из SMS: ключ целиком приходит один раз — при создании
    func smsKey() async throws -> [String: Any]? { try await json("/import/sms/key")["key"] as? [String: Any] }
    func newSmsKey() async throws -> [String: Any] { try await json("/import/sms/key", method: "POST", body: [:]) }
    func dropSmsKey() async throws { _ = try await request("/import/sms/key", method: "DELETE") }

    // Остаток или долг счета одной операцией уходит на target, счет — в архив; уже в архиве — только остаток.
    // rev нужен для «Отменить»
    func close(_ book: Book, account: String, target: String, operation: String, rest: Int64, date: String, note: String) async throws -> Int64 {
        struct Closed: Decodable { struct Row: Decodable { let rev: Int64 }; let item: Row }
        let body: [String: Any] = ["targetId": try uuid(target), "date": date, "operationId": try uuid(operation),
                                   "expectedRest": rest, "note": note]
        let reply = try await request("/books/" + uuid(book.id) + "/items/" + uuid(account) + "/close", method: "POST", body: body)
        return try JSONDecoder().decode(Closed.self, from: reply.body).item.rev
    }

    func undoClose(_ book: Book, account: String, operation: String, rev: Int64) async throws {
        _ = try await request("/books/" + uuid(book.id) + "/items/" + uuid(account) + "/undo-close", method: "POST",
                              body: ["operationId": try uuid(operation), "rev": rev])
    }

    // Метка снимается с операций и повторов; сервер помнит связи для «Отменить»
    func deleteTag(_ book: Book, _ id: String) async throws -> Int64 {
        struct Deleted: Decodable { let rev: Int64 }
        let reply = try await request("/books/" + uuid(book.id) + "/tags/" + uuid(id) + "?undo=1", method: "DELETE")
        return try JSONDecoder().decode(Deleted.self, from: reply.body).rev
    }

    func restoreTag(_ book: Book, _ id: String, rev: Int64) async throws {
        _ = try await request("/books/" + uuid(book.id) + "/tags/" + uuid(id) + "/restore", method: "POST", body: ["rev": rev])
    }

    func applyBase(_ book: Book) async throws {
        guard book.items.isEmpty else { throw invalid }
        _ = try await request("/books/" + uuid(book.id) + "/templates/base/apply", method: "POST", body: [:])
    }

    // Новая операция или правка. В правке уходят только измененные поля: при «Эту и следующие»
    // в шаблон повтора попадает лишь то, что поменяли сейчас (как в вебе)
    func write(_ book: Book, _ change: Change) async throws {
        let row = change.entry
        let prefix = try "/books/" + uuid(book.id)
        let path = prefix + "/operations"
        let id = try uuid(row.id)
        if let rule = change.dropRepeat {
            try await deleteRepeat(book, rule)
            return
        }
        if change.delete {
            _ = try await delete(book, row)
            return
        }
        guard row.valid(in: book.active) else { throw invalid }
        for tag in change.tags where row.tagIds.contains(tag.id) {
            var fields: [String: Any] = ["id": try uuid(tag.id), "name": tag.name]
            if let item = tag.itemId { fields["itemId"] = try uuid(item) }
            _ = try await request(prefix + "/tags", method: "POST", body: fields)
        }
        if let target = change.settle { return try await settle(book, row, target) }
        if change.edit, let before = change.before {
            var body: [String: Any] = [:]
            if row.sourceId != before.sourceId { body["sourceId"] = row.sourceId }
            if row.targetId != before.targetId { body["targetId"] = row.targetId }
            if row.amount != before.amount { body["amount"] = row.amount }
            if row.date != before.date { body["date"] = row.date }
            if row.note != before.note { body["note"] = row.note }
            if row.targetAmount != before.targetAmount { body["targetAmount"] = row.targetAmount.map { $0 as Any } ?? NSNull() }
            if row.tagIds != before.tagIds { body["tagIds"] = row.tagIds }
            if row.who != before.who || row.whoKind != before.whoKind {
                body["who"] = row.who.map { $0 as Any } ?? NSNull()
                body["whoKind"] = row.whoKind.map { $0 as Any } ?? NSNull()
            }
            if row.forId != before.forId { body["forId"] = try row.forId.map { try uuid($0) as Any } ?? NSNull() }
            // Поменяли повтор — это про следующие: scope не нужен, сервер меняет и шаблон
            if change.repeatChanged { body["repeat"] = change.repeatRule.map(repeatJSON) ?? NSNull() }
            else if book.inRepeat(before) { body["scope"] = change.scope }
            guard !body.isEmpty, Set(body.keys) != ["scope"] else { return }
            _ = try await request(path + "/" + id, method: "PATCH", body: body)
        } else {
            var body: [String: Any] = ["id": id, "amount": row.amount, "sourceId": row.sourceId, "targetId": row.targetId,
                                       "date": row.date, "note": row.note, "tagIds": row.tagIds]
            body["targetAmount"] = row.targetAmount.map { $0 as Any } ?? NSNull()
            if let who = row.who {
                body["who"] = who
                body["whoKind"] = row.whoKind.map { $0 as Any } ?? NSNull()
            }
            if let forId = row.forId { body["forId"] = try uuid(forId) }
            // Не платеж по графику (досрочно, с экрана счета): дату напоминания не закрывает
            if change.settled { body["keepReminders"] = true }
            if let rule = change.repeatRule { body["repeat"] = repeatJSON(rule) }
            _ = try await request(path, method: "POST", body: body)
        }
    }

    // Удаление с «Отменить»: rev нужен, чтобы вернуть ту же операцию
    func delete(_ book: Book, _ entry: Entry) async throws -> Int64 {
        struct Deleted: Decodable { let rev: Int64 }
        let reply = try await request("/books/" + uuid(book.id) + "/operations/" + uuid(entry.id) + "?undo=1", method: "DELETE")
        return try JSONDecoder().decode(Deleted.self, from: reply.body).rev
    }

    func restore(_ book: Book, _ id: String, rev: Int64) async throws {
        _ = try await request("/books/" + uuid(book.id) + "/operations/" + uuid(id) + "/restore", method: "POST", body: ["rev": rev])
    }

    // «Удалить повтор»: прошлые операции остаются в ленте
    func deleteRepeat(_ book: Book, _ id: String) async throws {
        _ = try await request("/books/" + uuid(book.id) + "/repeats/" + uuid(id), method: "DELETE")
    }
}

func repeatJSON(_ rule: Schedule) -> [String: Any] {
    var json: [String: Any] = ["unit": rule.unit, "every": rule.every, "mode": "operation", "before": 0]
    json["until"] = rule.until.flatMap { $0.isEmpty ? nil : $0 } ?? NSNull()
    if rule.unit == "week", let days = rule.days, !days.isEmpty { json["days"] = days }
    if rule.unit == "month" || rule.unit == "year", let anchor = rule.anchor, !anchor.isEmpty { json["anchor"] = anchor }
    return json
}


enum CatalogChange {
    case currency(String)
    case tag(String, String, Bool)
    case archive(Item)
    case budget(String, Int64)
    case item(ItemEdit)
    case bindTag(String, String?)
}

// Окно статьи: create — новая; terms — проценты и условия счета, только если их меняли
struct ItemEdit {
    var id: String, kind: Kind, name: String, create: Bool, amount: Int64 = 0, currency = "RUB"
    var included = true, type = "current", icon: String, color: String? = nil
    var terms: (interest: [String: Any]?, terms: [String: Any]?)? = nil
    // Подсказка помощнику: nil — не менялась; записи памяти — только разница
    var hint: String? = nil
    var memories: (save: [MemoryEntry], forget: [String])? = nil
    // Операция открытия нового вклада или кредита: «Откуда деньги»
    var move: Entry? = nil
}

func catalogAmount(_ raw: String, signed: Bool) -> Int64? {
    let negative = signed && raw.hasPrefix("-")
    let text = negative ? String(raw.dropFirst()) : raw
    if text.range(of: "^0{1,9}([.,]0{0,2})?$", options: .regularExpression) != nil { return 0 }
    guard let value = cents(text) else { return nil }
    return negative ? -value : value
}
