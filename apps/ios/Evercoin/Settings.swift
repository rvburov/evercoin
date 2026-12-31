import SwiftUI

// Профиль: имя, логин и смена пароля
struct Profile: View {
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
