import Foundation

// Условия счета: что ввели в карточке → что отправить на сервер (settle в apps/web/src/accounts.ts)
let loanGroups: [(String, [String])] = [
    ("took", ["bank-loan", "credit-card", "org-loan", "person-loan"]),
    ("gave", ["org-lent", "person-lent"]),
    ("many", ["debts"]),
]
private let lentViews: Set<String> = ["org-lent", "person-lent"]
private let peopleViews: Set<String> = ["person-loan", "org-lent", "person-lent"]
private let rateTimes = ["year": 1, "month": 12, "day": 365]
// Кредит или займ с суммой и сроком, а не карта и не список долгов
func isCredit(_ view: String?) -> Bool { view.map { !["credit-card", "debts", "deposit", "invest"].contains($0) } ?? false }

// Поля условий, которых на телефоне нет: остаются как были (веб: formOf)
struct Kept {
    var mode: String? = nil, before: Int? = nil, basis: String? = nil, base: String? = nil
    var fromStart = false, accrualDay: Int? = nil, monthStart: Int? = nil, itemId: String? = nil
    var payment: Int64? = nil, extra: [String: Any] = [:]
}

struct Settled {
    var terms: [String: Any]? = nil
    var interest: [String: Any]? = nil
    var error: String? = nil
    var rows: [PayRow] = []
    var payment: Int64? = nil
    var until: String? = nil
    var side = "asset", method = "free"
    var left: Int64 = 0, passed = 0
    var credit = false, rate = 0, invalid = false
    // Платежей по графику еще не было: можно записать, откуда пришли деньги
    var fresh = false
    // Остаток счета со знаком: у кредита — долг
    var opening: Int64 { side == "debt" ? -left : left }
}

// Ставка: «16,5» — 1650 сотых процента; пусто — 0, не число — nil
func rateOf(_ text: String) -> Int? {
    let clean = text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
    if clean.isEmpty { return 0 }
    guard clean.range(of: #"^[0-9]{1,3}(\.[0-9]{0,2})?$"#, options: .regularExpression) != nil else { return nil }
    let pieces = clean.split(separator: ".", omittingEmptySubsequences: false)
    let value = Int(pieces[0])! * 100 + (pieces.count > 1 ? Int(pieces[1].padding(toLength: 2, withPad: "0", startingAt: 0))! : 0)
    return value <= maxRate ? value : nil
}
private func sumOf(_ text: String) -> Int64? {
    let clean = text.filter { !$0.isWhitespace }
    return clean.isEmpty ? 0 : cents(clean)
}

struct TermsForm {
    var view = "bank-loan", who = "", sum = "", rate = "", rateUnit = "year", count = "", unit = "month", until = ""
    var start = Dates.day()
    var day: Int? = nil
    var method: String? = nil, payFromId: String? = nil, payoutId: String? = nil, every: String? = nil
    var limit = "", grace = "", cardRate = "", minShare = "", put = ""
    var kept = Kept()
    // Условия трогали: только тогда они уходят на сервер
    var changed = false
    // «Откуда деньги» у нового вклада или кредита: с этого счета (или на него) запишется операция открытия.
    // nil — как в вебе по умолчанию, пусто — «Не записывать»
    var moneyId: String? = nil

    init(moneyId: String? = nil) { self.moneyId = moneyId }

    // Счет для операции открытия: выбранный; по умолчанию у кредитов и займов — последний счет, у вклада и покупки — нет
    func moneyFor(_ type: String, spare: String?) -> String? {
        guard let moneyId else { return type == "deposit" || (type == "loan" && view == "org-loan") ? nil : spare }
        return moneyId.isEmpty ? nil : moneyId
    }

    // Карточка заведенного счета: условия и проценты сервера
    init(_ item: Item, balance: Int64) {
        let interest = item.interest
        let terms = item.terms ?? [:]
        func text(_ object: [String: Any]?, _ key: String) -> String? { object?[key] as? String }
        func int(_ object: [String: Any]?, _ key: String) -> Int? { (object?[key] as? NSNumber)?.intValue }
        func long(_ object: [String: Any]?, _ key: String) -> Int64? { (object?[key] as? NSNumber)?.int64Value }
        func amount(_ value: Int64?) -> String {
            guard let value, value != 0 else { return "" }
            let whole = String(value / 100), part = value % 100
            return part == 0 ? whole : whole + "," + String(format: "%02lld", part).replacingOccurrences(of: "0$", with: "", options: .regularExpression)
        }
        func percent(_ value: Int?) -> String { amount(value.map(Int64.init)) }
        view = item.type == "deposit" ? "deposit" : item.type == "investment" ? "invest" : text(terms, "view") ?? "bank-loan"
        let unitOfRate = text(terms, "rateUnit") ?? "year"
        let term = terms["term"] as? [String: Any]
        let turned = view == "credit-card" && item.terms == nil
        who = text(terms, "who") ?? ""
        sum = amount(long(terms, "sum") ?? abs(balance))
        rate = percent(int(interest, "rate").map { Int((Double($0) / Double(rateTimes[unitOfRate]!)).rounded()) })
        rateUnit = unitOfRate
        count = int(term, "count").map(String.init) ?? ""
        unit = text(term, "unit") ?? "month"
        until = term != nil ? "" : text(interest, "until") ?? ""
        start = text(terms, "start") ?? (interest != nil ? "" : Dates.day())
        day = int(interest, "day")
        method = text(terms, "method")
        payFromId = text(interest, "payFromId")
        payoutId = text(interest, "payoutId")
        every = text(terms, "every")
        limit = amount(long(terms, "limit"))
        grace = int(terms, "grace").map(String.init) ?? ""
        cardRate = percent(int(terms, "cardRate") ?? (turned ? int(interest, "rate") : nil))
        minShare = percent(int(terms, "minShare"))
        put = amount(long(terms, "put"))
        kept = Kept(mode: interest != nil && !turned ? text(interest, "mode") ?? "operation" : nil, before: int(terms, "before"),
                    basis: text(terms, "basis"), base: text(terms, "base"), fromStart: terms["fromStart"] as? Bool ?? false,
                    accrualDay: int(terms, "accrualDay"), monthStart: int(terms, "monthStart"), itemId: text(interest, "itemId"),
                    payment: interest != nil && text(interest, "until") == nil ? long(interest, "payment") : nil,
                    extra: terms.filter { ["papers", "remindDay", "valued", "dividendsId"].contains($0.key) })
    }

    // Нет ставки — рассрочка или дата возврата, нет срока — просто долг
    private func methodOf(_ view: String, hasTerm: Bool, rate: Int, count: Int?) -> String {
        if !hasTerm { return kept.payment != nil ? "annuity" : "free" }
        if let method { return method }
        if view == "org-loan" { return unit == "day" && count != nil ? "end" : "annuity" }
        if peopleViews.contains(view) { return rate > 0 ? "interest" : "end" }
        return "annuity"
    }

    // live — свой открытый счет той же валюты: только на него платят и зачисляют проценты
    func settle(_ type: String, today: String = Dates.day(), live: (String) -> Bool = { _ in true }) -> Settled {
        let view: String
        switch type {
        case "deposit": view = "deposit"
        case "investment": view = "invest"
        case "loan": view = self.view
        default: return Settled()
        }
        let payFromId = self.payFromId.flatMap { live($0) ? $0 : nil }
        let payoutId = self.payoutId.flatMap { live($0) ? $0 : nil }
        guard let rateValue = rateOf(rate) else { return Settled(error: "item.interest.rateError", invalid: true) }
        // Неверную сумму подсвечивает поле
        guard let sumValue = sumOf(view == "invest" ? put : sum) else { return Settled(invalid: true) }
        let side = lentViews.contains(view) || view == "deposit" || view == "invest" ? "asset" : "debt"
        let yearRate = min(Int((Double(rateValue) * Double(rateTimes[rateUnit]!)).rounded()), maxRate)
        let startDate = start.isEmpty ? nil : start
        let from = startDate ?? today
        let own = day ?? Int(from.suffix(2))!
        let countValue = Int(count).flatMap { $0 > 0 ? $0 : nil }
        let credit = isCredit(view)
        let untilRaw = countValue.map { termEnd(from, count: $0, unit: unit, day: credit ? own : nil) } ?? (until.isEmpty ? nil : until)
        let untilDate = untilRaw.flatMap { $0 > from ? $0 : nil }
        let method = methodOf(view, hasTerm: untilDate != nil, rate: rateValue, count: countValue)
        let scheduled = credit && method != "free"
        let payDay = scheduled && method == "end" && untilDate != nil ? Int(untilDate!.suffix(2))! : own
        let mode = kept.mode ?? (peopleViews.contains(view) || view == "credit-card" || (credit && payFromId == nil) ? "reminder" : "operation")
        let before = kept.before ?? (peopleViews.contains(view) || view == "deposit" || view == "credit-card" ? 3 : 0)
        var shared: [String: Any] = [:]
        if let startDate { shared["start"] = startDate }
        if let countValue, startDate != nil { shared["term"] = ["count": countValue, "unit": unit] }
        if rateUnit != "year" { shared["rateUnit"] = rateUnit }
        if let basis = kept.basis { shared["basis"] = basis }
        if kept.fromStart { shared["fromStart"] = true }
        var terms: [String: Any]
        switch view {
        case "debts": terms = ["view": view]
        case "credit-card":
            terms = ["view": view]
            if let value = sumOf(limit), value > 0 { terms["limit"] = value }
            if let value = Int(grace), value > 0 { terms["grace"] = value }
            if let value = rateOf(cardRate), value > 0 { terms["cardRate"] = value }
            if let value = kept.monthStart { terms["monthStart"] = value }
            if let value = rateOf(minShare), value > 0 { terms["minShare"] = value }
            if day != nil { terms["before"] = before }
        case "deposit":
            terms = shared
            if sumValue > 0 { terms["sum"] = sumValue }
            if let base = kept.base { terms["base"] = base }
            if let every, !(every == "end" && untilDate == nil) { terms["every"] = every }
            if untilDate != nil { terms["before"] = before }
        case "invest":
            terms = yearRate > 0 || untilDate != nil ? shared : [:]
            if !put.isEmpty { terms["put"] = sumValue }
            terms.merge(kept.extra) { _, kept in kept }
        default:
            terms = shared
            terms["view"] = view
            let name = who.trimmingCharacters(in: .whitespaces)
            if !name.isEmpty { terms["who"] = name }
            if sumValue > 0 { terms["sum"] = sumValue }
            terms["method"] = method
            if let value = kept.accrualDay { terms["accrualDay"] = value }
            if mode == "reminder" { terms["before"] = before }
        }
        let domain = LoanTerms(view: terms["view"] as? String, start: startDate, method: terms["method"] as? String,
                               rateUnit: rateUnit == "year" ? nil : rateUnit, basis: kept.basis, base: kept.base,
                               fromStart: kept.fromStart, accrualDay: kept.accrualDay, every: terms["every"] as? String)
        let has = view == "credit-card" ? day != nil : view != "debts" && (yearRate > 0 || scheduled)
        let termsOut = terms.isEmpty ? nil : terms
        guard has else {
            return Settled(terms: termsOut, side: side, method: method, left: sumValue, credit: credit, fresh: from == today || untilDate == nil)
        }
        if view == "credit-card" {
            var interest: [String: Any] = ["rate": 0, "day": payDay]
            if mode == "reminder" { interest["mode"] = "reminder" }
            if let payFromId { interest["payFromId"] = payFromId }
            return Settled(terms: termsOut, interest: interest, side: side, method: method, left: sumValue, fresh: true)
        }
        let since = accrualStart(from, fromStart: kept.fromStart)!
        let first = PayRule(rate: yearRate, day: payDay, since: since, until: untilDate)
        let payment: Int64? = untilDate == nil && method != "free" ? kept.payment
            : method == "annuity" || method == "diff"
            ? monthlyPayment(method, sum: sumValue, rate: yearRate, n: dueDates(first, domain, after: since, upTo: untilDate ?? from).count) : nil
        var rule = first
        rule.payment = payment.flatMap { $0 > 0 ? $0 : nil }
        let grows = credit ? method == "free" : payoutId == nil
        let upTo = untilDate != nil || rule.payment != nil ? nil : monthLater(today > since ? today : since, 12)
        let rows = payRows(side == "debt" ? -sumValue : sumValue, rule, domain, side: side, grows: grows, upTo: upTo)
        let passed = rows.filter { $0.date < today }.count
        var interest: [String: Any] = ["rate": yearRate, "day": payDay]
        if let untilDate { interest["until"] = untilDate }
        if mode == "reminder" { interest["mode"] = "reminder" }
        if let value = rule.payment { interest["payment"] = value }
        if isScheduled(domain), let payFromId { interest["payFromId"] = payFromId }
        if !credit, let payoutId { interest["payoutId"] = payoutId }
        if let itemId = kept.itemId { interest["itemId"] = itemId }
        return Settled(terms: termsOut, interest: interest, rows: rows, payment: rule.payment, until: untilDate, side: side,
                       method: method, left: passed > 0 ? rows[passed - 1].left : sumValue, passed: passed, credit: credit, rate: yearRate,
                       fresh: passed == 0)
    }
}

// Операция открытия нового вклада или кредита: деньги пришли на счет или ушли с него (accountFrom в вебе).
// Остаток нового счета — за вычетом нее: сумма придет операцией
func openingMove(_ form: TermsForm, _ done: Settled, type: String, book: Book, id: String, currency: String) -> Entry? {
    let view: String
    switch type {
    case "deposit": view = "deposit"
    case "loan": view = form.view
    default: return nil
    }
    guard isCredit(view) || view == "deposit", done.fresh else { return nil }
    let chosen = form.moneyFor(type, spare: lastAccount(book, currency: currency, except: id)?.id)
    guard let money = book.items.first(where: { $0.id == chosen && !$0.archived && $0.id != id }),
          let sum = sumOf(form.sum), sum > 0 else { return nil }
    let name = form.who.trimmingCharacters(in: .whitespaces)
    let who: String? = isDebts(money) && !name.isEmpty ? name : nil
    let whoKind: String? = who != nil && view.hasPrefix("org") ? "org" : nil
    let date = form.start.isEmpty ? Dates.day() : form.start
    return done.side == "debt"
        ? Entry(sourceId: id, targetId: money.id, amount: sum, date: date, who: who, whoKind: whoKind)
        : Entry(sourceId: money.id, targetId: id, amount: sum, date: date, who: who, whoKind: whoKind)
}
