import SwiftUI

struct AccountTools: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let assistant: () -> Void
    let add: () -> Void
    @State private var member: Member?
    @State private var selected = ""
    @State private var applying = false

    private func preference(_ name: String, _ current: Bool) -> Binding<Bool> {
        Binding(get: { current }, set: { value in
            session.modify { api, _ in
                if name == "center" { try await api.preference(name, value ? "assistant" : "add") }
                else { try await api.preference(name, value) }
            }
        })
    }

    var body: some View {
        VStack(spacing: 16) {
            Button(tr("profile.title")) {
                session.fetch({ try await $0.member() }) { member = $0 }
            }
            Button(tr("nav.assistant"), action: assistant)
            Button(tr("nav.addOperation"), action: add)
            Picker(tr("settings.period"), selection: Binding(get: { book.defaultStep }, set: { step in
                session.modify { api, _ in try await api.preference("period", step.rawValue) }
            })) {
                ForEach([Step.week, .month, .year], id: \.self) { step in
                    Text(tr("period.step." + step.rawValue)).tag(step)
                }
            }
            Toggle(tr("settings.centerAssistant"), isOn: preference("center", book.useAssistant))
            Toggle(tr("plans.inFeed"), isOn: preference("plannedInFeed", book.plannedInFeed))
            Toggle(tr("settings.colorOver"), isOn: preference("colorOverspend", book.colorOver))
            DisclosureGroup(tr("settings.templates")) {
                ForEach(["base", "family", "student", "business", "full"], id: \.self) { key in
                    Button(tr("templates." + key + ".name")) { selected = key; applying = true }.padding(8)
                }
            }
            DisclosureGroup(tr("app.export")) {
                ExportButton(session: session, book: book, format: "csv").padding(8)
                ExportButton(session: session, book: book, format: "json").padding(8)
            }
        }.padding()
        .sheet(isPresented: Binding(get: { member != nil }, set: { if !$0 { member = nil } })) {
            if let member { Profile(session: session, member: member).modifier(SessionStatus(session: session)) }
        }
        .confirmationDialog(tr("templates." + selected + ".name"), isPresented: $applying, titleVisibility: .visible) {
            Button(tr("templates.apply")) { session.modify { api, current in try await api.template(current, key: selected) } }
            Button(tr("common.cancel"), role: .cancel) {}
        } message: { Text(tr("templates.applyNote")) }
    }
}

private struct Profile: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var session: MobileSession
    let member: Member
    @State private var name: String
    @State private var login: String
    @State private var password = ""
    @State private var next = ""
    @State private var repeated = ""
    @State private var changing = false

    init(session: MobileSession, member: Member) {
        self.session = session
        self.member = member
        _name = State(initialValue: member.name)
        _login = State(initialValue: member.login)
    }

    private var valid: Bool {
        if changing { return !password.isEmpty && !next.isEmpty && next == repeated }
        return !name.isEmpty && !login.isEmpty && name.utf16.count <= 200 && login.utf16.count <= 64 &&
            (login == member.login || !password.isEmpty)
    }

    var body: some View {
        NavigationStack {
            Form {
                if !changing {
                    TextField(tr("mobile.profileName"), text: $name)
                    TextField(tr("auth.login"), text: $login).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                if changing || login != member.login { SecureField(tr("profile.currentPassword"), text: $password) }
                if changing {
                    SecureField(tr("auth.newPassword"), text: $next)
                    SecureField(tr("password.repeat"), text: $repeated)
                } else { Button(tr("auth.changePassword")) { changing = true; password = "" } }
                Button(tr("common.save")) {
                    session.fetch({ api in
                        if changing { try await api.changePassword(password, next) }
                        else { try await api.profile(name, login: login, original: member.login, password: password) }
                    }) { _ in dismiss(); session.notice = changing ? "profile.passwordChanged" : "profile.saved" }
                }.disabled(!valid)
            }
            .navigationTitle(tr("profile.title"))
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(tr("common.cancel")) { dismiss() } } }
        }.interactiveDismissDisabled(session.busy)
    }
}
