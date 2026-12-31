import SwiftUI

// Один платеж — две части: проценты в расход, остальное гасит долг. Правка одной суммы пересчитывает другую,
// правка платежа — долг. Выданный займ — наоборот: деньги приходят на счет, проценты — доход
struct PaymentSheet: View {
    let book: Book
    let row: InterestPlan
    let skip: () -> Void
    let save: ([PayPart]) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var payer: Item?
    @State private var picking = false
    @State private var error = false
    @State private var sums: [String: String]
    // Потерялся ответ — при повторе того же платежа UUID остаются прежними
    @State private var ids = [UUID().uuidString.lowercased(), UUID().uuidString.lowercased()]

    init(book: Book, row: InterestPlan, skip: @escaping () -> Void, save: @escaping ([PayPart]) -> Void) {
        self.book = book
        self.row = row
        self.skip = skip
        self.save = save
        _payer = State(initialValue: row.payer)
        let total = row.interest + row.principal > 0 ? row.interest + row.principal : (row.payment ?? 0)
        _sums = State(initialValue: ["total": sumText(total), "interest": sumText(row.interest), "principal": sumText(row.principal)])
    }

    private var lent: Bool { row.side == "asset" }
    private var item: Item? { row.interest > 0 || !row.scheduled ? row.item : nil }
    private var payers: [Item] {
        book.items.filter { $0.kind == .account && !$0.archived && $0.id != row.account.id && $0.type != "loan" && $0.currency == row.account.currency }
    }

    private func edit(_ field: String, _ raw: String) {
        let text = String(raw.filter { $0.isNumber || $0 == "," || $0 == "." }).replacingOccurrences(of: ".", with: ",")
        var next = sums
        next[field] = text
        func rest(_ part: String) -> String { sumText(max(sumOf(next["total"] ?? "") - sumOf(part), 0)) }
        if field == "principal" { next["interest"] = rest(text) } else { next["principal"] = rest(next["interest"] ?? "") }
        sums = next
        error = false
    }

    private func record() {
        let interest = sumOf(sums["interest"] ?? ""), principal = sumOf(sums["principal"] ?? "")
        guard (1...maxCents).contains(interest + principal), interest + principal == sumOf(sums["total"] ?? "") else {
            error = true
            return
        }
        var paid = row
        paid.interest = interest
        paid.principal = principal
        paid.payer = payer
        save(interestEntries(paid, date: Dates.day()).enumerated().map { index, part in
            PayPart(entry: Entry(sourceId: part.entry.sourceId, targetId: part.entry.targetId, amount: part.entry.amount,
                                 date: part.entry.date, id: ids[index]), forId: part.forId)
        })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(interestName(row)).font(.title2)
            if picking {
                Text(tr(lent ? "acc.payTo" : "acc.payFrom")).foregroundStyle(Ink.fg2)
                ForEach(payers) { other in
                    Button {
                        payer = other
                        picking = false
                    } label: {
                        HStack {
                            Text(other.title)
                            Spacer()
                            if other.id == payer?.id { Image(systemName: "checkmark").foregroundStyle(Ink.accent) }
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
                Button(tr("common.cancel")) { picking = false }.frame(minHeight: 44)
            } else {
                line("total", payer, tr(lent ? "acc.pay.into" : "plans.payFrom"))
                if payers.count > 1 { Button(tr("acc.pay.other")) { picking = true }.frame(minHeight: 44) }
                Divider()
                line("interest", item, tr(lent ? "acc.pay.gain" : "plans.payInterest"))
                line("principal", row.account, tr(lent ? "acc.pay.back" : "plans.payDebt"))
                Text(tr("plans.payHint")).font(.footnote).foregroundStyle(Ink.fg2)
                if error { Text(tr("plans.paymentError")).font(.footnote).foregroundStyle(Ink.expenseInk) }
                HStack {
                    Button(action: skip) { Text(tr("plans.skip")).frame(maxWidth: .infinity, minHeight: 44) }
                        .background(Ink.surface2, in: Capsule()).foregroundStyle(Ink.fg)
                    Button(action: record) { Text(tr("plans.record")).frame(maxWidth: .infinity, minHeight: 44) }
                        .background(Ink.accent, in: Capsule()).foregroundStyle(Ink.accentFg)
                }
                Button(tr("common.cancel")) { dismiss() }.frame(maxWidth: .infinity, minHeight: 44)
            }
        }
        .padding()
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private func line(_ field: String, _ who: Item?, _ sub: String) -> some View {
        if let who {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(who.title)
                    Text(sub).font(.footnote).foregroundStyle(Ink.fg3)
                }
                Spacer()
                TextField("0", text: Binding(get: { sums[field] ?? "" }, set: { edit(field, $0) }))
                    .keyboardType(.decimalPad).multilineTextAlignment(.trailing).frame(width: 120)
                    .textFieldStyle(.roundedBorder).accessibilityLabel(who.title + ": " + sub)
                Text(sign(row.account.currency))
            }.frame(minHeight: 56)
        }
    }
}

private func sumText(_ value: Int64) -> String {
    guard value > 0 else { return "" }
    let whole = String(value / 100), part = value % 100
    return part == 0 ? whole : whole + "," + (part % 10 == 0 ? String(part / 10) : String(format: "%02lld", part))
}

private func sumOf(_ text: String) -> Int64 { text.trimmingCharacters(in: .whitespaces).isEmpty ? 0 : (cents(text) ?? 0) }
