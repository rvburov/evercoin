import SwiftUI

// Доход или расход строки «Запланировано»: у перевода — куда
func planItem(_ book: Book, _ plan: Plan) -> Item? {
    let source = book.items.first { $0.id == plan.sourceId }
    return source?.kind == .income ? source : book.items.first { $0.id == plan.targetId }
}

// У напоминания — его заметка, иначе статья
func planName(_ book: Book, _ plan: Plan) -> String {
    plan.reminder && !plan.note.isEmpty ? plan.note : (planItem(book, plan)?.title ?? "")
}

// «Каждый месяц, 10-го, за 1 день» или «Один раз»
func planSummary(_ plan: Plan) -> String {
    (plan.repeatRule.map(repeatSummary) ?? tr("plans.once"))
        + (plan.reminder && plan.before > 0 ? ", " + beforeText(plan.before).lowercased() : "")
}

// Название строки процентов или платежа из карточки счета, как interestName в PlanSheets.tsx
func interestName(_ row: InterestPlan) -> String {
    if row.terms?.view == "credit-card" { return tr("acc.pay.card") }
    if row.side == "asset" && row.scheduled { return tr("acc.pay.lent") }
    if row.payer != nil || row.scheduled { return tr("plans.payment") }
    return tr(row.side == "debt" ? "plans.interestLoan" : "plans.interestDeposit")
}

// Строка списка: своя строка «Запланировано» или проценты и платеж из карточки счета
enum PlanRow: Identifiable {
    case plan(Plan), interest(InterestPlan)
    var id: String {
        switch self {
        case let .plan(plan): return plan.id
        case let .interest(row): return "interest-" + row.account.id
        }
    }
    var date: String {
        switch self {
        case let .plan(plan): return plan.date
        case let .interest(row): return row.date
        }
    }
}

// Строки и проценты вместе, ближайшие сверху
func planList(_ book: Book, _ mode: String, today: String) -> [PlanRow] {
    let rows = planRows(book.planned, mode).map(PlanRow.plan) + interestPlans(book, today: today).filter { $0.mode == mode }.map(PlanRow.interest)
    return rows.enumerated().sorted { ($0.element.date, $0.offset) < ($1.element.date, $1.offset) }.map(\.element)
}

// «Запланировано»: вкладки «Операции» и «Напоминания», ближайшие сверху, внизу «Добавить …».
// open — окно строки: (строка, вид) или (nil, вид) для новой; account — проценты и платеж открывают свой счет
struct PlanPage: View {
    let book: Book
    let open: (Plan?, String) -> Void
    var account: (Item) -> Void = { _ in }
    @State private var tab = "operation"

    var body: some View {
        let today = Dates.day()
        let rows = planList(book, tab, today: today)
        VStack(alignment: .leading, spacing: 8) {
            Picker(tr("plans.all"), selection: $tab) {
                Text(tr("plans.tab.operation")).tag("operation")
                Text(tr("plans.tab.reminder")).tag("reminder")
            }.pickerStyle(.segmented)
            if tab == "operation" && !rows.isEmpty {
                // Что запишется в следующем месяце: напоминания денег не меняют
                let first = shiftMonths(String(today.prefix(7)) + "-01", 1)
                let year = Int(first.prefix(4))!, month = Int(first.dropFirst(5).prefix(2))!
                let totals = plannedTotals(book, from: first, to: ymd(year, month, daysIn(year, month)))
                let name = tr("format.monthsIn").components(separatedBy: ",")[month - 1]
                HStack(alignment: .top) {
                    total(tr("settings.incomeIn"), name, "+" + money(rounded(totals.income), currency: book.currency), Ink.positiveInk)
                    total(tr("settings.expenseIn"), name, "−" + money(rounded(totals.expense), currency: book.currency), Ink.expenseInk)
                }.padding(.vertical, 8)
            }
            if !rows.isEmpty { Text(tr("settings.upcoming")).foregroundStyle(Ink.fg3).padding(.top, 8) }
            ForEach(rows) { row in
                switch row {
                case let .plan(plan): self.row(plan, today: today)
                case let .interest(interest): interestRow(interest, today: today)
                }
            }
            let hint = tr(tab == "operation" ? "plans.hint.operation" : "plans.hint.reminder")
            Text(rows.isEmpty ? tr(tab == "operation" ? "plans.empty.operation" : "plans.empty.reminder")
                 : hint.replacingOccurrences(of: "{{time}}", with: book.planTime))
                .font(.footnote).foregroundStyle(Ink.fg2).padding(.vertical, 10)
            // В демо повторов нет: строки «Запланировано» заводятся в рабочей книге
            if !book.demo {
                Button { open(nil, tab) } label: {
                    Text(tr(tab == "operation" ? "plans.add.operation" : "plans.add.reminder")).frame(maxWidth: .infinity, minHeight: 44)
                }
                .background(Ink.accent, in: Capsule()).foregroundStyle(Ink.accentFg)
            }
        }.padding(12)
    }

    private func rounded(_ value: Int64) -> Int64 { Int64((Double(value) / 100).rounded()) * 100 }

    private func total(_ title: String, _ month: String, _ value: String, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title.replacingOccurrences(of: "{{month}}", with: month)).foregroundStyle(Ink.fg2)
            Text(value).foregroundStyle(color)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    // Проценты и платеж из карточки счета: сумма примерная, нажатие открывает счет
    private func interestRow(_ row: InterestPlan, today: String) -> some View {
        let income = row.side == "asset"
        let sum = money(row.payment ?? row.interest, exact: true, currency: row.account.currency)
        return Button { account(row.account) } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(interestName(row)).foregroundStyle(Ink.fg)
                    Text(tr("plans.fromAccount").replacingOccurrences(of: "{{name}}", with: row.account.title))
                        .font(.footnote).foregroundStyle(Ink.fg3)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text((row.mode == "reminder" ? "" : (income ? "+" : "−")) + sum)
                        .foregroundStyle(income ? Ink.positiveInk : Ink.expenseInk)
                    Text(row.date.prefix(4) == today.prefix(4) ? dayMonth(row.date) : shortDate(row.date, full: true))
                        .font(.footnote).foregroundStyle(Ink.fg3)
                }
            }.frame(minHeight: 56).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    private func row(_ plan: Plan, today: String) -> some View {
        let source = book.items.first { $0.id == plan.sourceId }
        let target = book.items.first { $0.id == plan.targetId }
        let income = source?.kind == .income, expense = target?.kind == .expense
        let currency = (income ? target : source)?.currency ?? book.currency
        let sign = plan.reminder ? "" : (income ? "+" : (expense ? "−" : ""))
        return Button { open(plan, plan.mode) } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(planName(book, plan)).foregroundStyle(Ink.fg)
                    Text(planSummary(plan)).font(.footnote).foregroundStyle(Ink.fg3)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text(plan.amount > 0 ? sign + money(plan.amount, exact: true, currency: currency) : tr("plans.noAmount"))
                        .foregroundStyle(plan.reminder ? Ink.fg : (income ? Ink.positiveInk : (expense ? Ink.expenseInk : Ink.fg)))
                    Text(plan.date.prefix(4) == today.prefix(4) ? dayMonth(plan.date) : shortDate(plan.date, full: true))
                        .font(.footnote).foregroundStyle(Ink.fg3)
                }
            }.frame(minHeight: 56).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

// Наступившие напоминания над лентой: записать операцию или пропустить эту дату.
// Проценты и платежи из карточек счетов — такие же карточки, «Записать» открывает платеж. Ближайшие сверху
struct ReminderCards: View {
    let book: Book
    let record: (Plan) -> Void
    let skip: (Plan) -> Void
    var recordInterest: (InterestPlan) -> Void = { _ in }
    var skipInterest: (InterestPlan) -> Void = { _ in }

    var body: some View {
        let today = Dates.day()
        let rows = (book.planned.filter { $0.isDue(today) }.map(PlanRow.plan)
            + interestPlans(book, today: today).filter { $0.isDue(today) }.map(PlanRow.interest))
            .enumerated().sorted { ($0.element.date, $0.offset) < ($1.element.date, $1.offset) }.map(\.element)
        ForEach(rows) { row in
            let head = row.date == today ? tr("plans.dueToday") : tr("plans.dueOn").replacingOccurrences(of: "{{date}}", with: dayMonth(row.date))
            switch row {
            case let .plan(plan):
                let item = planItem(book, plan)
                let account = book.items.first { $0.id == (item?.id == plan.sourceId ? plan.targetId : plan.sourceId) }
                card(head, planName(book, plan),
                     [account?.title, plan.amount > 0 ? money(plan.amount, exact: true, currency: account?.currency ?? book.currency) : nil],
                     record: { record(plan) }, skip: { skip(plan) })
            case let .interest(interest):
                let sum = interest.payment ?? interest.interest
                card(head, interestName(interest),
                     [interest.account.title, sum > 0 ? tr("plans.about").replacingOccurrences(
                        of: "{{sum}}", with: money(sum, exact: true, currency: interest.account.currency)) : nil],
                     record: { recordInterest(interest) }, skip: { skipInterest(interest) })
            }
        }
    }

    private func card(_ head: String, _ name: String, _ sub: [String?], record: @escaping () -> Void, skip: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(head).font(.footnote).foregroundStyle(Ink.fg2)
            Text(name).fontWeight(.medium)
            Text(sub.compactMap { $0 }.joined(separator: " · ")).font(.footnote).foregroundStyle(Ink.fg3)
            HStack(spacing: 8) {
                Spacer()
                Button(tr("plans.skip"), action: skip).frame(minHeight: 44)
                Button(action: record) { Text(tr("plans.record")).padding(.horizontal, 16).frame(minHeight: 44) }
                    .background(Ink.accent, in: Capsule()).foregroundStyle(Ink.accentFg)
            }
        }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
        .background(Ink.surface, in: RoundedRectangle(cornerRadius: 16))
        .padding(.horizontal, 12).padding(.vertical, 6)
    }
}
