import SwiftUI

// Переписка с помощником. В демо отвечают правила на устройстве (Domain/DemoAssistant.swift), голос и файлы — только с аккаунтом.
// open — переход из карточки: stats, home, feed, archive, memory; edit — окно операции.
// Поиск как в вебе: строка, вид сообщений и период; в аккаунте — по всей истории на сервере, в демо — по переписке на устройстве
struct Assistant: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let open: (String) -> Void
    let edit: (Entry) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var input = ""
    @State private var voice: (String, String?)?
    @State private var search = ChatSearch()
    @State private var file: Fields?
    // Найденное на сервере; nil — запрос еще идет
    @State private var found: ChatPage?
    @State private var earlier = false
    @State private var browsing = false
    // Поле ввода скрыто в поиске; «Слушать сразу» — только при открытии чата, не после поиска
    @State private var searched = false
    @FocusState private var focused: Bool

    private var finding: Bool { search.active }
    private var visible: [ChatRow] {
        if !finding { return session.chat.rows }
        if book.demo { return searchLocal(session.chat.rows, search) }
        return found?.rows ?? []
    }

    // «Показать раньше»: следующая страница найденного. Пока она грузилась, поиск мог смениться
    private func findEarlier() {
        guard let current = found, let first = current.rows.first, !earlier else { return }
        earlier = true
        let asked = search
        Task {
            let next = await session.findChat(asked, before: first)
            earlier = false
            guard let next, search == asked, found?.rows.first?.id == first.id else { return }
            let have = Set(current.rows.map(\.id))
            found = ChatPage(rows: next.rows.filter { !have.contains($0.id) } + current.rows, more: next.more)
        }
    }

    private func send(_ text: String) {
        let phrase = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if book.demo {
            session.demoTalk(phrase)
            input = ""
            search = ChatSearch()
            return
        }
        let command = ChatCommand(text: phrase, attachment: file, second: voice?.0 == text ? voice?.1 : nil)
        session.talk(command) { input = ""; voice = nil; file = nil; search = ChatSearch() }
    }

    private func actions(_ row: ChatRow) -> CardActions {
        CardActions(
            act: { verb, fields in session.talk(ChatCommand(source: row, verb: verb, fields: fields)) },
            option: { option in
                if book.demo { send(option.string("label").trimmingCharacters(in: CharacterSet(charactersIn: "…"))) }
                else if let item = option["item"] as? String { session.talk(ChatCommand(source: row, verb: "answer", fields: ["itemId": item])) }
                else if let value = option["value"] as? String { session.talk(ChatCommand(source: row, verb: "answer", fields: ["choice": value])) }
                else { input = option.string("label").trimmingCharacters(in: CharacterSet(charactersIn: "…")) }
            },
            open: open,
            edit: edit)
    }

    var body: some View {
        VStack(spacing: 10) {
            HStack {
                Text(tr("nav.assistant")).font(.title2)
                Spacer()
                Button(tr("common.close")) { dismiss() }
            }.foregroundStyle(Ink.accentFg).padding().background(Ink.accent)
            if !session.chat.rows.isEmpty || finding { finder }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 0) {
                        if finding {
                            if found?.more == true { Button(tr("assistant.find.earlier")) { findEarlier() }.disabled(earlier) }
                        } else {
                            if session.chat.more { Button(tr("mobile.older")) { session.loadChat(older: true) } }
                            if session.chat.rows.isEmpty { skills }
                        }
                        ForEach(visible) { row in
                            Bubble(row: row, session: session, book: session.book ?? book, actions: actions(row)).id(row.id)
                        }
                        if finding && visible.isEmpty {
                            Text(tr(!book.demo && found == nil ? "assistant.find.loading" : "assistant.find.none"))
                                .foregroundStyle(Ink.fg2).frame(maxWidth: .infinity).padding(24)
                        }
                    }.padding(.horizontal)
                }
                // Новое сообщение, новый поиск и его конец — внизу, как в чате
                .onChange(of: visible.last?.id, initial: true) { _, next in
                    if let next { proxy.scrollTo(next, anchor: .bottom) }
                }
            }
            if session.chat.pending {
                Button(tr("common.tryAgain")) { session.loadChat() }.buttonStyle(.borderedProminent)
            } else if !finding {
                // В поиске поле ввода не нужно: видно найденное до низа экрана
                if !book.demo {
                    MediaButtons(session: session, attachment: $file, listenAtOnce: book.prefs.voiceOnOpen && !searched) { text, second in
                        input = text
                        voice = (text, second)
                    }
                }
                HStack {
                    TextField(tr("assistant.writeMessage"), text: $input, axis: .vertical)
                        .lineLimit(1...4).textFieldStyle(.roundedBorder)
                    Button(tr("nav.send")) { send(input) }
                        .buttonStyle(.borderedProminent)
                        .disabled(session.busy || input.utf16.count > 4000
                                  || (input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && file == nil))
                }.padding(.horizontal).padding(.bottom, 8)
            }
        }.background(Ink.surface).tint(Ink.accent)
            .interactiveDismissDisabled(session.busy)
            .modifier(SessionStatus(session: session))
            .onAppear { session.loadChat() }
            .onChange(of: finding) { _, now in if now { searched = true } }
            // Поиск в аккаунте — на сервере, через 0,3 с после ввода; новый запрос отменяет прежний
            .task(id: search) {
                found = nil
                guard !book.demo, search.active else { return }
                try? await Task.sleep(nanoseconds: 300_000_000)
                guard !Task.isCancelled else { return }
                let page = await session.findChat(search)
                guard !Task.isCancelled else { return }
                found = page ?? ChatPage()
            }
            .sheet(isPresented: $browsing) { PeriodSheet(span: search.span ?? Span(Date(), .month)) { search.span = $0 } }
    }

    // Строка поиска, календарь периода; вид сообщений — пока открыта строка или идет поиск, период — отметкой с крестиком
    private var finder: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                HStack {
                    Image(systemName: "magnifyingglass").foregroundStyle(Ink.fg3)
                    TextField(tr("assistant.find.label"), text: $search.q)
                        .focused($focused).submitLabel(.search).onSubmit { focused = false }
                        .onChange(of: search.q) { _, next in
                            if next.count > chatQueryMax { search.q = String(next.prefix(chatQueryMax)) }
                        }
                    if !search.q.isEmpty {
                        Button { search.q = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Ink.fg3) }
                            .buttonStyle(.plain).accessibilityLabel(tr("assistant.find.clear"))
                    }
                }.padding(8).background(Ink.surface2, in: RoundedRectangle(cornerRadius: 10))
                Button { focused = false; browsing = true } label: {
                    Image(systemName: "calendar").foregroundStyle(search.span == nil ? Ink.fg2 : Ink.accent)
                        .padding(8).background(search.span == nil ? Ink.surface2 : Ink.accentSoft, in: Circle())
                }.buttonStyle(.plain).accessibilityLabel(tr("assistant.find.period"))
            }
            if focused || finding {
                Picker(tr("assistant.find.kind"), selection: $search.kind) {
                    ForEach(chatKinds, id: \.self) { kind in Text(tr("assistant.find." + kind)).tag(kind) }
                }.pickerStyle(.segmented)
                if let span = search.span {
                    let label = rangeLabel(span.first, span.last)
                    Button { search.span = nil } label: {
                        HStack(spacing: 4) { Text(label); Image(systemName: "xmark").font(.caption) }
                    }.buttonStyle(.bordered).font(.subheadline)
                        .accessibilityLabel(tr("assistant.find.removePeriod").replacingOccurrences(of: "{{period}}", with: label))
                }
            }
        }.padding(.horizontal)
    }

    // Пустая переписка: что умеет помощник, примеры фраз
    private var skills: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(tr("assistant.skills.title")).font(.title3)
            if book.demo { Text(tr("assistant.skills.demo")).foregroundStyle(Ink.fg2) }
            let samples = book.demo
                ? ["record1", "record2", "record3", "askDemo1", "askDemo2", "askDemo3"]
                : ["record1", "record2", "ask1", "ask2", "items1", "export1"]
            Flow {
                ForEach(samples, id: \.self) { key in
                    Button(tr("assistant.skills." + key)) { input = tr("assistant.skills." + key) }.buttonStyle(.bordered).font(.subheadline)
                }
            }
            if !book.demo { Text(tr("assistant.skills.never")).font(.footnote).foregroundStyle(Ink.fg2) }
        }.padding(6).frame(maxWidth: .infinity, alignment: .leading)
    }
}
