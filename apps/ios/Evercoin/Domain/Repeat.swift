import Foundation

// Расписание повтора, как RepeatSchedule в packages/domain. until nil — без окончания
struct Schedule: Equatable {
    var unit: String
    var every = 1
    var days: [Int]? = nil
    var anchor: String? = nil
    var until: String? = nil
}

private let utc: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    return calendar
}()
private let isoUTC: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = utc
    formatter.timeZone = utc.timeZone
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter
}()

// Сдвиг даты «2026-12-30» на дни без часового пояса
func addDays(_ date: String, _ days: Int) -> String {
    isoUTC.string(from: utc.date(byAdding: .day, value: days, to: isoUTC.date(from: date)!)!)
}

// 1 — понедельник … 7 — воскресенье
func weekdayOf(_ date: String) -> Int {
    (utc.component(.weekday, from: isoUTC.date(from: date)!) + 5) % 7 + 1
}

func daysIn(_ year: Int, _ month: Int) -> Int {
    utc.range(of: .day, in: .month, for: utc.date(from: DateComponents(year: year, month: month, day: 1))!)!.count
}

func ymd(_ year: Int, _ month: Int, _ day: Int) -> String { String(format: "%04d-%02d-%02d", year, month, day) }

func daysBetween(_ from: String, _ to: String) -> Int {
    utc.dateComponents([.day], from: isoUTC.date(from: from)!, to: isoUTC.date(from: to)!).day!
}

// Месяцы вперед и назад; последний день месяца, если такого числа нет («31 января» + 1 → «28 февраля»)
func shiftMonths(_ date: String, _ months: Int) -> String {
    let total = Int(date.prefix(4))! * 12 + Int(date.dropFirst(5).prefix(2))! - 1 + months
    let year = total / 12, month = total % 12 + 1
    return ymd(year, month, min(Int(date.suffix(2))!, daysIn(year, month)))
}

// Новое расписание с вкладки окна «Повтор»: неделя — день даты, месяц и год — от даты
func startSchedule(_ unit: String, _ base: String) -> Schedule {
    Schedule(unit: unit, days: unit == "week" ? [weekdayOf(base)] : nil,
             anchor: unit == "month" || unit == "year" ? base : nil)
}

// nextDates из packages/domain/src/repeat.ts: до limit дат после after (и после base).
// Примеры — shared/fixtures/domain.json, их проверяют веб, сервер, Kotlin и Swift
func nextDates(_ base: String, _ rule: Schedule, _ limit: Int, after: String? = nil) -> [String] {
    var found: [String] = []
    if rule.unit == "once" { return found }
    let every = max(1, rule.every)
    let after = after ?? base
    let floor = after > base ? after : base
    let until = rule.until.flatMap { $0.isEmpty ? nil : $0 }
    // false — дальше искать не нужно
    func accept(_ date: String) -> Bool {
        if date <= floor { return true }
        if let until, date > until { return false }
        found.append(date)
        return found.count < limit
    }
    switch rule.unit {
    case "day":
        // Сразу к нужному шагу: повтор мог начаться давно
        let gap = utc.dateComponents([.day], from: isoUTC.date(from: base)!, to: isoUTC.date(from: floor)!).day!
        let skip = max(0, gap / every - 1)
        var step = skip + 1
        while step < skip + 40_000, accept(addDays(base, step * every)) { step += 1 }
    case "week":
        let monday = addDays(base, 1 - weekdayOf(base))
        let days = (rule.days?.isEmpty == false ? rule.days! : [weekdayOf(base)]).sorted()
        var week = 0
        outer: while week < 6000 {
            for day in days where !accept(addDays(monday, week * 7 + day - 1)) { break outer }
            week += every
        }
    default:
        let start = rule.anchor.flatMap { $0.isEmpty ? nil : $0 } ?? base
        let parts = start.split(separator: "-").map { Int($0)! }
        let months = rule.unit == "month" ? every : every * 12
        for step in 0..<2400 {
            let total = parts[1] - 1 + step * months
            let year = parts[0] + total / 12, month = total % 12 + 1
            if !accept(ymd(year, month, min(parts[2], daysIn(year, month)))) { break }
        }
    }
    return found
}

// Форма числа для текстов «Каждые 2 недели» / «Каждые 5 недель»
func pluralForm(_ count: Int, _ lang: String) -> String {
    if lang != "ru" { return count == 1 ? "one" : "other" }
    let tens = count % 100
    if count % 10 == 1 && tens != 11 { return "one" }
    if (2...4).contains(count % 10) && !(12...14).contains(tens) { return "few" }
    return "many"
}

// «А и Б», «А, Б и В»: шаблон format.andList
func andList(_ items: [String], _ pattern: String) -> String {
    guard items.count > 1 else { return items.first ?? "" }
    return pattern.replacingOccurrences(of: "{{list}}", with: items.dropLast().joined(separator: ", "))
        .replacingOccurrences(of: "{{last}}", with: items.last!)
}

// datesText из RepeatSheet.tsx: «25, 26 и 27 ноября», «29 ноября, 6 и 13 декабря»,
// «24 ноября 2028 и 2030». Год пишется, если он не год операции
func datesText(_ dates: [String], _ baseYear: String, _ months: [String], _ and: String) -> String {
    func day(_ date: String) -> String { String(Int(date.suffix(2))!) }
    func month(_ date: String) -> String { months[Int(date.dropFirst(5).prefix(2))! - 1] }
    if dates.count > 1, dates.allSatisfy({ $0.dropFirst(5) == dates[0].dropFirst(5) }) {
        return day(dates[0]) + " " + month(dates[0]) + " " + andList(dates.map { String($0.prefix(4)) }, and)
    }
    var parts: [String] = []
    var index = 0
    while index < dates.count {
        let year = dates[index].prefix(4)
        var groups: [String] = []
        while index < dates.count, dates[index].prefix(4) == year {
            let current = dates[index].prefix(7)
            var days: [String] = []
            while index < dates.count, dates[index].prefix(7) == current { days.append(day(dates[index])); index += 1 }
            groups.append(andList(days, and) + " " + month(String(current) + "-01"))
        }
        parts.append(groups.joined(separator: ", ") + (String(year) == baseYear ? "" : " " + year))
    }
    return parts.joined(separator: ", ")
}
