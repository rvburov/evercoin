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
    @State private var repeatUnit = ""
    @State private var deleting = false
    @State private var requestID = UUID().uuidString.lowercased()
    let original: Entry?
    let book: Book
    let submit: (Change) -> Void

    init(initial: Item, original: Entry?, book: Book, submit: @escaping (Change) -> Void) {
        self.book = book
        self.original = original
        let account = book.active.first { $0.kind == .account }?.id ?? ""
        let expense = book.active.first { $0.kind == .expense }?.id ?? ""
        let to = original?.targetId ?? (initial.kind == .income ? account : (initial.kind == .expense ? initial.id : expense))
        let transfer = initial.kind == .account && book.active.contains { $0.kind == .account && $0.id == to }
        _mode = State(initialValue: initial.kind == .income ? 1 : (transfer ? 2 : 0))
        _source = State(initialValue: original?.sourceId ?? (initial.kind == .expense ? account : initial.id))
        _target = State(initialValue: to)
        _date = State(initialValue: original.flatMap { Dates.iso.date(from: $0.date) } ?? Date())
        _tags = State(initialValue: original?.tagIds ?? [])
        _note = State(initialValue: original?.note ?? "")
        func raw(_ value: Int64) -> String { String(value / 100) + String(format: ",%02lld", value % 100) }
        _amount = State(initialValue: original.map { raw($0.amount) } ?? "")
        _credited = State(initialValue: original?.targetAmount.map(raw) ?? "")
        self.submit = submit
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
              targetAmount: fx ? (credited.isEmpty ? suggested : cents(credited)) : nil, id: original?.id ?? requestID, note: note, tagIds: tags)
    }

    var body: some View {
        let titles = ["expense", "income", "transfer"]
        VStack(spacing: 0) {
            Text(tr((original == nil ? "composer.new." : "composer.edit.") + titles[mode])).font(.title2).foregroundStyle(Ink.accentFg).padding()
            ScrollView {
                VStack(spacing: 12) {
                    if let selecting = choosingSource {
                        choices(selecting)
                    } else {
                        Picker(tr("nav.addOperation"), selection: $mode) {
                            Text(tr("plate.expense")).tag(0)
                            Text(tr("plate.income")).tag(1)
                            Text(tr("addKind.transfer.name")).tag(2)
                        }
                        .pickerStyle(.segmented).disabled(original?.origin == "interest")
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
                        field(true).disabled(original?.origin == "interest")
                        field(false).disabled(original?.origin == "interest")
                        Text((amount.isEmpty ? "0" : amount) + " " + sign((mode == 1 ? to : from)?.currency ?? book.currency))
                            .font(.title.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.65)
                            .accessibilityLabel(tr("composer.amountLabel")).accessibilityValue(amount)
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
                                submit(Change(entry: candidate, edit: original != nil,
                                              frequency: repeatUnit.isEmpty ? nil : repeatUnit))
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
        return TextField(tr("composer.credited") + " · " + caption, text: $credited)
            .keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
            .onChange(of: source) { _, _ in credited = "" }
            .onChange(of: target) { _, _ in credited = "" }
    }

    @ViewBuilder private var details: some View {
        TextField(tr("sheets.note"), text: $note, axis: .vertical).textFieldStyle(.roundedBorder)
            .onChange(of: note) { old, value in
                if value.utf16.count > 200 { note = old }
            }
        if !book.tags.isEmpty {
            ScrollView(.horizontal) {
                HStack {
                    ForEach(book.tags.keys.sorted(), id: \.self) { id in
                        Button {
                            if tags.contains(id) { tags.removeAll { $0 == id } }
                            else if tags.count < 20 { tags.append(id) }
                        } label: {
                            Text((tags.contains(id) ? "✓ " : "") + (book.tags[id] ?? "")).padding(10)
                                .background(tags.contains(id) ? Ink.accentSoft : Ink.surface2, in: Capsule())
                        }
                    }
                }
            }
        }
        if let original {
            Button(tr("common.delete"), role: .destructive) { deleting = true }
                .confirmationDialog(tr("composer.deleteOperationQ"), isPresented: $deleting, titleVisibility: .visible) {
                    Button(tr("common.delete"), role: .destructive) {
                        submit(Change(entry: original, edit: true, delete: true))
                    }
                    Button(tr("common.cancel"), role: .cancel) {}
                }
        } else if !book.demo {
            Picker(tr("composer.repeat"), selection: $repeatUnit) {
                Text(tr("repeat.none")).tag("")
                ForEach(["day", "week", "month", "year"], id: \.self) { unit in
                    Text(tr("period.step." + unit)).tag(unit)
                }
            }.pickerStyle(.segmented)
        }
    }

    private func field(_ from: Bool) -> some View {
        Button { choosingSource = from } label: {
            HStack {
                Text(tr(from ? "composer.from" : "sheets.where")).foregroundStyle(Ink.fg2)
                Spacer()
                Text((from ? self.from : to)?.title ?? "—")
                Image(systemName: "chevron.down")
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
                    Label(item.title, systemImage: item.symbol).frame(maxWidth: .infinity, minHeight: 44)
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
