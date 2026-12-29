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

enum Step: String, CaseIterable {
    case day, week, month, year
    var unit: Calendar.Component {
        switch self {
        case .day: return .day
        case .week: return .weekOfYear
        case .month: return .month
        case .year: return .year
        }
    }
}

struct Span {
    let first: String
    let last: String
    let fraction: Double

    init(_ anchor: Date, _ step: Step) {
        var calendar = Dates.calendar
        calendar.firstWeekday = 2
        let period = calendar.dateInterval(of: step.unit, for: anchor)!
        first = Dates.iso.string(from: period.start)
        last = Dates.iso.string(from: calendar.date(byAdding: .day, value: -1, to: period.end)!)
        var day = period.start
        var share = 0.0
        while day < period.end {
            let next = min(period.end, calendar.dateInterval(of: .month, for: day)!.end)
            let days = calendar.dateComponents([.day], from: day, to: next).day!
            share += Double(days) / Double(calendar.range(of: .day, in: .month, for: day)!.count)
            day = next
        }
        fraction = share
    }

    func plan(_ monthly: Int64) -> Int64 {
        Int64((Double(monthly) * fraction / 100).rounded()) * 100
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
        let interval = range ?? Span(Dates.iso.date(from: month + "-01")!, .month)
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
