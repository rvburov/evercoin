import SwiftUI

private enum Field { case item, plan, tag, currency, archive }

private struct Editor: Identifiable {
    let id = UUID()
    var field: Field
    var kind: Kind? = nil
    var item: Item? = nil
    var tag: String? = nil

    var title: String {
        switch field {
        case .currency: return tr("settings.mainCurrency")
        case .tag: return tr("tags.edit")
        case .plan: return tr("item.plan.month")
        case .archive: return tr(item?.archived == true ? "archive.restore" : "assistant.card.tag.archive")
        case .item: return tr((item == nil ? "home.add." : "item.edit.") + (kind?.rawValue ?? "account"))
        }
    }
}

struct Catalog: View {
    @ObservedObject var session: MobileSession
    let book: Book
    @State private var editor: Editor?
    var body: some View {
        VStack(spacing: 16) {
            Button(tr("settings.mainCurrency") + " · " + book.currency) { editor = Editor(field: .currency) }
            DisclosureGroup(tr("settings.editHome")) {
                ForEach(Kind.allCases, id: \.self) { kind in
                    Button("+ " + tr("home.add." + kind.rawValue)) { editor = Editor(field: .item, kind: kind) }
                        .buttonStyle(.bordered).padding(.top, 10)
                    ForEach(book.active.filter { $0.kind == kind }) { item in
                        HStack {
                            Button(item.title) { editor = Editor(field: .item, kind: kind, item: item) }
                            Spacer()
                            if kind != .account {
                                Button(money(item.plan, exact: true, currency: book.currency)) {
                                    editor = Editor(field: .plan, kind: kind, item: item)
                                }
                            }
                            Button { editor = Editor(field: .archive, kind: kind, item: item) } label: {
                                Image(systemName: "archivebox").frame(width: 44, height: 44)
                            }.accessibilityLabel(tr("assistant.card.tag.archive"))
                        }
                    }
                }
                Text(tr("archive.title")).font(.headline).padding(.top)
                ForEach(book.items.filter { $0.archived }) { item in
                    Button(item.title + " · " + tr("archive.restore")) {
                        editor = Editor(field: .archive, kind: item.kind, item: item)
                    }.padding(6)
                }
            }
            DisclosureGroup(tr("settings.tags")) {
                Button("+ " + tr("tags.edit")) { editor = Editor(field: .tag) }.buttonStyle(.bordered)
                // По имени, как в вебе: id случайный и порядка не задает
                ForEach(book.tags.keys.sorted { book.tags[$0]!.localizedCaseInsensitiveCompare(book.tags[$1]!) == .orderedAscending }, id: \.self) { id in
                    Button(book.tags[id] ?? "") { editor = Editor(field: .tag, tag: id) }.padding(6)
                }
            }
        }.padding()
        .sheet(item: $editor) { edit in
            CatalogForm(edit: edit, book: book) { action in session.update(action) { editor = nil } }
                .interactiveDismissDisabled(session.busy)
                .modifier(SessionStatus(session: session))
        }
    }
}

private struct CatalogForm: View {
    @Environment(\.dismiss) private var dismiss
    let edit: Editor
    let book: Book
    let submit: (CatalogChange) -> Void
    @State private var name: String
    @State private var currency: String
    @State private var included: Bool
    @State private var cash = false
    @State private var amount: String

    init(edit: Editor, book: Book, submit: @escaping (CatalogChange) -> Void) {
        self.edit = edit
        self.book = book
        self.submit = submit
        _name = State(initialValue: edit.item?.name ?? book.tags[edit.tag ?? ""] ?? "")
        _currency = State(initialValue: edit.item?.currency ?? book.currency)
        _included = State(initialValue: edit.item?.included ?? true)
        let value = edit.field == .plan ? (edit.item?.plan ?? 0) : 0
        _amount = State(initialValue: value == 0 ? "0" : String(value / 100) + String(format: ",%02lld", value % 100))
    }

    var body: some View {
        let creating = edit.item == nil
        let account = edit.kind == .account
        let withName = edit.field == .item || edit.field == .tag
        let withSum = edit.field == .plan || (creating && edit.field == .item)
        let text = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let validName = !text.isEmpty && text.utf16.count <= (edit.field == .tag ? 40 : 60)
        let value = catalogAmount(amount, signed: account)
        NavigationStack {
            Form {
                if edit.field == .archive && account && edit.item?.archived == false { Text(tr("mobile.archiveWarning")) }
                if withName { TextField(tr("item.name"), text: $name) }
                else if let item = edit.item { Text(item.title) }
                if edit.field == .currency || (account && creating) {
                    Picker(tr("item.currency"), selection: $currency) {
                        ForEach(["RUB", "USD", "EUR", "GBP", "CNY"], id: \.self) { Text($0).tag($0) }
                    }
                }
                if account && edit.field == .item {
                    if creating { Toggle(tr("item.accountType.cash"), isOn: $cash) }
                    Toggle(tr("item.includeInTotal"), isOn: $included)
                }
                if withSum {
                    Section {
                        TextField("0", text: $amount).keyboardType(account ? .numbersAndPunctuation : .decimalPad)
                    } header: {
                        Text(tr(account ? "archive.rest" : "item.plan.month") + " · " + sign(account ? currency : book.currency))
                    } footer: {
                        if !account { Text(tr("item.plan.all")) }
                    }
                }
                Button(edit.field == .archive ? edit.title : tr("common.save")) {
                    let id = edit.item?.id ?? edit.tag ?? edit.id.uuidString.lowercased()
                    switch edit.field {
                    case .currency: submit(.currency(currency))
                    case .archive: if let item = edit.item { submit(.archive(item)) }
                    case .tag: submit(.tag(id, text, edit.tag == nil))
                    case .plan: if let value { submit(.budget(id, value)) }
                    case .item:
                        if let kind = edit.kind {
                            submit(.item(id, kind, text, creating, value ?? 0, currency, included, cash))
                        }
                    }
                }.disabled((withName && !validName) || (withSum && value == nil))
            }
            .navigationTitle(edit.title).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(tr("common.cancel")) { dismiss() } } }
        }
    }
}
