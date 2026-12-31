import Foundation

// Помощник в демо, как reply, respond и answer в apps/web/src/Assistant.tsx: без ИИ, простыми правилами.
// Ответ — тело сообщения переписки с той же карточкой, что присылает сервер
struct DemoWords {
    let text: (String) -> String
    let plural: (String, Int) -> String
    // Сумма, точно ли с копейками, валюта
    let money: (Int64, Bool, String) -> String
    let lang: String
    var locale: Locale { Locale(identifier: lang == "en" ? "en_GB" : "ru_RU") }
}

struct DemoReply {
    var body: Fields
    var entry: Entry? = nil
    var learned: MemoryEntry? = nil
}

// Месяц в вопросе: «в ноябре», «за март». Май — отдельно, чтобы «маме» и «магазин» не стали маем
private let monthWords = ["январ|january|\\bjan\\b", "феврал|february|\\bfeb\\b", "(^|[^а-я])март|march|\\bmar\\b",
    "апрел|april|\\bapr\\b", "(^|[^а-я])ма[йяе](?![а-я])|\\bin may\\b", "июн|june|\\bjun\\b", "июл|july|\\bjul\\b",
    "август|august|\\baug\\b", "сентябр|september|\\bsep\\b", "октябр|october|\\boct\\b", "ноябр|november|\\bnov\\b",
    "декабр|december|\\bdec\\b"].map { Pattern($0) }
private let balanceWords = Pattern("баланс|остат|осталось на|на счете|на карте|balance|left on|on (the |my )?card")
private let mostWords = Pattern("больше всего|на что (ушло|ушли|потратил)|куда ушл|топ|most|biggest|\\btop\\b")

func draftFields(_ draft: Draft) -> Fields {
    ["kind": draft.kind, "amount": draft.amount, "sourceId": draft.sourceId, "targetId": draft.targetId, "date": draft.date, "place": draft.place]
}

func draftOf(_ fields: Fields) -> Draft {
    let amount = (fields["amount"] as? Int64) ?? (fields["amount"] as? NSNumber)?.int64Value ?? 0
    return Draft(kind: fields.string("kind"), amount: amount, sourceId: fields.string("sourceId"), targetId: fields.string("targetId"),
                 date: fields.string("date"), place: fields.string("place"))
}

func demoReply(_ book: Book, names: [String: String], history: [ChatRow], text: String, today: String, words: DemoWords) -> DemoReply {
    let named = book.items.map { Named(id: $0.id, kind: $0.kind, name: names[$0.id] ?? $0.name ?? "", archived: $0.archived) }
    let lower = normalize(text)
    if let last = history.last(where: { $0.who == "bot" }), let saved = last.body["ask"] as? Fields {
        let asked = draftOf(saved)
        let next = complete(asked, text, items: named)
        if next != asked {
            var result = respond(next, book, named, words)
            // Человек назвал статью магазина — запомнить, кроме «Спрашивать каждый раз»
            guard asked.targetId.isEmpty, !asked.place.isEmpty, !next.targetId.isEmpty,
                  exactMemory(asked.place, .expense, book.memories)?.ask != true,
                  let learned = learnMemory(book.memories, kind: .expense, name: asked.place, itemId: next.targetId, create: { entry in
                      MemoryEntry(id: UUID().uuidString.lowercased(), kind: entry.kind, name: entry.name, names: entry.names,
                                  itemId: entry.itemId, ask: entry.ask, manual: entry.manual,
                                  createdAt: ISO8601DateFormatter().string(from: Date()))
                  }) else { return result }
            var card = result.body.child("card")
            card["learned"] = [learned.id]
            result.body["card"] = card
            result.learned = learned
            return result
        }
    }
    if questionWords.matches(lower) { return DemoReply(body: answer(lower, book, named, today, words)) }
    let draft = parse(text, items: named, memories: book.memories, today: today)
    if draft.amount == 0 && draft.sourceId.isEmpty && draft.targetId.isEmpty {
        return DemoReply(body: ["text": words.text("assistant.notUnderstood")])
    }
    return respond(draft, book, named, words)
}

// Варианты ответа на уточнение: до шести статей или счетов, которыми пользуются чаще, и «Другое…»
private func choices(_ book: Book, _ named: [Named], _ kind: Kind, place: String, _ words: DemoWords) -> [Fields] {
    let alive = live(named, kind)
    var used: [String: Int] = [:]
    for entry in book.entries { used[entry.sourceId, default: 0] += 1; used[entry.targetId, default: 0] += 1 }
    let top = alive.enumerated().sorted { (used[$0.element.id] ?? 0, -$0.offset) > (used[$1.element.id] ?? 0, -$1.offset) }
        .prefix(6).map(\.element)
    var options: [Fields] = top.map { ["label": $0.name, "item": $0.id] }
    if alive.count > top.count {
        var other: Fields = ["label": words.text(kind == .expense ? "memory.otherItem" : "assistant.card.other"), "pick": kind.rawValue]
        if !place.isEmpty { other["value"] = place }
        options.append(other)
    }
    return options
}

// Чего не хватает — спросить, хватает всего — записать
private func respond(_ draft: Draft, _ book: Book, _ named: [Named], _ words: DemoWords) -> DemoReply {
    let sum = draft.amount > 0 ? words.money(draft.amount, true, book.currency) : ""
    func say(_ key: String) -> String {
        words.text(key).replacingOccurrences(of: "{{sum}}", with: sum).replacingOccurrences(of: "{{name}}", with: draft.place)
    }
    func ask(_ text: String, _ kind: Kind?) -> DemoReply {
        var card: Fields = ["status": "ask"]
        if let kind { card["options"] = choices(book, named, kind, place: kind == .expense ? draft.place : "", words) }
        return DemoReply(body: ["text": text, "ask": draftFields(draft), "card": card])
    }
    if draft.amount == 0 {
        return ask(say(draft.kind == "income" ? "assistant.askIncome" : draft.kind == "transfer" ? "assistant.askTransfer" : "assistant.askExpense"), nil)
    }
    if draft.kind == "expense" && draft.targetId.isEmpty {
        let key = draft.place.isEmpty ? "assistant.askCategory"
            : exactMemory(draft.place, .expense, book.memories)?.ask == true ? "memory.askPlace" : "memory.newPlace"
        return ask(say(key), .expense)
    }
    if draft.kind == "income" && draft.sourceId.isEmpty { return ask(say("assistant.askSource"), .income) }
    if draft.sourceId.isEmpty { return ask(say(draft.kind == "transfer" ? "assistant.askFromTransfer" : "assistant.askFrom"), .account) }
    if draft.targetId.isEmpty { return ask(say(draft.kind == "transfer" ? "assistant.askToTransfer" : "assistant.askTo"), .account) }
    let entry = Entry(sourceId: draft.sourceId, targetId: draft.targetId, amount: draft.amount, date: draft.date,
                      id: UUID().uuidString.lowercased(), origin: "assistant", place: draft.place.isEmpty ? nil : draft.place)
    let name = { (id: String) in named.first { $0.id == id }?.name ?? "" }
    let formatter = DateFormatter()
    formatter.locale = words.locale
    formatter.dateFormat = "d MMMM"
    let day = Dates.iso.date(from: draft.date).map { formatter.string(from: $0) } ?? draft.date
    let date: [String] = [words.text("fact.date"), day]
    let facts: [[String]]
    switch draft.kind {
    case "income": facts = [[words.text("fact.amount"), "+" + sum, "plus"], [words.text("fact.income"), name(draft.sourceId)],
                            [words.text("fact.toAccount"), name(draft.targetId)], date]
    case "transfer": facts = [[words.text("fact.amount"), sum], [words.text("fact.fromAccount"), name(draft.sourceId)],
                              [words.text("fact.toAccount"), name(draft.targetId)], date]
    default: facts = [[words.text("fact.amount"), "−" + sum, "minus"], [words.text("fact.expense"), name(draft.targetId)],
                      [words.text("fact.fromAccount"), name(draft.sourceId)], date]
    }
    return DemoReply(body: ["title": words.text("assistant.recorded." + draft.kind), "facts": facts, "entryId": entry.id,
                            "card": ["status": "recorded", "op": entry.id] as Fields], entry: entry)
}

private func signed(_ value: Int64, _ currency: String, _ words: DemoWords) -> String {
    (value < 0 ? "−" : "") + words.money(abs(value), false, currency)
}

// Вопрос о деньгах: остаток, на что ушло больше всего, итог статьи или месяца
private func answer(_ lower: String, _ book: Book, _ named: [Named], _ today: String, _ words: DemoWords) -> Fields {
    let main = book.currency
    if balanceWords.matches(lower) {
        let now = Statement(items: book.items, entries: book.entries, month: String(today.prefix(7)), currency: main,
                            rates: book.rates, range: Span(step: .day, anchor: today))
        func row(_ id: String) -> Fields {
            let item = book.items.first { $0.id == id }!
            let balance = now.value(item)
            let type = ["cash", "deposit", "investment", "loan"].contains(item.type) ? item.type : "current"
            var fields: Fields = ["item": id, "name": named.first { $0.id == id }?.name ?? "", "sub": words.text("assistant.card.types." + type),
                                  "sum": signed(balance, item.currency, words)]
            if balance < 0 { fields["tone"] = "minus" }
            return fields
        }
        if let account = findItems(live(named, .account), lower).first, let item = book.items.first(where: { $0.id == account.id }) {
            let value = signed(now.value(item), item.currency, words)
            return ["title": account.name + ": " + value, "card": [
                "total": ["label": words.text("assistant.card.balanceOf").replacingOccurrences(of: "{{name}}", with: account.name), "value": value] as Fields,
                "rows": [row(account.id)]] as Fields]
        }
        let accounts = live(named, .account).sorted { a, b in
            now.value(book.items.first { $0.id == a.id }!) > now.value(book.items.first { $0.id == b.id }!)
        }
        let total = signed(now.balance, main, words)
        let label = words.text("assistant.card.balanceToday")
        var totalFields: Fields = ["label": label, "value": total]
        if now.balance < 0 { totalFields["tone"] = "minus" }
        return ["title": label + ": " + total, "card": ["total": totalFields, "rows": accounts.map { row($0.id) }] as Fields]
    }
    let current = Int(today.dropFirst(5).prefix(2)) ?? 1
    let found = monthWords.firstIndex { $0.matches(lower) }
    let index = found ?? current - 1
    let year = (Int(today.prefix(4)) ?? 2026) - (index + 1 > current ? 1 : 0)
    let month = String(format: "%04d-%02d", year, index + 1)
    let statement = Statement(items: book.items, entries: book.entries, month: month, currency: main, rates: book.rates)
    let formatter = DateFormatter()
    formatter.locale = words.locale
    let monthName = formatter.standaloneMonthSymbols[index].lowercased(with: words.locale)
    var stats: Fields = ["from": statement.span.first, "to": statement.span.last]
    if mostWords.matches(lower) {
        let sums = book.items.filter { $0.kind == .expense }.map { ($0, statement.value($0)) }.filter { $0.1 > 0 }.sorted { $0.1 > $1.1 }
        let total = sums.reduce(Int64(0)) { $0 + $1.1 }
        // Доли — без копеек, как на сервере
        func whole(_ kopeks: Int64) -> String { words.money((kopeks + 50) / 100 * 100, false, main) }
        if sums.count > 1 && total > 0 {
            let name = { (item: Item) in named.first { $0.id == item.id }?.name ?? "" }
            let rest = sums.dropFirst(5)
            var rank: Fields = ["label": words.text("assistant.card.rankLabel").replacingOccurrences(of: "{{month}}", with: monthName),
                                "total": whole(total),
                                "rows": sums.prefix(5).map { ["item": $0.0.id, "name": name($0.0), "sum": whole($0.1), "share": Double($0.1) / Double(total)] as Fields }]
            if !rest.isEmpty {
                rank["rest"] = words.plural("assistant.card.rankRest", rest.count)
                    .replacingOccurrences(of: "{{sum}}", with: whole(rest.reduce(Int64(0)) { $0 + $1.1 }))
            }
            stats["kind"] = "expense"
            let percent = Int((Double(sums[0].1) * 100 / Double(total)).rounded())
            return ["text": words.text("assistant.card.rankSay").replacingOccurrences(of: "{{name}}", with: name(sums[0].0))
                .replacingOccurrences(of: "{{percent}}", with: String(percent)), "card": ["rank": rank, "stats": stats] as Fields]
        }
    }
    if let found = findItems(named.filter { $0.kind != .account && !$0.archived }, lower).first,
       let item = book.items.first(where: { $0.id == found.id }) {
        let spent = statement.value(item)
        let own = statement.rows.filter { (item.kind == .income ? $0.sourceId : $0.targetId) == item.id }.count
        let label = found.name + " · " + monthName
        var note = [words.plural("assistant.card.ops", own)]
        if item.plan > 0 { note.append(words.text("assistant.card.plan").replacingOccurrences(of: "{{sum}}", with: words.money(item.plan, false, main))) }
        stats["kind"] = item.kind == .income ? "income" : "expense"
        var card: Fields = ["total": ["label": label, "value": words.money(spent, false, main)] as Fields, "note": note.joined(separator: " · "), "stats": stats]
        if item.plan > 0 { card["bar"] = ["item": item.id, "month": month] }
        return ["title": label + ": " + words.money(spent, false, main), "card": card]
    }
    // Итог за месяц — четыре суммы, как на плашке
    let net = statement.income - statement.expense
    let title = monthName.prefix(1).uppercased() + monthName.dropFirst() + " " + String(year)
    var balance: Fields = ["label": words.text("plate.balance"), "value": signed(statement.balance, main, words)]
    if statement.balance < 0 { balance["tone"] = "minus" }
    let plate: [Fields] = [balance,
        ["label": words.text("plate.income"), "value": "+" + words.money(statement.income, false, main), "tone": "plus"],
        ["label": words.text("plate.expense"), "value": "−" + words.money(statement.expense, false, main), "tone": "minus"],
        ["label": words.text("plate.total"), "value": (net < 0 ? "−" : "+") + words.money(abs(net), false, main), "tone": net < 0 ? "minus" : "plus"]]
    return ["title": title, "card": ["title": title, "plate": plate, "stats": stats] as Fields]
}
