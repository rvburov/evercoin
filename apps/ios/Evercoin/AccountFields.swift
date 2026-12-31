import SwiftUI

private let lentViews: Set<String> = ["org-lent", "person-lent"]

// Условия по типу счета: вклад, вложения, кредиты, карта, долги — как AccountFields.tsx
struct AccountFieldsView: View {
    let book: Book
    let type: String
    @Binding var form: TermsForm
    // Сам счет: на себя не платят
    let owner: String?
    let currency: String

    // Любая правка помечает условия измененными: только тогда они уходят на сервер
    private func bind<T>(_ key: WritableKeyPath<TermsForm, T>) -> Binding<T> {
        Binding(get: { form[keyPath: key] }, set: { value in
            form[keyPath: key] = value
            form.changed = true
        })
    }

    var body: some View {
        if ["deposit", "loan", "investment"].contains(type) {
            let view = type == "deposit" ? "deposit" : type == "investment" ? "invest" : form.view
            let payers = book.active.filter { $0.kind == .account && $0.id != owner && $0.currency == currency && $0.type != "loan" }
            let done = form.settle(type) { id in payers.contains { $0.id == id } }
            if type == "loan" {
                Section {
                    Picker(tr("acc.view.label"), selection: Binding(get: { form.view }, set: { next in
                        form.view = next
                        form.method = nil
                        form.changed = true
                    })) {
                        ForEach(loanGroups.indices, id: \.self) { index in
                            Section(tr("acc.group." + loanGroups[index].0)) {
                                ForEach(loanGroups[index].1, id: \.self) { Text(tr("acc.view." + $0)).tag($0) }
                            }
                        }
                    }
                } header: { Text(tr("acc.terms")) } footer: { Text(tr("acc.viewHint." + form.view)) }
            }
            if view == "credit-card" { card(payers) }
            else if view != "debts" { loan(view, payers, done) }
        }
    }

    @ViewBuilder private func card(_ payers: [Item]) -> some View {
        Section {
            moneyField(tr("acc.card.limit"), bind(\.limit))
            number(tr("acc.card.grace"), bind(\.grace), decimal: false)
            number(tr("acc.rate") + ", %", bind(\.cardRate))
            number(tr("acc.card.min") + ", " + tr("acc.card.ofDebt"), bind(\.minShare))
            dayPicker(tr("acc.card.payTill"))
            payer(tr("acc.payFrom"), bind(\.payFromId), payers, optional: true)
        } footer: { Text(tr("acc.card.note")) }
    }

    @ViewBuilder private func loan(_ view: String, _ payers: [Item], _ done: Settled) -> some View {
        Section {
            if isCredit(view) && view != "bank-loan" {
                TextField(tr(view.hasPrefix("org") ? "acc.orgName" : "acc.personName"), text: bind(\.who))
                    .accessibilityLabel(tr(lentViews.contains(view) ? "acc.whom" : "acc.who"))
            }
            if view == "invest" { moneyField(tr("acc.invest.put"), bind(\.put)) } else { moneyField(tr("acc.sum"), bind(\.sum)) }
            HStack {
                TextField(tr("acc.rate") + ", %", text: bind(\.rate)).keyboardType(.decimalPad)
                    .foregroundStyle(rateOf(form.rate) == nil ? Ink.expenseInk : Ink.fg)
                Picker(tr("acc.rateUnit"), selection: bind(\.rateUnit)) {
                    ForEach(["year", "month", "day"], id: \.self) { Text(tr("acc.per." + $0)).tag($0) }
                }.labelsHidden()
            }
            HStack {
                TextField(tr("acc.term.howLong"), text: Binding(get: { form.count }, set: { value in
                    guard value.count <= 5, value.allSatisfy(\.isNumber) else { return }
                    form.count = value
                    form.until = ""
                    form.changed = true
                })).keyboardType(.numberPad)
                Picker(tr("acc.term.label"), selection: bind(\.unit)) {
                    ForEach(["day", "month", "year"], id: \.self) { Text(tr("acc.term.units." + $0)).tag($0) }
                }.labelsHidden()
            }
            if form.count.isEmpty && !form.until.isEmpty { Text(tr("acc.term.to").replacingOccurrences(of: "{{date}}", with: dayMonth(form.until, year: true))) }
            DatePicker(tr(view == "deposit" ? "acc.deposit.start" : "composer.dateLabel"), selection: Binding(
                get: { Dates.iso.date(from: form.start.isEmpty ? Dates.day() : form.start) ?? Date() },
                set: { form.start = Dates.iso.string(from: $0); form.changed = true }
            ), in: ...Date(), displayedComponents: .date)
            dayPicker(tr(view == "deposit" ? "acc.payoutDay" : "item.interest.payDay"))
        } header: { if type != "loan" { Text(tr("acc.terms")) } } footer: {
            if isCredit(view) && !form.start.isEmpty && form.start < Dates.day() { Text(tr("acc.startHint")) }
        }
        if isCredit(view) {
            Section {
                if done.until != nil {
                    Picker(tr("acc.method.label"), selection: Binding(get: { done.method }, set: { form.method = $0; form.changed = true })) {
                        ForEach(["annuity", "diff", "interest", "end"], id: \.self) { Text(tr(methodKey($0, done.rate))).tag($0) }
                    }
                }
                payer(tr("acc.payFrom"), bind(\.payFromId), payers, optional: true)
            } footer: { Text(tr(done.until != nil ? methodHintKey(done.method, done.rate) : "acc.payerNote")) }
        }
        if view == "deposit" {
            Section(tr("acc.deposit.payout")) {
                option("acc.payouts.same", form.payoutId == nil && form.every != "end") { form.payoutId = nil; form.every = nil }
                option("acc.payouts.other", form.payoutId != nil) { form.payoutId = form.payoutId ?? payers.first?.id; form.every = nil }
                if form.payoutId != nil { payer(tr("item.interest.payout"), bind(\.payoutId), payers, optional: false) }
                if done.until != nil { option("acc.payouts.end", form.every == "end") { form.every = "end"; form.payoutId = nil } }
            }
        }
        if owner == nil && done.fresh && (isCredit(view) || view == "deposit") { moneySection(view, payers, done) }
        if view == "deposit" || (isCredit(view) && done.rate > 0) { accrualSection(view, done) }
        Section { Preview(done: done, view: view, currency: currency) }
    }

    // «Откуда деньги»: операция открытия нового вклада или кредита; у покупки в рассрочку без ставки — и расходы
    @ViewBuilder private func moneySection(_ view: String, _ payers: [Item], _ done: Settled) -> some View {
        let buy = view == "org-loan" && done.rate == 0
        let title = view == "deposit" ? "acc.moneyFrom" : buy ? "acc.buyNow" : lentViews.contains(view) ? "acc.moneyOut" : "acc.moneyIn"
        let chosen = form.moneyFor(type, spare: lastAccount(book, currency: currency, except: owner ?? "")?.id)
        let options = moneyOptions(payers, buy: buy, chosen: chosen)
        Section {
            Picker(tr(title), selection: Binding(get: { chosen }, set: { form.moneyId = $0 ?? ""; form.changed = true })) {
                Text(tr("acc.notRecord")).tag(String?.none)
                ForEach(options) { Text($0.title).tag(String?.some($0.id)) }
            }
        } footer: { Text(tr(buy ? "acc.buyNote" : "acc.moneyNote")) }
    }

    private func moneyOptions(_ payers: [Item], buy: Bool, chosen: String?) -> [Item] {
        let list = (buy ? book.active.filter { $0.kind == .expense && !$0.system } : []) + payers
        guard let held = book.active.first(where: { $0.id == chosen }), !list.contains(where: { $0.id == held.id }) else { return list }
        return [held] + list
    }

    // «Проценты начисляются»: когда, как считать и с какого дня (окно в AccountFields.tsx)
    @ViewBuilder private func accrualSection(_ view: String, _ done: Settled) -> some View {
        let deposit = view == "deposit"
        Section {
            if deposit {
                Picker(tr("acc.how.base"), selection: Binding(get: { form.kept.base ?? "day" }, set: { form.kept.base = $0 == "min" ? "min" : nil; form.changed = true })) {
                    Text(tr("acc.how.eachDay")).tag("day")
                    Text(tr("acc.how.min")).tag("min")
                }
                note("acc.how.baseNote")
            } else {
                Picker(tr("acc.how.when"), selection: Binding(get: { form.kept.accrualDay == nil ? "same" : "other" }, set: {
                    form.kept.accrualDay = $0 == "same" ? nil : form.kept.accrualDay ?? 31
                    form.changed = true
                })) {
                    Text(tr("acc.how.payDay")).tag("same")
                    Text(tr("acc.how.otherDay")).tag("other")
                }
                if form.kept.accrualDay != nil {
                    Picker(tr("acc.how.otherDay"), selection: bind(\.kept.accrualDay)) {
                        ForEach(1...31, id: \.self) { Text(tr("item.interest.dayValue").replacingOccurrences(of: "{{day}}", with: String($0))).tag(Int?.some($0)) }
                    }
                }
                note("acc.how.whenNote")
            }
            Picker(tr("acc.how.count"), selection: Binding(get: { form.kept.basis ?? "day" }, set: { form.kept.basis = $0 == "month" ? "month" : nil; form.changed = true })) {
                Text(tr("acc.how.days")).tag("day")
                Text(tr("acc.how.months")).tag("month")
            }
            note("acc.how.countNote")
            Picker(tr("acc.how.from"), selection: Binding(get: { form.kept.fromStart }, set: { form.kept.fromStart = $0; form.changed = true })) {
                Text(tr(deposit ? "acc.how.openDay" : "acc.how.takeDay")).tag(true)
                Text(tr("acc.how.nextDay")).tag(false)
            }
            note(deposit ? "acc.how.fromNoteDeposit" : "acc.how.fromNote")
        } header: { Text(tr("acc.how.label")) } footer: { firstInterest(done) }
    }

    @ViewBuilder private func firstInterest(_ done: Settled) -> some View {
        if let first = done.rows.first, first.interest > 0 {
            Text(tr("acc.how.first").replacingOccurrences(of: "{{sum}}", with: money(first.interest, currency: currency))
                .replacingOccurrences(of: "{{date}}", with: dayMonth(first.date, year: true)))
        }
    }

    private func note(_ key: String) -> some View { Text(tr(key)).font(.footnote).foregroundStyle(Ink.fg3) }

    private func option(_ key: String, _ on: Bool, _ pick: @escaping () -> Void) -> some View {
        Button {
            pick()
            form.changed = true
        } label: {
            HStack {
                Image(systemName: on ? "largecircle.fill.circle" : "circle").foregroundStyle(on ? Ink.accent : Ink.fg3)
                VStack(alignment: .leading) {
                    Text(tr(key)).foregroundStyle(Ink.fg)
                    Text(tr(key + "Hint")).font(.footnote).foregroundStyle(Ink.fg2)
                }
            }
        }.accessibilityAddTraits(on ? .isSelected : [])
    }

    private func moneyField(_ title: String, _ value: Binding<String>) -> some View {
        TextField(title + " · " + sign(currency), text: value).keyboardType(.decimalPad)
            .foregroundStyle(value.wrappedValue.isEmpty || cents(value.wrappedValue.filter { !$0.isWhitespace }) != nil ? Ink.fg : Ink.expenseInk)
    }

    private func number(_ title: String, _ value: Binding<String>, decimal: Bool = true) -> some View {
        TextField(title, text: value).keyboardType(decimal ? .decimalPad : .numberPad)
            .foregroundStyle(decimal && rateOf(value.wrappedValue) == nil ? Ink.expenseInk : Ink.fg)
    }

    // Число месяца: платеж, выплата или начисление; в коротком месяце — последний день
    private func dayPicker(_ title: String) -> some View {
        Picker(title, selection: bind(\.day)) {
            Text(tr("acc.notSet")).tag(Int?.none)
            ForEach(1...31, id: \.self) { Text(tr("item.interest.dayValue").replacingOccurrences(of: "{{day}}", with: String($0))).tag(Int?.some($0)) }
        }
    }

    // Счет оплаты или выплаты: свои счета той же валюты; «Не указано» — приложение только напомнит
    private func payer(_ title: String, _ value: Binding<String?>, _ accounts: [Item], optional: Bool) -> some View {
        Picker(title, selection: value) {
            if optional { Text(tr("acc.notSet")).tag(String?.none) }
            ForEach(accounts) { Text($0.title).tag(String?.some($0.id)) }
        }
    }
}

// Без ставки аннуитет — «Равными частями»
private func methodKey(_ method: String, _ rate: Int) -> String { "acc.method." + (method == "annuity" && rate == 0 ? "equal" : method) }
private func methodHintKey(_ method: String, _ rate: Int) -> String { "acc.methodHint." + (method == "annuity" && rate == 0 ? "equal" : method) }

// Предпросмотр: платеж, последний платеж и переплата или проценты вклада за срок
private struct Preview: View {
    let done: Settled
    let view: String
    let currency: String
    var body: some View {
        let rows = done.rows
        let interest = rows.reduce(Int64(0)) { $0 + $1.interest }
        if rows.isEmpty {
            if isCredit(view) { Text(tr("acc.justDebt")).font(.footnote).foregroundStyle(Ink.fg2) }
        } else if done.credit {
            let pay = done.payment ?? rows[0].pay
            LabeledContent(tr(methodKey(done.method, done.rate)),
                           value: tr(rows.count == 1 ? "acc.method.once" : "acc.method.monthly").replacingOccurrences(of: "{{sum}}", with: money(pay, currency: currency)))
            LabeledContent(tr("acc.lastPay"), value: dayMonth(rows.last!.date, year: true))
            LabeledContent(tr("acc.paysLeft"), value: String(rows.count - done.passed))
            if interest > 0 {
                Text(tr(done.side == "debt" ? "acc.method.over" : "acc.method.gain").replacingOccurrences(of: "{{sum}}", with: money(interest, currency: currency)))
                    .font(.footnote).foregroundStyle(Ink.fg2)
            }
        } else if let until = done.until {
            LabeledContent(tr("acc.deposit.total"), value: money(interest, currency: currency))
            LabeledContent(tr("acc.deposit.ends"), value: dayMonth(until, year: true))
        } else {
            LabeledContent(tr("acc.deposit.month"), value: money(rows[0].interest, currency: currency))
        }
    }
}
