import SwiftUI

// Окно страницы «Доступ»: одно на странице, код — после выполненного действия
private enum AccessSheet: Identifiable {
    case invite, member(Teammate), invitation(Invitation), rename(Teammate), code(IssuedCode)
    var id: String {
        switch self {
        case .invite: return "invite"
        case let .member(one): return "member-\(one.id)"
        case let .invitation(one): return "invitation-\(one.id)"
        case let .rename(one): return "rename-\(one.id)"
        case let .code(one): return "code-" + one.code
        }
    }
}

private func until(_ date: String) -> String { tr("people.until").replacingOccurrences(of: "{{date}}", with: dayMonth(date)) }

// Настройки → «Доступ» для администратора, как страница access в Settings.tsx:
// участники и приглашения с сервера, после каждого изменения — список заново
struct AccessPage: View {
    @ObservedObject var session: MobileSession
    @State private var people: People?
    @State private var me: Int64 = 0
    @State private var sheet: AccessSheet?

    var body: some View {
        List {
            if let people {
                members(people)
                invites(people)
                Section {
                    Button(tr("access.invite")) { sheet = .invite }
                } footer: { Text(tr("access.note")) }
            }
        }
        .navigationTitle(tr("access.title"))
        .task { load() }
        .sheet(item: $sheet) { current in content(current) }
    }

    private func load() {
        session.fetch({ api -> (Int64, People) in
            let me = try await api.json("/me")
            let list = try await api.people()
            return ((me["id"] as? NSNumber)?.int64Value ?? 0, list)
        }) { result in
            me = result.0
            people = result.1
        }
    }

    private func members(_ people: People) -> some View {
        Section(tr("access.members")) {
            ForEach(people.members) { member in
                let login = member.blocked ? tr("access.loginClosed").replacingOccurrences(of: "{{login}}", with: member.login) : member.login
                let badge = member.admin ? tr("access.admin") : ""
                // Свои имя, логин и пароль — в «Профиль»
                if member.id == me {
                    LabeledContent { Text(badge) } label: { SettingText(member.name, login) }
                } else {
                    Button { sheet = .member(member) } label: { row(SettingText(member.name, login), value: badge) }
                }
            }
        }
    }

    @ViewBuilder private func invites(_ people: People) -> some View {
        if !people.invites.isEmpty {
            Section(tr("access.invites")) {
                ForEach(people.invites) { invite in
                    Button { sheet = .invitation(invite) } label: {
                        row(SettingText(invite.name, tr("access.loginCode").replacingOccurrences(of: "{{login}}", with: invite.login)
                            .replacingOccurrences(of: "{{until}}", with: until(invite.until))))
                    }
                }
            }
        }
    }

    @ViewBuilder private func content(_ current: AccessSheet) -> some View {
        switch current {
        case .invite: InviteSheet(people: people ?? People(members: [], invites: []), act: run)
        case let .member(one): MemberSheet(member: one, rename: { sheet = .rename(one) }, act: run)
        case let .invitation(one): InvitationSheet(invite: one, act: run)
        case let .rename(one): RenameSheet(people: people ?? People(members: [], invites: []), member: one, act: run)
        case let .code(one): CodeSheet(issued: one)
        }
    }

    private func run(_ action: AccessAction) {
        sheet = nil
        session.fetch({ api -> (IssuedCode?, People) in
            let code = try await api.perform(action)
            let list = try await api.people()
            return (code, list)
        }) { result in
            people = result.1
            if let code = result.0 { sheet = .code(code) }
            if let text = told(action) { session.toast = Toast(text: "common.saved", plain: text) }
        }
    }

    private func told(_ action: AccessAction) -> String? {
        switch action {
        case let .revoke(invite): return tr("access.revoked").replacingOccurrences(of: "{{name}}", with: invite.name)
        case let .block(member, blocked):
            return tr(blocked ? "access.closed" : "access.opened").replacingOccurrences(of: "{{name}}", with: member.name)
        case let .rename(member, name, login):
            return login != member.login ? tr("access.renamedLogin").replacingOccurrences(of: "{{login}}", with: login)
                : tr("access.renamed").replacingOccurrences(of: "{{name}}", with: name)
        case let .remove(member): return tr("access.deleted").replacingOccurrences(of: "{{name}}", with: member.name)
        default: return nil
        }
    }
}

// Шапка окна: имя, внизу — кнопка закрыть
private struct AccessForm<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    @ViewBuilder let content: () -> Content

    var body: some View {
        NavigationStack {
            Form { content() }
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(tr("common.cancel")) { dismiss() } } }
        }
    }
}

private struct MemberSheet: View {
    let member: Teammate
    let rename: () -> Void
    let act: (AccessAction) -> Void
    @State private var deleting = false

    var body: some View {
        AccessForm(title: member.name) {
            Section {
                Button { rename() } label: { row(SettingText(tr("access.rename"), tr("access.renameHint"))) }
                Button { act(.reset(member)) } label: { row(SettingText(tr("access.resetCode"), tr("access.resetHint"))) }
                Button { act(.block(member, !member.blocked)) } label: {
                    row(SettingText(tr(member.blocked ? "access.open" : "access.close"),
                                    tr(member.blocked ? "access.canSignIn" : "access.closeHint")))
                }
                Button(tr("access.deleteMember"), role: .destructive) { deleting = true }
            } header: {
                Text(tr("auth.login") + " " + member.login + " · " + tr("access.since").replacingOccurrences(of: "{{date}}", with: dayMonth(member.since)))
                    .textCase(nil)
            }
        }
        .presentationDetents([.medium, .large])
        .alert(tr("access.deleteQ").replacingOccurrences(of: "{{name}}", with: member.name), isPresented: $deleting) {
            Button(tr("common.delete"), role: .destructive) { act(.remove(member)) }
            Button(tr("common.cancel"), role: .cancel) {}
        } message: { Text(tr("access.deleteLead") + " " + member.login + " " + tr("access.deleteRest")) }
    }
}

private struct InvitationSheet: View {
    let invite: Invitation
    let act: (AccessAction) -> Void

    var body: some View {
        AccessForm(title: invite.name) {
            Section {
                Button { act(.renew(invite)) } label: { row(SettingText(tr("access.newInviteCode"), tr("access.oldStops"))) }
                Button(tr("access.revoke"), role: .destructive) { act(.revoke(invite)) }
            } header: {
                Text(tr("auth.login") + " " + invite.login + " · " + tr("access.invitation").replacingOccurrences(of: "{{until}}", with: until(invite.until)))
                    .textCase(nil)
            }
        }
        .presentationDetents([.medium])
    }
}

// Логин: строчные латинские буквы, без исправлений клавиатуры; занятый — красным под полем
private func loginSection(_ login: Binding<String>, taken: Bool, note: String) -> some View {
    Section {
        TextField(tr("auth.login"), text: login, prompt: Text(tr("access.loginPlaceholder")))
            .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.asciiCapable)
    } footer: {
        VStack(alignment: .leading, spacing: 6) {
            Text(tr(taken ? "errors.admin.login_taken" : "access.loginHint")).foregroundStyle(taken ? Ink.expenseInk : Ink.fg2)
            Text(note)
        }
    }
}

private struct InviteSheet: View {
    let people: People
    let act: (AccessAction) -> Void
    @State private var name = ""
    @State private var login = ""

    var body: some View {
        let clean = login.trimmingCharacters(in: .whitespaces).lowercased()
        let taken = people.taken(clean)
        AccessForm(title: tr("access.invite")) {
            Section { TextField(tr("access.name"), text: $name, prompt: Text(tr("access.namePlaceholder"))) }
            loginSection($login, taken: taken, note: tr("access.inviteNote"))
            Button(tr("access.createCode")) { act(.create(name: cleanName(name), login: clean)) }
                .disabled(cleanName(name).isEmpty || !loginOk(clean) || taken)
        }
    }
}

private struct RenameSheet: View {
    let people: People
    let member: Teammate
    let act: (AccessAction) -> Void
    @State private var name: String
    @State private var login: String

    init(people: People, member: Teammate, act: @escaping (AccessAction) -> Void) {
        self.people = people
        self.member = member
        self.act = act
        _name = State(initialValue: member.name)
        _login = State(initialValue: member.login)
    }

    var body: some View {
        let clean = login.trimmingCharacters(in: .whitespaces).lowercased()
        let taken = people.taken(clean, except: member.login)
        let ok = !cleanName(name).isEmpty && cleanName(name).count <= 60 && loginOk(clean) && !taken
        AccessForm(title: tr("access.rename")) {
            Section { TextField(tr("access.name"), text: $name) }
            loginSection($login, taken: taken, note: tr("access.renameNote"))
            Button(tr("common.save")) { act(.rename(member, name: cleanName(name), login: clean)) }.disabled(!ok)
        }
    }
}

// Код приглашения или сброса: показывается один раз, копируется вместе с логином и адресом
private struct CodeSheet: View {
    @Environment(\.dismiss) private var dismiss
    let issued: IssuedCode
    @State private var copied = false

    private var message: String {
        tr(issued.invite ? "access.inviteMessage" : "access.resetMessage")
            .replacingOccurrences(of: "{{login}}", with: issued.login).replacingOccurrences(of: "{{code}}", with: issued.code)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(issued.name + " · " + tr("access.loginWord") + " " + issued.login).foregroundStyle(Ink.fg2)
                        Text(issued.code).font(.system(.title, design: .monospaced)).textSelection(.enabled)
                        Text(issued.invite ? tr("access.valid7Until").replacingOccurrences(of: "{{date}}", with: dayMonth(issued.until))
                             : tr("access.valid24")).font(.footnote).foregroundStyle(Ink.fg2)
                    }
                    Button(tr("access.copy")) {
                        copy(message, secret: true)
                        copied = true
                    }
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        if copied { Text(tr("access.copied")).foregroundStyle(Ink.positiveInk) }
                        Text(tr(issued.invite ? "access.passInvite" : "access.passReset") + " " + tr("access.once"))
                    }
                }
            }
            .navigationTitle(tr(issued.invite ? "auth.inviteCode" : "access.resetCode"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(tr("common.done")) { dismiss() } } }
        }
        .interactiveDismissDisabled()
    }
}

// ---------- расход помощника на ключах администратора, как AccountAi в Settings.tsx ----------

private var english: Bool { tr("mobile.lang") == "en" }

// «Декабрь»; nextMonth — «1 января», с какого дня снова работает исчерпанный лимит
private func monthName(_ back: Int = 0) -> String {
    let formatter = DateFormatter()
    formatter.locale = appLocale
    formatter.dateFormat = "LLLL"
    let date = Calendar.current.date(byAdding: .month, value: -back, to: Date()) ?? Date()
    let name = formatter.string(from: date)
    return name.prefix(1).uppercased() + name.dropFirst()
}
private func nextMonth() -> String {
    let today = Dates.day()
    return dayMonth(monthLater(String(today.prefix(8)) + "01", 1))
}

private func tokensText(_ count: Int64) -> String {
    count >= 1000 ? tr("ai.thousandTokens").replacingOccurrences(of: "{{count}}", with: String(Int((Double(count) / 1000).rounded())))
        : plural("ai.tokensCount", Int(count))
}
private func usageText(_ usage: AiUsage) -> String { tokensText(usage.used) + " · " + plural("ai.requestsCount", Int(usage.requests)) }

// Участники: расход на ключах администратора; pick — окно, где открыть ключи и задать лимит в месяц
struct TeamSpend: View {
    let team: [AiPerson]
    let pick: (AiPerson) -> Void

    var body: some View {
        Section {
            let total = AiUsage(costMicro: team.reduce(0) { $0 + $1.month.costMicro }, used: team.reduce(0) { $0 + $1.month.used },
                                requests: team.reduce(0) { $0 + $1.month.requests })
            LabeledContent {
                Text(usd(centsOf(total.costMicro), english: english))
            } label: { SettingText(tr("ai.allMembers").replacingOccurrences(of: "{{month}}", with: monthName()), usageText(total)) }
            ForEach(team) { person in line(person) }
        } header: { Text(tr("ai.spendOnYourKeys")) } footer: { Text(tr("ai.priceNote")) }
    }

    @ViewBuilder private func line(_ person: AiPerson) -> some View {
        let limit = centsOf(person.limitMicro)
        let status = !person.open ? tr("ai.keysClosed") : tokensText(person.month.used) + " · " + (limit > 0
            ? tr("ai.limitValue").replacingOccurrences(of: "{{sum}}", with: usd(limit, english: english, short: true)) : tr("ai.noLimitLower"))
        let value = person.open ? usd(centsOf(person.month.costMicro), english: english) : "—"
        if person.admin {
            LabeledContent { Text(value) } label: { SettingText(person.name + " · " + tr("ai.you"), status) }
        } else {
            Button { pick(person) } label: { row(SettingText(person.name, status), value: value) }
        }
    }
}

struct LimitSheet: View {
    @Environment(\.dismiss) private var dismiss
    let person: AiPerson
    let save: (Bool, Int64) -> Void
    @State private var open: Bool
    @State private var limit: Int64

    init(person: AiPerson, save: @escaping (Bool, Int64) -> Void) {
        self.person = person
        self.save = save
        _open = State(initialValue: person.open)
        _limit = State(initialValue: centsOf(person.limitMicro))
    }

    private var note: String {
        let whose = tr("ai.theAssistant")
        let cost = centsOf(person.month.costMicro)
        if !open { return tr("ai.noteClosed").replacingOccurrences(of: "{{whose}}", with: whose) }
        if limit > 0 && cost >= limit {
            return tr("ai.noteFull").replacingOccurrences(of: "{{whose}}", with: whose).replacingOccurrences(of: "{{date}}", with: nextMonth())
        }
        if limit > 0 {
            return tr("ai.noteLimit").replacingOccurrences(of: "{{whose}}", with: whose).replacingOccurrences(of: "{{date}}", with: nextMonth())
        }
        return tr("ai.noLimitHint")
    }

    var body: some View {
        NavigationStack {
            Form {
                Toggle(isOn: $open) { SettingText(tr("ai.yourKeys"), tr(open ? "ai.onYourKeys" : "ai.closed")) }
                Section(tr("ai.monthlyLimit")) {
                    Picker(tr("ai.monthlyLimit"), selection: $limit) {
                        ForEach(aiLimits, id: \.self) { value in
                            Text(value > 0 ? usd(value, english: english, short: true) : tr("ai.noLimit")).tag(value)
                        }
                    }.pickerStyle(.segmented).disabled(!open)
                }
                stats
            }
            .navigationTitle(person.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("common.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button(tr("common.save")) { save(open, limit * 10_000) } }
            }
        }
    }

    private var stats: some View {
        let cost = centsOf(person.month.costMicro)
        let plan = limit > 0 ? " " + tr("stats.ofPlan").replacingOccurrences(of: "{{plan}}", with: usd(limit, english: english, short: true)) : ""
        return Section {
            LabeledContent(tr("fact.spent"), value: usd(cost, english: english) + plan)
            LabeledContent(tr("ai.tokens"), value: tokensText(person.month.used))
            LabeledContent(tr("ai.requests"), value: String(person.month.requests))
            LabeledContent(monthName(1), value: usd(centsOf(person.previous.costMicro), english: english) + " · " + tokensText(person.previous.used))
        } header: { Text(monthName()) } footer: {
            Text(note).foregroundStyle(open && limit > 0 && cost >= limit ? Ink.expenseInk : Ink.fg2)
        }
    }
}

// Участник: открыты ли ему ключи администратора, сколько потрачено и какой лимит
struct SharedKeys: View {
    let admin: Fields

    var body: some View {
        let open = admin["open"] as? Bool ?? false
        let limit = centsOf((admin["limitMicro"] as? NSNumber)?.int64Value ?? 0)
        let spent = admin.child("spent")
        let usage = AiUsage(costMicro: (spent["costMicro"] as? NSNumber)?.int64Value ?? 0, used: (spent["tokens"] as? NSNumber)?.int64Value ?? 0,
                            requests: (spent["requests"] as? NSNumber)?.int64Value ?? 0)
        let month = english ? monthName() : monthName().lowercased()
        let key = !open ? "ai.closedOwnOnly" : (admin["available"] as? Bool ?? false) ? "ai.openMonth" : "ai.openNoAi"
        let status = tr(key).replacingOccurrences(of: "{{month}}", with: month)
        let cost = centsOf(usage.costMicro)
        return Section {
            if open {
                LabeledContent {
                    Text(usd(cost, english: english) + " " + (limit > 0
                        ? tr("stats.ofPlan").replacingOccurrences(of: "{{plan}}", with: usd(limit, english: english, short: true)) : tr("ai.noLimitLower")))
                } label: { SettingText(status, usageText(usage)) }
                if limit > 0 { ProgressView(value: min(1, Double(cost) / Double(limit))) }
            } else { Text(status) }
        } header: { Text(tr("ai.adminKeys")) } footer: {
            Text(tr("ai.ownKeyFirst").replacingOccurrences(of: "{{date}}", with: nextMonth()))
        }
    }
}
