import Foundation

// Администратор: участники, приглашения, коды и расход помощника на его ключах — как admin и ai.team в apps/web/src/api.ts

struct Teammate: Equatable, Identifiable {
    let id: Int64
    let name, login: String
    var admin = false
    var blocked = false
    var since = ""
}

struct Invitation: Equatable, Identifiable {
    let id: Int64
    let name, login, until: String
}

struct People: Equatable {
    var members: [Teammate]
    var invites: [Invitation]
    // Логин уже у участника или в приглашении; except — свой прежний при правке
    func taken(_ login: String, except: String? = nil) -> Bool {
        login != except && (members.contains { $0.login == login } || invites.contains { $0.login == login })
    }
}

// Код показывается один раз: приглашение на 7 дней (до until) или сброс пароля на 24 часа
struct IssuedCode: Equatable, Identifiable {
    let invite: Bool
    let name, login, code: String
    var until = ""
    var id: String { code }
}

// used — сколько токенов модели ушло
struct AiUsage: Equatable {
    var costMicro: Int64 = 0
    var used: Int64 = 0
    var requests: Int64 = 0
}

struct AiPerson: Equatable, Identifiable {
    let userId: Int64
    let name, login: String
    let admin, open: Bool
    let limitMicro: Int64
    let month: AiUsage
    var previous = AiUsage()
    var id: Int64 { userId }
}

// Что меняет администратор на странице «Доступ»
enum AccessAction: Equatable {
    case create(name: String, login: String)
    case renew(Invitation), revoke(Invitation)
    case reset(Teammate), block(Teammate, Bool), remove(Teammate)
    case rename(Teammate, name: String, login: String)
}

// Логин, как LOGIN_RE в Settings.tsx: латиница, цифры, точка, дефис и подчеркивание, от 3 до 32 знаков
func loginOk(_ login: String) -> Bool { login.range(of: "^[a-z0-9][a-z0-9._-]{2,31}$", options: .regularExpression) != nil }
func cleanName(_ name: String) -> String { name.split(whereSeparator: \.isWhitespace).joined(separator: " ") }

// Лимит в месяц на ключах администратора — в центах, 0 — без лимита. Сервер считает в микродолларах
let aiLimits: [Int64] = [100, 200, 500, 1000, 0]
func centsOf(_ micro: Int64) -> Int64 { Int64((Double(micro) / 10_000).rounded()) }

// «1,50 $» и «$1.50», как usd в Settings.tsx; short — круглая сумма без копеек
func usd(_ cents: Int64, english: Bool, short: Bool = false) -> String {
    let digits = short && cents % 100 == 0 ? 0 : 2
    let format = NumberFormatter()
    format.locale = Locale(identifier: english ? "en_US" : "ru_RU")
    format.numberStyle = .decimal
    format.minimumFractionDigits = digits
    format.maximumFractionDigits = digits
    let value = format.string(from: NSNumber(value: Double(cents) / 100)) ?? ""
    return english ? "$" + value : value + " $"
}

private func whole(_ fields: Fields, _ key: String) -> Int64 { (fields[key] as? NSNumber)?.int64Value ?? 0 }
func teammate(_ fields: Fields) -> Teammate {
    Teammate(id: whole(fields, "id"), name: fields.string("name"), login: fields.string("login"), admin: fields.string("role") == "admin",
             blocked: fields.string("status") == "blocked", since: String(fields.string("createdAt").prefix(10)))
}
func invitation(_ fields: Fields) -> Invitation {
    Invitation(id: whole(fields, "id"), name: fields.string("name"), login: fields.string("login"),
               until: String(fields.string("expiresAt").prefix(10)))
}
private func usage(_ fields: Fields) -> AiUsage {
    AiUsage(costMicro: whole(fields, "costMicro"), used: whole(fields, "tokens"), requests: whole(fields, "requests"))
}

extension API {
    func people() async throws -> People {
        let data = try await json("/admin/people")
        return People(members: data.rows("members").map(teammate), invites: data.rows("invites").map(invitation))
    }

    // Выполнить на сервере; код — для окна «показывается один раз»
    func perform(_ action: AccessAction) async throws -> IssuedCode? {
        func issued(_ data: Fields) -> IssuedCode {
            let invite = invitation(data.child("invite"))
            return IssuedCode(invite: true, name: invite.name, login: invite.login, code: data.string("code"), until: invite.until)
        }
        switch action {
        case let .create(name, login):
            return issued(try await json("/admin/invites", method: "POST", body: ["name": name, "login": login]))
        case let .renew(invite):
            return issued(try await json("/admin/invites/\(invite.id)/renew", method: "POST", body: [:]))
        case let .revoke(invite):
            _ = try await request("/admin/invites/\(invite.id)", method: "DELETE")
        case let .reset(member):
            let data = try await json("/admin/users/\(member.id)/reset-code", method: "POST", body: [:])
            return IssuedCode(invite: false, name: member.name, login: member.login, code: data.string("code"))
        case let .block(member, blocked):
            _ = try await request("/admin/users/\(member.id)/" + (blocked ? "block" : "unblock"), method: "POST", body: [:])
        case let .rename(member, name, login):
            _ = try await request("/admin/users/\(member.id)", method: "PATCH", body: ["name": name, "login": login])
        case let .remove(member):
            _ = try await request("/admin/users/\(member.id)", method: "DELETE")
        }
        return nil
    }

    // Расход на ключах администратора по людям за этот и прошлый месяц
    func team() async throws -> [AiPerson] {
        try await json("/admin/ai").rows("people").map {
            AiPerson(userId: whole($0, "userId"), name: $0.string("name"), login: $0.string("login"), admin: $0["admin"] as? Bool ?? false,
                     open: $0["open"] as? Bool ?? false, limitMicro: whole($0, "limitMicro"), month: usage($0.child("month")),
                     previous: usage($0.child("previous")))
        }
    }

    func aiAccess(_ userId: Int64, open: Bool, limitMicro: Int64) async throws {
        _ = try await request("/admin/ai/users/\(userId)", method: "PUT", body: ["open": open, "limitMicro": NSNumber(value: limitMicro)])
    }

    // Администратор ли вошедший — для строки «Доступ» в настройках
    func isAdmin() async throws -> Bool { try await json("/me").string("role") == "admin" }
}
