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

// «Запланировано»: вкладки «Операции» и «Напоминания», ближайшие сверху, внизу «Добавить …».
// open — окно строки: (строка, вид) или (nil, вид) для новой
struct PlanPage: View {
    let book: Book
    let open: (Plan?, String) -> Void
    @State private var tab = "operation"

    var body: some View {
        let rows = planRows(book.planned, tab)
        let today = Dates.day()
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
            ForEach(rows) { plan in row(plan, today: today) }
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

// Наступившие напоминания над лентой: записать операцию или пропустить эту дату
struct ReminderCards: View {
    let book: Book
    let record: (Plan) -> Void
    let skip: (Plan) -> Void

    var body: some View {
        let today = Dates.day()
        ForEach(book.planned.filter { $0.isDue(today) }.sorted { $0.date < $1.date }) { plan in
            let item = planItem(book, plan)
            let account = book.items.first { $0.id == (item?.id == plan.sourceId ? plan.targetId : plan.sourceId) }
            VStack(alignment: .leading, spacing: 4) {
                Text(plan.date == today ? tr("plans.dueToday") : tr("plans.dueOn").replacingOccurrences(of: "{{date}}", with: dayMonth(plan.date)))
                    .font(.footnote).foregroundStyle(Ink.fg2)
                Text(planName(book, plan)).fontWeight(.medium)
                Text([account?.title, plan.amount > 0 ? money(plan.amount, exact: true, currency: account?.currency ?? book.currency) : nil]
                    .compactMap { $0 }.joined(separator: " · ")).font(.footnote).foregroundStyle(Ink.fg3)
                HStack(spacing: 8) {
                    Spacer()
                    Button(tr("plans.skip")) { skip(plan) }.frame(minHeight: 44)
                    Button { record(plan) } label: { Text(tr("plans.record")).padding(.horizontal, 16).frame(minHeight: 44) }
                        .background(Ink.accent, in: Capsule()).foregroundStyle(Ink.accentFg)
                }
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(Ink.surface, in: RoundedRectangle(cornerRadius: 16))
            .padding(.horizontal, 12).padding(.vertical, 6)
        }
    }
}
