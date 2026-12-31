import SwiftUI

struct Composer: View {
    @Environment(\.dismiss) private var dismiss
    @State private var mode: Int
    @State private var source: String
    @State private var target: String
    @State private var choosingSource: Bool?
    @State private var amount = ""
    @State private var date: Date
    @State private var credited: String
    @State private var note: String
    @State private var tags: [String]
    @State private var newTags: [NewTag] = []
    // Повтор, начатый этой операцией; у новой операции — выбранный в окне «Повтор»
    @State private var repeatRule: Schedule?
    @State private var panel: Panel?
    @State private var deleting = false
    @State private var requestID = UUID().uuidString.lowercased()
    let original: Entry?
    let book: Book
    let submit: (Change) -> Void

    // pair — плитку перетащили на другую: откуда и куда уже выбраны
    init(initial: Item, original: Entry?, book: Book, pair: (String, String)? = nil, submit: @escaping (Change) -> Void) {
        self.book = book
        self.original = original
        let account = book.active.first { $0.kind == .account }?.id ?? ""
        let expense = book.active.first { $0.kind == .expense }?.id ?? ""
        let to = original?.targetId ?? pair?.1 ?? (initial.kind == .income ? account : (initial.kind == .expense ? initial.id : expense))
        let transfer = initial.kind == .account && book.active.contains { $0.kind == .account && $0.id == to }
        _mode = State(initialValue: initial.kind == .income ? 1 : (transfer ? 2 : 0))
        _source = State(initialValue: original?.sourceId ?? pair?.0 ?? (initial.kind == .expense ? account : initial.id))
        _target = State(initialValue: to)
        _date = State(initialValue: original.flatMap { Dates.iso.date(from: $0.date) } ?? Date())
        _tags = State(initialValue: original?.tagIds ?? [])
        _repeatRule = State(initialValue: original.flatMap { book.ownRepeat($0) })
        _note = State(initialValue: original?.note ?? "")
        func raw(_ value: Int64) -> String { String(value / 100) + String(format: ",%02lld", value % 100) }
        _amount = State(initialValue: original.map { raw($0.amount) } ?? "")
        _credited = State(initialValue: original?.targetAmount.map(raw) ?? "")
        self.submit = submit
    }

    private enum Panel { case repeatRule, tags, scope }
    private var own: Schedule? { original.flatMap { book.ownRepeat($0) } }
    private var locked: Bool { original?.origin == "interest" }
    // Метки статьи — ее подгруппы: доход или расход операции, у перевода статьи нет
    private var category: String? {
        if to?.kind == .expense { return to?.id }
        if from?.kind == .income { return from?.id }
        return nil
    }
    private var from: Item? { book.active.first { $0.id == source } }
    private var to: Item? { book.active.first { $0.id == target } }
    private var fx: Bool { mode == 2 && from?.currency != to?.currency }
    private var suggested: Int64? {
        guard fx, let debit = cents(amount), let from, let to,
              let result = convert(debit, from: from.currency, to: to.currency, date: Dates.iso.string(from: date), rates: book.rates),
              (1...maxCents).contains(result) else { return nil }
        return result
    }
    private var candidate: Entry {
        Entry(sourceId: source, targetId: target, amount: cents(amount) ?? 0, date: Dates.iso.string(from: date),
              targetAmount: fx ? (credited.isEmpty ? suggested : cents(credited)) : nil, id: original?.id ?? requestID, note: note, tagIds: tags,
              origin: original?.origin ?? "manual", repeatRuleId: original?.repeatRuleId)
    }

    private func save(_ scope: String) {
        submit(Change(entry: candidate, edit: original != nil, repeatRule: repeatRule, before: original,
                      repeatChanged: original != nil && repeatRule != own, scope: scope, tags: newTags))
    }

    var body: some View {
        let titles = ["expense", "income", "transfer"]
        VStack(spacing: 0) {
            Text(panel == .scope ? tr("composer.scopeQ") : tr((original == nil ? "composer.new." : "composer.edit.") + titles[mode]))
                .font(.title2).foregroundStyle(Ink.accentFg).padding()
            ScrollView {
                VStack(spacing: 12) {
                    if panel == .repeatRule {
                        RepeatPanel(date: Dates.iso.string(from: date), value: repeatRule, close: { panel = nil }) {
                            repeatRule = $0
                            panel = nil
                        }
                    } else if panel == .tags {
                        TagPanel(book: book, value: tags, made: newTags, itemId: category) { picked, made in
                            tags = picked
                            newTags = made
                            panel = nil
                        }
                    } else if panel == .scope {
                        ScopePanel(close: { panel = nil }) { save($0) }
                    } else if let selecting = choosingSource {
                        choices(selecting)
                    } else {
                        Picker(tr("nav.addOperation"), selection: $mode) {
                            Text(tr("plate.expense")).tag(0)
                            Text(tr("plate.income")).tag(1)
                            Text(tr("addKind.transfer.name")).tag(2)
                        }
                        .pickerStyle(.segmented).disabled(locked)
                        .onChange(of: mode) { old, new in
                            credited = ""
                            let account = old == 1 ? target : source
                            source = new == 1 ? (book.active.first { $0.kind == .income }?.id ?? "") : account
                            if new == 1 { target = account }
                            else {
                                let kind: Kind = new == 0 ? .expense : .account
                                target = book.active.first { $0.kind == kind && $0.id != account }?.id ?? ""
                            }
                        }
                        field(true).disabled(locked)
                        field(false).disabled(locked)
                        // Проценты начисляет приложение: откуда и куда не меняются
                        if locked { Text(tr("composer.interestLocked")).font(.footnote).foregroundStyle(Ink.fg2) }
                        if !book.demo { tagRow }
                        Text((amount.isEmpty ? "0" : amount) + " " + sign((mode == 1 ? to : from)?.currency ?? book.currency))
                            .font(.title.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.65)
                            .accessibilityLabel(tr("composer.amountLabel")).accessibilityValue(amount)
                        // Операцию записал помощник: проверить перед сохранением
                        if original?.origin == "assistant" { Text(tr("composer.draft")).font(.footnote).foregroundStyle(Ink.fg3) }
                        if fx {
                            creditField
                        } else if let unit = (mode == 1 ? to : from)?.currency, unit != book.currency,
                                  let debit = cents(amount),
                                  let converted = convert(debit, from: unit, to: book.currency, date: Dates.iso.string(from: date), rates: book.rates) {
                            Text(money(converted, exact: true, currency: book.currency)).font(.caption).foregroundStyle(Ink.fg3)
                        }
                        if from == nil || to == nil { Text(tr("app.addAccountFirst")) }
                        HStack {
                            Button(tr("composer.yesterday")) { date = Dates.calendar.date(byAdding: .day, value: -1, to: Date())! }
                            Button(tr("plate.today")) { date = Date() }
                            DatePicker(tr("composer.dateLabel"), selection: $date, in: ...Date(), displayedComponents: .date)
                                .labelsHidden()
                        }
                        keypad
                        details
                        HStack {
                            Button { dismiss() } label: { Text(tr("common.cancel")).frame(maxWidth: .infinity, minHeight: 44) }
                                .background(Ink.surface2, in: Capsule()).foregroundStyle(Ink.fg)
                            Button {
                                // Правка операции повтора: поменяли что-то кроме самого повтора — спросить
                                if let original, book.inRepeat(original), candidate != original, repeatRule == own { panel = .scope }
                                else { save("one") }
                            } label: { Text(tr(original == nil ? "common.add" : "common.save")).frame(maxWidth: .infinity, minHeight: 44) }
                                .background(candidate.valid(in: book.active) ? Ink.accent : Ink.idle, in: Capsule())
                                .foregroundStyle(Ink.accentFg).disabled(!candidate.valid(in: book.active))
                        }
                    }
                }.padding()
            }
            .background(Ink.surface, in: UnevenRoundedRectangle(topLeadingRadius: 20, topTrailingRadius: 20))
        }.background(Ink.accent).tint(Ink.accent).presentationDetents([.large])
    }

    private var creditField: some View {
        let currency = to?.currency ?? book.currency
        let caption = suggested.map { money($0, exact: true, currency: currency) } ?? sign(currency)
        return VStack(spacing: 4) {
            TextField(tr("composer.credited") + " · " + caption, text: $credited)
                .keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
                .onChange(of: source) { _, _ in credited = "" }
                .onChange(of: target) { _, _ in credited = "" }
            Text(rateLine).font(.footnote).foregroundStyle(Ink.fg3)
        }
    }

    // Курс для проверки; пока сумм нет — сколько пришло на счет
    private var rateLine: String {
        guard let from, let to, let debit = cents(amount), let got = candidate.targetAmount,
              let rate = fxRate(spent: debit, got: got) else {
            return tr("composer.creditedHint").replacingOccurrences(of: "{{sign}}", with: sign(to?.currency ?? book.currency))
        }
        let value = rate.value.formatted(.number.precision(.fractionLength(0...(rate.value >= 10 ? 2 : 4))).locale(appLocale))
        let (cheap, dear) = rate.forward ? (from.currency, to.currency) : (to.currency, from.currency)
        return tr("composer.rate").replacingOccurrences(of: "{{value}}", with: value)
            .replacingOccurrences(of: "{{cheap}}", with: sign(cheap)).replacingOccurrences(of: "{{dear}}", with: sign(dear))
    }

    // Под статьей и счетом — подсказка, как в вебе: остаток, свободный лимит карты или месяц статьи с планом
    private func note(_ item: Item, source: Bool) -> (String, Bool) {
        let day = Dates.iso.string(from: date)
        let debit = cents(amount) ?? 0
        let unit = (mode == 1 ? to : from)?.currency ?? book.currency
        let inMain = convert(debit, from: unit, to: book.currency, date: day, rates: book.rates) ?? 0
        switch partyNote(book, item, source: source, amount: debit, inMain: inMain, date: day, editing: original) {
        case .rest(let balance):
            return (tr("composer.accountNote").replacingOccurrences(of: "{{role}}", with: tr(source ? "sheets.fromAccount" : "sheets.toAccount"))
                .replacingOccurrences(of: "{{sum}}", with: money(balance, currency: item.currency)), false)
        case let .card(free, limit, lack):
            let text = lack > 0 ? tr("acc.card.lack").replacingOccurrences(of: "{{lack}}", with: money(lack, currency: item.currency))
                : tr("acc.card.available")
            return (text.replacingOccurrences(of: "{{free}}", with: money(free, currency: item.currency))
                .replacingOccurrences(of: "{{limit}}", with: money(limit, currency: item.currency)), lack > 0)
        case let .month(spent, plan, over):
            let months = tr("format.monthsIn").components(separatedBy: ",")
            let month = Int(day.dropFirst(5).prefix(2)).flatMap { months.indices.contains($0 - 1) ? months[$0 - 1] : nil } ?? ""
            let text = plan > 0 ? tr("composer.inMonthOf").replacingOccurrences(of: "{{plan}}", with: money(plan, currency: book.currency))
                : tr("composer.inMonth")
            return (text.replacingOccurrences(of: "{{month}}", with: month)
                .replacingOccurrences(of: "{{spent}}", with: money(spent, currency: book.currency)), over)
        }
    }

    @ViewBuilder private var details: some View {
        TextField(tr("sheets.note"), text: $note, axis: .vertical).textFieldStyle(.roundedBorder)
            .onChange(of: note) { old, value in
                if value.utf16.count > 200 { note = old }
            }
        // Повтор: у новой операции и у начавшей повтор; операция из повтора и проценты — без него
        if !book.demo && !locked && original?.origin != "repeat" {
            Button { panel = .repeatRule } label: {
                Text(tr("composer.repeat") + (repeatRule.map { ": " + repeatSummary($0) } ?? ""))
                    .lineLimit(1).padding(.horizontal, 14).frame(minHeight: 40)
                    .background(repeatRule == nil ? Ink.surface2 : Ink.accentSoft, in: Capsule())
                    .foregroundStyle(Ink.fg)
            }.buttonStyle(.plain).frame(maxWidth: .infinity, alignment: .leading)
        }
        if let original {
            // Операция начала повтор и он не снят в окне «Повтор»: удаляется только повтор
            let dropOnly = own != nil && repeatRule != nil
            Button(tr("common.delete"), role: .destructive) { deleting = true }
                .confirmationDialog(tr(dropOnly ? "composer.deleteRepeatQ" : "composer.deleteOperationQ"),
                                    isPresented: $deleting, titleVisibility: .visible) {
                    Button(tr("common.delete"), role: .destructive) {
                        submit(dropOnly ? Change(entry: original, edit: true, dropRepeat: original.repeatRuleId)
                                        : Change(entry: original, edit: true, delete: true))
                    }
                    Button(tr("common.cancel"), role: .cancel) {}
                } message: {
                    Text(tr(dropOnly ? "composer.deleteRepeatHint" : "composer.deleteOperationHint"))
                }
        }
    }

    // «Метки: Кофе, Обед +1 ›» — открывает панель меток
    private var tagRow: some View {
        let names = book.tags.merging(newTags.map { ($0.id, $0.name) }) { _, new in new }
        let shown = tags.compactMap { names[$0] }
        let text = shown.prefix(2).joined(separator: ", ") + (shown.count > 2 ? " +" + String(shown.count - 2) : "")
        return Button { panel = .tags } label: {
            HStack {
                Text(tr("sheets.tags")).foregroundStyle(Ink.fg2)
                Spacer()
                Text((text.isEmpty ? "—" : text) + "  ›").lineLimit(1)
            }.frame(minHeight: 44).contentShape(Rectangle())
        }
    }

    private func field(_ from: Bool) -> some View {
        let item = from ? self.from : to
        let hint = item.map { note($0, source: from) }
        return Button { choosingSource = from } label: {
            HStack {
                Text(tr(from ? "composer.from" : "sheets.where")).foregroundStyle(Ink.fg2)
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text(item?.title ?? "—")
                    if let hint {
                        Text(hint.0).font(.caption).foregroundStyle(hint.1 ? Ink.expenseInk : Ink.fg3).multilineTextAlignment(.trailing)
                    }
                }
                if !locked { Image(systemName: "chevron.down") }
            }.frame(minHeight: 44).contentShape(Rectangle())
        }
    }

    private func choices(_ from: Bool) -> some View {
        let kind: Kind = from ? (mode == 1 ? .income : .account) : (mode == 0 ? .expense : .account)
        let choices = book.active.filter { $0.kind == kind && $0.id != (from ? target : source) }
        return VStack {
            Text(tr(from ? "composer.from" : "sheets.where")).font(.headline)
            ForEach(choices) { item in
                Button {
                    if from { source = item.id } else { target = item.id }
                    credited = ""
                    choosingSource = nil
                } label: {
                    Label { Text(item.title) } icon: { Image(itemImage(item)).renderingMode(.template) }.frame(maxWidth: .infinity, minHeight: 44)
                }
            }
            Button(tr("common.cancel")) { choosingSource = nil }.frame(minHeight: 44)
        }
    }

    private var keypad: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 3)) {
            ForEach(Array("123456789,0⌫"), id: \.self) { key in
                Button { type(key) } label: {
                    Text(String(key)).font(.title2).frame(maxWidth: .infinity, minHeight: 48).contentShape(Rectangle())
                }
                .accessibilityLabel(key == "⌫" ? tr("common.erase") : (key == "," ? tr("composer.decimal") : String(key)))
            }
        }.foregroundStyle(Ink.fg).buttonStyle(.plain)
    }

    private func type(_ key: Character) {
        if key == "⌫" {
            if !amount.isEmpty { amount.removeLast() }
        } else if key == "," {
            if !amount.contains(",") { amount = amount.isEmpty ? "0," : amount + "," }
        } else if let comma = amount.firstIndex(of: ",") {
            if amount[comma...].count < 3 { amount.append(key) }
        } else if amount.count < 9 {
            amount = amount == "0" ? String(key) : amount + String(key)
        }
    }
}
