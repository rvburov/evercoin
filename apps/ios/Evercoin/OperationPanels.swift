import SwiftUI

// Панели окна операции: «Повтор», «Дата повтора», «Метки» и «Изменить повтор?».
// Показываются на месте формы, как в Android и в вебе (RepeatSheet, TagSheet)

private func list(_ key: String) -> [String] { tr(key).components(separatedBy: ",") }

private func monthDay(_ date: String) -> String {
    String(Int(date.suffix(2))!) + " " + list("format.monthsGen")[Int(date.dropFirst(5).prefix(2))! - 1]
}

// «5 декабря»; другого года или full — дд.мм.гггг
func shortDate(_ date: String, full: Bool = false) -> String {
    if full || date.prefix(4) != Dates.day().prefix(4) {
        let parts = date.components(separatedBy: "-")
        return parts[2] + "." + parts[1] + "." + parts[0]
    }
    return monthDay(date)
}

// «Каждый месяц, 10-го», «Каждые 2 недели, пн, ср» — как repeatSummary в вебе
func repeatSummary(_ rule: Schedule) -> String {
    let head = rule.every == 1 ? tr("repeat.everyOne." + rule.unit)
        : tr("repeat.everyN." + rule.unit + "_" + pluralForm(rule.every, tr("mobile.lang")))
            .replacingOccurrences(of: "{{count}}", with: String(rule.every))
    let anchor = rule.anchor.flatMap { $0.count == 10 ? $0 : nil }
    if rule.unit == "week", let days = rule.days, !days.isEmpty {
        let names = list("format.weekdaysMon")
        return head + ", " + days.sorted().map { names[$0 - 1] }.joined(separator: ", ")
    }
    if rule.unit == "month", let anchor {
        return head + ", " + tr("repeat.monthDay").replacingOccurrences(of: "{{day}}", with: String(Int(anchor.suffix(2))!))
    }
    if rule.unit == "year", let anchor { return head + ", " + monthDay(anchor) }
    return head
}

private struct Choice: View {
    let title: String
    let on: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(title).font(.footnote).lineLimit(1).minimumScaleFactor(0.7)
                .frame(maxWidth: .infinity, minHeight: 36)
                .background(on ? Ink.accent : Ink.surface2, in: Capsule())
                .foregroundStyle(on ? Ink.accentFg : Ink.fg)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

private struct Footer: View {
    let cancel: (() -> Void)?
    let done: () -> Void
    var enabled = true
    var body: some View {
        HStack {
            if let cancel {
                Button(action: cancel) { Text(tr("common.cancel")).frame(maxWidth: .infinity, minHeight: 44) }
                    .background(Ink.surface2, in: Capsule()).foregroundStyle(Ink.fg)
            }
            Button(action: done) { Text(tr("common.done")).frame(maxWidth: .infinity, minHeight: 44) }
                .background(enabled ? Ink.accent : Ink.idle, in: Capsule()).foregroundStyle(Ink.accentFg)
                .disabled(!enabled)
        }.padding(.top, 8)
    }
}

// Окно «Повтор»: Нет | День | Неделя | Месяц | Год, периодичность, дни, дата, «Повторять до»
// и три ближайшие даты. Без напоминаний
struct RepeatPanel: View {
    let date: String
    let close: () -> Void
    // Подпись первой вкладки: «Нет» у операции, «Один раз» у строки «Запланировано»
    let none: String
    let save: (Schedule?) -> Void
    @State private var rule: Schedule?
    @State private var until: String?
    @State private var window = ""
    @State private var picked = Date()

    init(date: String, value: Schedule?, close: @escaping () -> Void, none: String = "repeat.none", save: @escaping (Schedule?) -> Void) {
        self.date = date
        self.close = close
        self.none = none
        self.save = save
        var start = value
        start?.until = nil
        _rule = State(initialValue: start)
        _until = State(initialValue: value?.until.flatMap { $0.isEmpty ? nil : $0 })
    }

    private var summary: (String, Bool) {
        guard let rule else { return (tr("repeat.once"), false) }
        if let until, until <= date { return (tr("repeat.untilEarly"), true) }
        var full = rule
        full.until = until
        let next = nextDates(date, full, 3)
        if next.isEmpty { return (tr("repeat.noneUntil"), true) }
        let text = datesText(next, String(date.prefix(4)), list("format.monthsGen"), tr("format.andList"))
        return (tr(next.count == 1 ? "repeat.next_one" : "repeat.next_other")
            .replacingOccurrences(of: "{{dates}}", with: text)
            .replacingOccurrences(of: "{{count}}", with: String(next.count)), false)
    }

    var body: some View {
        if window == "date", let current = rule {
            AnchorPanel(rule: current, start: current.anchor ?? date) { anchor in
                rule?.anchor = anchor
                window = ""
            }
        } else if window == "until" {
            untilPicker
        } else {
            form
        }
    }

    @ViewBuilder private var form: some View {
        HStack(spacing: 4) {
            ForEach(["none", "day", "week", "month", "year"], id: \.self) { unit in
                let on = (rule?.unit ?? "none") == unit
                Choice(title: tr(unit == "none" ? none : "period.step." + unit), on: on) {
                    if !on { rule = unit == "none" ? nil : startSchedule(unit, date) }
                }
            }
        }
        if let current = rule {
            if current.unit == "day" {
                Text(tr("repeat.oncePerDay")).font(.headline).frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 8)
            } else {
                HStack {
                    Text(tr("repeat.frequency"))
                    Spacer()
                    Button { rule?.every -= 1 } label: { Text("−").frame(width: 44, height: 44) }
                        .disabled(current.every <= 1).accessibilityLabel(tr("repeat.less"))
                    Text(String(current.every)).font(.title3.monospacedDigit()).frame(minWidth: 32)
                    Button { rule?.every += 1 } label: { Text("+").frame(width: 44, height: 44) }
                        .disabled(current.every >= 99).accessibilityLabel(tr("repeat.more"))
                }
            }
            if current.unit == "week" { weekdays(current) }
            if current.unit == "month" || current.unit == "year" {
                let anchor = current.anchor ?? date
                row(tr("composer.date"), current.unit == "year" ? monthDay(anchor) + " " + String(anchor.prefix(4)) : monthDay(anchor)) {
                    window = "date"
                }
                if current.unit == "month", Int(anchor.suffix(2))! >= 29 { hint(tr("repeat.lastDay")) }
            }
            row(tr("repeat.until"), until.map { shortDate($0, full: true) } ?? tr("sheets.noEnd")) {
                picked = Dates.iso.date(from: until ?? addDays(date, 1)) ?? Date()
                window = "until"
            }
        }
        let state = summary
        Text(state.0).font(.subheadline).foregroundStyle(state.1 ? Ink.expenseInk : Ink.fg2)
            .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
        Footer(cancel: close, done: {
            var result = rule
            result?.until = until
            save(result)
        }, enabled: !state.1)
    }

    private func weekdays(_ current: Schedule) -> some View {
        let days = current.days ?? [weekdayOf(date)]
        return VStack(alignment: .leading) {
            Text(tr("repeat.byDays")).foregroundStyle(Ink.fg2)
            HStack {
                ForEach(Array(list("repeat.weekdayButtons").enumerated()), id: \.offset) { index, name in
                    let day = index + 1
                    let on = days.contains(day)
                    Button {
                        // Хотя бы один день остается отмеченным
                        if !(on && days.count == 1) { rule?.days = on ? days.filter { $0 != day } : (days + [day]).sorted() }
                    } label: {
                        Text(name).font(.footnote).frame(width: 40, height: 40)
                            .background(on ? Ink.accent : Ink.surface2, in: Circle())
                            .foregroundStyle(on ? Ink.accentFg : Ink.fg)
                    }
                    .buttonStyle(.plain).frame(maxWidth: .infinity)
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
        }.padding(.vertical, 6)
    }

    private var untilPicker: some View {
        let low = Dates.iso.date(from: addDays(date, 1)) ?? Date()
        return VStack {
            Text(tr("repeat.until")).font(.headline)
            DatePicker(tr("repeat.until"), selection: $picked, in: low..., displayedComponents: .date)
                .datePickerStyle(.graphical).labelsHidden()
            HStack {
                Button {
                    until = nil
                    window = ""
                } label: { Text(tr("sheets.noEnd")).frame(maxWidth: .infinity, minHeight: 44) }
                    .background(Ink.surface2, in: Capsule()).foregroundStyle(Ink.fg)
                Button {
                    until = Dates.iso.string(from: picked)
                    window = ""
                } label: { Text(tr("common.done")).frame(maxWidth: .infinity, minHeight: 44) }
                    .background(Ink.accent, in: Capsule()).foregroundStyle(Ink.accentFg)
            }
        }
    }

    private func row(_ title: String, _ value: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(title).foregroundStyle(Ink.fg)
                Spacer()
                Text(value + "  ›").foregroundStyle(Ink.accent)
            }.frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    private func hint(_ text: String) -> some View {
        Text(text).font(.footnote).foregroundStyle(Ink.fg2).frame(maxWidth: .infinity, alignment: .leading)
    }
}

// «Дата повтора»: у месяца — месяц и число, у года сверху еще год стрелками
private struct AnchorPanel: View {
    let rule: Schedule
    let done: (String) -> Void
    @State private var year: Int
    @State private var month: Int
    @State private var day: Int

    init(rule: Schedule, start: String, done: @escaping (String) -> Void) {
        self.rule = rule
        self.done = done
        let parts = start.split(separator: "-").map { Int($0)! }
        _year = State(initialValue: parts[0])
        _month = State(initialValue: parts[1])
        _day = State(initialValue: parts[2])
    }

    private func set(_ y: Int, _ m: Int, _ d: Int) {
        year = y
        month = m
        day = min(d, daysIn(y, m))
    }

    var body: some View {
        let grid = Array(repeating: GridItem(.flexible(), spacing: 4), count: 7)
        VStack(alignment: .leading, spacing: 8) {
            Text(tr("repeat.date")).font(.headline)
            if rule.unit == "year" {
                HStack {
                    Spacer()
                    Button { set(year - 1, month, day) } label: { Text("‹").frame(width: 44, height: 44) }
                        .accessibilityLabel(tr("period.prev.year"))
                    Text(tr("period.yearTitle").replacingOccurrences(of: "{{year}}", with: String(year))).font(.headline)
                    Button { set(year + 1, month, day) } label: { Text("›").frame(width: 44, height: 44) }
                        .accessibilityLabel(tr("period.next.year"))
                    Spacer()
                }
            }
            Text(tr("repeat.month")).foregroundStyle(Ink.fg2)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 4), spacing: 4) {
                ForEach(Array(list("format.monthsShort").enumerated()), id: \.offset) { index, name in
                    Choice(title: name.prefix(1).uppercased() + String(name.dropFirst()), on: month == index + 1) { set(year, index + 1, day) }
                }
            }
            Text(tr("repeat.dayOfMonth")).foregroundStyle(Ink.fg2)
            LazyVGrid(columns: grid, spacing: 4) {
                ForEach(1...daysIn(year, month), id: \.self) { value in
                    let on = value == day
                    Button { set(year, month, value) } label: {
                        Text(String(value)).font(.footnote).frame(maxWidth: .infinity, minHeight: 40)
                            .background(on ? Ink.accent : Ink.surface2, in: Circle())
                            .foregroundStyle(on ? Ink.accentFg : Ink.fg)
                    }
                    .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
                }
            }
            if rule.unit == "month" && day >= 29 { Text(tr("repeat.lastDay")).font(.footnote).foregroundStyle(Ink.fg2) }
            if rule.unit == "year" && month == 2 && day == 29 { Text(tr("repeat.leap")).font(.footnote).foregroundStyle(Ink.fg2) }
            Footer(cancel: nil) { done(ymd(year, month, day)) }
        }
    }
}

// «Изменить повтор?»: только эта операция или эта и следующие
struct ScopePanel: View {
    let close: () -> Void
    let choose: (String) -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(tr("composer.scopeHint")).foregroundStyle(Ink.fg2)
            ForEach(["one", "following"], id: \.self) { scope in
                let name = scope == "one" ? "composer.scopeOne" : "composer.scopeFollowing"
                Button { choose(scope) } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(tr(name)).font(.headline).foregroundStyle(Ink.fg)
                        Text(tr(name + "Hint")).font(.footnote).foregroundStyle(Ink.fg2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(14)
                    .background(Ink.surface2, in: RoundedRectangle(cornerRadius: 16))
                }.buttonStyle(.plain)
            }
            Button(action: close) { Text(tr("common.cancel")).frame(maxWidth: .infinity, minHeight: 44) }
                .background(Ink.surface2, in: Capsule()).foregroundStyle(Ink.fg)
        }
    }
}

// «Метки»: поиск и создание в одном поле, сверху метки статьи, затем общие, чужие скрыты
struct TagPanel: View {
    let book: Book
    let itemId: String?
    let done: ([String], [NewTag]) -> Void
    @State private var picked: [String]
    @State private var created: [NewTag]
    @State private var query = ""

    init(book: Book, value: [String], made: [NewTag], itemId: String?, done: @escaping ([String], [NewTag]) -> Void) {
        self.book = book
        self.itemId = itemId
        self.done = done
        _picked = State(initialValue: value)
        _created = State(initialValue: made)
    }

    private var names: [String: String] {
        book.tags.merging(created.map { ($0.id, $0.name) }) { _, new in new }
    }
    private var typed: String {
        String(query.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(30))
    }
    private func ownerOf(_ tag: String) -> String? { created.first { $0.id == tag }?.itemId ?? book.tagOwner(tag) }

    var body: some View {
        let names = self.names
        let counts = Dictionary(book.entries.flatMap(\.tagIds).map { ($0, 1) }, uniquingKeysWith: +)
        let typed = self.typed
        let found = names.keys.filter { tag in
            if !typed.isEmpty { return names[tag]!.localizedCaseInsensitiveContains(typed) }
            let owner = ownerOf(tag)
            return owner == nil || owner == itemId || picked.contains(tag)
        }.sorted { a, b in
            let (left, right) = (counts[a] ?? 0, counts[b] ?? 0)
            return left != right ? left > right : names[a]!.lowercased() < names[b]!.lowercased()
        }
        let own = found.filter { itemId != nil && ownerOf($0) == itemId }
        let rest = found.filter { itemId == nil || ownerOf($0) != itemId }
        let exact = names.first { $0.value.lowercased() == typed.lowercased() }?.key
        VStack(alignment: .leading, spacing: 6) {
            TextField(tr("sheets.findOrCreateTag"), text: $query).textFieldStyle(.roundedBorder)
                .onChange(of: query) { old, value in if value.count > 40 { query = old } }
            if !typed.isEmpty && exact == nil {
                Button("+ " + tr("sheets.createTag").replacingOccurrences(of: "{{tag}}", with: typed)) {
                    let tag = NewTag(id: UUID().uuidString.lowercased(), name: typed, itemId: itemId)
                    created.append(tag)
                    if picked.count < 20 { picked.append(tag.id) }
                    query = ""
                }.frame(minHeight: 44)
            }
            if !own.isEmpty, let item = book.items.first(where: { $0.id == itemId }) {
                Text(item.title).font(.footnote).foregroundStyle(Ink.fg2).padding(.top, 6)
            }
            ForEach(own, id: \.self) { row($0, names[$0]!, counts[$0]) }
            if !own.isEmpty && !rest.isEmpty {
                Text(tr("tags.general")).font(.footnote).foregroundStyle(Ink.fg2).padding(.top, 6)
            }
            ForEach(rest, id: \.self) { row($0, names[$0]!, counts[$0]) }
            Footer(cancel: nil) {
                // Если нажали «Готово», не нажав «Создать», — найденная по имени метка тоже ставится
                var result = picked
                if let exact, !result.contains(exact), result.count < 20 { result.append(exact) }
                done(result, created.filter { result.contains($0.id) })
            }
        }
    }

    private func row(_ tag: String, _ name: String, _ count: Int?) -> some View {
        let on = picked.contains(tag)
        return Button {
            if on { picked.removeAll { $0 == tag } } else if picked.count < 20 { picked.append(tag) }
        } label: {
            HStack {
                Text("# " + name).foregroundStyle(Ink.fg)
                Spacer()
                if let count { Text(String(count)).font(.footnote).foregroundStyle(Ink.fg3) }
                Image(systemName: on ? "checkmark.circle.fill" : "circle").foregroundStyle(on ? Ink.accent : Ink.fg3)
            }.frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
