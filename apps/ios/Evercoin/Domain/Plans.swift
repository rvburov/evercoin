import Foundation

// «Запланировано», как apps/web/src/plans.ts: операции и напоминания на будущие дни.
// Деньгами они не считаются, пока день не наступил (docs/MONEY.md)
struct Plan: Equatable, Identifiable {
    let id: String
    var sourceId: String
    var targetId: String
    var amount: Int64
    var targetAmount: Int64? = nil
    var note = ""
    var tagIds: [String] = []
    // operation — запишется сама в свой день, reminder — придет напоминание за before дней
    var mode = "operation"
    var before = 0
    // Повтор; nil — один раз
    var repeatRule: Schedule? = nil
    // Ближайшая дата и время, когда запишется операция или придет напоминание
    var date: String
    var time = defaultPlanTime
    // Будущая операция книги: разовая строка (op == id) или первая дата повтора
    var op: String? = nil
    // Счет «Долги»: кто должен
    var who: String? = nil
    var whoKind: String? = nil

    var reminder: Bool { mode == "reminder" }
    // Напоминание приходит за before дней
    var remindDate: String { addDays(date, -before) }
    // Для «Записать»: разовая операция книги или дата повтора
    var target: String { op == id ? "future" : "repeat" }
    // Пора записать или пропустить: напоминание уже пришло
    func isDue(_ today: String) -> Bool { reminder && remindDate <= today }
    // Строка ленты или окна операции на эту дату
    func entry(_ day: String? = nil) -> Entry {
        Entry(sourceId: sourceId, targetId: targetId, amount: amount, date: day ?? date, targetAmount: targetAmount,
              id: id, note: note, tagIds: tagIds, who: who, whoKind: whoKind)
    }
}

extension Entry {
    // Та же операция с другой датой или суммой: «Записать сейчас», проверка напоминания без суммы
    func with(date: String? = nil, amount: Int64? = nil, targetAmount: Int64?? = nil) -> Entry {
        Entry(sourceId: sourceId, targetId: targetId, amount: amount ?? self.amount, date: date ?? self.date,
              targetAmount: targetAmount ?? self.targetAmount, id: id, note: note, tagIds: tagIds, origin: origin,
              repeatRuleId: repeatRuleId, place: place, card: card)
    }
}

let defaultPlanTime = "09:00"
// «В этот же день», «За 1 день» … «За 7 дней»
let planBefore = [0, 1, 2, 3, 7]

// Что отметить вместе с операцией: kind — repeat (дата повтора) или future (разовая операция на потом)
struct Settle: Equatable {
    let kind: String
    let id: String
    let date: String
}

// Строки вкладки «Операции» или «Напоминания», ближайшие сверху
func planRows(_ plans: [Plan], _ mode: String) -> [Plan] {
    plans.filter { $0.mode == mode }.enumerated().sorted { ($0.element.date, $0.offset) < ($1.element.date, $1.offset) }.map(\.element)
}

// Даты операции с from по to: ближайшая и повторы после нее
func datesOf(_ plan: Plan, from: String, to: String) -> [String] {
    let first = plan.date >= from && plan.date <= to ? [plan.date] : []
    guard var rule = plan.repeatRule, to >= plan.date else { return first }
    rule.until = rule.until.flatMap { !$0.isEmpty && $0 < to ? $0 : nil } ?? to
    let floor = addDays(from, -1)
    return first + nextDates(plan.date, rule, 100, after: floor > plan.date ? floor : plan.date)
}

// Доходы и расходы будущего отрезка — только операции: напоминания денег не меняют.
// Другие валюты — по последнему курсу
func plannedTotals(_ book: Book, from: String, to: String) -> (income: Int64, expense: Int64) {
    var income: Int64 = 0, expense: Int64 = 0
    let items = Dictionary(book.items.map { ($0.id, $0) }) { first, _ in first }
    let last = book.rates.last?.date ?? to
    for plan in planRows(book.planned, "operation") {
        guard let source = items[plan.sourceId], let target = items[plan.targetId] else { continue }
        let gets = source.kind == .income
        guard gets || target.kind == .expense else { continue }
        let times = Int64(datesOf(plan, from: from, to: to).count)
        guard times > 0 else { continue }
        let sum = times * (convert(plan.amount, from: (gets ? target : source).currency, to: book.currency, date: last, rates: book.rates) ?? 0)
        if gets { income += sum } else { expense += sum }
    }
    // И проценты с платежами из карточек счетов
    let interest = interestTotals(book, from: from, to: to)
    return (income + interest.income, expense + interest.expense)
}

// Расписание от новой ближайшей даты: число месяца и день недели — от нее (scheduleAt в packages/domain)
func scheduleAt(_ rule: Schedule, _ date: String) -> Schedule {
    var next = rule
    if rule.unit == "month" || rule.unit == "year" {
        next.days = nil
        next.anchor = anchorAt(rule, date)
        return next
    }
    next.anchor = nil
    guard rule.unit == "week" else {
        next.days = nil
        return next
    }
    let day = weekdayOf(date)
    let days = rule.days.flatMap { $0.isEmpty ? nil : $0 } ?? [day]
    next.days = days.contains(day) ? days : [day]
    return next
}

// «31-го» в коротком месяце приходится на 28–30: дата совпала с расписанием — число остается прежним
private func anchorAt(_ rule: Schedule, _ date: String) -> String {
    guard let anchor = rule.anchor, !anchor.isEmpty else { return date }
    let year = Int(date.prefix(4))!, month = Int(date.dropFirst(5).prefix(2))!
    let same = rule.unit == "month" || anchor.dropFirst(5).prefix(2) == date.dropFirst(5).prefix(2)
    guard same, ymd(year, month, min(Int(anchor.suffix(2))!, daysIn(year, month))) == date else { return date }
    let months = (year - Int(anchor.prefix(4))!) * 12 + month - Int(anchor.dropFirst(5).prefix(2))!
    let step = max(1, rule.unit == "month" ? rule.every : rule.every * 12)
    return anchor <= date && months % step == 0 ? anchor : date
}

// Ближайшая дата нового расписания: у месяца и года — их дата, у дней и недель — прежняя ближайшая, не раньше сегодня
func planDate(_ rule: Schedule, _ date: String, today: String) -> String {
    let from = date > today && (rule.unit == "day" || rule.unit == "week") ? date : today
    if rule.unit == "day" { return from }
    if rule.unit == "week" {
        let days = rule.days.flatMap { $0.isEmpty ? nil : $0 } ?? [weekdayOf(from)]
        return days.contains(weekdayOf(from)) ? from : (nextDates(from, rule, 1).first ?? from)
    }
    return nextDates(addDays(from, -1), rule, 1).first ?? from
}

// Расписание строки «Запланировано»; один раз — без повтора
func scheduleJSON(_ rule: Schedule?) -> [String: Any] {
    guard let rule else { return ["unit": "once", "every": 1, "until": NSNull()] }
    var json: [String: Any] = ["unit": rule.unit, "every": rule.every]
    json["until"] = rule.until.flatMap { $0.isEmpty ? nil : $0 } ?? NSNull()
    if rule.unit == "week", let days = rule.days, !days.isEmpty { json["days"] = days }
    if rule.unit == "month" || rule.unit == "year", let anchor = rule.anchor, !anchor.isEmpty { json["anchor"] = anchor }
    return json
}

extension API {
    // Новая строка «Запланировано» или правка, как server.ts в вебе: уходят только измененные поля,
    // date — новая ближайшая дата, расписание считается от нее
    func savePlan(_ book: Book, _ plan: Plan, old: Plan?, tags: [NewTag] = []) async throws {
        guard plan.reminder || (1...maxCents).contains(plan.amount) else { throw APIFailure(key: "common.tryAgain") }
        let prefix = try "/books/" + uuid(book.id)
        for tag in tags where plan.tagIds.contains(tag.id) {
            var fields: [String: Any] = ["id": try uuid(tag.id), "name": tag.name]
            if let item = tag.itemId { fields["itemId"] = try uuid(item) }
            _ = try await request(prefix + "/tags", method: "POST", body: fields)
        }
        let schedule = scheduleJSON(plan.repeatRule)
        // Разовая операция книги на потом становится новой строкой: сама операция уходит
        guard let old, old.op != old.id else {
            if let old { _ = try await request(prefix + "/operations/" + uuid(old.id), method: "DELETE") }
            var body: [String: Any] = ["id": try uuid(old == nil ? plan.id : UUID().uuidString.lowercased()),
                                       "sourceId": plan.sourceId, "targetId": plan.targetId, "amount": plan.amount,
                                       "targetAmount": plan.targetAmount.map { $0 as Any } ?? NSNull(), "note": plan.note,
                                       "mode": plan.mode, "before": plan.reminder ? plan.before : 0, "tagIds": plan.tagIds,
                                       "date": plan.date]
            if let who = plan.who {
                body["who"] = who
                body["whoKind"] = plan.whoKind.map { $0 as Any } ?? NSNull()
            }
            body.merge(schedule) { _, new in new }
            _ = try await request(prefix + "/repeats", method: "POST", body: body)
            return
        }
        var patch: [String: Any] = [:]
        if plan.sourceId != old.sourceId { patch["sourceId"] = plan.sourceId }
        if plan.targetId != old.targetId { patch["targetId"] = plan.targetId }
        if plan.amount != old.amount { patch["amount"] = plan.amount }
        if plan.note != old.note { patch["note"] = plan.note }
        if plan.mode != old.mode { patch["mode"] = plan.mode }
        let before = plan.reminder ? plan.before : 0
        if before != old.before { patch["before"] = before }
        // Сменили сумму или счет — «Зачислено» уже не прежнее
        if plan.targetAmount != old.targetAmount || (plan.targetAmount != nil && !patch.isEmpty) {
            patch["targetAmount"] = plan.targetAmount.map { $0 as Any } ?? NSNull()
        }
        if plan.tagIds != old.tagIds { patch["tagIds"] = plan.tagIds }
        if plan.who != old.who || plan.whoKind != old.whoKind {
            patch["who"] = plan.who.map { $0 as Any } ?? NSNull()
            patch["whoKind"] = plan.whoKind.map { $0 as Any } ?? NSNull()
        }
        let moved = plan.date != old.date || plan.repeatRule != old.repeatRule
        if moved { patch.merge(schedule) { _, new in new } }
        // С датой сервер убирает и будущую операцию, с которой повтор начинался
        if moved || (old.op != nil && !patch.isEmpty) { patch["date"] = plan.date }
        guard !patch.isEmpty else { return }
        _ = try await request(prefix + "/repeats/" + uuid(plan.id), method: "PATCH", body: patch)
    }

    // Удалить строку «Запланировано»: прошлые операции остаются в ленте; разовая на потом — сама операция
    func deletePlan(_ book: Book, _ plan: Plan) async throws {
        _ = try await request("/books/" + uuid(book.id) + (plan.op == plan.id ? "/operations/" : "/repeats/") + uuid(plan.id),
                              method: "DELETE")
    }

    // «Записать» по напоминанию и «Записать сейчас»: операция и отметка даты одной транзакцией
    func settle(_ book: Book, _ entry: Entry, _ target: Settle) async throws {
        try await settleAll(book, [PayPart(entry: entry)], target)
    }
}
