import Foundation

// Экран счета: график с прошлыми платежами, досрочное погашение, карта, вложения и долги —
// как apps/web/src/accounts.ts и packages/domain/src/terms.ts

func termText(_ item: Item, _ key: String) -> String? { item.terms?[key] as? String }
func termNumber(_ item: Item, _ key: String) -> Int64? { (item.terms?[key] as? NSNumber)?.int64Value }
private func interestText(_ item: Item, _ key: String) -> String? { item.interest?[key] as? String }

func isLent(_ item: Item) -> Bool { ["org-lent", "person-lent"].contains(termText(item, "view") ?? "") }
func balanceOn(_ book: Book, _ item: Item, _ date: String = Dates.day()) -> Int64 {
    accountBalance(item.id, item.opening, book.entries.filter { $0.date <= date })
}

func isDebts(_ item: Item) -> Bool { item.kind == .account && termText(item, "view") == "debts" }

// У каких счетов свой экран: остальные открывают ленту
func hasScreen(_ item: Item) -> Bool {
    guard item.kind == .account, !item.archived else { return false }
    switch item.type {
    case "loan":
        guard let view = termText(item, "view") else { return false }
        return view != "credit-card" || termNumber(item, "limit") != nil
    case "deposit": return isRate(Int((item.interest?["rate"] as? NSNumber)?.int64Value ?? 0))
    case "investment": return termNumber(item, "put") != nil
    default: return false
    }
}

// Строки графика, сколько из них прошло, сумма по договору и остаток сегодня
struct AccountPlan { let rows: [PayRow]; let passed: Int; let sum: Int64; let left: Int64 }

// График по договору от суммы без операций; без срока — год вперед
private func rowsOf(_ sum: Int64, _ side: String, _ rule: PayRule, _ terms: LoanTerms?, grow: Bool, until: String?, today: String) -> [PayRow] {
    let upTo = until != nil || rule.payment != nil ? nil : monthLater(today > rule.since ? today : rule.since, 12)
    return payRows(side == "debt" ? -sum : sum, rule, terms, side: side, grows: grow, upTo: upTo)
}

// Прошлые платежи — из операций, а до них по договору; будущие — от нынешнего остатка:
// досрочное погашение и правки уже учтены
func planOf(_ book: Book, _ account: Item, today: String = Dates.day()) -> AccountPlan? {
    guard account.interest != nil, let rule = ruleOf(account) else { return nil }
    let terms = termsOf(account)
    let side = sideOf(account)
    let sign: Int64 = side == "debt" ? -1 : 1
    let left = max(sign * accountBalance(account.id, account.opening, book.entries), 0)
    let growing = !isScheduled(terms) && interestText(account, "payoutId") == nil
    let upTo = rule.until != nil || (rule.payment != nil && !growing) ? nil : monthLater(today, 12)
    let coming = payRows(account.opening, rule, terms, side: side, grows: growing, upTo: upTo, entries: book.entries, id: account.id)
    let sum = termNumber(account, "sum") ?? left
    let last = afterOf(rule)
    guard let terms, let start = terms.start, rule.last != nil else { return AccountPlan(rows: coming, passed: 0, sum: sum, left: left) }
    var full = rule
    full.since = accrualStart(start, fromStart: terms.fromStart)!
    full.last = nil
    let theory = rowsOf(sum, side, full, terms, grow: growing, until: last, today: today)
    let dates = dueDates(full, terms, after: full.since, upTo: last)
    let byId = Dictionary(book.items.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let scheduled = isScheduled(terms)
    // Платеж вносят и на день раньше, и на день позже: он — у ближайшей даты
    let near = dates + [coming.first?.date ?? monthLater(last, 1)]
    func closest(_ date: String) -> Int {
        var best = 0
        for index in near.indices where abs(daysBetween(near[index], date)) < abs(daysBetween(near[best], date)) { best = index }
        return best
    }
    var made = near.map { _ in (interest: Int64(0), principal: Int64(0), change: Int64(0), real: false) }
    for entry in book.entries {
        let into = entry.targetId == account.id
        let ours = into || entry.sourceId == account.id
        if (!ours && entry.forId != account.id) || entry.date < start || entry.date > today { continue }
        let other = byId[into ? entry.sourceId : entry.targetId]
        let isInterest = entry.forId == account.id && other?.role != "growth" && other?.role != "loss"
        let back = scheduled && ours && other?.kind == .account && into == (side == "debt")
        // Деньги при выдаче — начало счета, а не движение в графике
        if !isInterest && !back && entry.date == start { continue }
        let index = closest(entry.date)
        if isInterest { made[index].interest += entry.amount }
        if back { made[index].principal += entry.amount }
        if ours { made[index].change += (into ? 1 : -1) * sign * entry.amount }
        made[index].real = made[index].real || isInterest || back
    }
    // Счет завели с остатком: до первой операции — платежи по договору
    let firstReal = made.firstIndex { $0.real }
    var past: [PayRow] = dates.enumerated().map { index, date in
        if account.opening != 0, index < theory.count, firstReal.map({ index < $0 }) ?? true {
            let planned = theory[index]
            made[index].change += (growing ? planned.interest : 0) - planned.principal
            return PayRow(date: date, interest: planned.interest, principal: planned.principal, left: planned.left)
        }
        return PayRow(date: date, interest: made[index].interest, principal: made[index].principal, left: 0)
    }
    // Остаток назад от сегодняшнего: сходится с книгой
    var rest = left - made[made.count - 1].change
    for index in past.indices.reversed() {
        let row = past[index]
        past[index] = PayRow(date: row.date, interest: row.interest, principal: row.principal, left: max(rest, 0))
        rest -= made[index].change
    }
    return AccountPlan(rows: past + coming, passed: past.count, sum: sum, left: left)
}

func totalOf(_ rows: [PayRow], _ key: String) -> Int64 {
    rows.reduce(0) { $0 + (key == "interest" ? $1.interest : key == "principal" ? $1.principal : $1.pay) }
}

// Сколько платежей от after до конца срока
func paymentsLeft(_ rule: PayRule, _ terms: LoanTerms?) -> Int {
    guard let until = rule.until else { return 0 }
    return dueDates(rule, terms, after: afterOf(rule), upTo: until).count
}

// Досрочно: долг уже меньше на extra. shorter — платеж прежний, срок меньше; lighter — срок прежний, платеж меньше
struct Prepaid {
    let left: Int64
    let shorter: [PayRow]
    let shorterSaved: Int64
    let lighter: [PayRow]
    let payment: Int64
    let lighterSaved: Int64
    var until: String? { shorter.last?.date }
}
func prepay(_ account: Item, _ entries: [Entry], _ rule: PayRule, _ terms: LoanTerms?, side: String, extra: Int64, date: String) -> Prepaid {
    let before = payRows(account.opening, rule, terms, side: side, entries: entries, id: account.id)
    let paid = entries + [side == "debt" ? Entry(sourceId: "", targetId: account.id, amount: extra, date: date)
                                         : Entry(sourceId: account.id, targetId: "", amount: extra, date: date)]
    let balance = accountBalance(account.id, account.opening, paid)
    let left = max(side == "debt" ? -balance : balance, 0)
    let shorter = payRows(account.opening, rule, terms, side: side, entries: paid, id: account.id)
    let payment = monthlyPayment(terms?.method ?? "annuity", sum: left, rate: rule.rate, n: paymentsLeft(rule, terms))
    var lighterRule = rule
    lighterRule.payment = payment
    let lighter = payRows(account.opening, lighterRule, terms, side: side, entries: paid, id: account.id)
    func saved(_ rows: [PayRow]) -> Int64 { totalOf(before, "interest") - totalOf(rows, "interest") }
    return Prepaid(left: left, shorter: shorter, shorterSaved: saved(shorter), lighter: lighter, payment: payment, lighterSaved: saved(lighter))
}

// ---------- кредитная карта ----------

// Доступно: лимит минус долг; переплата прибавляется
func cardFree(_ limit: Int64, _ balance: Int64) -> Int64 { limit + balance }
func usedShare(_ limit: Int64, _ balance: Int64) -> Double { min(max(-Double(balance) / Double(limit), 0), 1) }

// Начало расчетного месяца банка, в который попадает день
private func periodStart(_ day: String, _ start: Int) -> String {
    let own = clampDate(Int(day.prefix(4))!, Int(day.dropFirst(5).prefix(2))!, start)
    return own <= day ? own : monthLater(day, -1, day: start)
}
// Сколько внести до date, чтобы не было процентов: долг на конец прошлого расчетного месяца без того,
// что уже внесли после. today — по какой день есть операции
func cardDue(_ account: Item, _ entries: [Entry], monthStart: Int, date: String, today: String) -> Int64 {
    let debt = restOn(account.id, account.opening, entries, "debt", today)
    let closed = addDays(periodStart(date, monthStart), -1)
    if closed >= today { return debt }
    let paid = entries.reduce(Int64(0)) { $0 + ($1.targetId == account.id && $1.date > closed && $1.date <= today ? credited($1) : 0) }
    return min(debt, max(restOn(account.id, account.opening, entries, "debt", closed) - paid, 0))
}
// До какого дня без процентов: начало месяца покупок плюс льготный период
func graceEnd(_ grace: Int?, monthStart: Int, today: String) -> String? {
    grace.map { addDays(periodStart(today, monthStart), $0 - 1) }
}
// Как Math.round: половина — вверх
func minPayment(_ debt: Int64, _ share: Int) -> Int64 { Int64((Double(debt) * Double(share) / 10_000 + 0.5).rounded(.down)) }

// ---------- вложения ----------

// Вложено: сколько было при заведении счета и переводы туда и обратно
func putOf(_ book: Book, _ account: Item, _ date: String? = nil) -> Int64 {
    let accounts = Set(book.items.filter { $0.kind == .account }.map(\.id))
    var sum = termNumber(account, "put") ?? 0
    for entry in book.entries {
        if let date, entry.date > date { continue }
        if entry.targetId == account.id && accounts.contains(entry.sourceId) { sum += credited(entry) }
        else if entry.sourceId == account.id && accounts.contains(entry.targetId) { sum -= entry.amount }
    }
    return sum
}
// Стоимость и вложенное на конец каждого из последних двенадцати месяцев
struct ValuePoint: Equatable { let month: String; let now: Int64; let put: Int64 }
func valueYear(_ book: Book, _ account: Item, today: String = Dates.day()) -> [ValuePoint] {
    (0..<12).map { index in
        let month = monthLater(String(today.prefix(7)) + "-01", index - 11)
        let end = addDays(monthLater(month, 1), -1)
        let date = end > today ? today : end
        return ValuePoint(month: String(month.prefix(7)), now: balanceOn(book, account, date), put: putOf(book, account, date))
    }
}
// Дивиденды и купоны за год: доход за этот счет, кроме роста стоимости
func dividendsOf(_ book: Book, _ account: Item, today: String = Dates.day()) -> Int64 {
    let incomes = Set(book.items.filter { $0.kind == .income && $0.role != "growth" }.map(\.id))
    let from = monthLater(today, -12)
    return book.entries.reduce(0) {
        $0 + ($1.date > from && $1.date <= today && incomes.contains($1.sourceId) && ($1.forId == account.id || $1.targetId == account.id) ? $1.amount : 0)
    }
}
// Бумаги счета вложений: название, иконка, вложено и стоит сейчас
struct Paper: Identifiable, Equatable { let id: String; let name: String; let icon: String; let put: Int64; var now: Int64 }
func papersOf(_ account: Item) -> [Paper] {
    (account.terms?["papers"] as? [[String: Any]] ?? []).map {
        Paper(id: $0["id"] as? String ?? "", name: $0["name"] as? String ?? "", icon: $0["icon"] as? String ?? "chart",
              put: ($0["put"] as? NSNumber)?.int64Value ?? 0, now: ($0["now"] as? NSNumber)?.int64Value ?? 0)
    }
}

// ---------- мелкие долги ----------

func whoKey(_ name: String) -> String { name.trimmingCharacters(in: .whitespaces).lowercased().replacingOccurrences(of: "ё", with: "е") }
// С плюсом — должны вам, с минусом — должны вы
struct Debtor: Equatable { let name: String; let org: Bool; var sum: Int64; var entries: [Entry] }
// Кто кому должен внутри счета «Долги»: остаток по каждому имени
func debtors(_ accountId: String, _ entries: [Entry]) -> [Debtor] {
    var people: [String: Debtor] = [:]
    var order: [String] = []
    for entry in entries {
        guard let who = entry.who, !who.isEmpty, entry.sourceId == accountId || entry.targetId == accountId else { continue }
        let key = whoKey(who)
        var one = people[key] ?? Debtor(name: who, org: entry.whoKind == "org", sum: 0, entries: [])
        if people[key] == nil { order.append(key) }
        one.sum += entry.targetId == accountId ? credited(entry) : -entry.amount
        one.entries.append(entry)
        people[key] = one
    }
    // Как sort в вебе: по размеру долга, равные — в порядке первой операции
    return order.enumerated().map { ($0.offset, people[$0.element]!) }
        .sorted { abs($0.1.sum) != abs($1.1.sum) ? abs($0.1.sum) > abs($1.1.sum) : $0.0 < $1.0 }.map(\.1)
}
func peopleOf(_ book: Book, _ account: Item, today: String = Dates.day()) -> [Debtor] {
    debtors(account.id, book.entries.filter { $0.date <= today })
}
// Всего должны вам и вы; rest — без имени: старые операции и сумма при заведении счета
struct DebtTotals: Equatable { let mine: Int64; let theirs: Int64; let rest: Int64 }
func debtTotals(_ people: [Debtor], _ balance: Int64) -> DebtTotals {
    let rest = balance - people.reduce(0) { $0 + $1.sum }
    let sums = people.map(\.sum) + [rest]
    return DebtTotals(mine: sums.reduce(0) { $0 + max($1, 0) }, theirs: sums.reduce(0) { $0 + max(-$1, 0) }, rest: rest)
}

extension API {
    // Поля статьи или счета: только переданные; условия и проценты сервер заменяет целиком
    func patchItem(_ book: Book, _ id: String, _ values: [String: Any]) async throws {
        _ = try await request("/books/" + uuid(book.id) + "/items/" + uuid(id), method: "PATCH", body: values)
    }

    // Статья приложения (growth, loss — «Вложения»): есть в архиве — возвращается, нет — заводится.
    // Отдает ее, чтобы записать на нее операцию
    func systemItem(_ book: Book, system: String, name: String, color: String) async throws -> Item {
        if var found = book.items.first(where: { $0.role == system }) {
            if found.archived { try await patchItem(book, found.id, ["archived": false]) }
            found.archived = false
            return found
        }
        let kind: Kind = system == "interest" || system == "growth" ? .income : .expense
        let id = UUID().uuidString.lowercased()
        _ = try await request("/books/" + uuid(book.id) + "/items", method: "POST",
                              body: ["id": id, "kind": kind.rawValue, "name": name, "icon": "chart", "color": color, "system": system])
        return Item(id: id, kind: kind, name: name, icon: "chart", system: true, role: system)
    }
}
