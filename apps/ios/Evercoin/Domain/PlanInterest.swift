import Foundation

// «Запланировано»: проценты и платежи из карточек счетов, как interestPlan в apps/web/src/plans.ts

// side — debt у взятого кредита, asset у вклада, вложений и выданного займа.
// date — ближайший день начисления или платежа, просроченный — последний из них; interest — примерно, до рубля.
// payer — счет оплаты: payment спишется с него, principal уйдет в долг. item — статья процентов, payout — куда приходят проценты
struct InterestPlan: Identifiable {
    var id: String { account.id + ":" + date }
    let account: Item
    let mode: String
    let side: String
    let date: String
    var interest: Int64
    var principal: Int64 = 0
    var payment: Int64? = nil
    var payer: Item? = nil
    var item: Item? = nil
    var payout: Item? = nil
    let rule: PayRule
    let terms: LoanTerms?
    var before = 0

    var scheduled: Bool { isScheduled(terms) }
    // Напоминание приходит за before дней до платежа
    func isDue(_ today: String) -> Bool { mode == "reminder" && addDays(date, -before) <= today }
}

private func text(_ object: [String: Any]?, _ key: String) -> String? { object?[key] as? String }
private func number(_ object: [String: Any]?, _ key: String) -> Int64? { (object?[key] as? NSNumber)?.int64Value }

// Условия счета для графика: terms сервера как есть
func termsOf(_ item: Item) -> LoanTerms? {
    guard let terms = item.terms else { return nil }
    return LoanTerms(view: text(terms, "view"), start: text(terms, "start"), method: text(terms, "method"),
                     rateUnit: text(terms, "rateUnit"), basis: text(terms, "basis"), base: text(terms, "base"),
                     fromStart: terms["fromStart"] as? Bool ?? false, accrualDay: number(terms, "accrualDay").map { Int($0) },
                     every: text(terms, "every"))
}

// Вклад, вложения и выданный займ — проценты на плюс; взяли — на долг
func sideOf(_ item: Item) -> String {
    let view = text(item.terms, "view")
    return item.type == "loan" && view != "org-lent" && view != "person-lent" ? "debt" : "asset"
}

// Статья процентов счета: своя или та, что завело приложение
func interestItemOf(_ items: [Item], _ account: Item) -> Item? {
    if let own = text(account.interest, "itemId"), let item = items.first(where: { $0.id == own && !$0.archived }) { return item }
    let role = sideOf(account) == "debt" ? "loan-interest" : "interest"
    return items.first { $0.role == role }
}

// Расписание процентов и платежей из карточки счета, как payRule в apps/web/src/data.ts
func ruleOf(_ item: Item) -> PayRule? {
    guard let own = item.interest, let since = text(own, "since") else { return nil }
    return PayRule(rate: Int(number(own, "rate") ?? 0), day: Int(number(own, "day") ?? 0), since: since, last: text(own, "last"),
                   until: text(own, "until"), payment: number(own, "payment"))
}

// Есть расписание начислений или платежей, хотя бы и без процентов
func hasRule(_ item: Item) -> Bool {
    item.kind == .account && !item.archived && ["deposit", "investment", "loan"].contains(item.type) && item.interest != nil
}

func interestPlan(_ book: Book, _ account: Item, today: String = Dates.day()) -> InterestPlan? {
    guard hasRule(account), let own = account.interest, let rule = ruleOf(account) else { return nil }
    let terms = termsOf(account)
    let after = afterOf(rule)
    func ahead(_ to: String) -> [String] { dueDates(rule, terms, after: after, upTo: to) }
    let near = ahead(addDays(today > after ? today : after, 62))
    // Квартал, год и «все в конце» — дальше двух месяцев
    let dates = near.isEmpty ? ahead(rule.until ?? addDays(after, 400)) : near
    guard let date = dates.last(where: { $0 <= today }) ?? dates.first else { return nil }
    let side = sideOf(account)
    func live(_ id: String?) -> Item? {
        book.items.first { $0.id == id && $0.kind == .account && !$0.archived && $0.type != "loan" && $0.currency == account.currency }
    }
    let scheduled = isScheduled(terms)
    let payer = side == "debt" || scheduled ? live(text(own, "payFromId")) : nil
    // Платить не с чего — приложение только напомнит, как и сервер
    let mode = text(own, "mode") ?? (scheduled && payer == nil ? "reminder" : "operation")
    let due = payOn(account.id, account.opening, book.entries, rule, terms, side, after: after, date: date)
    var row = InterestPlan(account: account, mode: mode, side: side, date: date, interest: 0, payer: payer,
                           item: interestItemOf(book.items, account), rule: rule, terms: terms,
                           before: Int(number(account.terms, "before") ?? 0))
    if scheduled {
        guard due.interest != 0 || due.principal != 0 else { return nil }
        row.interest = due.interest
        row.principal = due.principal
        row.payment = due.interest + due.principal
        return row
    }
    let interest = Int64((Double(due.interest) / 100).rounded(.toNearestOrAwayFromZero)) * 100
    let payment = payer == nil ? nil : rule.payment
    let debt = max(-accountBalance(account.id, account.opening, book.entries), 0)
    let parts: (interest: Int64, principal: Int64) = payment.map { splitPayment($0, interest: interest, debt: debt) } ?? (interest, 0)
    row.interest = parts.interest
    row.principal = parts.principal
    row.payment = payment
    row.payout = side == "asset" ? (live(text(own, "payoutId")) ?? account) : nil
    return row
}

func interestPlans(_ book: Book, today: String = Dates.day()) -> [InterestPlan] {
    book.items.compactMap { interestPlan(book, $0, today: today) }
}

// Операции дня начисления — как их запишет сервер; forId — счет, за который проценты
struct PayPart {
    let entry: Entry
    var forId: String? = nil
}

func interestEntries(_ row: InterestPlan, date: String? = nil) -> [PayPart] {
    let day = date ?? row.date
    var made: [PayPart] = []
    let debt = row.side == "debt"
    if let item = row.item, row.interest > 0 {
        made.append(PayPart(entry: debt ? Entry(sourceId: (row.payer ?? row.account).id, targetId: item.id, amount: row.interest, date: day)
                                         : Entry(sourceId: item.id, targetId: (row.payer ?? row.payout ?? row.account).id,
                                                 amount: row.interest, date: day), forId: row.account.id))
    }
    if let payer = row.payer, row.principal > 0 {
        made.append(PayPart(entry: Entry(sourceId: debt ? payer.id : row.account.id, targetId: debt ? row.account.id : payer.id,
                                         amount: row.principal, date: day)))
    }
    return made
}

// Доходы и расходы будущего отрезка от процентов и платежей, которые запишутся сами
func interestTotals(_ book: Book, from: String, to: String, today: String = Dates.day()) -> (income: Int64, expense: Int64) {
    var income: Int64 = 0, expense: Int64 = 0
    let items = Dictionary(book.items.map { ($0.id, $0) }) { first, _ in first }
    let last = book.rates.last?.date ?? to
    for row in interestPlans(book, today: today) where row.mode == "operation" {
        guard !dueDates(row.rule, row.terms, after: addDays(from, -1), upTo: to).isEmpty else { continue }
        for part in interestEntries(row) {
            guard let source = items[part.entry.sourceId], let target = items[part.entry.targetId] else { continue }
            let gets = source.kind == .income
            guard gets || target.kind == .expense else { continue }
            let sum = convert(part.entry.amount, from: (gets ? target : source).currency, to: book.currency, date: last, rates: book.rates) ?? 0
            if gets { income += sum } else { expense += sum }
        }
    }
    return (income, expense)
}

// Счет, с которого платят обычно: последний, с которого были траты, среди текущих и наличных
func lastAccount(_ book: Book, currency: String, except: String) -> Item? {
    let open = book.items.filter { $0.kind == .account && !$0.archived && $0.id != except && $0.type != "loan" && $0.currency == currency }
    let everyday = open.filter { $0.type == "current" || $0.type == "cash" }
    let list = everyday.isEmpty ? open : everyday
    let ids = Set(list.map(\.id))
    let last = book.entries.filter { ids.contains($0.sourceId) }.max { $0.date < $1.date }
    return list.first { $0.id == last?.sourceId } ?? list.first
}

extension API {
    // Запись по расписанию одной транзакцией: одна или две операции и отметка даты.
    // kind interest — платеж закрыт, partial — вернули часть
    func settleAll(_ book: Book, _ parts: [PayPart], _ target: Settle) async throws {
        guard (1...2).contains(parts.count), ["interest", "partial", "repeat", "future"].contains(target.kind) else {
            throw APIFailure(key: "common.tryAgain")
        }
        var operations: [[String: Any]] = []
        for part in parts {
            let entry = part.entry
            guard (1...maxCents).contains(entry.amount) else { throw APIFailure(key: "common.tryAgain") }
            var operation: [String: Any] = ["id": try uuid(entry.id), "sourceId": entry.sourceId, "targetId": entry.targetId,
                                            "amount": entry.amount, "date": entry.date, "note": entry.note, "tagIds": entry.tagIds,
                                            "targetAmount": entry.targetAmount.map { $0 as Any } ?? NSNull()]
            if let forId = part.forId { operation["forId"] = try uuid(forId) }
            operations.append(operation)
        }
        _ = try await request("/books/" + uuid(book.id) + "/settlements", method: "POST", body: [
            "target": ["kind": target.kind, "id": try uuid(target.id), "date": target.date], "operations": operations])
    }

    // Напоминание о платеже из карточки счета пропустили: следующее — со следующего дня платежа
    func interestDone(_ book: Book, account: String, date: String) async throws {
        _ = try await request("/books/" + uuid(book.id) + "/items/" + uuid(account) + "/interest/done", method: "POST", body: ["date": date])
    }
}

// Запланированное в ленте: с сегодня и не дальше месяца вперед, ближайшие даты строк
// и проценты с платежами, которые запишутся сами, как plannedEntries в вебе
func plannedFeed(_ book: Book, from: String, to: String, today: String = Dates.day()) -> [Entry] {
    let month = Dates.iso.string(from: Dates.calendar.date(byAdding: .month, value: 1, to: Dates.iso.date(from: today) ?? Date()) ?? Date())
    func shown(_ date: String) -> Bool { date <= month && date >= from && date <= to }
    var rows = book.plans.filter { shown($0.date) }
    for row in interestPlans(book, today: today) where row.mode == "operation" && row.date >= today && shown(row.date) {
        for (index, part) in interestEntries(row).enumerated() {
            rows.append(Entry(sourceId: part.entry.sourceId, targetId: part.entry.targetId, amount: part.entry.amount,
                              date: part.entry.date, id: "interest:" + row.account.id + ":" + String(index)))
        }
    }
    return rows.sorted { $0.date < $1.date }
}
