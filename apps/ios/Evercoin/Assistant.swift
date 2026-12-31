import SwiftUI

// Переписка с помощником. В демо отвечают правила на устройстве (Domain/DemoAssistant.swift), голос и файлы — только с аккаунтом.
// open — переход из карточки: stats, home, feed, archive, memory; edit — окно операции
struct Assistant: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let open: (String) -> Void
    let edit: (Entry) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var input = ""
    @State private var voice: (String, String?)?
    @State private var search = ""
    @State private var file: Fields?

    private var visible: [ChatRow] {
        session.chat.rows.filter { row in
            search.isEmpty || ([row.title, row.body.string("text")] + row.lines).contains { $0.localizedCaseInsensitiveContains(search) }
        }
    }

    private func send(_ text: String) {
        let phrase = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if book.demo {
            session.demoTalk(phrase)
            input = ""
            search = ""
            return
        }
        let command = ChatCommand(text: phrase, attachment: file, second: voice?.0 == text ? voice?.1 : nil)
        session.talk(command) { input = ""; voice = nil; file = nil; search = "" }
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
            if !session.chat.rows.isEmpty {
                TextField(tr("mobile.search"), text: $search).textFieldStyle(.roundedBorder).padding(.horizontal)
            }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 0) {
                        if session.chat.more { Button(tr("mobile.older")) { session.loadChat(older: true) } }
                        if session.chat.rows.isEmpty { skills }
                        ForEach(visible) { row in
                            Bubble(row: row, session: session, book: session.book ?? book, actions: actions(row)).id(row.id)
                        }
                    }.padding(.horizontal)
                }
                .onChange(of: session.chat.rows.last?.id, initial: true) { _, next in
                    if let next { proxy.scrollTo(next, anchor: .bottom) }
                }
            }
            if session.chat.pending {
                Button(tr("common.tryAgain")) { session.loadChat() }.buttonStyle(.borderedProminent)
            } else {
                if !book.demo {
                    MediaButtons(session: session, attachment: $file, listenAtOnce: book.prefs.voiceOnOpen) { text, second in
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
