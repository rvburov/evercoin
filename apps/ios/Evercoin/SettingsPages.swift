import SwiftUI
import UniformTypeIdentifiers

func providerName(_ id: String) -> String {
    ["deepseek": "DeepSeek", "openai": "ChatGPT", "anthropic": "Claude", "google": "Gemini"][id] ?? id
}

// Ключ — только на устройстве и ненадолго: не уходит на другие устройства и стирается через две минуты
func copy(_ text: String, secret: Bool) {
    if secret {
        UIPasteboard.general.setItems([[UTType.plainText.identifier: text]],
                                      options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)])
    } else { UIPasteboard.general.string = text }
}

// Вкладка «Настройки»: свой стек страниц. go — на другую вкладку или в правку главной, reset — «Восстановить демо»
struct SettingsTab: View {
    @ObservedObject var session: MobileSession
    let book: Book
    @Binding var start: String?
    let go: (String) -> Void
    // Окно строки «Запланировано»: (строка, вид) или (nil, вид) для новой
    var plan: (Plan?, String) -> Void = { _, _ in }
    let reset: () -> Void
    @State private var path: [String] = []
    @State private var request: CatalogRequest?

    var body: some View {
        NavigationStack(path: $path) {
            SettingsHome(session: session, book: book, request: $request, go: go, reset: reset) { path.append($0) }
                .navigationDestination(for: String.self) { page in
                    let current = session.book ?? book
                    Group {
                        switch page {
                        case "assistant": AssistantPage(session: session, book: current) { path.append($0) }
                        case "memory": MemoryPage(session: session)
                        case "sms": SmsPage(session: session) { path.append($0) }
                        case "help": HelpPage(book: current, go: go) { path.append($0) }
                        case "passcode": PasscodePage(session: session)
                        case "access": AccessPage(session: session)
                        case "archive":
                            List { ArchiveList(book: current) { request = .archived($0) } }.navigationTitle(tr("archive.title"))
                        case "tags":
                            List {
                                Button("+ " + tr("tags.edit")) { request = .newTag }
                                TagList(book: current) { request = .tag($0) }
                            }.navigationTitle(tr("settings.tags"))
                        case "recurring":
                            // Проценты и платеж открывают свой счет — там их условия
                            ScrollView { PlanPage(book: current, open: plan) { request = .item(.account, $0) } }
                                .navigationTitle(tr("plans.all"))
                        default:
                            if page.hasPrefix("connect") {
                                ConnectPage(session: session, preset: page.components(separatedBy: ":").dropFirst().first ?? "") {
                                    path = Array(path.prefix { $0 != page && !$0.hasPrefix("key:") })
                                }
                            } else if page.hasPrefix("key:") {
                                KeyPage(session: session, provider: String(page.dropFirst(4)), open: { path.append($0) }) {
                                    path.removeLast()
                                }
                            } else if page.hasPrefix("sms:") { SmsGuide(kind: String(page.dropFirst(4))) }
                        }
                    }
                    .safeAreaInset(edge: .bottom) { Color.clear.frame(height: 84) }
                }
        }
        .onChange(of: start, initial: true) { _, page in
            guard let page else { return }
            start = nil
            path = page == "memory" ? ["assistant", "memory"] : [page]
        }
        // Одно место для окон каталога: видно с любой страницы стека
        .background { Catalog(session: session, book: session.book ?? book, request: $request) }
    }
}

private struct SettingsHome: View {
    @ObservedObject var session: MobileSession
    let book: Book
    @Binding var request: CatalogRequest?
    let go: (String) -> Void
    let reset: () -> Void
    let open: (String) -> Void
    @State private var member: Member?
    // Администратору — строка «Доступ»: участники, приглашения и коды
    @State private var admin = false
    @State private var templates = false
    @State private var chosen = ""
    @State private var applying = false
    @State private var language = false

    var body: some View {
        List {
            Section {
                if !book.demo {
                    Button(tr("profile.title")) { session.fetch({ try await $0.member() }) { member = $0 } }
                    if admin {
                        Button { open("access") } label: { row(SettingText(tr("access.title"), tr("access.summary"))) }
                    }
                }
            } header: { Text(book.name).font(.title2).foregroundStyle(Ink.fg).textCase(nil) }
            Section {
                Button { open("assistant") } label: {
                    row(tr("nav.assistant"), value: tr(book.useAssistant ? "common.onOne" : "settings.assistantOff"))
                }
                Button { go("edit-home") } label: { row(tr("settings.editHome")) }
                if !book.demo {
                    Button { templates = true } label: { row(SettingText(tr("settings.templates"), tr("settings.templatesHint"))) }
                    Button { request = .currency } label: { row(tr("settings.mainCurrency"), value: book.currency) }
                    let archived = book.items.filter(\.archived).count
                    if archived > 0 { Button { open("archive") } label: { row(tr("archive.title"), value: String(archived)) } }
                    Button { open("tags") } label: { row(tr("settings.tags"), value: String(book.tags.count)) }
                }
            }
            if !book.demo {
                Section(tr("settings.recurring")) {
                    Button { open("recurring") } label: { row(tr("plans.all"), value: String(book.planned.count)) }
                    // В это время операции запишутся сами, а напоминания придут уведомлением
                    DatePicker(selection: Binding(get: { planClock(book.planTime) }, set: { session.preference("repeatTime", planTimeText($0)) }),
                               displayedComponents: .hourAndMinute) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(tr("settings.defaultTime"))
                            Text(tr("settings.repeatsAt").replacingOccurrences(of: "{{time}}", with: book.planTime))
                                .font(.footnote).foregroundStyle(Ink.fg3)
                        }
                    }
                }
            }
            Section(tr("settings.main")) {
                Button { language = true } label: { row(tr("settings.language"), value: tr("mobile.lang") == "en" ? "English" : "Русский") }
                Button { open("passcode") } label: {
                    row(tr("settings.passcode.title"), value: tr(session.lock.has(session.lockScope) ? "common.onOne" : "passcode.notSet"))
                }
                if !book.demo {
                    DisclosureGroup(tr("app.export")) {
                        ExportButton(session: session, book: book, format: "csv")
                        ExportButton(session: session, book: book, format: "json")
                    }
                }
            }
            Section(tr("settings.period")) {
                Picker(tr("settings.period"), selection: Binding(get: { book.defaultStep }, set: { session.preference("period", $0.rawValue) })) {
                    ForEach([Step.week, .month, .year], id: \.self) { Text(tr("period.step." + $0.rawValue)).tag($0) }
                }.pickerStyle(.segmented)
                DatePicker(selection: Binding(get: { Dates.iso.date(from: book.prefs.startDate) ?? Date() }, set: { day in
                    session.preference("startDate", Dates.iso.string(from: day))
                }), in: ...Date(), displayedComponents: .date) {
                    SettingText(tr("settings.start"), tr("settings.startCaption"))
                }
            }
            Section(tr("settings.look")) {
                Toggle(isOn: Binding(get: { book.colorOver }, set: { session.preference("colorOverspend", $0) })) {
                    SettingText(tr("settings.colorOver"), tr("settings.colorOverHint"))
                }
                Toggle(tr("plans.inFeed"), isOn: Binding(get: { book.plannedInFeed }, set: { session.preference("plannedInFeed", $0) }))
            }
            Section(tr("settings.support")) {
                Button { open("help") } label: { row(SettingText(tr("help.title"), tr("settings.howTo"))) }
                if !book.demo { Button(tr("settings.sync"), action: session.refresh) }
            }
            Section {
                if book.demo { Button(tr("settings.restoreDemo"), action: reset) }
                Button(tr(book.demo ? "settings.exitDemo" : "lock.signOut"), role: .destructive, action: session.logout)
            } footer: { Text(versionLine) }
        }
        .navigationTitle(tr("nav.settings"))
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) { Color.clear.frame(height: 84) }
        .task { if !book.demo { admin = await session.isAdmin() } }
        .sheet(isPresented: Binding(get: { member != nil }, set: { if !$0 { member = nil } })) {
            if let member { Profile(session: session, member: member).modifier(SessionStatus(session: session)) }
        }
        .confirmationDialog(tr("settings.templates"), isPresented: $templates, titleVisibility: .visible) {
            ForEach(["base", "family", "student", "business", "full"], id: \.self) { key in
                Button(tr("templates." + key + ".name")) { chosen = key; applying = true }
            }
            Button(tr("common.cancel"), role: .cancel) {}
        }
        .alert(tr("templates." + chosen + ".name"), isPresented: $applying) {
            Button(tr("templates.apply")) { session.modify { api, current in try await api.template(current, key: chosen) } }
            Button(tr("common.cancel"), role: .cancel) {}
        } message: { Text(tr("templates.applyNote")) }
        .confirmationDialog(tr("settings.language"), isPresented: $language, titleVisibility: .visible) {
            ForEach([("ru", "Русский"), ("en", "English")], id: \.0) { id, name in
                Button(name) {
                    guard tr("mobile.lang") != id else { return }
                    session.preference("language", id) { Language.set(id) }
                }
            }
            Button(tr("common.cancel"), role: .cancel) {}
        }
    }
}

// Канал выпуска и версия внизу настроек
private var versionLine: String {
    let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
    let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? ""
    #if DEBUG
    let channel = tr("mobile.debug")
    #else
    let channel = tr("mobile.apple")
    #endif
    return tr("mobile.channel") + "\nEvercoin " + version + " (" + build + ") · " + channel
}

// Строка списка: название слева, значение и стрелка справа
func row(_ title: String, value: String = "") -> some View { row(SettingText(title), value: value) }

func row(_ title: some View, value: String = "") -> some View {
    HStack {
        title
        Spacer()
        if !value.isEmpty { Text(value).foregroundStyle(Ink.fg2) }
        Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Ink.fg3)
    }.contentShape(Rectangle())
}

// Как DEFAULT_CONFIRM в вебе
private let confirmDefaults: Set<String> = ["editOne", "editMany", "deleteOps", "itemDelete", "tagMerge", "template"]

// Настройки → «Помощник»: кнопка в центре, запись, ключи ИИ, подтверждения, память, импорт SMS
private struct AssistantPage: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let open: (String) -> Void
    @State private var status: Fields?
    // У администратора еще расход на его ключах по людям: у него поля admin в ответе нет
    @State private var team: [AiPerson]?
    @State private var limitFor: AiPerson?

    var body: some View {
        List {
            Section(tr("settings.centerButton")) {
                Button { session.preference("center", "assistant") } label: {
                    choice(SettingText(tr("settings.centerAssistant"), tr("settings.centerAssistantHint")), book.useAssistant)
                }
                Button { session.preference("center", "add") } label: {
                    choice(SettingText(tr("app.centerAdd"), tr("settings.centerAddHint")), !book.useAssistant)
                }
            }
            if !book.demo {
                Toggle(isOn: Binding(get: { book.prefs.voiceOnOpen }, set: { session.preference("voiceOnOpen", $0) })) {
                    SettingText(tr("settings.voiceOnOpen"), tr(book.prefs.voiceOnOpen ? "settings.voiceOnOpenOn" : "settings.voiceOnOpenOff"))
                }
            }
            if let ai = status {
                Section(tr("ai.forAssistant")) {
                    let keys = ai.rows("keys")
                    ForEach(keys.indices, id: \.self) { index in
                        let key = keys[index]
                        Button { open("key:" + key.string("provider")) } label: {
                            row(providerName(key.string("provider")), value: tr("ai.modelKey").replacingOccurrences(of: "{{model}}", with: key.string("model"))
                                .replacingOccurrences(of: "{{tail}}", with: key.string("tail")))
                        }
                    }
                    if keys.isEmpty {
                        LabeledContent(tr(ai.string("source") == "admin" ? "ai.adminKey" : "settings.needKey"), value: ai.child("active").string("model"))
                    }
                    Button { open("connect") } label: {
                        row(SettingText(tr(keys.isEmpty ? "ai.connectKey" : "ai.connectService"), tr("ai.ownKeyHint")))
                    }
                }
            }
            spend
            Section {
                let values = Dictionary(uniqueKeysWithValues: confirmKeys.map { key in
                    (key, confirmRequired.contains(key) || (book.prefs.confirm[key] ?? confirmDefaults.contains(key)))
                })
                ForEach(confirmKeys, id: \.self) { key in
                    let required = confirmRequired.contains(key)
                    Toggle(isOn: Binding(get: { values[key] ?? false }, set: { on in
                        var next = values
                        next[key] = on
                        session.preference("confirm", next)
                    })) {
                        SettingText(tr("settings.confirm." + key), required ? tr("settings.confirm.required")
                                    : key == "record" ? tr("settings.confirm.recordHint") : "")
                    }.disabled(required)
                }
            } header: { Text(tr("settings.confirm.caption")) } footer: { Text(tr("settings.confirm.hint")) }
            Section {
                Toggle(isOn: Binding(get: { book.prefs.memoryCards }, set: { session.preference("memoryCards", $0) })) {
                    SettingText(tr("memory.cards"), tr("memory.cardsHint"))
                }
                Button { open("memory") } label: {
                    row(SettingText(tr("memory.all"), tr("memory.allHint")), value: String(book.memories.count))
                }
            } header: { Text(tr("memory.caption")) } footer: { Text(tr("memory.note")) }
            if !book.demo {
                Section(tr("sms.caption")) {
                    Button { open("sms") } label: { row(SettingText(tr("sms.title"), tr("sms.rowHint"))) }
                }
            }
        }
        .navigationTitle(tr("nav.assistant"))
        .task { if !book.demo { load() } }
        .sheet(item: $limitFor) { person in LimitSheet(person: person) { open, limit in access(person, open: open, limit: limit) } }
    }

    private func load() {
        session.fetch({ api -> (Fields, [AiPerson]?) in
            let ai = try await api.ai()
            if ai["admin"] as? Fields != nil { return (ai, nil) }
            let people = try await api.team()
            return (ai, people)
        }) { result in
            status = result.0
            team = result.1
        }
    }

    // Ключи администратора у участника; у администратора — расход всех на его ключах
    @ViewBuilder private var spend: some View {
        if let shared = status?["admin"] as? Fields { SharedKeys(admin: shared) }
        if let team { TeamSpend(team: team) { limitFor = $0 } }
    }

    private func access(_ person: AiPerson, open: Bool, limit: Int64) {
        limitFor = nil
        session.fetch({ api -> [AiPerson] in
            try await api.aiAccess(person.userId, open: open, limitMicro: limit)
            return try await api.team()
        }) { people in
            team = people
            session.toast = Toast(text: "common.saved", plain: open ? tr("common.saved")
                                  : tr("ai.closedFor").replacingOccurrences(of: "{{name}}", with: person.name))
        }
    }
}

func choice(_ label: some View, _ on: Bool) -> some View {
    HStack {
        label
        Spacer()
        if on { Image(systemName: "checkmark").foregroundStyle(Ink.accent) }
    }.contentShape(Rectangle())
}

// Подключенный ключ: модель, смена ключа, отключение
private struct KeyPage: View {
    @ObservedObject var session: MobileSession
    let provider: String
    let open: (String) -> Void
    let back: () -> Void
    @State private var models: Fields?
    @State private var drop = false

    var body: some View {
        let name = providerName(provider)
        List {
            Section {
                Button { open("connect:" + provider) } label: { row(tr("ai.changeKey")) }
                Button(tr("ai.disconnect").replacingOccurrences(of: "{{name}}", with: name), role: .destructive) { drop = true }
            }
            if let data = models {
                let list = data["models"] as? [String] ?? []
                Section {
                    if list.isEmpty { Text(tr("ai.noModels")).foregroundStyle(Ink.fg2) }
                    ForEach(list, id: \.self) { model in
                        Button {
                            session.fetch({ try await $0.aiModel(provider, model: model) }) { _ in
                                var next = data
                                next["model"] = model
                                models = next
                                session.toast = Toast(text: "common.saved", plain: tr("ai.modelSaved").replacingOccurrences(of: "{{model}}", with: model))
                            }
                        } label: { choice(Text(model).foregroundStyle(Ink.fg), model == data.string("model")) }
                    }
                } header: { Text(tr("ai.changeModel")) } footer: { Text(tr("ai.modelLead").replacingOccurrences(of: "{{name}}", with: name)) }
            }
        }
        .navigationTitle(name)
        .task { session.fetch({ try await $0.aiModels(provider) }) { models = $0 } }
        .alert(tr("ai.disconnect").replacingOccurrences(of: "{{name}}", with: name), isPresented: $drop) {
            Button(tr("common.delete"), role: .destructive) {
                session.fetch({ try await $0.aiRemove(provider) }) { _ in
                    session.toast = Toast(text: "common.saved", plain: tr("ai.disconnected").replacingOccurrences(of: "{{name}}", with: name))
                    back()
                }
            }
            Button(tr("common.cancel"), role: .cancel) {}
        }
    }
}

// «Подключить ИИ»: сервис, ключ, проверка у сервиса, модель
private struct ConnectPage: View {
    @ObservedObject var session: MobileSession
    let preset: String
    let done: () -> Void
    @State private var provider = ""
    @State private var key = ""
    @State private var models: [String]?
    @State private var model = ""

    var body: some View {
        let chosen = provider.isEmpty ? (preset.isEmpty ? "deepseek" : preset) : provider
        let place = tr("ai.where" + chosen.prefix(1).uppercased() + chosen.dropFirst())
        List {
            Section {
                ForEach(aiProviders, id: \.self) { id in
                    Button { provider = id; models = nil } label: { choice(Text(providerName(id)).foregroundStyle(Ink.fg), chosen == id) }
                }
            } header: { Text(tr("ai.service")) } footer: { Text(tr("ai.where").replacingOccurrences(of: "{{where}}", with: place)) }
            Section {
                HStack {
                    SecureField(tr("ai.pasteKey"), text: Binding(get: { key }, set: { key = String($0.prefix(400)).trimmingCharacters(in: .whitespacesAndNewlines); models = nil }))
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    PasteButton(payloadType: String.self) { strings in
                        Task { @MainActor in
                            key = String((strings.first ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(400))
                            models = nil
                        }
                    }.labelStyle(.iconOnly)
                }
            } header: { Text(tr("ai.apiKey")) } footer: { Text(tr("ai.checkNote")) }
            if let list = models {
                Section(tr("ai.model")) {
                    if list.isEmpty { Text(tr("ai.noModels")).foregroundStyle(Ink.fg2) }
                    ForEach(list, id: \.self) { name in
                        Button { model = name } label: { choice(Text(name).foregroundStyle(Ink.fg), name == model) }
                    }
                }
                Button(tr("ai.connect")) {
                    session.fetch({ try await $0.aiSave(chosen, key: key, model: model) }) { _ in
                        key = ""
                        session.toast = Toast(text: "common.saved", plain: tr("ai.works").replacingOccurrences(of: "{{name}}", with: providerName(chosen)))
                        done()
                    }
                }.disabled(model.isEmpty || session.busy)
            } else {
                Button(tr("ai.checkKey")) {
                    session.fetch({ try await $0.aiCheck(chosen, key: key) }) { result in
                        let list = result["models"] as? [String] ?? []
                        models = list
                        let suggested = result.string("suggested")
                        model = list.contains(suggested) ? suggested : list.first ?? ""
                    }
                }.disabled(key.count < 8 || session.busy)
            }
        }
        .navigationTitle(tr("ai.connectTitle"))
    }
}

// Импорт из SMS: ключ, адрес и заголовок для телефона, памятки
private struct SmsPage: View {
    @ObservedObject var session: MobileSession
    let open: (String) -> Void
    @State private var key: Fields?
    // Ключ целиком — только сразу после создания и только в памяти экрана
    @State private var full = ""
    @State private var revoke = false

    private func create() {
        session.fetch({ try await $0.newSmsKey() }) { created in
            full = created.string("key")
            var shown = created
            shown["key"] = nil
            key = shown
        }
    }

    var body: some View {
        let address = apiRoot + "/import/sms"
        List {
            Section {
                if let current = key {
                    let used = ISO8601DateFormatter().date(from: current.string("usedAt")) ?? {
                        let formatter = ISO8601DateFormatter()
                        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                        return formatter.date(from: current.string("usedAt"))
                    }()
                    SettingText("evk_…" + current.string("tail"), used.map {
                        tr("sms.usedAt").replacingOccurrences(of: "{{when}}", with: $0.formatted(date: .numeric, time: .shortened))
                    } ?? tr("sms.notUsed"))
                    Button(tr("sms.newKey"), action: create)
                    Button(tr("sms.revoke"), role: .destructive) { revoke = true }
                } else { Button(tr("sms.createKey"), action: create) }
            } header: { Text(tr("sms.keyCaption")) }
            if let current = key {
                Section {
                    Button {
                        copy(address, secret: false)
                        session.toast = Toast(text: "sms.copied")
                    } label: { row(SettingText(tr("sms.address"), address), value: tr("sms.copy")) }
                    if !full.isEmpty {
                        Button {
                            copy(full, secret: true)
                            session.toast = Toast(text: "sms.copied")
                        } label: { row(SettingText("X-Evercoin-Key", full), value: tr("sms.copy")) }
                    } else { SettingText("X-Evercoin-Key", "evk_…" + current.string("tail")) }
                } header: { Text(tr("sms.forPhone")) } footer: { Text(tr(full.isEmpty ? "sms.lostNote" : "sms.onceNote")) }
            }
            Section {
                Button { open("sms:ios") } label: { row(SettingText(tr("sms.ios.title"), tr("sms.ios.hint"))) }
                Button { open("sms:droid") } label: { row(SettingText(tr("sms.droid.title"), tr("sms.droid.hint"))) }
            } header: { Text(tr("sms.setupCaption")) } footer: { Text(tr("sms.privacy")) }
        }
        .navigationTitle(tr("sms.title"))
        .safeAreaInset(edge: .top) {
            Text(tr("sms.lead")).font(.subheadline).foregroundStyle(Ink.fg2).padding(.horizontal).frame(maxWidth: .infinity, alignment: .leading)
        }
        .task { session.fetch({ try await $0.smsKey() ?? [:] }) { key = $0["tail"] == nil ? nil : $0 } }
        .alert(tr("sms.revoke"), isPresented: $revoke) {
            Button(tr("sms.revoke"), role: .destructive) {
                session.fetch({ try await $0.dropSmsKey() }) { _ in
                    key = nil
                    full = ""
                    session.toast = Toast(text: "sms.revoked")
                }
            }
            Button(tr("common.cancel"), role: .cancel) {}
        }
    }
}

// Памятка: шаги с номером, текст — простая разметка: **жирный**, `код`, строки «- »
private struct SmsGuide: View {
    let kind: String
    var body: some View {
        let url = apiRoot + "/import/sms"
        let count = kind == "ios" ? 8 : 4
        List {
            ForEach(1...count, id: \.self) { step in
                HStack(alignment: .top, spacing: 12) {
                    Text(String(step)).bold().foregroundStyle(Ink.accent).frame(minWidth: 22)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(tr("sms." + kind + ".steps." + String(step) + ".title")).font(.headline)
                        Markdown(text: tr("sms." + kind + ".steps." + String(step) + ".text").replacingOccurrences(of: "{{url}}", with: url))
                    }
                }
            }
            if kind == "ios" {
                Section(tr("sms.ios.troubleTitle")) {
                    Markdown(text: tr("sms.ios.trouble").replacingOccurrences(of: "{{url}}", with: url))
                }
            }
        }
        .navigationTitle(tr(kind == "ios" ? "sms.ios.title" : "sms.droid.title"))
    }
}

struct Markdown: View {
    let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(text.components(separatedBy: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }, id: \.self) { line in
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                let bullet = trimmed.hasPrefix("- ")
                let body = bullet ? "• " + trimmed.dropFirst(2) : line
                Text((try? AttributedString(markdown: body, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
                     ?? AttributedString(body))
                    .font(.subheadline).foregroundStyle(Ink.fg2).padding(.leading, bullet ? 6 : 0)
            }
        }
    }
}

// «Помощь»: темы по экранам; тема — окно с подсказкой и «Открыть», которое ведет на нужный экран
private struct Topic: Identifiable {
    let title: String
    let sub: String
    let steps: [(String?, String)]
    let target: String
    var id: String { title }
}

private struct HelpPage: View {
    let book: Book
    let go: (String) -> Void
    let open: (String) -> Void
    @State private var topic: Topic?

    private func tour(_ name: String) -> (String?, String) { ("tour." + name + ".title", "tour." + name + ".text") }

    var body: some View {
        let center = book.useAssistant
            ? Topic(title: "help.topic.center.title", sub: "help.topic.center.sub", steps: [tour("center")], target: "assistant")
            : Topic(title: "help.topic.centerAdd.title", sub: "help.topic.centerAdd.sub", steps: [tour("centerAdd")], target: "add")
        var settings = [Topic(title: "help.topic.repeats.title", sub: "help.topic.repeats.sub",
                              steps: [(nil, "help.topic.repeats.step1"), (nil, "help.topic.repeats.step2")], target: book.demo ? "" : "recurring")]
        if !book.demo {
            settings.append(Topic(title: "help.topic.sms.title", sub: "help.topic.sms.sub",
                                  steps: [(nil, "help.topic.sms.step1"), (nil, "help.topic.sms.step2")], target: "sms"))
        }
        let groups: [(String, [Topic])] = [
            ("help.group.home", [
                Topic(title: "help.topic.record.title", sub: "help.topic.record.sub", steps: [tour("income"), tour("expense"), tour("transfer")], target: "home"),
                Topic(title: "help.topic.period.title", sub: "help.topic.period.sub", steps: [tour("period")], target: "home"),
                Topic(title: "help.topic.tile.title", sub: "help.topic.tile.sub", steps: [tour("tile")], target: "home"),
                Topic(title: "help.topic.folders.title", sub: "help.topic.folders.sub", steps: [tour("folders")], target: "home"),
                Topic(title: "help.topic.edit.title", sub: "help.topic.edit.sub", steps: [tour("edit")], target: "edit-home")]),
            ("help.group.center", [center]),
            ("help.group.feed", [
                Topic(title: "help.topic.search.title", sub: "help.topic.search.sub", steps: [tour("search")], target: "feed"),
                Topic(title: "help.topic.swipe.title", sub: "help.topic.swipe.sub", steps: [tour("swipe")], target: "feed")]),
            ("help.group.stats", [Topic(title: "help.topic.ring.title", sub: "help.topic.ring.sub", steps: [tour("ring")], target: "stats")]),
            ("help.group.settings", settings),
        ]
        return List {
            Text(tr("help.lead")).font(.subheadline).foregroundStyle(Ink.fg2)
            ForEach(groups, id: \.0) { title, topics in
                Section(tr(title)) {
                    ForEach(topics) { shown in
                        Button { topic = shown } label: { row(SettingText(tr(shown.title), tr(shown.sub))) }
                    }
                }
            }
            Text(tr(book.demo ? "help.aiDemo" : "help.aiApp")).font(.footnote).foregroundStyle(Ink.fg2)
        }
        .navigationTitle(tr("help.title"))
        .sheet(item: $topic) { shown in
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(shown.steps.indices, id: \.self) { index in
                            let step = shown.steps[index]
                            if let title = step.0 { Text(tr(title)).font(.headline).padding(.top, 8) }
                            else if shown.steps.count > 1 { Text(String(index + 1)).foregroundStyle(Ink.accent).padding(.top, 8) }
                            Text(tr(step.1)).foregroundStyle(Ink.fg2)
                        }
                        if shown.target == "add" || shown.target == "assistant" {
                            Text(tr("help.centerAdd")).font(.footnote).foregroundStyle(Ink.fg2).padding(.top, 8)
                        }
                        if !shown.target.isEmpty {
                            Button(tr(shown.target == "assistant" ? "help.openAssistant" : "help.open")) {
                                topic = nil
                                if ["recurring", "sms"].contains(shown.target) { open(shown.target) } else { go(shown.target) }
                            }.buttonStyle(.borderedProminent).padding(.top, 16)
                        }
                    }.padding().frame(maxWidth: .infinity, alignment: .leading)
                }
                .navigationTitle(tr(shown.title)).navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(tr("common.close")) { topic = nil } } }
            }.presentationDetents([.medium, .large])
        }
    }
}

// «09:00» ↔ время сегодня для колеса часов
func planClock(_ time: String) -> Date {
    let parts = time.split(separator: ":").compactMap { Int($0) }
    return Calendar.current.date(bySettingHour: parts.first ?? 9, minute: parts.count > 1 ? parts[1] : 0, second: 0, of: Date()) ?? Date()
}
func planTimeText(_ date: Date) -> String {
    let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
    return String(format: "%02d:%02d", parts.hour ?? 9, parts.minute ?? 0)
}
