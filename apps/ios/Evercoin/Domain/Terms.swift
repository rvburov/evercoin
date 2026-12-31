import Foundation

// Проценты и график платежей — как packages/domain/src/interest.ts и terms.ts:
// тот же ответ до копейки, сверка по shared/fixtures/domain.json. Ставка — сотые доли процента в год
let maxRate = 99_999
func isRate(_ rate: Int) -> Bool { rate > 0 && rate <= maxRate }

func credited(_ entry: Entry) -> Int64 { entry.targetAmount ?? entry.amount }
func accountBalance(_ id: String, _ opening: Int64, _ entries: [Entry]) -> Int64 {
    entries.reduce(opening) { $0 + ($1.targetId == id ? credited($1) : 0) - ($1.sourceId == id ? $1.amount : 0) }
}

func clampDate(_ year: Int, _ month: Int, _ day: Int) -> String { ymd(year, month, min(day, daysIn(year, month))) }
private func parts(_ date: String) -> (Int, Int, Int) {
    let values = date.split(separator: "-").map { Int($0)! }
    return (values[0], values[1], values[2])
}

// Тот же день через n месяцев; в коротком месяце — последний
func monthLater(_ date: String, _ n: Int, day: Int? = nil) -> String {
    let (year, month, own) = parts(date)
    let index = year * 12 + month - 1 + n
    return clampDate(Int((Double(index) / 12).rounded(.down)), ((index % 12) + 12) % 12 + 1, day ?? own)
}

// Последний платеж: срок от дня выдачи, в месяцах — в день платежа
func termEnd(_ start: String, count: Int, unit: String, day: Int? = nil) -> String {
    unit == "day" ? addDays(start, count) : monthLater(start, count * (unit == "year" ? 12 : 1), day: day)
}

// Даты начисления после after и не позже upTo: число day каждого месяца, с until — последнее в день окончания
func accrualDates(_ day: Int, after: String, upTo: String, until: String? = nil) -> [String] {
    let end = until.map { $0 < upTo ? $0 : upTo } ?? upTo
    var dates: [String] = []
    var (year, month, _) = parts(after)
    while true {
        let date = clampDate(year, month, day)
        if date > end { break }
        if date > after { dates.append(date) }
        month += 1
        if month > 12 { month = 1; year += 1 }
    }
    if let until, until <= upTo, until > after, dates.last != until { dates.append(until) }
    return dates
}

struct InterestOptions { var basis: String? = nil; var base: String? = nil; var fixedYear = false; var day: Int? = nil }

private func monthsOf(_ from: String, _ to: String, _ day: Int?) -> [(full: String, start: String, end: String)] {
    var (year, month, own) = parts(to)
    if let day, clampDate(year, month, day) == to { own = day }
    var months: [(full: String, start: String, end: String)] = []
    var end = to
    while end > from {
        month -= 1
        if month == 0 { month = 12; year -= 1 }
        let full = clampDate(year, month, own)
        months.append((full, full > from ? full : from, end))
        end = full
    }
    return months
}

private func gcd(_ a: Int, _ b: Int) -> Int { b == 0 ? a : gcd(b, a % b) }

// Проценты за дни после from по to включительно: Σ остаток × ставка / (10 000 × дней в году), половина — вверх.
// Дробь точная: общий знаменатель — НОК дней в году или в месяце, суммы в Decimal (38 цифр) без округления
func interestFor(_ id: String, opening: Int64, _ entries: [Entry], rate: Int, side: String, from: String, to: String,
                 options: InterestOptions = InterestOptions()) -> Int64 {
    guard isRate(rate), to > from else { return 0 }
    var balance = accountBalance(id, opening, entries.filter { $0.date <= from })
    var byDay: [String: Int64] = [:]
    for entry in entries where entry.date > from && entry.date <= to {
        let delta = (entry.targetId == id ? credited(entry) : 0) - (entry.sourceId == id ? entry.amount : 0)
        if delta != 0 { byDay[entry.date, default: 0] += delta }
    }
    var sums: [Int: Int64] = [:]
    let months = options.basis != nil || options.base != nil ? Array(monthsOf(from, to, options.day).reversed()) : [(full: from, start: from, end: to)]
    for (full, start, end) in months {
        var days: [(String, Int64)] = []
        var date = addDays(start, 1)
        while date <= end {
            balance += byDay[date] ?? 0
            days.append((date, max(side == "asset" ? balance : -balance, 0)))
            date = addDays(date, 1)
        }
        let least = options.base == "min" ? days.map(\.1).min() : nil
        let inMonth = options.basis == "month" ? 12 * daysBetween(full, end) : nil
        for (day, sum) in days {
            let value = least ?? sum
            guard value != 0 else { continue }
            let year = Int(day.prefix(4))!
            let count = inMonth ?? (options.fixedYear ? 365 : (daysIn(year, 2) == 29 ? 366 : 365))
            sums[count, default: 0] += value
        }
    }
    guard !sums.isEmpty else { return 0 }
    let common = sums.keys.reduce(1) { $0 / gcd($0, $1) * $1 }
    let denominator = Decimal(common) * 10_000
    let numerator = sums.reduce(Decimal(0)) { $0 + Decimal($1.value) * Decimal(rate) * Decimal(common / $1.key) }
    // floor((2N + D) / 2D), проверка целыми: деление Decimal может уйти на единицу последнего знака
    let top = 2 * numerator + denominator, bottom = 2 * denominator
    var quotient = top / bottom, floor = Decimal()
    NSDecimalRound(&floor, &quotient, 0, .down)
    if floor * bottom > top { floor -= 1 } else if (floor + 1) * bottom <= top { floor += 1 }
    return NSDecimalNumber(decimal: floor).int64Value
}

// Платеж делится на проценты и долг: процентов больше платежа — весь платеж проценты
func splitPayment(_ payment: Int64, interest: Int64, debt: Int64) -> (interest: Int64, principal: Int64) {
    let part = min(max(interest, 0), payment)
    return (part, min(payment - part, max(debt, 0)))
}

// Условия, от которых зависит график
struct LoanTerms {
    var view: String? = nil, start: String? = nil, method: String? = nil, rateUnit: String? = nil
    var basis: String? = nil, base: String? = nil, fromStart = false, accrualDay: Int? = nil, every: String? = nil
}
struct PayRule { var rate: Int; var day: Int; var since: String; var last: String? = nil; var until: String? = nil; var payment: Int64? = nil }
struct PayRow: Equatable { let date: String; let interest: Int64; let principal: Int64; let left: Int64; var pay: Int64 { interest + principal } }

func isScheduled(_ terms: LoanTerms?) -> Bool { terms?.view == "credit-card" || (terms?.method != nil && terms?.method != "free") }
func accrualStart(_ start: String?, fromStart: Bool) -> String? { start.map { fromStart ? addDays($0, -1) : $0 } }

// Дни платежей или начислений после after и не позже upTo
func dueDates(_ rule: PayRule, _ terms: LoanTerms?, after: String, upTo: String) -> [String] {
    let end = rule.until.map { $0 < upTo ? $0 : upTo } ?? upTo
    if terms?.method == "end" || terms?.every == "end" {
        if let until = rule.until, until > after, until <= upTo { return [until] }
        return []
    }
    if terms?.every == "day" {
        var dates: [String] = []
        var date = addDays(after, 1)
        while date <= end { dates.append(date); date = addDays(date, 1) }
        return dates
    }
    let dates = accrualDates(rule.day, after: after, upTo: upTo, until: rule.until)
    guard let terms, let start = terms.start else { return dates }
    func month(_ date: String) -> Int { Int(date.prefix(4))! * 12 + Int(date.dropFirst(5).prefix(2))! }
    if let every = terms.every {
        let step = every == "quarter" ? 3 : 12
        return dates.filter { $0 == rule.until || ($0 > start && (month($0) - month(start)) % step == 0) }
    }
    // Первый платеж — не раньше следующего месяца после выдачи
    return isScheduled(terms) && terms.view != "credit-card" ? dates.filter { $0 == rule.until || month($0) > month(start) } : dates
}

func afterOf(_ rule: PayRule) -> String { rule.last.map { $0 > rule.since ? $0 : rule.since } ?? rule.since }

// По какой день посчитаны проценты платежа date
private func accrualEnd(_ rule: PayRule, _ terms: LoanTerms?, _ date: String) -> String {
    guard let day = terms?.accrualDay, date != rule.until else { return date }
    let (year, month, _) = parts(date)
    let own = clampDate(year, month, day)
    return own <= date ? own : monthLater(date, -1, day: day)
}

func restOn(_ id: String, _ opening: Int64, _ entries: [Entry], _ side: String, _ date: String) -> Int64 {
    let balance = accountBalance(id, opening, entries.filter { $0.date <= date })
    return max(side == "debt" ? -balance : balance, 0)
}

// Что платят в день date: проценты и часть долга. after — прошлый платеж. Кредитную карту не считаем
func payOn(_ id: String, _ opening: Int64, _ entries: [Entry], _ rule: PayRule, _ terms: LoanTerms?, _ side: String,
                   after: String, date: String) -> (interest: Int64, principal: Int64) {
    if terms?.view == "credit-card" { return (0, 0) }
    let from = after == rule.since ? after : accrualEnd(rule, terms, after)
    let options = InterestOptions(basis: terms?.basis, base: terms?.base, fixedYear: terms?.rateUnit == "day", day: terms?.accrualDay ?? rule.day)
    let interest = isRate(rule.rate)
        ? interestFor(id, opening: opening, entries, rate: rule.rate, side: side, from: from, to: accrualEnd(rule, terms, date), options: options) : 0
    guard isScheduled(terms) else { return (interest, 0) }
    let left = restOn(id, opening, entries, side, date)
    if left == 0 { return (interest, 0) }
    if date == rule.until { return (interest, left) }
    switch terms?.method {
    case "diff": return (interest, min(rule.payment ?? 0, left))
    case "annuity": return splitPayment(rule.payment ?? 0, interest: interest, debt: left)
    default: return (interest, 0)
    }
}

// График от прошлого платежа до конца срока или пока долг не кончится. grows — проценты остаются на счете.
// entries — операции книги, id — счет: без них график от остатка opening
func payRows(_ opening: Int64, _ rule: PayRule, _ terms: LoanTerms?, side: String, grows: Bool = false,
             limit: Int = 600, upTo: String? = nil, entries: [Entry] = [], id: String = "a") -> [PayRow] {
    var own = entries.filter { $0.sourceId == id || $0.targetId == id }
    var rows: [PayRow] = []
    var after = afterOf(rule)
    let end = upTo ?? rule.until ?? monthLater(after, 600)
    for date in dueDates(rule, terms, after: after, upTo: end) {
        if rows.count >= limit { break }
        let (interest, principal) = payOn(id, opening, own, rule, terms, side, after: after, date: date)
        after = date
        let change = (grows ? interest : 0) - principal
        if change != 0 {
            let into = side == "asset" ? change > 0 : change < 0
            own.append(Entry(sourceId: into ? "" : id, targetId: into ? id : "", amount: abs(change), date: date))
        }
        let left = restOn(id, opening, own, side, date)
        if interest == 0 && principal == 0 && left == 0 { break }
        rows.append(PayRow(date: date, interest: interest, principal: principal, left: left))
        if left == 0 && principal != 0 { break }
    }
    return rows
}

// Платеж в месяц на n месяцев: аннуитетный или равная часть долга. Половина — вверх, как Math.round
func monthlyPayment(_ method: String, sum: Int64, rate: Int, n: Int) -> Int64 {
    if n < 1 { return sum }
    if method != "annuity" || rate == 0 { return Int64((Double(sum) / Double(n) + 0.5).rounded(.down)) }
    let month = Double(rate) / 120_000
    return Int64((Double(sum) * month / (1 - pow(1 + month, -Double(n))) + 0.5).rounded(.down))
}
