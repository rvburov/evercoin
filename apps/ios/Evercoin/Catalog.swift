import SwiftUI

// Иконка нового счета по типу, как ACCOUNT_TYPES в apps/web/src/data.ts
let accountTypes = [("cash", "wallet"), ("current", "card"), ("deposit", "piggy"), ("investment", "chart"), ("loan", "bank")]

// Цвет новой статьи: доходы синие, расходы по кругу палитры (defaultColor в вебе)
func defaultColor(_ kind: Kind, _ index: Int) -> String {
    switch kind {
    case .income: return "s1"
    case .account: return "s4"
    case .expense: return ["s3", "s2", "s7", "s1", "sky", "s6", "s8", "s4", "brown", "graphite"][index % 10]
    }
}

private enum Sheet: Identifiable {
    case item(Kind, Item?), archived(Item), remainder(Item), tag(String), currency, newTag, plan(Item), extend(Item), draft(Item, String?)
    var id: String {
        switch self {
        case let .draft(item, _): return "draft-" + item.id
        case let .item(kind, item): return "item-" + kind.rawValue + (item?.id ?? "")
        case let .extend(item): return "extend-" + item.id
        case let .archived(item): return "archived-" + item.id
        case let .remainder(item): return "remainder-" + item.id
        case let .tag(id): return "tag-" + id
        case .currency: return "currency"
        case .newTag: return "new-tag"
        case let .plan(item): return "plan-" + item.id
        }
    }
}

// Что открыть: окно статьи, план, удаление, валюту, статью в архиве, метку
enum CatalogRequest: Equatable {
    // extend — вклад на новый срок: карточка с новыми условиями, они уйдут на сервер и без правки
    // draft — новый счет с готовыми полями (долг из «Долгов» в отдельный счет) и счетом, откуда деньги
    case item(Kind, Item?), plan(Item), delete(Item), currency, archived(Item), tag(String), newTag, extend(Item), draft(Item, String?)
    private var key: String {
        switch self {
        case let .draft(item, money): return "draft-" + item.id + (money ?? "")
        case let .item(kind, item): return "item-" + kind.rawValue + (item?.id ?? "")
        case let .extend(item): return "extend-" + item.id
        case let .plan(item): return "plan-" + item.id
        case let .delete(item): return "delete-" + item.id
        case .currency: return "currency"
        case let .archived(item): return "archived-" + item.id
        case let .tag(id): return "tag-" + id
        case .newTag: return "new-tag"
        }
    }
    static func == (a: CatalogRequest, b: CatalogRequest) -> Bool { a.key == b.key }
}

// Окна статей, архива и меток. Сам ничего не рисует: строки в настройках и правка главной присылают request
struct Catalog: View {
    @ObservedObject var session: MobileSession
    let book: Book
    @Binding var request: CatalogRequest?
    @State private var sheet: Sheet?
    @State private var deleting: Item?

    // «Удалить»: пустая статья — вопрос, счет с остатком или долгом — «Куда перенести остаток»
    private func remove(_ item: Item) {
        sheet = nil
        if item.kind == .account && restOf(book, item) != 0 {
            Task { @MainActor in sheet = .remainder(item) }
        } else { deleting = item }
    }

    var body: some View {
        Color.clear.frame(width: 0, height: 0)
        .onChange(of: request, initial: true) { _, asked in
            guard let asked else { return }
            request = nil
            switch asked {
            case let .item(kind, item): sheet = .item(kind, item)
            case let .extend(item): sheet = .extend(item)
            case let .draft(item, money): sheet = .draft(item, money)
            case let .plan(item): sheet = item.kind == .account ? .item(item.kind, item) : .plan(item)
            case let .delete(item): remove(item)
            case .currency: sheet = .currency
            case let .archived(item): sheet = .archived(item)
            case let .tag(id): sheet = .tag(id)
            case .newTag: sheet = .newTag
            }
        }
        .sheet(item: $sheet) { current in
            Group {
                switch current {
                case let .item(kind, item):
                    ItemSheet(book: book, kind: kind, item: item, delete: remove) { change in session.update(change) { sheet = nil } }
                case let .extend(item):
                    ItemSheet(book: book, kind: .account, item: item, extend: true, delete: remove) { change in session.update(change) { sheet = nil } }
                case let .draft(item, money):
                    ItemSheet(book: book, kind: .account, item: nil, draft: item, moneyId: money, delete: remove) { change in
                        session.update(change) { sheet = nil }
                    }
                case let .archived(item):
                    ArchiveSheet(book: book, item: item, zero: { sheet = .remainder(item) }) { session.archive(item) { sheet = nil } }
                case let .remainder(account):
                    Remainder(book: book, account: account) { target in session.closeAccount(account, to: target) { sheet = nil } }
                case let .tag(id):
                    TagSheet(book: book, id: id, delete: { count in session.removeTag(id, count: count) { sheet = nil } }) { changes in
                        session.updateAll(changes) { sheet = nil }
                    }
                case .currency, .newTag, .plan, .extend, .draft:
                    CatalogForm(sheet: current, book: book) { change in session.update(change) { sheet = nil } }
                }
            }
            .interactiveDismissDisabled(session.busy)
            .modifier(SessionStatus(session: session))
        }
        .alert(deleting.map { tr("app.deleteItemQ").replacingOccurrences(of: "{{name}}", with: $0.title) } ?? "",
               isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { item in
            Button(tr("common.delete"), role: .destructive) { session.archive(item) { deleting = nil } }
            Button(tr("common.cancel"), role: .cancel) { deleting = nil }
        } message: { item in
            Text(tr("app.deleteItemHint") + (item.kind == .account && item.interest != nil ? "\n\n" + tr("mobile.archiveWarning") : ""))
        }
    }
}

// Окно статьи: иконка, название, цвет; у счета — валюта, тип, «Учитывать в общем балансе» и условия
private struct ItemSheet: View {
    @Environment(\.dismiss) private var dismiss
    let book: Book
    let kind: Kind
    let item: Item?
    let delete: (Item) -> Void
    let submit: (CatalogChange) -> Void
    @State private var id: String
    @State private var name: String
    @State private var icon: String
    @State private var color: String
    @State private var type: String
    @State private var currency: String
    @State private var included: Bool
    @State private var amount = "0"
    @State private var terms: TermsForm
    @State private var picking = false
    // Операция открытия: при повторе после обрыва связи — тот же идентификатор
    @State private var moveId = UUID().uuidString.lowercased()
    // «Для помощника»: черновик до «Сохранить», как остальные поля; known — записи на момент открытия
    @State private var memo: ItemMemoryDraft
    @State private var known: [MemoryEntry]

    // draft — новый счет с готовыми полями, moneyId — откуда деньги для его операции открытия
    init(book: Book, kind: Kind, item: Item?, extend: Bool = false, draft: Item? = nil, moneyId: String? = nil,
         delete: @escaping (Item) -> Void, submit: @escaping (CatalogChange) -> Void) {
        self.book = book
        self.kind = kind
        self.item = item
        self.delete = delete
        self.submit = submit
        let seed = item ?? draft
        _id = State(initialValue: item?.id ?? UUID().uuidString.lowercased())
        _name = State(initialValue: seed?.title ?? "")
        let fallback = kind == .income ? "money" : kind == .account ? "card" : "cart"
        _icon = State(initialValue: seed?.icon.flatMap { itemIcons.contains($0) ? $0 : nil } ?? fallback)
        _color = State(initialValue: seed?.color ?? defaultColor(kind, book.items.filter { $0.kind == kind }.count))
        _type = State(initialValue: seed?.type ?? "current")
        _currency = State(initialValue: seed?.currency ?? book.currency)
        _included = State(initialValue: seed?.included ?? true)
        var form = item.map { TermsForm($0, balance: restOf(book, $0)) } ?? draft.map { TermsForm($0, balance: 0) } ?? TermsForm()
        form.changed = extend || draft != nil
        form.moneyId = item == nil ? moneyId : nil
        _terms = State(initialValue: form)
        _memo = State(initialValue: ItemMemoryDraft(memories: book.memories, hint: item?.hint ?? ""))
        _known = State(initialValue: book.memories)
    }

    var body: some View {
        let creating = item == nil
        let account = kind == .account
        let live = { (other: String) in
            book.active.contains { $0.id == other && $0.id != id && $0.kind == .account && $0.currency == currency && $0.type != "loan" }
        }
        let settled = account ? terms.settle(type, live: live) : nil
        // Вклад и кредит заводят с суммой из условий: остаток — по графику на сегодня
        let fromTerms = creating && (type == "deposit" || (type == "loan" && isCredit(terms.view)))
        let value = catalogAmount(amount, signed: account)
        let text = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let valid = !text.isEmpty && text.utf16.count <= 60 && (!creating || fromTerms || value != nil) && settled?.invalid != true
        // Условия уходят на сервер, только если их трогали или сменили тип
        let sendTerms = account && (terms.changed || (item.map { $0.type != type } ?? false) || (creating && ["deposit", "loan", "investment"].contains(type)))
        let tint = account ? Ink.account : Ink.of(color)
        NavigationStack {
            Form {
                if picking {
                    IconPicker(kind: kind, icon: icon, tint: tint) { icon = $0; picking = false }
                } else {
                    Section {
                        HStack(spacing: 12) {
                            Button { picking = true } label: { ItemCircle(item: Item(id: id, kind: kind, icon: icon), color: tint, size: 56) }
                                .buttonStyle(.plain).accessibilityLabel(tr("item.chooseIcon"))
                            TextField(tr("item.name"), text: $name)
                        }
                    }
                    if !account {
                        Section(tr("item.color.label")) {
                            LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 5), spacing: 10) {
                                ForEach(Ink.colors, id: \.self) { choice in
                                    Button { color = choice } label: {
                                        Circle().fill(Ink.of(choice)).frame(width: 36, height: 36)
                                            .overlay { if choice == color { Image(systemName: "checkmark").foregroundStyle(Ink.accentFg) } }
                                    }
                                    .buttonStyle(.plain).accessibilityLabel(tr("item.color." + choice))
                                    .accessibilityAddTraits(choice == color ? .isSelected : [])
                                }
                            }
                        }
                    }
                    if account {
                        if creating {
                            Picker(tr("item.currency"), selection: $currency) {
                                ForEach(["RUB", "USD", "EUR", "GBP", "CNY"], id: \.self) { Text($0).tag($0) }
                            }
                        }
                        Section {
                            Picker(tr("item.accountType.label"), selection: Binding(get: { type }, set: { next in
                                if creating && icon == accountTypes.first(where: { $0.0 == type })?.1 { icon = accountTypes.first { $0.0 == next }!.1 }
                                type = next
                            })) {
                                ForEach(accountTypes.map { $0.0 }, id: \.self) { Text(tr("item.accountType." + $0)).tag($0) }
                            }
                            Toggle(tr("item.includeInTotal"), isOn: $included)
                        } footer: { Text(tr("item.accountTypeHint." + type)) }
                        AccountFieldsView(book: book, type: type, form: $terms, owner: item?.id, currency: currency)
                        if let error = settled?.error { Text(tr(error)).foregroundStyle(Ink.expenseInk) }
                    }
                    if creating && !fromTerms {
                        Section {
                            TextField("0", text: $amount).keyboardType(account ? .numbersAndPunctuation : .decimalPad)
                        } header: {
                            Text(tr(account ? "archive.rest" : "item.plan.month") + " · " + sign(account ? currency : book.currency))
                        } footer: { if !account { Text(tr("item.plan.all")) } }
                    }
                    if book.prefs.memoryCards && item?.system != true {
                        ItemMemorySection(book: book, kind: kind, itemId: id, draft: $memo)
                    }
                    Button(tr("common.save")) {
                        let extra = sendTerms ? settled.map { (interest: $0.interest, terms: $0.terms) } : nil
                        let note = memo.hint.trimmingCharacters(in: .whitespacesAndNewlines)
                        // Деньги нового вклада или кредита пришли операцией: остаток счета — без нее
                        var move = creating ? settled.flatMap { openingMove(terms, $0, type: type, book: book, id: id, currency: currency) } : nil
                        move?.id = moveId
                        let opening = (fromTerms ? settled?.opening ?? 0 : value ?? 0) - (move.map { $0.targetId == id ? $0.amount : -$0.amount } ?? 0)
                        submit(.item(ItemEdit(id: id, kind: kind, name: text, create: creating, amount: opening, currency: currency,
                                              included: included, type: type, icon: icon, color: account ? nil : color, terms: extra,
                                              hint: note == (item?.hint ?? "") ? nil : note, memories: memoryDiff(known, memo.memories),
                                              move: move)))
                    }.disabled(!valid)
                    if let item {
                        Button(tr("item.delete." + kind.rawValue), role: .destructive) { delete(item) }
                    }
                }
            }
            .modifier(ItemMemorySheets(book: book, kind: kind, itemId: id, draft: $memo))
            .navigationTitle(picking ? tr("item.pickIcon") : tr((creating ? "home.add." : "item.edit.") + kind.rawValue))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(tr(picking ? "common.back" : "common.cancel")) { if picking { picking = false } else { dismiss() } } } }
        }
    }
}

// Выбор иконки: группы как в вебе; у расходов «Деньги» — после покупок и дома
private struct IconPicker: View {
    let kind: Kind
    let icon: String
    let tint: Color
    let pick: (String) -> Void
    var body: some View {
        let ordered = kind == .expense ? Array(iconGroups.dropFirst().dropLast()) + [iconGroups.first!, iconGroups.last!] : iconGroups
        ForEach(ordered.indices, id: \.self) { index in
            let (group, keys) = ordered[index]
            Section(tr("item.iconGroup." + group)) {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 6), spacing: 10) {
                    ForEach(keys, id: \.self) { key in
                        Button { pick(key) } label: {
                            Image("item-" + key).renderingMode(.template).resizable().scaledToFit().frame(width: 24, height: 24)
                                .foregroundStyle(key == icon ? Ink.accentFg : Ink.fg2)
                                .frame(width: 46, height: 46).background(key == icon ? tint : Ink.surface2, in: Circle())
                        }
                        .buttonStyle(.plain).accessibilityLabel(tr("item.icon").replacingOccurrences(of: "{{name}}", with: key))
                        .accessibilityAddTraits(key == icon ? .isSelected : [])
                    }
                }
            }
        }
    }
}

// Архив: счета с остатком не ноль сверху, с суммой, которая входит в баланс
struct ArchiveList: View {
    let book: Book
    let open: (Item) -> Void
    var body: some View {
        let rows = book.items.filter(\.archived)
        let rests = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0.kind == .account ? restOf(book, $0) : 0) })
        let loose = rows.filter { rests[$0.id] != 0 }
        if !loose.isEmpty {
            let inBalance = loose.filter(\.included).reduce(Int64(0)) {
                $0 + (convert(rests[$1.id]!, from: $1.currency, to: book.currency, date: Dates.day(), rates: book.rates) ?? 0)
            }
            Text(tr("archive.notZero")).font(.subheadline.weight(.medium))
            Text(tr("archive.inBalance").replacingOccurrences(of: "{{sum}}", with: money(inBalance, currency: book.currency)))
                .font(.footnote).foregroundStyle(Ink.fg2)
        }
        ForEach(loose + rows.filter { rests[$0.id] == 0 }) { item in
            Button { open(item) } label: {
                HStack(spacing: 10) {
                    ItemCircle(item: item, color: Ink.idle, size: 34)
                    Text(item.title).foregroundStyle(Ink.fg)
                    Spacer()
                    if rests[item.id]! != 0 { Text(money(rests[item.id]!, currency: item.currency)).foregroundStyle(Ink.expenseInk) }
                }
            }.padding(.vertical, 4)
        }
    }
}

// Статья в архиве: остаток, число операций и когда была в деле; «Обнулить остаток» и «Вернуть на главную»
private struct ArchiveSheet: View {
    let book: Book
    let item: Item
    let zero: () -> Void
    let restore: () -> Void
    var body: some View {
        let rest = item.kind == .account ? restOf(book, item) : 0
        let ops = book.entries.filter { $0.sourceId == item.id || $0.targetId == item.id }
        NavigationStack {
            Form {
                Section {
                    if item.kind == .account { LabeledContent(tr("archive.rest"), value: money(rest, exact: true, currency: item.currency)) }
                    LabeledContent(tr("archive.ops"), value: String(ops.count))
                    if let first = ops.map(\.date).min(), let last = ops.map(\.date).max() {
                        LabeledContent(tr("archive.span"), value: rangeLabel(first, last))
                    } else { Text(tr("archive.noOps")).foregroundStyle(Ink.fg2) }
                } header: { Text(tr("archive.sheet." + item.kind.rawValue)) }
                if rest != 0 {
                    Section {
                        Button(action: zero) {
                            VStack(alignment: .leading) {
                                Text(tr("archive.zero"))
                                Text(tr(rest > 0 ? "archive.zeroHint" : "archive.zeroHintDebt")).font(.footnote).foregroundStyle(Ink.fg2)
                            }
                        }
                    } footer: { Text(tr("archive.why")) }
                }
                Button(action: restore) {
                    VStack(alignment: .leading) {
                        Text(tr("archive.restore"))
                        Text(tr("archive.restoreHint." + item.kind.rawValue)).font(.footnote).foregroundStyle(Ink.fg2)
                    }
                }
            }
            .navigationTitle(item.title).navigationBarTitleDisplayMode(.inline)
        }
    }
}

// «Куда перенести остаток»: на свой счет той же валюты переводом или списать — остаток в расход, долг доходом
private struct Remainder: View {
    let book: Book
    let account: Item
    let pick: (Item) -> Void
    @State private var query = ""
    var body: some View {
        let rest = restOf(book, account)
        let debt = rest < 0
        let live = book.active.filter { $0.id != account.id }
        let found = { (rows: [Item]) in rows.filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) } }
        let groups = [("remainder.toAccount", found(live.filter { $0.kind == .account && $0.currency == account.currency })),
                      (debt ? "remainder.asIncome" : "remainder.asExpense", found(live.filter { $0.kind == (debt ? .income : .expense) }))]
        let count = groups.reduce(0) { $0 + $1.1.count }
        NavigationStack {
            List {
                Text(tr(account.archived ? "archive.zeroAsk" : "remainder.hint").replacingOccurrences(of: "{{name}}", with: account.title)
                    .replacingOccurrences(of: "{{sum}}", with: money(rest, currency: account.currency))).foregroundStyle(Ink.fg2)
                ForEach(groups.indices, id: \.self) { index in
                    let (title, rows) = groups[index]
                    if !rows.isEmpty {
                        Section(tr(title)) {
                            ForEach(rows) { row in
                                Button { pick(row) } label: {
                                    HStack(spacing: 10) {
                                        ItemCircle(item: row, color: row.kind == .account ? Ink.account : nil, size: 36)
                                        VStack(alignment: .leading) {
                                            Text(row.title).foregroundStyle(Ink.fg)
                                            if row.kind == .account {
                                                Text(tr("sheets.left").replacingOccurrences(of: "{{sum}}", with: money(restOf(book, row), currency: row.currency)))
                                                    .font(.caption).foregroundStyle(Ink.fg3)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if count == 0 { Text(tr(query.isEmpty ? "remainder.nowhere" : "sheets.nothingFound")).foregroundStyle(Ink.fg2) }
            }
            .searchable(text: $query, prompt: tr("sheets.findByName"))
            .navigationTitle(tr(debt ? "remainder.titleDebt" : "remainder.title")).navigationBarTitleDisplayMode(.inline)
        }
    }
}

// Метки по статьям: сначала метки статей, потом «Общие»; число — операции с меткой
struct TagList: View {
    let book: Book
    let open: (String) -> Void
    @State private var query = ""
    var body: some View {
        let counts = book.entries.flatMap(\.tagIds).reduce(into: [String: Int]()) { $0[$1, default: 0] += 1 }
        let found = book.tags.filter { query.isEmpty || $0.value.localizedCaseInsensitiveContains(query) }
        let owners = Array(Set(found.keys.map { book.tagOwner($0) ?? "" })).sorted { left, right in
            if left.isEmpty || right.isEmpty { return !left.isEmpty }
            return (book.items.firstIndex { $0.id == left } ?? 0) < (book.items.firstIndex { $0.id == right } ?? 0)
        }
        if book.tags.isEmpty { Text(tr("tags.empty")).foregroundStyle(Ink.fg2) }
        else {
            TextField(tr("tags.find"), text: $query).textFieldStyle(.roundedBorder)
            ForEach(owners, id: \.self) { owner in
                Text(owner.isEmpty ? tr("tags.general") : book.items.first { $0.id == owner }?.title ?? "")
                    .font(.footnote).foregroundStyle(Ink.fg2).padding(.top, 6)
                let ids = found.keys.filter { (book.tagOwner($0) ?? "") == owner }
                    .sorted { book.tags[$0]!.localizedCaseInsensitiveCompare(book.tags[$1]!) == .orderedAscending }
                ForEach(ids, id: \.self) { id in
                    Button { open(id) } label: {
                        HStack {
                            Text("# " + book.tags[id]!).foregroundStyle(Ink.fg)
                            Spacer()
                            Text(plural("tags.count", counts[id] ?? 0)).font(.footnote).foregroundStyle(Ink.fg3)
                        }
                    }.padding(.vertical, 4)
                }
            }
            if found.isEmpty { Text(tr("tags.nothing")).foregroundStyle(Ink.fg2) }
            Text(tr("tags.note")).font(.caption).foregroundStyle(Ink.fg3)
        }
    }
}

// Метка: название, статья (общая — у всех) и «Удалить метку» с числом операций
private struct TagSheet: View {
    @Environment(\.dismiss) private var dismiss
    let book: Book
    let id: String
    let delete: (Int) -> Void
    let submit: ([CatalogChange]) -> Void
    @State private var name: String
    @State private var owner: String

    init(book: Book, id: String, delete: @escaping (Int) -> Void, submit: @escaping ([CatalogChange]) -> Void) {
        self.book = book
        self.id = id
        self.delete = delete
        self.submit = submit
        _name = State(initialValue: book.tags[id] ?? "")
        _owner = State(initialValue: book.tagOwner(id) ?? "")
    }

    var body: some View {
        let text = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let taken = book.tags.contains { $0.key != id && $0.value.caseInsensitiveCompare(text) == .orderedSame }
        let count = book.entries.filter { $0.tagIds.contains(id) }.count
        let items = book.active.filter { $0.kind == .expense } + book.active.filter { $0.kind == .income }
        NavigationStack {
            Form {
                Section {
                    TextField(tr("tags.name"), text: $name)
                } footer: { if taken { Text(tr("tags.taken").replacingOccurrences(of: "{{name}}", with: text)).foregroundStyle(Ink.expenseInk) } }
                Section {
                    Picker(tr("tags.item"), selection: $owner) {
                        Text(tr("tags.generalPick")).tag("")
                        ForEach(items) { Text($0.title).tag($0.id) }
                    }
                } footer: { Text(tr("tags.itemHint")) }
                Button(tr("common.save")) {
                    var changes: [CatalogChange] = []
                    if text != book.tags[id] { changes.append(.tag(id, text, false)) }
                    if owner != (book.tagOwner(id) ?? "") { changes.append(.bindTag(id, owner.isEmpty ? nil : owner)) }
                    submit(changes)
                }.disabled(text.isEmpty || text.utf16.count > 40 || taken)
                Section {
                    Button(role: .destructive) { delete(count) } label: {
                        VStack(alignment: .leading) {
                            Text(tr("tags.delete"))
                            Text(plural("tags.deleteHint", count)).font(.footnote).foregroundStyle(Ink.fg2)
                        }
                    }
                }
            }
            .navigationTitle(tr("tags.edit")).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(tr("common.cancel")) { dismiss() } } }
        }
    }
}

// Основная валюта, новая метка и план месяца
private struct CatalogForm: View {
    @Environment(\.dismiss) private var dismiss
    let sheet: Sheet
    let book: Book
    let submit: (CatalogChange) -> Void
    @State private var name = ""
    @State private var currency: String
    @State private var amount: String

    init(sheet: Sheet, book: Book, submit: @escaping (CatalogChange) -> Void) {
        self.sheet = sheet
        self.book = book
        self.submit = submit
        _currency = State(initialValue: book.currency)
        var value: Int64 = 0
        if case let .plan(item) = sheet { value = item.plan }
        _amount = State(initialValue: value == 0 ? "0" : String(value / 100) + String(format: ",%02lld", value % 100))
    }

    var body: some View {
        let text = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let value = catalogAmount(amount, signed: false)
        NavigationStack {
            Form {
                switch sheet {
                case .currency:
                    Picker(tr("item.currency"), selection: $currency) {
                        ForEach(["RUB", "USD", "EUR", "GBP", "CNY"], id: \.self) { Text($0).tag($0) }
                    }
                    Button(tr("common.save")) { submit(.currency(currency)) }
                case .newTag:
                    TextField(tr("item.name"), text: $name)
                    Button(tr("common.save")) { submit(.tag(UUID().uuidString.lowercased(), text, true)) }
                        .disabled(text.isEmpty || text.utf16.count > 40)
                case let .plan(item):
                    Text(item.title)
                    Section {
                        TextField("0", text: $amount).keyboardType(.decimalPad)
                    } header: { Text(tr("item.plan.month") + " · " + sign(book.currency)) } footer: { Text(tr("item.plan.all")) }
                    Button(tr("common.save")) { if let value { submit(.budget(item.id, value)) } }.disabled(value == nil)
                default: EmptyView()
                }
            }
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(tr("common.cancel")) { dismiss() } } }
        }
    }

    private var title: String {
        switch sheet {
        case .currency: return tr("settings.mainCurrency")
        case .newTag: return tr("tags.edit")
        default: return tr("item.plan.month")
        }
    }
}
