import Foundation

// Разбор фраз в демо: простые правила на телефоне, как apps/web/src/phrases.ts.
// Рабочая книга разбирает фразы ИИ-агентом на сервере. Сверка — shared/fixtures/phrases.json

// Статья с именем на языке приложения: у демо имя берется из ресурсов
struct Named: Equatable {
    let id: String
    let kind: Kind
    let name: String
    var archived = false
}

// Что удалось понять из фразы. amount 0 — суммы еще нет, пустой id — не назван
struct Draft: Equatable, Codable {
    var kind: String
    var amount: Int64
    var sourceId: String
    var targetId: String
    var date: String
    var place = ""
}

// Буква U+0451 во вводе приравнивается к «е»
func normalize(_ text: String) -> String { text.lowercased().replacingOccurrences(of: "\u{0451}", with: "е") }

let incomeWords = Pattern("получил|поступил|пришл|пришел|зарплат|преми|заработ|доход|аванс|стипенд|received|got paid|salary|bonus|income|earned")
let transferWords = Pattern("перевел|перевод|перекин|transfer|moved")
// Без \b для кириллицы: он ее не видит
let questionWords = Pattern("^(сколько|какой|какая|какие|каков|покажи|что|где|как|на что|куда)(?![а-я])|^(how|what|which|show|where)\\b|\\?\(jsSpace)*$")
let keywords: [String: Pattern] = [
    "food": "продукт|вкусвилл|пятерочк|перекрест|магазин|grocer|supermarket",
    "cafe": "кафе|кофе|круассан|ресторан|обед|ужин|cafe|coffee|restaurant|lunch|dinner",
    "transport": "транспорт|такси|метро|автобус|проезд|taxi|metro|subway|bus",
    "fuel": "топлив|бензин|заправ|fuel|petrol|gas station",
    "home": "жкх|квартир|коммунал|rent|utilit",
    "programs": "программ|подписк|хостинг|хранилищ|software|subscription|hosting",
    "clothes": "одежд|обув|кроссовк|куртк|clothes|shoes|sneakers",
    "health": "здоров|аптек|лекарств|врач|pharmacy|medicine|doctor",
    "salary": "зарплат|аванс|salary|paycheck",
    "bonus": "преми|bonus",
    "freelance": "фриланс|подработ|freelance|side job",
    "cashback": "к[эе]шб[эе]к|cashback",
    "sport": "спорт|спортзал|фитнес|трениров|бассейн|gym|fitness|workout",
    "beauty": "красот|салон|стрижк|маникюр|парикмахер|beauty|haircut|salon",
    "card": "с карты|на карту|картой|дебетов|(from|to|by) (my )?card|debit",
    "credit-card": "кредитк|кредитн|credit card",
    "cash": "налич|cash(?!back)",
    "savings": "накоплен|копилк|savings",
    "deposit": "вклад|deposit",
].mapValues { Pattern($0) }

extension Pattern {
    // Начало первого совпадения в UTF-16, как search в JavaScript; nil — нет
    func search(_ text: String) -> Int? {
        regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)).map(\.range.location)
    }
}

// indexOf в JavaScript: позиция в UTF-16, пустая строка — 0
private func indexOf(_ text: String, _ part: String) -> Int? {
    if part.isEmpty { return 0 }
    guard let range = text.range(of: part, options: .literal) else { return nil }
    return text.utf16.distance(from: text.utf16.startIndex, to: range.lowerBound.samePosition(in: text.utf16) ?? text.utf16.startIndex)
}

// Где в тексте упомянута статья: название, слово-подсказка или начало
// названия («кошке» — «Кошка»). nil — не упомянута
func mentionAt(_ item: Named, _ text: String) -> Int? {
    let name = normalize(item.name)
    let utf16 = Array(name.utf16)
    let stem = utf16.count > 4 ? String(decoding: utf16.prefix(max(4, utf16.count - 2)), as: UTF16.self) : name
    return [indexOf(text, name), keywords[item.id]?.search(text), indexOf(text, stem)].compactMap { $0 }.min()
}

func findItems(_ items: [Named], _ text: String) -> [Named] {
    items.enumerated().compactMap { pair in mentionAt(pair.element, text).map { (pair.element, $0, pair.offset) } }
        .sorted { ($0.1, $0.2) < ($1.1, $1.2) }.map(\.0)
}

private let numberPattern = Pattern("[0-9][0-9\(jsSpaceChars)]*(?:[.,][0-9]{1,2})?")
private let thousandsPattern = Pattern("^\(jsSpace)*(тыс|k\\b|thousand)")

func parseAmount(_ text: String) -> Int64 {
    guard let found = numberPattern.regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
          let range = Range(found.range, in: text) else { return 0 }
    let digits = Pattern(jsSpace).replace(String(text[range]), "").replacingOccurrences(of: ",", with: ".")
    guard var units = Double(digits) else { return 0 }
    if thousandsPattern.matches(String(text[range.upperBound...])) { units *= 1000 }
    guard units * 100 < 1e15 else { return 0 }
    let cents = Int64((units * 100).rounded(.toNearestOrAwayFromZero))
    return (1...maxCents).contains(cents) ? cents : 0
}

func live(_ items: [Named], _ kind: Kind) -> [Named] { items.filter { $0.kind == kind && !$0.archived } }

private let dayBefore = Pattern("позавчера|day before yesterday")
private let yesterday = Pattern("вчера|yesterday")

// Из фразы — черновик операции: что удалось понять
func parse(_ text: String, items: [Named], memories: [MemoryEntry], today: String) -> Draft {
    let lower = normalize(text)
    let amount = parseAmount(lower)
    let date = dayBefore.matches(lower) ? addDays(today, -2) : yesterday.matches(lower) ? addDays(today, -1) : today
    let accounts = findItems(live(items, .account), lower)
    if transferWords.matches(lower) {
        return Draft(kind: "transfer", amount: amount, sourceId: accounts.first?.id ?? "",
                     targetId: accounts.count > 1 ? accounts[1].id : "", date: date)
    }
    if incomeWords.matches(lower) {
        return Draft(kind: "income", amount: amount, sourceId: findItems(live(items, .income), lower).first?.id ?? "",
                     targetId: accounts.first?.id ?? "", date: date)
    }
    // Что запомнил из ответов человека — важнее слов-подсказок
    let known = matchMemories(text, .expense, memories).first
    let card = matchMemories(text, .account, memories).first
    let target = known.map { $0.itemId ?? "" } ?? findItems(live(items, .expense), lower).first?.id ?? ""
    let place = known?.name ?? (target.isEmpty ? placeIn(text, live(items, .account)) : "")
    let source = card?.itemId.flatMap { $0.isEmpty ? nil : $0 } ?? accounts.first?.id ?? ""
    return Draft(kind: "expense", amount: amount, sourceId: source, targetId: target, date: date, place: place)
}

// Магазин в короткой фразе «Хозмаркет 2300 с карты»: что осталось без суммы,
// дня, счета и служебных слов. Длинная фраза — не название
private let notSpace = "[^\(jsSpaceChars)]*"
private let paidFrom = Pattern("(^|\(jsSpace))(карт(?:а|ы|е|у|ой|ою)|кредитк\(notSpace)|кредитн\(notSpace)|дебетов\(notSpace)|"
    + "наличн\(notSpace)|нал|my|card|debit|credit|cash)(?=\(jsSpace)|$)", ignoreCase: true)
private let noise = Pattern("(^|\(jsSpace))(позавчера|вчера|сегодня|купил[аи]?|потратил[аи]?|заплатил[аи]?|на|в|за|из|с|со|и|руб\(notSpace)|р\\.?|"
    + "тыс\(notSpace)|today|yesterday|bought|spent|paid|at|in|on|for|from|the)(?=\(jsSpace)|$)", ignoreCase: true)
private let sums = Pattern("[0-9][0-9\(jsSpaceChars)]*(?:[.,][0-9]{1,2})?\(jsSpace)*[₽$€£¥]?")
private let marks = Pattern("[.,!?;:()]")

private func placeIn(_ text: String, _ accounts: [Named]) -> String {
    var rest = Array(text.utf16)
    for account in accounts {
        let current = String(decoding: rest, as: UTF16.self)
        guard let at = indexOf(normalize(current), normalize(account.name)) else { continue }
        let end = min(rest.count, at + account.name.utf16.count)
        rest = Array(rest[..<at]) + Array(" ".utf16) + Array(rest[end...])
    }
    var line = marks.replace(sums.replace(String(decoding: rest, as: UTF16.self), " "), " ")
    var before = ""
    while before != line {
        before = line
        line = noise.replace(paidFrom.replace(line, " "), " ")
    }
    let name = cleanMemoryName(line)
    return name.components(separatedBy: " ").count <= 3 && memoryKey(name, .expense).utf16.count > 2 ? name : ""
}

// Ответ на уточнение дополняет черновик
func complete(_ draft: Draft, _ text: String, items: [Named]) -> Draft {
    let lower = normalize(text)
    var next = draft
    if next.amount == 0 { next.amount = parseAmount(lower) }
    let accounts = findItems(live(items, .account), lower)
    switch draft.kind {
    case "transfer":
        var free = accounts.filter { $0.id != next.sourceId && $0.id != next.targetId }
        if next.sourceId.isEmpty { next.sourceId = free.isEmpty ? "" : free.removeFirst().id }
        if next.targetId.isEmpty { next.targetId = free.isEmpty ? "" : free.removeFirst().id }
    case "income":
        if next.sourceId.isEmpty { next.sourceId = findItems(live(items, .income), lower).first?.id ?? "" }
        if next.targetId.isEmpty { next.targetId = accounts.first?.id ?? "" }
    default:
        if next.targetId.isEmpty { next.targetId = findItems(live(items, .expense), lower).first?.id ?? "" }
        if next.sourceId.isEmpty { next.sourceId = accounts.first?.id ?? "" }
    }
    return next
}
