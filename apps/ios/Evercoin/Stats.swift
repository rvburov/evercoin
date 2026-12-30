import SwiftUI

// Значок статьи: круг в цвете, белая линия иконки, как ItemCircle в вебе
struct ItemCircle: View {
    let item: Item
    var color: Color? = nil
    var size: CGFloat = 40
    var body: some View {
        Image(itemImage(item)).renderingMode(.template).resizable().scaledToFit()
            .frame(width: size * 0.55, height: size * 0.55).foregroundStyle(Ink.accentFg)
            .frame(width: size, height: size).background(color ?? Ink.of(item.color), in: Circle())
            .accessibilityHidden(true)
    }
}

// Иконка из каталога: «item-money»; неизвестная — деньги
func itemImage(_ item: Item) -> String { "item-" + (itemIcons.contains(item.icon ?? "") ? item.icon! : "money") }

// Цвет доли: «Остальное» серым. Не tint: внутри View это имя занято модификатором SwiftUI
private func sliceColor(_ slice: Slice) -> Color { slice.id == "rest" ? Ink.idle : Ink.of(slice.color) }

// Кольцо: доли с узким зазором; одна доля или пусто — целое кольцо
private struct Donut: View {
    let parts: [Slice]
    let size: CGFloat

    var body: some View {
        let width = size * 0.1
        ZStack {
            if parts.count < 2 {
                Circle().stroke(parts.first.map(sliceColor) ?? Ink.surface2, lineWidth: width)
            } else {
                ForEach(arcs.indices, id: \.self) { i in
                    Circle().trim(from: arcs[i].from, to: arcs[i].to)
                        .stroke(sliceColor(parts[i]), lineWidth: width).rotationEffect(.degrees(-90))
                }
            }
        }
        .padding(width / 2).frame(width: size, height: size).accessibilityHidden(true)
    }

    // Начало и конец каждой доли от 0 до 1
    private var arcs: [(from: Double, to: Double)] {
        let total = Double(parts.reduce(Int64(0)) { $0 + $1.value })
        let gap = 0.004
        var before: Int64 = 0
        return parts.map { part in
            let from = Double(before) / total
            before += part.value
            let to = Double(before) / total
            return (from: from + gap, to: max(from + gap + 0.001, to - gap))
        }
    }
}

struct StatsView: View {
    let book: Book
    let span: Span
    let statement: Statement
    let shift: (Int) -> Void
    let browse: () -> Void
    @State private var kind = Kind.expense
    @State private var all = false
    @State private var open: String?

    var body: some View {
        let rings: [[CategoryRow]] = [-1, 0, 1].map { rows($0) }
        VStack(spacing: 8) {
            categories(rings)
            if let parts = span.parts() { PartsView(book: book, span: span, statement: statement, unit: parts.0, ranges: parts.1) }
        }
    }

    // Статьи периода: step 0 — текущий, -1 и 1 — соседние
    private func rows(_ step: Int) -> [CategoryRow] {
        let part = step == 0 ? span : span.shift(step)
        return categoryRows(book.items, book.entries, kind: kind, from: part.first, to: part.last, currency: book.currency, rates: book.rates)
    }

    private func categories(_ rings: [[CategoryRow]]) -> some View {
        let rows = rings[1]
        let total = rows.reduce(Int64(0)) { $0 + $1.amount }
        let ring = slices(rows)
        let colors = Dictionary(ring.map { ($0.id, sliceColor($0)) }, uniquingKeysWith: { first, _ in first })
        let shown = all ? rows : Array(rows.prefix(ringTop))
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(tr("stats.categories")).font(.headline)
                Spacer()
                Text(plural("stats.categoriesCount", rows.count)).font(.footnote).foregroundStyle(Ink.fg3)
            }
            carousel(rings, ring: ring, total: total)
            Picker(tr("stats.whatToShow"), selection: $kind) {
                Text(tr("plate.expense")).tag(Kind.expense)
                Text(tr("plate.income")).tag(Kind.income)
            }.pickerStyle(.segmented).onChange(of: kind) { _, _ in all = false; open = nil }
            if rows.isEmpty { Text(tr("stats.empty")).foregroundStyle(Ink.fg2).padding(.vertical, 12) }
            ForEach(shown, id: \.item.id) { row in
                category(row, total: total, color: colors[row.item.id] ?? Ink.idle)
            }
            if rows.count > ringTop {
                Button(all ? tr("stats.collapse") : plural("stats.showAll", rows.count)) { all.toggle() }
                    .frame(maxWidth: .infinity)
            }
        }
        .padding(14).background(Ink.surface, in: RoundedRectangle(cornerRadius: 20)).padding(.horizontal, 8).padding(.top, 8)
    }

    // Соседние периоды по краям, меньше и бледнее: нажатие или свайп листают период
    private func carousel(_ rings: [[CategoryRow]], ring: [Slice], total: Int64) -> some View {
        let later = span.last < Dates.day()
        let font: Font = total >= 100_000_000 ? Font.title3.bold() : Font.title2.bold()
        return HStack {
            Button { shift(-1) } label: { Donut(parts: slices(rings[0]), size: 56).opacity(0.45) }
                .accessibilityLabel(arrowLabel(span, -1))
            Spacer()
            Button(action: browse) {
                ZStack {
                    Donut(parts: ring, size: 190)
                    VStack(spacing: 2) {
                        Text(kind == .expense ? tr("home.expenses") : tr("home.incomes")).font(.footnote).foregroundStyle(Ink.fg2)
                        Text(money(total, currency: book.currency)).font(font)
                            .foregroundStyle(Ink.fg).minimumScaleFactor(0.6).lineLimit(1)
                    }.frame(width: 140)
                }
            }.accessibilityHint(tr("plate.browseBy"))
            Spacer()
            Button { shift(1) } label: { Donut(parts: slices(rings[2]), size: 56).opacity(later ? 0.45 : 0.15) }
                .disabled(!later).accessibilityLabel(arrowLabel(span, 1))
        }
        .buttonStyle(.plain)
        .gesture(DragGesture(minimumDistance: 30).onEnded { value in
            let x = value.translation.width, y = value.translation.height
            guard abs(x) > 80, abs(x) > abs(y) else { return }
            if x > 0 { shift(-1) } else if later { shift(1) }
        })
    }

    private func category(_ row: CategoryRow, total: Int64, color: Color) -> some View {
        let parts = row.tags.sorted { $0.value.amount > $1.value.amount }
        let expanded = open == row.item.id
        let plan = span.plan(row.item.plan)
        return VStack(alignment: .leading, spacing: 4) {
            Button { if !parts.isEmpty { open = expanded ? nil : row.item.id } } label: {
                HStack(spacing: 10) {
                    ItemCircle(item: row.item, color: color)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.item.title).font(.body.weight(.medium)).lineLimit(1)
                        Text(plural("stats.operations", row.count) + " · " + sharePercent(row.amount, total))
                            .font(.caption).foregroundStyle(Ink.fg2)
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 2) {
                        Text(money(row.amount, currency: book.currency)).font(.body.weight(.medium))
                        if plan > 0 {
                            Text(tr("stats.ofPlan").replacingOccurrences(of: "{{plan}}", with: money(plan, currency: book.currency)))
                                .font(.caption).foregroundStyle(Ink.fg3)
                        }
                    }
                    if !parts.isEmpty { Image(systemName: expanded ? "chevron.up" : "chevron.down").foregroundStyle(Ink.fg3) }
                }.contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(parts.isEmpty ? row.item.title : tr("stats.byTags").replacingOccurrences(of: "{{name}}", with: row.item.title))
            if expanded {
                let lines = parts.map { ($0.key, $0.value) } + (row.untagged > 0 ? [("", TagSum(amount: row.untagged, count: 0))] : [])
                ForEach(lines.indices, id: \.self) { i in
                    let (tag, part) = lines[i]
                    HStack {
                        Text("#").foregroundStyle(Ink.fg3)
                        VStack(alignment: .leading) {
                            Text(tag.isEmpty ? tr("stats.noTag") : book.tags[tag] ?? "—").foregroundStyle(tag.isEmpty ? Ink.fg2 : Ink.fg)
                            Text((part.count > 0 ? plural("stats.operations", part.count) + " · " : "") + sharePercent(part.amount, row.amount))
                                .font(.caption).foregroundStyle(Ink.fg3)
                        }
                        Spacer()
                        Text(money(part.amount, currency: book.currency)).font(.subheadline)
                    }.padding(.leading, 50)
                }
            }
        }.padding(.vertical, 4)
    }
}

// График и таблица по частям периода: год — месяцы, месяц — недели, неделя — дни
private struct PartsView: View {
    let book: Book
    let span: Span
    let statement: Statement
    let unit: Step
    let ranges: [(String, String)]

    var body: some View {
        let sums = ranges.map { periodSums(book.items, book.entries, from: $0.0, to: $0.1, currency: book.currency, rates: book.rates) }
        let top = max(1, sums.map { max($0.income, $0.expense) }.max() ?? 1)
        let many = ranges.count > 7
        let today = Dates.day()
        let heading = ["day": "stats.byDays", "week": "stats.byWeeks", "month": "stats.byMonths", "year": "stats.byYears"][unit.rawValue]!
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                Text(tr(heading)).font(.headline)
                Spacer()
                Circle().fill(Ink.income).frame(width: 8, height: 8)
                Text(tr("stats.legendIncome")).font(.caption).foregroundStyle(Ink.fg3)
                Circle().fill(Ink.expense).frame(width: 8, height: 8).padding(.leading, 6)
                Text(tr("stats.legendExpense")).font(.caption).foregroundStyle(Ink.fg3)
            }
            // Значения есть в таблице, поэтому для чтения с экрана график скрыт
            HStack(alignment: .bottom, spacing: 2) {
                ForEach(ranges.indices, id: \.self) { i in
                    let now = ranges[i].0 <= today && today <= ranges[i].1
                    VStack(spacing: 4) {
                        HStack(alignment: .bottom, spacing: 1) {
                            bar(sums[i].income, top, Ink.income, many)
                            bar(sums[i].expense, top, Ink.expense, many)
                        }.frame(height: 100, alignment: .bottom)
                        Text(tick(ranges[i], many)).font(.system(size: 10)).lineLimit(1).minimumScaleFactor(0.7)
                            .foregroundStyle(now ? Ink.accent : Ink.fg3).fontWeight(now ? .semibold : .regular)
                    }.frame(maxWidth: .infinity)
                }
            }.accessibilityHidden(true)
            HStack {
                Text(tr("period.step." + unit.rawValue)).frame(maxWidth: .infinity, alignment: .leading)
                ForEach(["plate.income", "plate.expense", "plate.total"], id: \.self) { Text(tr($0)).frame(width: 62, alignment: .trailing) }
            }.font(.caption).foregroundStyle(Ink.fg2).padding(8).background(Ink.surface2, in: RoundedRectangle(cornerRadius: 10))
            ForEach(ranges.indices, id: \.self) { i in
                let (label, sub) = title(ranges[i])
                let now = ranges[i].0 <= today && today <= ranges[i].1
                HStack {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(label).font(.subheadline.weight(.medium)).lineLimit(1)
                        if let sub { Text(sub).font(.caption2).foregroundStyle(Ink.fg3) }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    sumCells(sums[i].income, sums[i].expense)
                }.padding(.horizontal, 8).padding(.vertical, 5)
                    .background(now ? Ink.accentSoft : .clear, in: RoundedRectangle(cornerRadius: 10))
            }
            HStack {
                Text(totalLabel).font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, alignment: .leading)
                sumCells(statement.income, statement.expense)
            }.padding(8)
        }
        .padding(14).background(Ink.surface, in: RoundedRectangle(cornerRadius: 20)).padding(.horizontal, 8)
    }

    private var totalLabel: String {
        if span.custom != nil { return tr("stats.totalPeriod") }
        switch span.step {
        case .year: return tr("stats.totalYear").replacingOccurrences(of: "{{year}}", with: String(span.anchor.prefix(4)))
        case .month: return tr("stats.totalMonth").replacingOccurrences(of: "{{month}}", with: monthName(span.anchor))
        default: return tr("stats.totalWeek")
        }
    }

    private func bar(_ value: Int64, _ top: Int64, _ color: Color, _ many: Bool) -> some View {
        UnevenRoundedRectangle(topLeadingRadius: 3, topTrailingRadius: 3).fill(color)
            .frame(width: many ? 4 : 7, height: value == 0 ? 0 : max(3, 100 * CGFloat(value) / CGFloat(top)))
    }

    private func tick(_ range: (String, String), _ many: Bool) -> String {
        let (from, to) = range
        let day = { (date: String) in String(Int(date.suffix(2))!) }
        switch unit {
        case .year: return String(from.prefix(4))
        case .month: return tr("format.monthsShort").split(separator: ",").map(String.init)[Int(from.dropFirst(5).prefix(2))! - 1]
        case .week: return from == to || many ? day(from) : day(from) + "–" + day(to)
        case .day: return span.custom != nil ? day(from)
            : tr("format.weekdaysShort").split(separator: ",").map(String.init)[weekdayOf(from) % 7]
        }
    }

    private func title(_ range: (String, String)) -> (String, String?) {
        let (from, to) = range
        let day = { (date: String) in String(Int(date.suffix(2))!) }
        switch unit {
        case .year:
            let whole = from.hasSuffix("01-01") && to.hasSuffix("12-31")
            return (String(from.prefix(4)), whole ? nil : dayMonth(from) + " – " + dayMonth(to))
        case .month:
            let month = Span(step: .month, anchor: from)
            let whole = from == month.first && to == month.last
            return (whole ? capital(monthName(from)) : day(from) + " – " + dayMonth(to),
                    span.first.prefix(4) == span.last.prefix(4) ? nil : String(from.prefix(4)))
        case .week:
            let label = from == to ? dayMonth(from) : from.prefix(7) == to.prefix(7)
                ? day(from) + " – " + dayMonth(to) : dayMonthShort(from) + " – " + dayMonthShort(to)
            return (label, tr("stats.weekNumber").replacingOccurrences(of: "{{number}}", with: String(weekNumber(from))))
        case .day: return (dayMonth(from), weekdayName(from))
        }
    }

    // Доход | Расход | Итог строки таблицы; пустая ячейка — прочерк
    @ViewBuilder private func sumCells(_ income: Int64, _ expense: Int64) -> some View {
        let net = income - expense
        let empty = income == 0 && expense == 0
        Text(income != 0 ? shortSum(income) : "—").foregroundStyle(income != 0 ? Ink.incomeInk : Ink.fg3)
            .frame(width: 62, alignment: .trailing)
        Text(expense != 0 ? shortSum(expense) : "—").foregroundStyle(expense != 0 ? Ink.expenseInk : Ink.fg3)
            .frame(width: 62, alignment: .trailing)
        Text(empty ? "—" : (net > 0 ? "+" : net < 0 ? "−" : "") + shortSum(net))
            .foregroundStyle(empty ? Ink.fg3 : net >= 0 ? Ink.incomeInk : Ink.expenseInk)
            .frame(width: 62, alignment: .trailing)
    }
}
