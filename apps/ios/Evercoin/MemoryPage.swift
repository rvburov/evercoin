import SwiftUI

// Настройки → «Помощник» → «Что запомнил»: карты, магазины по статьям, отправители доходов, «Спрашивать каждый раз», давние
struct MemoryPage: View {
    @ObservedObject var session: MobileSession
    @State private var query = ""
    @State private var opened: MemoryEntry?
    @State private var adding: MemoryEntry?
    private let shown = 4

    var body: some View {
        let book = session.book ?? Book(items: [], entries: [])
        let usage = memoryUsage(book)
        List {
            if !query.trimmingCharacters(in: .whitespaces).isEmpty {
                let found = searchMemories(book.memories, query)
                Section(found.isEmpty ? tr("memory.nothing") : tr("memory.found").replacingOccurrences(of: "{{count}}", with: String(found.count))) {
                    ForEach(found) { entry in
                        MemoryRow(session: session, entry: entry, usage: usage[entry.id], showItem: true) { opened = entry }
                    }
                }
            } else {
                if book.memories.isEmpty { Text(tr("memory.blank")).foregroundStyle(Ink.fg2) }
                let cards = memoryOrder(book.memories.filter { $0.kind == .account }, usage, "often")
                Section(tr("memory.accounts")) {
                    ForEach(cards.prefix(shown)) { entry in
                        MemoryRow(session: session, entry: entry, usage: usage[entry.id], showItem: true) { opened = entry }
                    }
                    if cards.count > shown {
                        NavigationLink(tr("memory.more").replacingOccurrences(of: "{{count}}", with: String(cards.count - shown))) {
                            MemoryList(session: session, list: "account")
                        }
                    }
                    Button("+ " + tr("memory.add")) { adding = blank(.account, nil) }
                }
                ForEach([(Kind.expense, "memory.shops"), (Kind.income, "memory.incomes")], id: \.0) { kind, title in
                    let byItem = itemGroups(book, kind)
                    Section(tr(title)) {
                        ForEach(byItem.prefix(shown), id: \.0) { item, count in
                            NavigationLink { MemoryList(session: session, list: "item:" + item) } label: {
                                LabeledContent(itemName(book, item), value: String(count))
                            }
                        }
                        if byItem.count > shown {
                            NavigationLink(tr("memory.allItems")) { MemoryItems(session: session, kind: kind) }
                        }
                        Button("+ " + tr("memory.add")) { adding = blank(kind, nil) }
                    }
                }
                let ask = book.memories.filter { $0.ask || ($0.itemId == nil && $0.kind != .account) }
                let stale = staleMemories(book, usage, today: Dates.day())
                Section(tr("memory.other")) {
                    NavigationLink { MemoryList(session: session, list: "ask") } label: {
                        LabeledContent { Text(String(ask.count)) } label: { SettingText(tr("memory.askEach"), tr("memory.askEachHint")) }
                    }
                    NavigationLink { MemoryList(session: session, list: "stale") } label: {
                        LabeledContent { Text(String(stale.count)) } label: { SettingText(tr("memory.stale"), tr("memory.staleHint")) }
                    }
                }
            }
        }
        .searchable(text: $query, prompt: tr("memory.find"))
        .navigationTitle(tr("memory.all"))
        .modifier(MemorySheets(session: session, opened: $opened, adding: $adding))
    }
}

private func blank(_ kind: Kind, _ item: String?) -> MemoryEntry {
    MemoryEntry(id: "", kind: kind, name: "", names: [], itemId: item, manual: true)
}

private func itemName(_ book: Book, _ id: String) -> String { book.items.first { $0.id == id }?.title ?? tr(id) }

private func itemGroups(_ book: Book, _ kind: Kind) -> [(String, Int)] {
    var counts: [String: Int] = [:]
    var order: [String] = []
    for entry in book.memories where entry.kind == kind {
        guard let item = entry.itemId else { continue }
        if counts[item] == nil { order.append(item) }
        counts[item, default: 0] += 1
    }
    return order.enumerated().sorted { (counts[$0.element]!, -$0.offset) > (counts[$1.element]!, -$1.offset) }.map { ($0.element, counts[$0.element]!) }
}

private func memoryOrder(_ rows: [MemoryEntry], _ usage: [String: MemoryUsage], _ sort: String) -> [MemoryEntry] {
    switch sort {
    case "fresh": return rows.sorted { (usage[$0.id]?.last ?? $0.createdAt) > (usage[$1.id]?.last ?? $1.createdAt) }
    case "name": return rows.sorted { $0.name.lowercased() < $1.name.lowercased() }
    default:
        return rows.sorted { a, b in
            let left = usage[a.id]?.count ?? 0, right = usage[b.id]?.count ?? 0
            return left != right ? left > right : a.name.lowercased() < b.name.lowercased()
        }
    }
}

// Все статьи с запомненными магазинами или отправителями
private struct MemoryItems: View {
    @ObservedObject var session: MobileSession
    let kind: Kind
    var body: some View {
        let book = session.book ?? Book(items: [], entries: [])
        List {
            ForEach(itemGroups(book, kind).sorted { itemName(book, $0.0) < itemName(book, $1.0) }, id: \.0) { item, count in
                NavigationLink { MemoryList(session: session, list: "item:" + item) } label: {
                    LabeledContent(itemName(book, item), value: String(count))
                }
            }
        }.navigationTitle(tr(kind == .expense ? "memory.shops" : "memory.incomes"))
    }
}

// Список записей: карты, магазины одной статьи, «Спрашивать каждый раз» или давние; порядок — чаще, недавно, по имени
private struct MemoryList: View {
    @ObservedObject var session: MobileSession
    let list: String
    @State private var sort = "often"
    @State private var opened: MemoryEntry?
    @State private var adding: MemoryEntry?

    var body: some View {
        let book = session.book ?? Book(items: [], entries: [])
        let usage = memoryUsage(book)
        let stale = staleMemories(book, usage, today: Dates.day())
        let item = list.hasPrefix("item:") ? String(list.dropFirst(5)) : ""
        let rows: [MemoryEntry] = list == "account" ? book.memories.filter { $0.kind == .account }
            : list == "ask" ? book.memories.filter { $0.ask || ($0.itemId == nil && $0.kind != .account) }
            : list == "stale" ? stale : book.memories.filter { $0.itemId == item }
        let kind = rows.first?.kind ?? book.items.first { $0.id == item }?.kind ?? .expense
        let hint = list == "ask" ? "memory.listHint.ask" : list == "stale" ? "memory.listHint.stale"
            : "memory.listHint." + kind.rawValue
        List {
            Section {
                Picker(tr("memory.sort.label"), selection: $sort) {
                    Text(tr("memory.sort.often")).tag("often")
                    Text(tr("memory.sort.fresh")).tag("fresh")
                    Text(tr("memory.sort.name")).tag("name")
                }.pickerStyle(.segmented)
            } header: { Text(tr(hint)).textCase(nil) }
            Section {
                ForEach(memoryOrder(rows, usage, sort)) { entry in
                    MemoryRow(session: session, entry: entry, usage: usage[entry.id], showItem: ["ask", "stale", "account"].contains(list)) {
                        opened = entry
                    }
                }
            }
            if list == "stale" && !stale.isEmpty {
                Button(tr("memory.forgetAll").replacingOccurrences(of: "{{count}}", with: String(stale.count)), role: .destructive) {
                    let text = plural("memory.forgotMany", stale.count)
                    session.memories(save: [], forget: stale.map(\.id)) { session.toast = Toast(text: "common.saved", plain: text) }
                }
            }
            if !item.isEmpty { Button("+ " + tr("memory.add")) { adding = blank(kind, item) } }
        }
        .navigationTitle(list == "account" ? tr("memory.accounts") : list == "ask" ? tr("memory.askEach")
                         : list == "stale" ? tr("memory.stale") : itemName(book, item))
        .modifier(MemorySheets(session: session, opened: $opened, adding: $adding))
    }
}

// Строка записи; свайп влево — «Забыть» с «Отменить»
private struct MemoryRow: View {
    @ObservedObject var session: MobileSession
    let entry: MemoryEntry
    let usage: MemoryUsage?
    let showItem: Bool
    let open: () -> Void

    var body: some View {
        let book = session.book ?? Book(items: [], entries: [])
        let others = entry.names.filter { $0 != entry.name }
        var sub: [String] = []
        if showItem, let item = entry.itemId { sub.append(itemName(book, item)) }
        if let usage {
            sub.append(plural("memory.times", usage.count) + " · " + tr("memory.last").replacingOccurrences(of: "{{date}}", with: usage.last))
        } else { sub.append(tr(entry.manual ? "memory.byYou" : "memory.notYet")) }
        return Button(action: open) {
            SettingText(entry.name + (others.isEmpty ? "" : " · " + others.joined(separator: ", ")), sub.joined(separator: " · "))
        }
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) { forgetMemory(session, entry) } label: {
                Text(tr("memory.forgetName").replacingOccurrences(of: "{{name}}", with: "").trimmingCharacters(in: .whitespaces))
            }
        }
    }
}

@MainActor private func forgetMemory(_ session: MobileSession, _ entry: MemoryEntry) {
    session.memories(save: [], forget: [entry.id]) {
        session.toast = Toast(text: "memory.forgot", plain: tr("memory.forgot").replacingOccurrences(of: "{{name}}", with: entry.name)) {
            session.memories(save: [entry])
        }
    }
}

// Окна записи: правка существующей и новая
private struct MemorySheets: ViewModifier {
    @ObservedObject var session: MobileSession
    @Binding var opened: MemoryEntry?
    @Binding var adding: MemoryEntry?

    func body(content: Content) -> some View {
        let book = session.book ?? Book(items: [], entries: [])
        content
            .sheet(item: $opened) { entry in
                MemorySheet(book: book, entry: entry, forget: { opened = nil; forgetMemory(session, entry) }) { changed in
                    let (save, drop) = saveMemory(book.memories, changed)
                    session.memories(save: save, forget: drop) { opened = nil }
                }.modifier(SessionStatus(session: session))
            }
            .sheet(item: Binding(get: { adding.map { Adding(entry: $0) } }, set: { adding = $0?.entry })) { shown in
                MemorySheet(book: book, entry: shown.entry, forget: nil) { fresh in
                    guard let learned = learnMemory(book.memories, kind: fresh.kind, name: fresh.name, itemId: fresh.itemId, ask: fresh.ask,
                                                    manual: true, create: { made in
                        MemoryEntry(id: UUID().uuidString.lowercased(), kind: made.kind, name: made.name, names: made.names,
                                    itemId: made.itemId, ask: made.ask, manual: true, createdAt: ISO8601DateFormatter().string(from: Date()))
                    }) else { return }
                    let (save, drop) = saveMemory(book.memories, learned)
                    session.memories(save: save, forget: drop) { adding = nil }
                }.modifier(SessionStatus(session: session))
            }
    }
}

private struct Adding: Identifiable {
    let entry: MemoryEntry
    var id: String { "new-" + entry.kind.rawValue + (entry.itemId ?? "") }
}

// Окно записи: название, как пишет банк, куда записывать, «Спрашивать каждый раз», «Забыть»
private struct MemorySheet: View {
    @Environment(\.dismiss) private var dismiss
    let book: Book
    let entry: MemoryEntry
    let forget: (() -> Void)?
    let save: (MemoryEntry) -> Void
    @State private var name: String
    @State private var names: [String]
    @State private var bank = ""
    @State private var item: String?
    @State private var ask: Bool

    init(book: Book, entry: MemoryEntry, forget: (() -> Void)?, save: @escaping (MemoryEntry) -> Void) {
        self.book = book
        self.entry = entry
        self.forget = forget
        self.save = save
        _name = State(initialValue: entry.name)
        _names = State(initialValue: entry.names)
        _item = State(initialValue: entry.itemId)
        _ask = State(initialValue: entry.ask)
    }

    var body: some View {
        let kind = entry.kind
        let clean = cleanMemoryName(name)
        let valid = !memoryKey(clean, kind).isEmpty
        let other = entry.id.isEmpty && valid ? exactMemory(clean, kind, book.memories) : nil
        let note = !name.isEmpty && !valid ? tr("memory.badName")
            : other != nil && other?.itemId == item ? tr("memory.already")
            : other != nil ? tr("memory.elsewhere").replacingOccurrences(of: "{{item}}", with: other?.itemId.map { itemName(book, $0) } ?? "—")
            : entry.id.isEmpty ? tr("memory.addHint." + kind.rawValue) : ""
        NavigationStack {
            Form {
                Section {
                    TextField(tr("memory.name"), text: Binding(get: { name }, set: { name = String($0.prefix(memoryNameMax)) }))
                } footer: { if !note.isEmpty { Text(note).foregroundStyle(!name.isEmpty && !valid ? Ink.expenseInk : Ink.fg2) } }
                if !entry.id.isEmpty {
                    Section(tr("memory.bankNames")) {
                        ForEach(names, id: \.self) { raw in Text(raw) }
                            .onDelete { names.remove(atOffsets: $0) }
                        HStack {
                            TextField(tr("memory.bankName"), text: Binding(get: { bank }, set: { bank = String($0.prefix(memoryNameMax)) }))
                            Button(tr("common.add")) {
                                let added = cleanMemoryName(bank)
                                if !memoryKey(added, kind).isEmpty { names.append(added) }
                                bank = ""
                            }.disabled(bank.trimmingCharacters(in: .whitespaces).isEmpty || names.count >= memoryNamesMax)
                        }
                    }
                }
                Section(tr(kind == .account ? "memory.whereAccount" : "memory.where")) {
                    if kind != .account {
                        Button { ask = true; item = nil } label: { check(tr("memory.askEach"), ask) }
                    }
                    ForEach(book.active.filter { $0.kind == kind }) { row in
                        Button { item = row.id; ask = false } label: { check(row.title, item == row.id && !ask) }
                    }
                }
                if let forget {
                    Section {
                        Button(tr("memory.forget." + kind.rawValue), role: .destructive, action: forget)
                    } footer: { Text(tr("memory.forgetHint")) }
                }
            }
            .navigationTitle(tr((entry.id.isEmpty ? "memory.addTitle." : "memory.title.") + kind.rawValue))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("common.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr(other != nil ? "memory.move" : "common.save")) {
                        var changed = entry
                        changed.name = clean
                        changed.names = names
                        changed.itemId = item
                        changed.ask = ask
                        save(changed)
                    }.disabled(!valid || (item == nil && !ask) || (other != nil && other?.itemId == item))
                }
            }
        }
    }

    private func check(_ title: String, _ on: Bool) -> some View {
        HStack {
            Text(title).foregroundStyle(Ink.fg)
            Spacer()
            if on { Image(systemName: "checkmark").foregroundStyle(Ink.accent) }
        }
    }
}

// ---------- раздел «Для помощника» в карточке статьи ----------

// Частых записей в карточке, как CHIPS в вебе
private let memoryChips = 3

// Черновик раздела: записи и подсказка уходят на сервер по «Сохранить» карточки
struct ItemMemoryDraft {
    var memories: [MemoryEntry]
    var hint: String
    // Добавленные сейчас — первыми: видно, что они появились
    var fresh: [String] = []
    var opened: MemoryEntry? = nil
    var adding = false
    var all = false

    func book(_ book: Book) -> Book {
        var draft = book
        draft.memories = memories
        return draft
    }

    func own(_ book: Book, _ itemId: String) -> [MemoryEntry] {
        memoryOrder(memories.filter { $0.itemId == itemId }, memoryUsage(self.book(book)), "often")
    }

    mutating func forget(_ entry: MemoryEntry) { memories.removeAll { $0.id == entry.id } }

    mutating func save(_ entry: MemoryEntry) {
        let (save, drop) = saveMemory(memories, entry)
        memories = applyMemories(memories, save: save, forget: drop)
    }
}

private func memoryListTitle(_ kind: Kind) -> String { tr("memory.list." + kind.rawValue) }

// Строки раздела в форме карточки: частые записи, «Еще», «Добавить» и подсказка
struct ItemMemorySection: View {
    let book: Book
    let kind: Kind
    let itemId: String
    @Binding var draft: ItemMemoryDraft

    var body: some View {
        let own = draft.own(book, itemId)
        let shown = Array((own.filter { draft.fresh.contains($0.id) } + own.filter { !draft.fresh.contains($0.id) }).prefix(memoryChips))
        Section(tr("memory.section")) {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(memoryListTitle(kind)).font(.caption).foregroundStyle(Ink.fg2)
                    Spacer()
                    if !own.isEmpty { Text(String(own.count)).font(.caption).foregroundStyle(Ink.fg2) }
                }
                if own.isEmpty { Text(tr("memory.empty")).font(.subheadline).foregroundStyle(Ink.fg3) }
                Flow(spacing: 6) {
                    ForEach(shown) { entry in
                        HStack(spacing: 4) {
                            Button(entry.name) { draft.opened = entry }
                                .accessibilityLabel(tr("memory.openName").replacingOccurrences(of: "{{name}}", with: entry.name))
                            Button { draft.forget(entry) } label: { Image(systemName: "xmark").font(.caption2) }
                                .accessibilityLabel(tr("memory.forgetName").replacingOccurrences(of: "{{name}}", with: entry.name))
                        }
                        .buttonStyle(.borderless).lineLimit(1)
                        .padding(.horizontal, 10).padding(.vertical, 6)
                        .background(Capsule().fill(Ink.surface2))
                    }
                    if own.count > shown.count {
                        Button(tr("memory.more").replacingOccurrences(of: "{{count}}", with: String(own.count - shown.count)) + " ›") { draft.all = true }
                            .buttonStyle(.borderless).padding(.vertical, 6)
                    }
                    Button { draft.adding = true } label: { Label(tr("memory.add"), systemImage: "plus") }
                        .buttonStyle(.borderless).padding(.vertical, 6)
                        .accessibilityLabel(tr("memory.add") + ": " + memoryListTitle(kind).lowercased())
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(tr("memory.hint")).font(.caption).foregroundStyle(Ink.fg2)
                TextField(tr("memory.hintEmpty"), text: Binding(get: { draft.hint }, set: { value in
                    let flat = value.replacingOccurrences(of: "\\s*\\n\\s*", with: " ", options: .regularExpression)
                    draft.hint = String(flat.prefix(hintMax))
                }), axis: .vertical)
            }
        }
    }
}

// Окна раздела — на уровне карточки, а не строки формы: строки формы создаются заново при прокрутке
struct ItemMemorySheets: ViewModifier {
    let book: Book
    let kind: Kind
    let itemId: String
    @Binding var draft: ItemMemoryDraft

    func body(content: Content) -> some View {
        content
            .sheet(item: $draft.opened) { entry in
                MemorySheet(book: draft.book(book), entry: entry, forget: { draft.opened = nil; draft.forget(entry) }) { changed in
                    draft.opened = nil
                    draft.save(changed)
                }
            }
            .sheet(isPresented: $draft.adding) {
                AddMemorySheet(book: draft.book(book), kind: kind, itemId: itemId) { entry in
                    draft.adding = false
                    draft.fresh.insert(entry.id, at: 0)
                    draft.save(entry)
                }
            }
            .sheet(isPresented: $draft.all) { DraftMemoryList(book: book, kind: kind, itemId: itemId, draft: $draft) }
    }
}

// «Еще N»: все записи статьи; свайп влево — «Забыть», правка — в окне записи. Всё — в черновике карточки
private struct DraftMemoryList: View {
    @Environment(\.dismiss) private var dismiss
    let book: Book
    let kind: Kind
    let itemId: String
    @Binding var draft: ItemMemoryDraft
    @State private var opened: MemoryEntry?

    var body: some View {
        let usage = memoryUsage(draft.book(book))
        NavigationStack {
            List(draft.own(book, itemId)) { entry in
                let sub = usage[entry.id].map { plural("memory.times", $0.count) + " · " + tr("memory.last").replacingOccurrences(of: "{{date}}", with: $0.last) }
                    ?? tr(entry.manual ? "memory.byYou" : "memory.notYet")
                Button { opened = entry } label: { SettingText(entry.name, sub) }
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) { draft.forget(entry) } label: {
                            Text(tr("memory.forgetName").replacingOccurrences(of: "{{name}}", with: "").trimmingCharacters(in: .whitespaces))
                        }
                    }
            }
            .navigationTitle(memoryListTitle(kind))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(tr("common.done")) { dismiss() } } }
            .sheet(item: $opened) { entry in
                MemorySheet(book: draft.book(book), entry: entry, forget: { opened = nil; draft.forget(entry) }) { changed in
                    opened = nil
                    draft.save(changed)
                }
            }
        }
    }
}

// «Добавить» из карточки: одно поле. Такое название уже у другой статьи — предложим перенести
private struct AddMemorySheet: View {
    @Environment(\.dismiss) private var dismiss
    let book: Book
    let kind: Kind
    let itemId: String
    let add: (MemoryEntry) -> Void
    @State private var value = ""

    var body: some View {
        let name = cleanMemoryName(value)
        let valid = !memoryKey(name, kind).isEmpty
        let same = valid ? exactMemory(name, kind, book.memories) : nil
        let here = same?.itemId == itemId
        let note = same.map { $0.itemId == itemId ? tr("memory.already") : $0.ask ? tr("memory.askNow")
                : tr("memory.elsewhere").replacingOccurrences(of: "{{item}}", with: $0.itemId.map { itemName(book, $0) } ?? "") }
            ?? (!value.trimmingCharacters(in: .whitespaces).isEmpty && !valid ? tr("memory.badName") : tr("memory.addHint." + kind.rawValue))
        NavigationStack {
            Form {
                Section {
                    TextField(tr("memory.name"), text: Binding(get: { value }, set: { value = String($0.prefix(memoryNameMax)) }))
                } footer: { Text(note).foregroundStyle(!value.isEmpty && !valid ? Ink.expenseInk : Ink.fg2) }
            }
            .navigationTitle(tr("memory.addTitle." + kind.rawValue))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("common.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr(same != nil && !here ? "memory.move" : "memory.add")) {
                        if var moved = same {
                            moved.itemId = itemId
                            moved.ask = false
                            add(moved)
                        } else {
                            add(MemoryEntry(id: UUID().uuidString.lowercased(), kind: kind, name: name, names: [], itemId: itemId,
                                            manual: true, createdAt: ISO8601DateFormatter().string(from: Date())))
                        }
                    }.disabled(!valid || here)
                }
            }
        }
    }
}
