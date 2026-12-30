import SwiftUI

@MainActor
final class MobileSession: ObservableObject {
    @Published private(set) var step = AuthStep.login
    @Published private(set) var setupKey: String?
    @Published private(set) var book: Book?
    @Published private(set) var busy = false
    @Published var notice: String?
    // Островок снизу: «Операция удалена · Отменить» и другие короткие сообщения
    @Published var toast: Toast?
    private var api = API()
    @Published var rememberLogin = false
    @Published private(set) var chat = ChatPage()
    private var pending: [ChatRow] = []

    init() {
        guard let saved = SessionVault.read() else { return }
        run { [self] in
            do { try await api.resume(saved) }
            catch { SessionVault.remove(); throw APIFailure(key: "mobile.sessionError") }
            rememberLogin = true
            step = .ready
            book = try await api.load()
        }
    }

    private func forget() {
        chat = ChatPage()
        pending = []
        rememberLogin = false
        SessionVault.remove()
    }

    func select(_ next: AuthStep) {
        api = API()
        step = next
        setupKey = nil
        notice = nil
    }

    private func run(_ work: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            do { try await work() }
            catch let error as APIFailure {
                if ["app.sessionEnded", "errors.auth.login_token_invalid"].contains(error.key) {
                    book = nil
                    forget()
                    select(.login)
                }
                notice = tr(error.key) == error.key ? "auth.genericError" : error.key
            } catch is URLError { notice = "app.noServer" }
            catch { notice = "auth.genericError" }
        }
    }

    func signIn(login: String, password: String, code: String) {
        run { [self] in
            let previous = step
            (step, setupKey) = try await api.authenticate(step, login: login, password: password, code: code)
            if previous == .reset { notice = "auth.passwordChanged" }
            if step == .ready {
                if rememberLogin {
                    do { try SessionVault.save(await api.credentials()) }
                    catch { notice = "mobile.sessionError" }
                }
                book = try await api.load()
            }
        }
    }

    private func saveDemo(_ journal: [Entry]) throws {
        UserDefaults.standard.set(try JSONEncoder().encode(journal), forKey: "demo-v1")
        book = Book(items: demoItems, entries: journal)
    }

    func demo(reset: Bool = false) {
        select(.login)
        do {
            if !reset, let saved = UserDefaults.standard.data(forKey: "demo-v1") {
                try saveDemo(JSONDecoder().decode([Entry].self, from: saved))
            } else { try saveDemo(demoEntries(Dates.day())) }
        } catch { notice = "auth.genericError" }
    }

    func logout() {
        run { [self] in
            if step == .ready { forget() }
            book = nil
            step = .login
            setupKey = nil
            try await api.logout()
        }
    }

    func refresh() {
        run { [self] in
            book = try await api.load(book?.id)
            notice = "app.updated"
        }
    }

    private func reloadAfterWrite(_ id: String) async throws {
        do { book = try await api.load(id) }
        catch { book = nil; throw error }
    }

    func update(_ change: CatalogChange, done: @escaping () -> Void) {
        guard let current = book, !current.demo else { return }
        run { [self] in
            try await api.update(current, change)
            done()
            try await reloadAfterWrite(current.id)
        }
    }

    // Несколько правок одним окном: имя метки и ее статья
    func updateAll(_ changes: [CatalogChange], done: @escaping () -> Void) {
        guard let current = book, !current.demo else { return }
        run { [self] in
            for change in changes { try await api.update(current, change) }
            done()
            if !changes.isEmpty { try await reloadAfterWrite(current.id) }
        }
    }

    func applyBase() {
        guard let current = book else { return }
        run { [self] in
            try await api.applyBase(current)
            try await reloadAfterWrite(current.id)
        }
    }

    func fetch<T>(_ work: @escaping (API) async throws -> T, then: @escaping (T) -> Void) {
        guard book?.demo == false else { return }
        run { [self] in then(try await work(api)) }
    }

    func modify(_ work: @escaping (API, Book) async throws -> Void, then: @escaping () -> Void = {}) {
        guard let current = book, !current.demo else { return }
        run { [self] in
            try await work(api, current)
            then()
            try await reloadAfterWrite(current.id)
        }
    }

    func loadChat(older: Bool = false) {
        guard book?.demo == false else { return }
        run { [self] in
            if !pending.isEmpty {
                try await api.saveChat(pending)
                pending = []
                chat.pending = false
            }
            let first = older ? chat.rows.first : nil
            let page = try await api.chatPage(before: first)
            if first == nil { chat = page }
            else {
                let ids = Set(chat.rows.map(\.id))
                chat.rows.insert(contentsOf: page.rows.filter { !ids.contains($0.id) }, at: 0)
                chat.more = page.more
            }
        }
    }

    func talk(_ command: ChatCommand, accepted: @escaping () -> Void = {}) {
        guard let current = book, !current.demo, pending.isEmpty else { return }
        run { [self] in
            let changes = try await api.talk(current, chat.rows, command)
            for item in changes {
                if let index = chat.rows.firstIndex(where: { $0.id == item.id }) { chat.rows[index] = item }
                else { chat.rows.append(item) }
            }
            pending = changes
            chat.pending = true
            accepted()
            do {
                try await api.saveChat(changes)
                pending = []
                chat.pending = false
            } catch let error as APIFailure where error.key == "app.sessionEnded" { throw error }
            catch { notice = "mobile.chatPending" }
            try await reloadAfterWrite(current.id)
        }
    }

    func mutate(_ change: Change, done: @escaping () -> Void) {
        guard let current = book else { return }
        run { [self] in
            let entry = change.entry
            // В демо повторов нет: удалить повтор можно только в рабочей книге
            if current.demo && change.dropRepeat == nil {
                var rows = current.entries
                if change.delete { rows.removeAll { $0.id == entry.id } }
                else if change.edit {
                    guard let index = rows.firstIndex(where: { $0.id == entry.id }) else { return }
                    rows[index] = entry
                } else { rows.append(entry) }
                try saveDemo(rows)
            } else { try await api.write(current, change) }
            done()
            if change.dropRepeat != nil { toast = Toast(text: "app.repeatDeleted") }
            else if change.delete { toast = Toast(text: "app.operationDeleted") }
            if !current.demo { try await reloadAfterWrite(current.id) }
        }
    }

    // Свайп в ленте: удалить сразу, «Отменить» возвращает ту же операцию с ее повтором
    func remove(_ entry: Entry) {
        guard let current = book else { return }
        run { [self] in
            if current.demo {
                guard let index = current.entries.firstIndex(where: { $0.id == entry.id }) else { return }
                var rows = current.entries
                rows.remove(at: index)
                try saveDemo(rows)
                toast = Toast(text: "app.operationDeleted") { [weak self] in self?.restoreDemo(entry, at: index) }
                return
            }
            let rev = try await api.delete(current, entry)
            toast = Toast(text: "app.operationDeleted") { [weak self] in self?.restore(entry.id, rev: rev) }
            try await reloadAfterWrite(current.id)
        }
    }

    private func restoreDemo(_ entry: Entry, at index: Int) {
        guard let current = book, current.demo, !current.entries.contains(where: { $0.id == entry.id }) else { return }
        var rows = current.entries
        rows.insert(entry, at: min(index, rows.count))
        do {
            try saveDemo(rows)
            toast = Toast(text: "app.operationRestored")
        } catch { notice = "auth.genericError" }
    }

    private func restore(_ id: String, rev: Int64) {
        guard let current = book else { return }
        run { [self] in
            try await api.restore(current, id, rev: rev)
            toast = Toast(text: "app.operationRestored")
            try await reloadAfterWrite(current.id)
        }
    }

    // «Удалить» статью: она уходит с главной в архив, история операций остается. Возврат — из архива
    func archive(_ item: Item, done: @escaping () -> Void) {
        update(.archive(item)) { [weak self] in
            done()
            self?.toast = item.archived
                ? Toast(text: "archive.restored", plain: tr("archive.restored").replacingOccurrences(of: "{{name}}", with: item.title))
                : Toast(text: "app.removedFromHome")
        }
    }

    // Повтор после обрыва связи — с тем же идентификатором операции, сервер не запишет перенос дважды
    private var closing: (account: String, target: String, operation: String)?

    // Непустой счет: остаток или долг сегодня уходит на target, счет — в архив; уже в архиве — только остаток
    func closeAccount(_ account: Item, to target: Item, done: @escaping () -> Void) {
        guard let current = book, !current.demo else { return }
        let rest = restOf(current, account)
        let operation = closing.flatMap { $0.account == account.id && $0.target == target.id ? $0.operation : nil }
            ?? UUID().uuidString.lowercased()
        closing = (account.id, target.id, operation)
        let note = tr(account.archived ? "archive.note" : "remainder.note").replacingOccurrences(of: "{{name}}", with: account.title)
        run { [self] in
            let rev = try await api.close(current, account: account.id, target: target.id, operation: operation, rest: rest,
                                          date: Dates.day(), note: note)
            closing = nil
            done()
            toast = Toast(text: account.archived ? "archive.zeroed" : rest > 0 ? "remainder.done" : "remainder.doneDebt") { [weak self] in
                self?.undoClose(account.id, operation: operation, rev: rev)
            }
            try await reloadAfterWrite(current.id)
        }
    }

    private func undoClose(_ account: String, operation: String, rev: Int64) {
        guard let current = book else { return }
        run { [self] in
            try await api.undoClose(current, account: account, operation: operation, rev: rev)
            toast = Toast(text: "remainder.undone")
            try await reloadAfterWrite(current.id)
        }
    }

    // Метка снимается с операций; «Отменить» возвращает ее на те же операции и повторы
    func removeTag(_ id: String, count: Int, done: @escaping () -> Void) {
        guard let current = book, !current.demo else { return }
        run { [self] in
            let rev = try await api.deleteTag(current, id)
            done()
            toast = Toast(text: "tags.deleted", plain: plural("tags.deleted", count)) { [weak self] in self?.restoreTag(id, rev: rev) }
            try await reloadAfterWrite(current.id)
        }
    }

    private func restoreTag(_ id: String, rev: Int64) {
        guard let current = book else { return }
        run { [self] in
            try await api.restoreTag(current, id, rev: rev)
            toast = Toast(text: "tags.restored")
            try await reloadAfterWrite(current.id)
        }
    }

    // «Удалить только повтор» из ленты: операция остается
    func dropRepeat(_ entry: Entry) {
        guard let id = entry.repeatRuleId else { return }
        modify({ api, current in try await api.deleteRepeat(current, id) }) { [weak self] in
            self?.toast = Toast(text: "app.repeatDeleted")
        }
    }
}

// text — ключ перевода; plain — уже готовый текст с именем или числом
struct Toast: Identifiable {
    let id = UUID()
    let text: String
    var plain: String? = nil
    var undo: (@MainActor () -> Void)? = nil
}

struct AccountRoot: View {
    @StateObject private var session = MobileSession()
    var body: some View {
        Group {
            if let book = session.book {
                Dashboard(session: session, book: book).id(book.id)
            } else { SignIn(session: session) }
        }
        .tint(Ink.accent)
        .modifier(SessionStatus(session: session))
    }
}

struct SessionStatus: ViewModifier {
    @ObservedObject var session: MobileSession
    func body(content: Content) -> some View {
        content.disabled(session.busy).overlay {
            if session.busy { ProgressView().padding().background(Ink.surface, in: Capsule()) }
        }
        .alert(tr(session.notice ?? "auth.genericError"), isPresented: Binding(
            get: { session.notice != nil }, set: { if !$0 { session.notice = nil } }
        )) { Button(tr("common.close")) { session.notice = nil } }
    }
}

private struct SignIn: View {
    @ObservedObject var session: MobileSession
    @State private var login = ""
    @State private var password = ""
    @State private var confirmation = ""
    @State private var code = ""

    var body: some View {
        let step = session.step
        let creating = step == .register || step == .reset
        VStack(alignment: .leading) {
            Text("Evercoin").font(.title).foregroundStyle(Ink.accentFg).padding(24)
            ScrollView {
                VStack(spacing: 16) {
                    if step == .ready {
                        Button(tr("settings.sync"), action: session.refresh)
                        Button(tr("lock.signOut"), action: session.logout)
                    } else {
                        if step != .totp {
                            TextField(tr("auth.login"), text: $login).textContentType(.username)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                            SecureField(tr(creating ? "auth.newPassword" : "auth.password"), text: $password)
                                .textContentType(creating ? .newPassword : .password)
                            if creating { SecureField(tr("password.repeat"), text: $confirmation) }
                        }
                        if let key = session.setupKey {
                            Text(tr("auth.connectTotp"))
                            Text(key).font(.body.monospaced()).privacySensitive()
                        }
                        if step == .totp {
                            SecureField(tr("auth.totpCode"), text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode)
                        } else if creating {
                            TextField(tr(step == .register ? "auth.inviteCode" : "auth.resetCode"), text: $code)
                                .textInputAutocapitalization(.characters).autocorrectionDisabled()
                        }
                        if step == .login || step == .register {
                            Toggle(tr("mobile.session"), isOn: $session.rememberLogin)
                        }
                        Button {
                            if creating && password != confirmation { session.notice = "password.mismatch" }
                            else { session.signIn(login: login, password: password, code: code) }
                        } label: {
                            Text(tr(step == .register ? "auth.createAccount" : step == .reset ? "auth.changePassword" : "auth.signIn"))
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }.buttonStyle(.borderedProminent)
                        .disabled((step != .totp && (login.isEmpty || password.isEmpty)) || (step != .login && code.isEmpty))
                        if step == .login {
                            Button(tr("auth.haveInvite")) { session.select(.register) }
                            Button(tr("auth.forgot")) { session.select(.reset) }
                            Button(tr("auth.viewDemo")) { session.demo() }.buttonStyle(.bordered)
                        } else { Button(tr("common.back")) { session.select(.login) } }
                    }
                }.textFieldStyle(.roundedBorder).controlSize(.large).padding(22)
            }.frame(maxWidth: .infinity)
                .background(Ink.surface, in: UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24))
        }.background(Ink.accent.ignoresSafeArea())
            .onChange(of: session.step) { _, _ in password = ""; code = ""; confirmation = "" }
    }
}
