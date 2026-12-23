import SwiftUI

struct Assistant: View {
    @ObservedObject var session: MobileSession
    let book: Book
    @Environment(\.dismiss) private var dismiss
    @State private var input = ""
    @State private var voice: (String, String?)?
    @State private var search = ""
    @State private var file: Fields?

    private var visible: [ChatRow] {
        session.chat.rows.filter { row in
            search.isEmpty || ([row.title] + row.lines).contains { $0.localizedCaseInsensitiveContains(search) }
        }
    }

    var body: some View {
        VStack(spacing: 10) {
            HStack {
                Text(tr("nav.assistant")).font(.title2)
                Spacer()
                Button(tr("common.close")) { dismiss() }
            }.foregroundStyle(Ink.accentFg).padding().background(Ink.accent)
            TextField(tr("mobile.search"), text: $search).textFieldStyle(.roundedBorder).padding(.horizontal)
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 10) {
                        if session.chat.more { Button(tr("mobile.older")) { session.loadChat(older: true) } }
                        ForEach(visible) { row in
                            Bubble(row: row, session: session, book: book, input: $input).id(row.id)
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
                MediaButtons(session: session, attachment: $file) { text, second in input = text; voice = (text, second) }
                HStack {
                    TextField(tr("assistant.writeMessage"), text: $input, axis: .vertical)
                        .lineLimit(1...4).textFieldStyle(.roundedBorder)
                    Button(tr("nav.send")) {
                        let command = ChatCommand(text: input.trimmingCharacters(in: .whitespacesAndNewlines),
                                                  attachment: file, second: voice?.0 == input ? voice?.1 : nil)
                        session.talk(command) { input = ""; voice = nil; file = nil; search = "" }
                    }.buttonStyle(.borderedProminent)
                        .disabled(input.utf16.count > 4000 || (input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && file == nil))
                }.padding(.horizontal).padding(.bottom, 8)
            }
        }.background(Ink.surface).tint(Ink.accent)
            .interactiveDismissDisabled(session.busy)
            .modifier(SessionStatus(session: session))
            .onAppear { session.loadChat() }
    }
}

private struct Bubble: View {
    let row: ChatRow
    @ObservedObject var session: MobileSession
    let book: Book
    @Binding var input: String
    @State private var selected: [String: String] = [:]
    @State private var pick = ""
    private var date: Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: row.at) ?? ISO8601DateFormatter().date(from: row.at)
    }

    private func act(_ verb: String, _ fields: Fields = [:]) {
        session.talk(ChatCommand(source: row, verb: verb, fields: fields))
    }

    var body: some View {
        let mine = row.who == "me"
        HStack {
            if mine { Spacer(minLength: 28) }
            VStack(alignment: .leading, spacing: 6) {
                if !row.title.isEmpty { Text(row.title).font(.headline) }
                ForEach(row.lines, id: \.self) { Text($0) }
                if let op = book.entries.first(where: { $0.id == row.entry }) {
                    let from = book.items.first { $0.id == op.sourceId }
                    let to = book.items.first { $0.id == op.targetId }
                    let unit = from?.kind == .account ? from?.currency : to?.currency
                    Text((from?.title ?? "") + " → " + (to?.title ?? ""))
                    Text(money(op.amount, exact: true, currency: unit ?? book.currency)).font(.headline)
                }
                if row.kind == "confirm" { confirmation }
                if row.kind == "ask" { options }
                if row.kind == "undo" { Button(tr("assistant.undo")) { act("undo") } }
                if row.kind == "confirm" || row.kind == "ask" { Button(tr("common.cancel")) { act("cancel") } }
                if row.kind == "file" { ExportButton(session: session, book: book, format: "csv", action: row.key) }
                if !row.state.isEmpty {
                    Text(tr(row.state == "done" ? "assistant.stateConfirmed" : row.state == "undone" ? "assistant.stateUndone" : "assistant.stateCancelled"))
                        .font(.caption)
                }
                if let date {
                    Text(date.formatted(date: .abbreviated, time: .shortened)).font(.caption2).foregroundStyle(Ink.fg3)
                }
            }.padding(12).background(mine ? Ink.accentSoft : Ink.surface2, in: RoundedRectangle(cornerRadius: 18))
            if !mine { Spacer(minLength: 28) }
        }
    }

    @ViewBuilder private var confirmation: some View {
        ForEach(row.choices.indices, id: \.self) { index in
            let group = row.choices[index]
            let key = group.string("key")
            let values = group.rows("groups").flatMap { $0.rows("options") }
            Text(group.string("text"))
            ForEach(values.indices, id: \.self) { i in
                let option = values[i]
                let value = option.string("value")
                if !value.isEmpty {
                    Button((selected[key] == value ? "✓ " : "") + option.string("label")) { selected[key] = value }
                }
            }
        }
        if !row.title.isEmpty || !row.lines.isEmpty {
            Button(row.card["button"] as? String ?? tr("assistant.confirm")) { act("confirm", ["choices": selected]) }
                .buttonStyle(.borderedProminent)
                .disabled(!row.choices.allSatisfy { selected[$0.string("key")] != nil })
        }
    }

    @ViewBuilder private var options: some View {
        ForEach(row.options.indices, id: \.self) { index in
            let option = row.options[index]
            Button(option.string("label")) {
                if let kind = option["pick"] as? String { pick = kind }
                else if let item = option["item"] as? String { act("answer", ["itemId": item]) }
                else if let value = option["value"] as? String { act("answer", ["choice": value]) }
                else { input = option.string("label").trimmingCharacters(in: CharacterSet(charactersIn: "…")) }
            }
        }
        if !pick.isEmpty {
            ForEach(book.active.filter { $0.kind.rawValue == pick || (pick == "source" && $0.kind != .expense) }) { item in
                Button(item.title) { act("answer", ["itemId": item.id]) }
            }
        }
    }
}
