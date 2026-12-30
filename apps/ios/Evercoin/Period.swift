import SwiftUI

// Язык подписей дат и чисел — язык текстов приложения
let appLocale = Locale(identifier: tr("mobile.lang") == "en" ? "en_US" : "ru_RU")

// Текст с числом: форма по языку приложения, {{count}} — само число
func plural(_ key: String, _ count: Int) -> String {
    tr(key + "_" + pluralForm(count, tr("mobile.lang"))).replacingOccurrences(of: "{{count}}", with: String(count))
}

private func format(_ date: String, _ pattern: String) -> String {
    let formatter = DateFormatter()
    formatter.locale = appLocale
    formatter.calendar = Dates.calendar
    formatter.setLocalizedDateFormatFromTemplate(pattern)
    return formatter.string(from: Dates.iso.date(from: date)!)
}

private func fixed(_ date: String, _ pattern: String) -> String {
    let formatter = DateFormatter()
    formatter.locale = appLocale
    formatter.calendar = Dates.calendar
    formatter.dateFormat = pattern
    return formatter.string(from: Dates.iso.date(from: date)!)
}

func capital(_ text: String) -> String { text.prefix(1).uppercased() + text.dropFirst() }
func dayMonth(_ date: String, year: Bool = false) -> String { fixed(date, year ? "d MMMM yyyy" : "d MMMM") }
func dayMonthShort(_ date: String) -> String { format(date, "dMMM") }
func monthName(_ date: String) -> String { fixed(date, "LLLL") }
func weekdayName(_ date: String) -> String { fixed(date, "EEEE") }

// «23 – 29 ноября», «10 ноября – 17 декабря»; год — если он не текущий (rangeLabel в apps/web/src/period.ts)
func rangeLabel(_ start: String, _ end: String, today: String = Dates.day()) -> String {
    let crossYear = start.prefix(4) != end.prefix(4)
    let otherYear = crossYear || start.prefix(4) != today.prefix(4)
    if start == end { return dayMonth(start, year: otherYear) }
    if start.prefix(7) == end.prefix(7) { return String(Int(start.suffix(2))!) + " – " + dayMonth(end, year: otherYear) }
    return dayMonth(start, year: crossYear) + " – " + dayMonth(end, year: otherYear)
}

func spanTitle(_ span: Span, today: String = Dates.day()) -> String {
    if let custom = span.custom { return rangeLabel(custom.0, custom.1, today: today) }
    switch span.step {
    case .day:
        let label = dayMonth(span.anchor, year: span.anchor.prefix(4) != today.prefix(4))
        if span.anchor == today { return tr("format.todayDate").replacingOccurrences(of: "{{date}}", with: label) }
        if span.anchor == addDays(today, -1) { return tr("format.yesterdayDate").replacingOccurrences(of: "{{date}}", with: label) }
        return label
    case .week: return rangeLabel(span.first, span.last, today: today)
    case .year: return tr("period.yearTitle").replacingOccurrences(of: "{{year}}", with: String(span.anchor.prefix(4)))
    case .month: return capital(fixed(span.first, "LLLL yyyy"))
    }
}

func arrowLabel(_ span: Span, _ direction: Int) -> String {
    tr((direction < 0 ? "period.prev." : "period.next.") + (span.custom == nil ? span.step.rawValue : "custom"))
}

// Доля: от 1% — целые, меньше — две значащие цифры, а не «<1%»
func sharePercent(_ part: Int64, _ total: Int64) -> String {
    let percent = total == 0 ? 0 : Double(part) * 100 / Double(total)
    let number = percent > 0 && percent < 1
        ? percent.formatted(.number.precision(.significantDigits(1...2)).locale(appLocale))
        : percent.formatted(.number.precision(.fractionLength(0)).locale(appLocale))
    return number + "%"
}

// Короткая сумма таблицы: 860, 7,8к, 174к, 2 018к
func shortSum(_ kopecks: Int64) -> String {
    let rubles = Double(abs(kopecks)) / 100
    if rubles < 1000 { return String(Int(rubles.rounded())) }
    let thousands = rubles / 1000
    return thousands.formatted(.number.precision(.fractionLength(0...(thousands < 10 ? 1 : 0))).locale(appLocale)) + tr("format.thousand")
}

// «Листать по»: сегодня, шаги с подписью того, что появится в плашке, и «Свой период» — даты в календаре
struct PeriodSheet: View {
    let span: Span
    let pick: (Span) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var range = false
    @State private var start = Date()
    @State private var end = Date()

    var body: some View {
        let today = Dates.day()
        NavigationStack {
            List {
                if !span.isCurrent(today) {
                    let now = span.current(today)
                    Button { choose(now) } label: {
                        VStack(alignment: .leading) {
                            Text(tr("plate.today")).font(.body.weight(.medium))
                            Text(spanTitle(now)).font(.footnote).foregroundStyle(Ink.fg2)
                        }
                    }.listRowBackground(Ink.accentSoft)
                }
                Section {
                    ForEach(Step.allCases, id: \.self) { step in
                        option(tr("period.step." + step.rawValue), spanTitle(span.withStep(step, today: today)),
                               span.custom == nil && span.step == step) { choose(span.withStep(step, today: today)) }
                    }
                    option(tr("plate.custom"), span.custom == nil ? tr("plate.customHint") : spanTitle(span), span.custom != nil) {
                        start = Dates.iso.date(from: span.first)!
                        end = Dates.iso.date(from: span.last)!
                        range = true
                    }
                }
                if range {
                    Section(tr("plate.period")) {
                        DatePicker(tr("plate.from"), selection: $start, displayedComponents: .date)
                        DatePicker(tr("plate.to"), selection: $end, in: start..., displayedComponents: .date)
                        let from = Dates.iso.string(from: start), to = Dates.iso.string(from: max(start, end))
                        Button(tr("plate.showRange").replacingOccurrences(of: "{{range}}", with: rangeLabel(from, to))) {
                            choose(Span.fromRange(span, from, to, today: today))
                        }
                    }
                }
            }
            .navigationTitle(tr("plate.browseBy")).navigationBarTitleDisplayMode(.inline)
            .environment(\.locale, appLocale)
        }
        .presentationDetents([.medium, .large])
        .tint(Ink.accent)
    }

    private func choose(_ next: Span) {
        pick(next)
        dismiss()
    }

    private func option(_ title: String, _ hint: String, _ on: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Image(systemName: on ? "largecircle.fill.circle" : "circle").foregroundStyle(on ? Ink.accent : Ink.fg3)
                VStack(alignment: .leading) {
                    Text(title).font(.body.weight(.medium)).foregroundStyle(Ink.fg)
                    Text(hint).font(.footnote).foregroundStyle(Ink.fg2)
                }
            }
        }
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
