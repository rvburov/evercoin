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
    // Счет «Долги»: кто должен — человек или организация (whoKind org)
    @State private var who: String?
    @State private var whoKind: String?
    // Повтор, начатый этой операцией; у новой операции — выбранный в окне «Повтор»
    @State private var repeatRule: Schedule?
    @State private var panel: Panel?
    @State private var deleting = false
    @State private var requestID = UUID().uuidString.lowercased()
    // «Запланировано»: записать операцию или напомнить и за сколько дней
    @State private var planMode: String
    @State private var before: Int
    let original: Entry?
    let book: Book
    let submit: (Change) -> Void
    // Что отметить вместе с новой операцией: «Записать» по напоминанию
    let settle: Settle?
    // Строка «Запланировано»: ближайшая дата, повтор или один раз, записать или напомнить; planNew — новая строка
    let plan: Plan?
    let planNew: Bool
    let savePlan: (PlanChange, String) -> Void

    // pair — плитку перетащили на другую: откуда и куда уже выбраны. template — новая операция с готовыми полями
    init(initial: Item, original: Entry?, book: Book, pair: (String, String)? = nil, template: Entry? = nil, settle: Settle? = nil,
         plan: Plan? = nil, planNew: Bool = false, savePlan: @escaping (PlanChange, String) -> Void = { _, _ in },
         submit: @escaping (Change) -> Void) {
        self.book = book
        self.original = original
        self.settle = settle
        self.plan = plan
        self.planNew = planNew
        self.savePlan = savePlan
        // Поля, с которых окно начинается: правка, готовая операция или строка «Запланировано»
        let seed = original ?? template ?? plan.map { $0.entry() }.flatMap { !planNew || (!$0.sourceId.isEmpty && !$0.targetId.isEmpty) ? $0 : nil }
        let account = book.active.first { $0.kind == .account }?.id ?? ""
        let expense = book.active.first { $0.kind == .expense }?.id ?? ""
        let to = seed?.targetId ?? pair?.1 ?? (initial.kind == .income ? account : (initial.kind == .expense ? initial.id : expense))
        let from = seed?.sourceId ?? pair?.0 ?? (initial.kind == .expense ? account : initial.id)
        let income = book.active.first { $0.id == from }?.kind == .income
        let transfer = book.active.contains { $0.kind == .account && $0.id == to } && book.active.contains { $0.kind == .account && $0.id == from }
        _mode = State(initialValue: (seed == nil ? initial.kind == .income : income) ? 1 : (transfer ? 2 : 0))
        _source = State(initialValue: from)
        _target = State(initialValue: to)
        _date = State(initialValue: seed.flatMap { Dates.iso.date(from: $0.date) } ?? Date())
        _tags = State(initialValue: seed?.tagIds ?? [])
        _repeatRule = State(initialValue: plan.map { $0.repeatRule } ?? original.flatMap { book.ownRepeat($0) })
        _note = State(initialValue: seed?.note ?? "")
        _who = State(initialValue: seed?.who)
        _whoKind = State(initialValue: seed?.whoKind)
        forId = seed?.forId
        _planMode = State(initialValue: plan?.mode ?? "operation")
        _before = State(initialValue: plan?.before ?? 0)
        func raw(_ value: Int64) -> String { String(value / 100) + String(format: ",%02lld", value % 100) }
        _amount = State(initialValue: seed.flatMap { $0.amount > 0 ? raw($0.amount) : nil } ?? "")
        _credited = State(initialValue: seed?.targetAmount.map(raw) ?? "")
        self.submit = submit
    }

    private enum Panel { case repeatRule, tags, scope, who }
    // Счет, за который проценты или дивиденды: из готовой операции
    private let forId: String?
    // Имя остается, пока счет «Долги» на одной из сторон
    private var debts: Item? { [from, to].compactMap { $0 }.first(where: isDebts) }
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
              origin: original?.origin ?? "manual", repeatRuleId: original?.repeatRuleId, forId: forId,
              who: debts == nil ? nil : who, whoKind: debts == nil || who == nil ? nil : whoKind)
    }

    private func save(_ scope: String) {
        submit(Change(entry: candidate, edit: original != nil, repeatRule: settle == nil ? repeatRule : nil, before: original,
                      repeatChanged: original != nil && repeatRule != own, scope: scope, tags: newTags, settle: settle))
    }

    private var day: String { Dates.iso.string(from: date) }
    private var today: String { Dates.day() }
    private var reminder: Bool { plan != nil && planMode == "reminder" }
    // У напоминания суммы может не быть; запланированная операция — не задним числом
    private var valid: Bool {
        let probe = reminder && (cents(amount) ?? 0) == 0 ? candidate.with(amount: 1, targetAmount: .some(fx ? 1 : nil)) : candidate
        return probe.valid(in: book.active) && (plan == nil || reminder || day >= today)
    }
    private var planTime: String { plan?.time ?? book.planTime }
    // Время записи уже прошло сегодня
    private var late: Bool {
        let now = Calendar.current.dateComponents([.hour, .minute], from: Date())
        return String(format: "%02d:%02d", now.hour ?? 0, now.minute ?? 0) >= planTime
    }
    private var planKind: String { reminder ? "reminder" : (repeatRule != nil ? "repeat" : "once") }
    private var title: String {
        if panel == .scope { return tr("composer.scopeQ") }
        if plan != nil { return tr((planNew ? "plans.new." : "plans.edit.") + planKind) }
        return tr((original == nil ? "composer.new." : "composer.edit.") + ["expense", "income", "transfer"][mode])
    }

    // Новая ближайшая дата — расписание считается от нее
    private func moveTo(_ next: String) {
        date = Dates.iso.date(from: next) ?? date
        if plan != nil { repeatRule = repeatRule.map { scheduleAt($0, next) } }
    }

    private func savePlanNow() {
        guard let plan else { return }
        let next = Plan(id: plan.id, sourceId: source, targetId: target, amount: cents(amount) ?? 0, targetAmount: candidate.targetAmount,
                        note: note, tagIds: tags, mode: planMode, before: reminder ? before : 0, repeatRule: repeatRule, date: day,
                        time: plan.time, op: plan.op, who: candidate.who, whoKind: candidate.whoKind)
        let now = !reminder && day <= today && late
        // Первая дата — сегодня и время прошло: новая операция записывается сразу, повтор — от нее
        if now && planNew { return submit(Change(entry: candidate.with(date: today), repeatRule: repeatRule, tags: newTags)) }
        let record = now && plan.op != plan.id
            ? Change(entry: candidate.with(date: today), tags: newTags, settle: Settle(kind: next.target, id: next.id, date: next.date)) : nil
        savePlan(PlanChange(plan: next, old: planNew ? nil : plan, tags: newTags, record: record),
                 planWhen(mode: planMode, before: before, date: day, time: planTime, late: late, today: today))
    }

    var body: some View {
        VStack(spacing: 0) {
            Text(title).font(.title2).foregroundStyle(Ink.accentFg).padding()
            ScrollView {
                VStack(spacing: 12) {
                    if panel == .repeatRule {
                        RepeatPanel(date: day, value: repeatRule, close: { panel = nil }, none: plan == nil ? "repeat.none" : "plans.once") {
                            // Расписание поменяли — ближайшая дата по нему, с сегодня
                            if plan != nil, let rule = $0, $0 != repeatRule { date = Dates.iso.date(from: planDate(rule, day, today: today)) ?? date }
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
                    } else if panel == .who, let debts {
                        WhoPanel(book: book, account: debts, value: who, into: debts.id == target, close: { panel = nil }) { name, org in
                            who = name
                            whoKind = org ? "org" : nil
                            panel = nil
                        }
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
                        if let debts { whoRow(debts) }
                        // Проценты начисляет приложение: откуда и куда не меняются
                        if locked { Text(tr("composer.interestLocked")).font(.footnote).foregroundStyle(Ink.fg2) }
                        if !book.demo { tagRow }
                        Text((amount.isEmpty ? "0" : amount) + " " + sign((mode == 1 ? to : from)?.currency ?? book.currency))
                            .font(.title.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.65)
                            .accessibilityLabel(tr("composer.amountLabel")).accessibilityValue(amount)
                        if reminder && (cents(amount) ?? 0) == 0 { Text(tr("plans.noAmount")).font(.footnote).foregroundStyle(Ink.fg3) }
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
                        if plan != nil { planSection } else {
                            HStack {
                                Button(tr("composer.yesterday")) { date = Dates.calendar.date(byAdding: .day, value: -1, to: Date())! }
                                Button(tr("plate.today")) { date = Date() }
                                DatePicker(tr("composer.dateLabel"), selection: $date, in: ...Date(), displayedComponents: .date)
                                    .labelsHidden()
                            }
                        }
                        keypad
                        details
                        HStack {
                            Button { dismiss() } label: { Text(tr("common.cancel")).frame(maxWidth: .infinity, minHeight: 44) }
                                .background(Ink.surface2, in: Capsule()).foregroundStyle(Ink.fg)
                            Button {
                                if plan != nil { return savePlanNow() }
                                // Правка операции повтора: поменяли что-то кроме самого повтора — спросить
                                if let original, book.inRepeat(original), candidate != original, repeatRule == own { panel = .scope }
                                else { save("one") }
                            } label: {
                                Text(tr(original == nil && (plan == nil || planNew) ? "common.add" : "common.save"))
                                    .frame(maxWidth: .infinity, minHeight: 44)
                            }
                                .background(valid ? Ink.accent : Ink.idle, in: Capsule())
                                .foregroundStyle(Ink.accentFg).disabled(!valid)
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
        // Повтор: у новой операции и у начавшей повтор; операция из повтора, проценты и запись по напоминанию — без него
        if !book.demo && !locked && original?.origin != "repeat" && plan == nil && settle == nil {
            Button { panel = .repeatRule } label: {
                Text(tr("composer.repeat") + (repeatRule.map { ": " + repeatSummary($0) } ?? ""))
                    .lineLimit(1).padding(.horizontal, 14).frame(minHeight: 40)
                    .background(repeatRule == nil ? Ink.surface2 : Ink.accentSoft, in: Capsule())
                    .foregroundStyle(Ink.fg)
            }.buttonStyle(.plain).frame(maxWidth: .infinity, alignment: .leading)
        }
        if let plan, !planNew {
            let kind = plan.reminder ? "reminder" : (plan.repeatRule != nil ? "repeat" : "once")
            Button(tr("common.delete"), role: .destructive) { deleting = true }
                .confirmationDialog(tr("plans.deleteQ." + kind), isPresented: $deleting, titleVisibility: .visible) {
                    Button(tr("common.delete"), role: .destructive) {
                        savePlan(PlanChange(plan: plan, old: plan, delete: true), tr("plans.deleted." + kind))
                    }
                    Button(tr("common.cancel"), role: .cancel) {}
                } message: { Text(tr("plans.deleteHint." + kind)) }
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

    // Когда наступит день: записать операцию или напомнить; ближайшая дата, повтор, за сколько дней напомнить
    @ViewBuilder private var planSection: some View {
        Picker(tr("plans.when"), selection: $planMode) {
            Text(tr("plans.mode.operation")).tag("operation")
            Text(tr("plans.mode.reminder")).tag("reminder")
        }
        .pickerStyle(.segmented)
        .onChange(of: planMode) { _, value in
            // Просроченное напоминание стало операцией: задним числом она не запишется
            if value == "operation" && day < today { moveTo(today) }
        }
        HStack {
            Text(tr("plans.nearest")).foregroundStyle(Ink.fg2)
            Spacer()
            DatePicker(tr("plans.nearest"), selection: Binding(get: { date }, set: { moveTo(Dates.iso.string(from: $0)) }),
                       in: (Dates.iso.date(from: min(day, today)) ?? Date())..., displayedComponents: .date).labelsHidden()
                .accessibilityLabel(tr("plans.dateLabel").replacingOccurrences(of: "{{date}}", with: dayMonth(day)))
        }.frame(minHeight: 44)
        Button { panel = .repeatRule } label: {
            HStack {
                Text(tr("composer.repeat")).foregroundStyle(Ink.fg2)
                Spacer()
                Text((repeatRule.map(repeatSummary) ?? tr("plans.once")) + "  ›").lineLimit(1).foregroundStyle(Ink.accent)
            }.frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain)
        if reminder {
            Text(tr("plans.when")).foregroundStyle(Ink.fg2).frame(maxWidth: .infinity, alignment: .leading)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(planBefore, id: \.self) { days in
                        Button { before = days } label: {
                            Text(beforeText(days)).font(.footnote).padding(.horizontal, 12).frame(minHeight: 36)
                                .background(before == days ? Ink.accent : Ink.surface2, in: Capsule())
                                .foregroundStyle(before == days ? Ink.accentFg : Ink.fg)
                        }.buttonStyle(.plain).accessibilityAddTraits(before == days ? .isSelected : [])
                    }
                }
            }
        }
        HStack {
            Text(planWhen(mode: planMode, before: before, date: day, time: planTime, late: late, today: today))
                .font(.footnote).foregroundStyle(Ink.fg2).frame(maxWidth: .infinity, alignment: .leading)
            if let plan, !planNew {
                let now = candidate.with(date: today)
                Button(tr("plans.recordNow")) {
                    submit(Change(entry: now, tags: newTags, settle: Settle(kind: plan.target, id: plan.id, date: plan.date)))
                }.disabled(!now.valid(in: book.active))
            }
        }
    }

    // «Метки: Кофе, Обед +1 ›» — открывает панель меток
    private func whoRow(_ debts: Item) -> some View {
        Button { panel = .who } label: {
            HStack {
                Text(tr(debts.id == target ? "acc.whoSheet.title" : "acc.whoSheet.titleFrom")).foregroundStyle(Ink.fg2)
                Spacer()
                Text((who ?? tr("acc.whoSheet.pick")) + "  ›").lineLimit(1)
            }.frame(minHeight: 44).contentShape(Rectangle())
        }
    }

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

// «В этот же день», «За 1 день»
func beforeText(_ days: Int) -> String { days == 0 ? tr("plans.sameDay") : plural("plans.before", days) }

// «Запишется 22 декабря в 09:00», «Напомним сегодня в 09:00», «Запишется сразу»
func planWhen(mode: String, before: Int, date: String, time: String, late: Bool, today: String) -> String {
    let reminder = mode == "reminder"
    let day = reminder ? addDays(date, -before) : date
    if day < today || (day == today && late) { return tr(reminder ? "plans.remindNow" : "plans.writeNow") }
    return tr(reminder ? "plans.remindAt" : "plans.writeAt")
        .replacingOccurrences(of: "{{date}}", with: day == today ? tr("plans.today") : dayMonth(day))
        .replacingOccurrences(of: "{{time}}", with: time)
}
