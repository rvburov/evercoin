import Foundation

// Статистика как в apps/web/src/Stats.tsx: статьи периода по убыванию суммы, кольцо из семи
// крупных долей в цвете статьи и серой доли остальных, суммы по частям периода
struct TagSum: Equatable { var amount: Int64 = 0; var count = 0 }

struct CategoryRow {
    let item: Item
    var amount: Int64 = 0
    var count = 0
    var tags: [String: TagSum] = [:]
    var untagged: Int64 = 0
}

struct Slice: Equatable { let id: String; let value: Int64; let color: String? }

let ringTop = 7

// Доли и планы — в основной валюте, другие валюты по курсу дня операции
func categoryRows(_ items: [Item], _ entries: [Entry], kind: Kind, from: String, to: String,
                  currency: String, rates: [Rate]) -> [CategoryRow] {
    let index = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
    var rows: [String: CategoryRow] = [:]
    var order: [String] = []
    for entry in entries where entry.date >= from && entry.date <= to {
        guard let item = index[kind == .expense ? entry.targetId : entry.sourceId], item.kind == kind,
              let account = index[kind == .expense ? entry.sourceId : entry.targetId],
              let amount = convert(entry.amount, from: account.currency, to: currency, date: entry.date, rates: rates)
        else { continue }
        if rows[item.id] == nil { rows[item.id] = CategoryRow(item: item); order.append(item.id) }
        rows[item.id]!.amount += amount
        rows[item.id]!.count += 1
        if entry.tagIds.isEmpty { rows[item.id]!.untagged += amount }
        for tag in entry.tagIds {
            rows[item.id]!.tags[tag, default: TagSum()].amount += amount
            rows[item.id]!.tags[tag, default: TagSum()].count += 1
        }
    }
    // Порядок книги при равных суммах, как стабильная сортировка в вебе
    return order.compactMap { rows[$0] }.enumerated().sorted {
        $0.element.amount != $1.element.amount ? $0.element.amount > $1.element.amount : $0.offset < $1.offset
    }.map(\.element)
}

func slices(_ rows: [CategoryRow]) -> [Slice] {
    let rest = rows.dropFirst(ringTop).reduce(0) { $0 + $1.amount }
    return rows.prefix(ringTop).map { Slice(id: $0.item.id, value: $0.amount, color: $0.item.color) }
        + (rest > 0 ? [Slice(id: "rest", value: rest, color: nil)] : [])
}

// Доход и расход отрезка в основной валюте: как плашка периода
func periodSums(_ items: [Item], _ entries: [Entry], from: String, to: String,
                currency: String, rates: [Rate]) -> (income: Int64, expense: Int64) {
    let index = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
    var income: Int64 = 0, expense: Int64 = 0
    for entry in entries where entry.date >= from && entry.date <= to {
        guard let source = index[entry.sourceId], let target = index[entry.targetId] else { continue }
        if source.kind == .income {
            income += convert(entry.amount, from: target.currency, to: currency, date: entry.date, rates: rates) ?? 0
        } else if target.kind == .expense {
            expense += convert(entry.amount, from: source.currency, to: currency, date: entry.date, rates: rates) ?? 0
        }
    }
    return (income, expense)
}

// Номер недели по ISO: неделя с понедельника, номер — по четвергу
func weekNumber(_ date: String) -> Int {
    let thursday = addDays(date, 4 - weekdayOf(date))
    return daysBetween(String(thursday.prefix(4)) + "-01-01", thursday) / 7 + 1
}

// Сумма фильтра ленты: «1 200,50» → копейки; пусто или не число — nil
func amountOf(_ text: String) -> Int64? {
    let clean = text.filter { !$0.isWhitespace }.replacingOccurrences(of: ",", with: ".")
    // Decimal(string:) принимает и «12abc» — сначала проверяем, что это число целиком
    guard clean.range(of: #"^([0-9]+(\.[0-9]*)?|\.[0-9]+)$"#, options: .regularExpression) != nil,
          let value = Decimal(string: clean, locale: Locale(identifier: "en_US_POSIX")) else { return nil }
    var cents = value * 100, rounded = Decimal()
    NSDecimalRound(&rounded, &cents, 0, .plain)
    return NSDecimalNumber(decimal: rounded).int64Value
}
