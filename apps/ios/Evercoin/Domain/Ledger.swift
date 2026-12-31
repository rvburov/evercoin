import Foundation

enum Kind: String, Codable, CaseIterable { case income, account, expense }

struct Item: Identifiable {
    let id: String
    let kind: Kind
    var opening: Int64 = 0
    var plan: Int64 = 0
    var included = true
    var currency = "RUB"
    var name: String? = nil
    var archived = false
    var icon: String? = nil
    // Цвет статьи из палитры (Ink.of); у счетов цвет плитки свой
    var color: String? = nil
    // Тип счета (cash, current, deposit, investment, loan), проценты и условия — JSON сервера как есть
    var type = "current"
    var interest: [String: Any]? = nil
    var terms: [String: Any]? = nil
    // Место плитки среди статей того же вида
    var position = 0
    // Подсказка помощнику своими словами; system — статью завело приложение (проценты, «Вложения»)
    var hint = ""
    var system = false
    // Какую статью завело приложение: interest, loan-interest, growth, loss
    var role: String? = nil
}

struct Entry: Codable, Equatable {
    let sourceId: String
    let targetId: String
    let amount: Int64
    let date: String
    var targetAmount: Int64? = nil
    var id: String = UUID().uuidString.lowercased()
    var note: String = ""
    var tagIds: [String] = []
    var origin = "manual"
    // Повтор, который операция начала или по которому создана (origin "repeat")
    var repeatRuleId: String? = nil
    // Магазин и карта, которые помощник взял из фразы или SMS: по ним «Что запомнил» считает встречи
    var place: String? = nil
    var card: String? = nil
    // Счет, за который проценты или дивиденды; в счете «Долги» — кто должен (whoKind org — организация)
    var forId: String? = nil
    var who: String? = nil
    var whoKind: String? = nil

    func valid(in items: [Item] = demoItems) -> Bool {
        guard (1...maxCents).contains(amount), note.utf16.count <= 200, tagIds.count <= 20, sourceId != targetId,
              let from = items.first(where: { $0.id == sourceId }),
              let to = items.first(where: { $0.id == targetId }),
              let day = Dates.iso.date(from: date), Dates.iso.string(from: day) == date else { return false }
        guard !from.archived, !to.archived else { return false }
        let fx = from.kind == .account && to.kind == .account && from.currency != to.currency
        if fx ? !(1...maxCents).contains(targetAmount ?? 0) : targetAmount != nil { return false }
        switch (from.kind, to.kind) {
        case (.income, .account): return true
        case (.account, .account), (.account, .expense): return true
        default: return false
        }
    }
}

enum Dates {
    static let calendar = Calendar(identifier: .gregorian)
    static let iso: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = calendar
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()
    static func day(_ offset: Int = 0) -> String {
        iso.string(from: calendar.date(byAdding: .day, value: offset, to: Date())!)
    }
}

let maxCents: Int64 = 99_999_999_999

func cents(_ input: String) -> Int64? {
    let parts = input.split(omittingEmptySubsequences: false) { $0 == "." || $0 == "," }
    guard (1...2).contains(parts.count), (1...9).contains(parts[0].count),
          parts.allSatisfy({ $0.allSatisfy { $0.isASCII && $0.isNumber } }),
          let major = Int64(parts[0]) else { return nil }
    let fraction = parts.count == 2 ? String(parts[1]) : ""
    guard fraction.count <= 2, let minor = Int64((fraction + "00").prefix(2)) else { return nil }
    let amount = major * 100 + minor
    return (1...maxCents).contains(amount) ? amount : nil
}

// Остаток счета на сегодня: операции книги не позже сегодняшнего дня
func restOf(_ book: Book, _ item: Item) -> Int64 {
    let today = Dates.day()
    return Statement(items: book.items, entries: book.entries, month: String(today.prefix(7)), currency: book.currency,
                     rates: book.rates, range: Span(step: .day, anchor: today)).value(item)
}

func itemTotal(_ id: String, _ entries: [Entry]) -> Int64 {
    entries.reduce(0) { $0 + ($1.targetId == id ? $1.amount : 0) }
}

struct Rate: Decodable {
    let date: String
    let values: [String: Double]
}

func convert(_ amount: Int64, from: String, to: String, date: String, rates: [Rate]) -> Int64? {
    if from == to { return amount }
    var low = 0, high = rates.count
    guard high > 0 else { return nil }
    while low < high {
        let middle = (low + high) / 2
        if rates[middle].date <= date { low = middle + 1 } else { high = middle }
    }
    let rates = rates[max(0, low - 1)].values
    guard let a = rates[from], let b = rates[to], a > 0, b > 0 else { return nil }
    return Int64(exactly: floor(Double(amount) * b / a + 0.5))
}

enum Step: String, CaseIterable { case day, week, month, year }

// Период плашки (packages/domain/src/period.ts): шаг листания и опорная дата
// либо свой отрезок из календаря. Один период на главной, в ленте и статистике
struct Span: Equatable {
    var step: Step
    var anchor: String
    var custom: (String, String)? = nil

    init(step: Step, anchor: String, custom: (String, String)? = nil) {
        self.step = step
        self.anchor = anchor
        self.custom = custom
    }

    // Для кода, где опорная дата — Date
    init(_ anchor: Date, _ step: Step) { self.init(step: step, anchor: Dates.iso.string(from: anchor)) }

    static func == (a: Span, b: Span) -> Bool {
        a.step == b.step && a.anchor == b.anchor && a.custom?.0 == b.custom?.0 && a.custom?.1 == b.custom?.1
    }

    private var year: Int { Int(anchor.prefix(4))! }
    private var month: Int { Int(anchor.dropFirst(5).prefix(2))! }

    var first: String {
        if let custom { return custom.0 }
        switch step {
        case .day: return anchor
        case .week: return addDays(anchor, 1 - weekdayOf(anchor))
        case .month: return ymd(year, month, 1)
        case .year: return ymd(year, 1, 1)
        }
    }

    var last: String {
        if let custom { return custom.1 }
        switch step {
        case .day: return anchor
        case .week: return addDays(first, 6)
        case .month: return ymd(year, month, daysIn(year, month))
        case .year: return ymd(year, 12, 31)
        }
    }

    // Стрелки листают шаг, свой период сдвигается на свою длину
    func shift(_ direction: Int) -> Span {
        if let custom {
            let length = daysBetween(custom.0, custom.1) + 1
            return Span(step: step, anchor: anchor, custom: (addDays(custom.0, direction * length), addDays(custom.1, direction * length)))
        }
        switch step {
        case .day: return Span(step: step, anchor: addDays(anchor, direction))
        case .week: return Span(step: step, anchor: addDays(anchor, 7 * direction))
        case .month: return Span(step: step, anchor: shiftMonths(anchor, direction))
        case .year: return Span(step: step, anchor: shiftMonths(anchor, 12 * direction))
        }
    }

    // Другой шаг на том же месте; после своего периода — сегодня, если оно внутри, иначе начало
    func withStep(_ next: Step, today: String? = nil) -> Span {
        guard let custom else { return Span(step: next, anchor: anchor) }
        if let today, custom.0 <= today, today <= custom.1 { return Span(step: next, anchor: today) }
        return Span(step: next, anchor: custom.0)
    }

    func isCurrent(_ today: String) -> Bool { custom == nil && first <= today && today <= last }
    // Тот же шаг на сегодня; после своего периода — текущий месяц
    func current(_ today: String) -> Span { Span(step: custom == nil ? step : .month, anchor: today) }

    func withMonth(_ value: String) -> Span {
        let y = Int(value.prefix(4))!, m = Int(value.suffix(2))!
        return Span(step: step, anchor: ymd(y, m, min(Int(anchor.suffix(2))!, daysIn(y, m))))
    }

    // Сохраненная операция видна: вне периода он переходит к ней
    func reveal(_ date: String) -> Span { date >= first && date <= last ? self : Span(step: step, anchor: date) }

    // Отрезок из календаря: целый день, неделя, месяц или год становится шагом
    static func fromRange(_ span: Span, _ start: String, _ end: String, today: String?) -> Span {
        let anchor = today.map { start <= $0 && $0 <= end } == true ? today! : start
        for step in Step.allCases {
            let whole = Span(step: step, anchor: anchor)
            if whole.first == start && whole.last == end { return whole }
        }
        return Span(step: span.step, anchor: span.anchor, custom: (start, end))
    }

    // Части для графика и таблицы статистики: год — месяцы, месяц — недели,
    // неделя — дни, у дня частей нет. Свой период — самые мелкие части, которых не больше 14
    func parts() -> (Step, [(String, String)])? {
        if custom != nil {
            for unit in [Step.day, .week, .month] { if let ranges = split(unit, limit: 14) { return (unit, ranges) } }
            return (.year, split(.year)!)
        }
        switch step {
        case .year: return (.month, split(.month)!)
        case .month: return (.week, split(.week)!)
        case .week: return (.day, split(.day)!)
        case .day: return nil
        }
    }

    func split(_ unit: Step, limit: Int = .max) -> [(String, String)]? {
        var parts: [(String, String)] = []
        var from = first
        while from <= last {
            let to = min(Span(step: unit, anchor: from).last, last)
            parts.append((from, to))
            if parts.count > limit { return nil }
            from = addDays(to, 1)
        }
        return parts
    }

    // Месячный план на отрезок: по дням каждого месяца, до рубля
    func plan(_ monthly: Int64) -> Int64 {
        var total = 0.0
        var day = first
        while day <= last {
            let y = Int(day.prefix(4))!, m = Int(day.dropFirst(5).prefix(2))!
            let end = min(last, ymd(y, m, daysIn(y, m)))
            total += Double(monthly) * Double(daysBetween(day, end) + 1) / Double(daysIn(y, m))
            day = addDays(end, 1)
        }
        return Int64((total / 100).rounded(.toNearestOrAwayFromZero)) * 100
    }
}

struct Statement {
    let span: Span
    let rows: [Entry]
    let income: Int64
    let expense: Int64
    let balance: Int64
    private let values: [String: Int64]

    init(items: [Item] = demoItems, entries: [Entry], month: String, currency: String = "RUB", rates: [Rate] = [], range: Span? = nil) {
        let interval = range ?? Span(step: .month, anchor: month + "-01")
        span = interval
        let index = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
        var amounts = index.mapValues(\.opening)
        var received: Int64 = 0, spent: Int64 = 0
        var current: [Entry] = []
        for entry in entries where entry.date <= interval.last {
            guard let from = index[entry.sourceId], let to = index[entry.targetId] else { continue }
            if to.kind == .account { amounts[to.id, default: 0] += entry.targetAmount ?? entry.amount }
            if from.kind == .account { amounts[from.id, default: 0] -= entry.amount }
            guard entry.date >= interval.first else { continue }
            current.append(entry)
            let source = from.kind == .income ? to : from
            guard let value = convert(entry.amount, from: source.currency, to: currency, date: entry.date, rates: rates)
            else { continue }
            if from.kind == .income { received += value; amounts[from.id, default: 0] += value }
            if to.kind == .expense { spent += value; amounts[to.id, default: 0] += value }
        }
        rows = current.reversed().sorted { $0.date > $1.date }
        values = amounts
        income = received
        expense = spent
        balance = items.filter { $0.kind == .account && $0.included }.reduce(0) {
            $0 + (convert(amounts[$1.id] ?? 0, from: $1.currency, to: currency, date: interval.last, rates: rates) ?? 0)
        }
    }

    func value(_ item: Item) -> Int64 { values[item.id] ?? 0 }
}
extension Entry {
    // The first demo saved only the two sides, date and amount.
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        sourceId = try values.decode(String.self, forKey: .sourceId)
        targetId = try values.decode(String.self, forKey: .targetId)
        amount = try values.decode(Int64.self, forKey: .amount)
        date = try values.decode(String.self, forKey: .date)
        targetAmount = try values.decodeIfPresent(Int64.self, forKey: .targetAmount)
        id = try values.decodeIfPresent(String.self, forKey: .id) ?? UUID().uuidString.lowercased()
        note = try values.decodeIfPresent(String.self, forKey: .note) ?? ""
        tagIds = try values.decodeIfPresent([String].self, forKey: .tagIds) ?? []
        origin = try values.decodeIfPresent(String.self, forKey: .origin) ?? "manual"
        repeatRuleId = try values.decodeIfPresent(String.self, forKey: .repeatRuleId)
    }
}

// Подсказка под «Откуда» и «Куда» в окне операции (partyNote в apps/web/src/OperationComposer.tsx)
enum PartyNote: Equatable {
    // Счет: остаток
    case rest(Int64)
    // Кредитная карта: свободный лимит, лимит и сколько не хватает на эту трату
    case card(free: Int64, limit: Int64, lack: Int64)
    // Статья: сумма за месяц операции без нее самой и план; over — расход с ней выходит за план
    case month(spent: Int64, plan: Int64, over: Bool)
}

// amount — сумма операции в валюте счета списания, inMain — в основной валюте; editing — операция до правки
func partyNote(_ book: Book, _ item: Item, source: Bool, amount: Int64, inMain: Int64, date: String, editing: Entry?) -> PartyNote {
    if item.kind == .account {
        let balance = accountBalance(item.id, item.opening, book.entries)
        if item.terms?["view"] as? String == "credit-card", let limit = (item.terms?["limit"] as? NSNumber)?.int64Value {
            // Прежняя трата с карты при правке снова свободна
            let free = limit + balance + (editing?.sourceId == item.id ? editing?.amount ?? 0 : 0)
            return .card(free: free, limit: limit, lack: source ? max(0, amount - free) : 0)
        }
        return .rest(balance)
    }
    let spent = Statement(items: book.items, entries: book.entries.filter { $0.id != editing?.id }, month: String(date.prefix(7)),
                          currency: book.currency, rates: book.rates).value(item)
    // Перерасход плохой только у расхода; доход сверх плана — хорошо
    return .month(spent: spent, plan: item.plan, over: item.kind == .expense && item.plan > 0 && spent + inMain > item.plan)
}

// Курс для проверки перевода между валютами: сколько более дешевой валюты за 1 более дорогую.
// forward — дешевле валюта списания
func fxRate(spent: Int64, got: Int64) -> (value: Double, forward: Bool)? {
    guard spent > 0, got > 0 else { return nil }
    let forward = Double(spent) / Double(got) >= 1
    return (forward ? Double(spent) / Double(got) : Double(got) / Double(spent), forward)
}
