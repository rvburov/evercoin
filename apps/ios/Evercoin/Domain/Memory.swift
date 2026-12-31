import Foundation

// Память помощника: какой магазин к какой статье, какая карта к какому счету.
// Порт packages/domain/src/memory.ts: «LENTA», «Лента-1201» и «лента» — один
// магазин, «MIR-0001» и «*0001» — одна карта. Сверка — shared/fixtures/domain.json
struct MemoryEntry: Identifiable, Equatable {
    let id: String
    // Чья запись: магазин — расхода, отправитель — дохода, карта — счета
    let kind: Kind
    var name: String
    var names: [String]
    // nil — статья не выбрана («Спрашивать каждый раз»)
    var itemId: String?
    var ask = false
    var manual = false
    var createdAt = ""

    init(id: String, kind: Kind, name: String, names: [String]? = nil, itemId: String?, ask: Bool = false,
         manual: Bool = false, createdAt: String = "") {
        self.id = id
        self.kind = kind
        self.name = name
        self.names = names ?? [name]
        self.itemId = itemId
        self.ask = ask
        self.manual = manual
        self.createdAt = createdAt
    }

    var keys: [String] {
        var seen = Set<String>()
        return ([name] + names).map { memoryKey($0, kind) }.filter { !$0.isEmpty && seen.insert($0).inserted }
    }
}

let memoryNameMax = 40
let memoryNamesMax = 20
// Подсказка помощнику в карточке статьи, как HINT_MAX в packages/domain
let hintMax = 200
private let gramSize = 5

private let latin: [Character: String] = [
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "\u{0451}": "e", "ж": "zh", "з": "z", "и": "i", "й": "i",
    "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "h",
    "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sch", "ъ": "", "ы": "i", "ь": "", "э": "e", "ю": "iu", "я": "ia",
]

// Пробел как \s в JavaScript; цифры — только ASCII, как \d у JS
let jsSpaceChars = "\\s\\u000b\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
let jsSpace = "[" + jsSpaceChars + "]"

// Небольшая обертка: NSRegularExpression считает в UTF-16, как JavaScript
struct Pattern {
    let regex: NSRegularExpression
    init(_ pattern: String, ignoreCase: Bool = false) {
        regex = try! NSRegularExpression(pattern: pattern, options: ignoreCase ? [.caseInsensitive] : [])
    }
    func replace(_ text: String, _ template: String) -> String {
        regex.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: template)
    }
    func first(_ text: String) -> String? {
        guard let found = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let range = Range(found.range, in: text) else { return nil }
        return String(text[range])
    }
    func matches(_ text: String) -> Bool { first(text) != nil }
    func split(_ text: String) -> [String] {
        var parts: [String] = []
        var start = text.startIndex
        for found in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let range = Range(found.range, in: text) else { continue }
            parts.append(String(text[start..<range.lowerBound]))
            start = range.upperBound
        }
        parts.append(String(text[start...]))
        return parts
    }
}

private let sticky = Pattern("(\\p{L})['’`.](?=\\p{L})")
private let wordSplit = Pattern("[^\\p{L}\\p{N}]+")
private let repeated = Pattern("([a-z])\\1+")
private let digitsOnly = Pattern("^[0-9]+$")
private let shopNumber = Pattern("[0-9]{3,}$")
private let cardWord = Pattern("^(kart[a-z]*|card)$")

// Буквы одного звука — одинаково: банк пишет название латиницей по-своему
private func fold(_ word: String) -> String {
    var out = ""
    for scalar in word.unicodeScalars {
        let char = Character(scalar)
        out += latin[char] ?? String(char)
    }
    out = out.replacingOccurrences(of: "shch", with: "sch").replacingOccurrences(of: "kh", with: "h")
        .replacingOccurrences(of: "y", with: "i").replacingOccurrences(of: "j", with: "i")
        .replacingOccurrences(of: "x", with: "ks").replacingOccurrences(of: "w", with: "v")
    return repeated.replace(out, "$1")
}

private func words(_ text: String) -> [String] {
    let lower = text.precomposedStringWithCanonicalMapping.lowercased(with: Locale(identifier: "ru"))
    // Апостроф и точка внутри слова слово не делят: «O'KEY», «Н.Ж.Т.И.»
    return wordSplit.split(sticky.replace(lower, "$1")).map(fold).filter { !$0.isEmpty }
}

// Магазин без номера точки: «LENTA-1201», «LENTA1201» → «lenta»
private func plain(_ word: String) -> String { digitsOnly.matches(word) ? "" : shopNumber.replace(word, "") }

// Ключ сравнения; пустой — сравнивать нечего
func memoryKey(_ raw: String, _ kind: Kind) -> String {
    let all = words(raw)
    if kind == .account { return (all.count > 1 && cardWord.matches(all[0]) ? Array(all.dropFirst()) : all).joined() }
    let plainKey = all.map(plain).joined()
    return plainKey.isEmpty ? all.joined() : plainKey
}

private let currency = "(?:р(?!\\p{L})|руб|₽|rub|rur|\\$|usd|€|eur|коп)"
private let amountPattern = Pattern("(?<![0-9\\p{L}*•·-])[0-9][0-9\(jsSpaceChars)]*(?:[.,][0-9]+)?\(jsSpace)*\(currency)\\p{L}*\\.?", ignoreCase: true)

private struct Gram { let from: Int; let to: Int; var size: Int { to - from } }

// Все сочетания до пяти слов подряд: «ВКУСНО И ТОЧКА» — это «VKUSNOITOCHKA»
private func grams(_ text: String, _ kind: Kind) -> [String: Gram] {
    let all = words(amountPattern.replace(text, " "))
    var found: [String: Gram] = [:]
    func add(_ list: [(word: String, at: Int)]) {
        for from in list.indices {
            var key = ""
            for to in from..<min(from + gramSize, list.count) {
                key += list[to].word
                if found[key] == nil { found[key] = Gram(from: list[from].at, to: list[to].at) }
            }
        }
    }
    add(all.enumerated().map { ($0.element, $0.offset) })
    if kind != .account { add(all.enumerated().map { (plain($0.element), $0.offset) }.filter { !$0.0.isEmpty }) }
    return found
}

// Запись целиком с таким названием: «Магнит Косметик» — не «Магнит»
func exactMemory(_ raw: String, _ kind: Kind, _ list: [MemoryEntry]) -> MemoryEntry? {
    let key = memoryKey(raw, kind)
    return key.isEmpty ? nil : list.first { $0.kind == kind && $0.keys.contains(key) }
}

// Записи, которые есть в тексте. Длинное название важнее короткого внутри него
func matchMemories(_ text: String, _ kind: Kind, _ list: [MemoryEntry]) -> [MemoryEntry] {
    let found = grams(text, kind)
    var hits: [(entry: MemoryEntry, span: Gram, order: Int)] = []
    for entry in list where entry.kind == kind {
        var best: Gram?
        for key in entry.keys {
            if key.utf16.count > 1, let span = found[key], best == nil || span.size > best!.size { best = span }
        }
        if let best { hits.append((entry, best, hits.count)) }
    }
    let kept = hits.filter { hit in
        !hits.contains { $0.span.size > hit.span.size && $0.span.from <= hit.span.from && $0.span.to >= hit.span.to }
    }
    // Устойчиво, как sort в JavaScript: при равенстве — порядок списка
    return kept.sorted {
        ($0.span.size, -$0.span.from, -$0.order) > ($1.span.size, -$1.span.from, -$1.order)
    }.map(\.entry)
}

// Магазин или карта по названию. Карта — еще и по четырем цифрам, если банк
// пишет ее то «MIR-0001», то «*0001», а счет с такими цифрами один
func findMemory(_ raw: String, _ kind: Kind, _ list: [MemoryEntry]) -> MemoryEntry? {
    if let found = exactMemory(raw, kind, list) ?? matchMemories(raw, kind, list).first { return found }
    guard kind == .account else { return nil }
    let key = memoryKey(raw, kind)
    guard let tail = Pattern("[0-9]{4}$").first(key) else { return nil }
    let near = list.filter { entry in
        entry.kind == .account && entry.keys.contains { $0.hasSuffix(tail) && (digitsOnly.matches($0) || digitsOnly.matches(key)) }
    }
    return Set(near.map { $0.itemId ?? "" }).count == 1 ? near[0] : nil
}

// Карта или счет в SMS: «MIR-0001», «СЧЕТ4321», «*1234». Не сумма и не дата
private let cardPattern = Pattern("(?<![\\p{L}0-9])(?:(?:mir|мир|visa|mc|mastercard|maestro|ecmc|сч[е\\u0451]т|счет|сч)[\(jsSpaceChars)*•·.№x-]{0,4}|"
    + "(?:карт\\p{L}*|card)\(jsSpace)?[*•·x№.-]{0,4}\(jsSpace)?|[*•·]{1,4}\(jsSpace)?)[0-9]{4}(?![0-9]|[.,][0-9]|\(jsSpace)?\(currency))",
    ignoreCase: true)
func cardIn(_ text: String) -> String? {
    guard let found = cardPattern.first(text)?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
    // «Карта *1234» и «**1234» — «*1234»: слово «карта» не название
    return Pattern("^(?:карт|card|[*•·])", ignoreCase: true).matches(found) ? "*" + found.suffix(4) : found
}

func cleanMemoryName(_ raw: String) -> String {
    let flat = Pattern("\(jsSpace)+").replace(raw.trimmingCharacters(in: .whitespacesAndNewlines), " ")
    let utf16 = Array(flat.utf16)
    let cut = utf16.count > memoryNameMax ? String(decoding: utf16.prefix(memoryNameMax), as: UTF16.self) : flat
    return cut.trimmingCharacters(in: .whitespacesAndNewlines)
}

// Что изменить, чтобы записать entry: сама запись без повторов и другие
// записи без ее названий. У магазина одна статья, у карты один счет
func saveMemory(_ list: [MemoryEntry], _ entry: MemoryEntry) -> (save: [MemoryEntry], forget: [String]) {
    var seen = Set<String>()
    let names = entry.names.map(cleanMemoryName).filter { raw in
        let key = memoryKey(raw, entry.kind)
        return !key.isEmpty && seen.insert(key).inserted
    }.prefix(memoryNamesMax)
    var next = entry
    next.name = cleanMemoryName(entry.name)
    next.names = Array(names)
    let keys = Set(next.keys)
    var save = [next]
    var forget: [String] = []
    for other in list where other.id != entry.id && other.kind == entry.kind && other.keys.contains(where: keys.contains) {
        let rest = other.names.filter { !keys.contains(memoryKey($0, other.kind)) }
        let own = !keys.contains(memoryKey(other.name, other.kind))
        if own || !rest.isEmpty {
            var kept = other
            kept.name = own ? other.name : rest[0]
            kept.names = rest
            save.append(kept)
        } else { forget.append(other.id) }
    }
    return (save, forget)
}

// Список после правок: save заменяет записи с тем же id или добавляется, forget — убирает
func applyMemories(_ list: [MemoryEntry], save: [MemoryEntry], forget: [String]) -> [MemoryEntry] {
    let fresh = Dictionary(save.map { ($0.id, $0) }) { _, last in last }
    return list.filter { !forget.contains($0.id) }.map { fresh[$0.id] ?? $0 } + save.filter { entry in !list.contains { $0.id == entry.id } }
}

// Что отправить на сервер после правок в карточке: измененные и новые записи, забытые id.
// Только разница: пока карточка открыта, помощник мог запомнить новое
func memoryDiff(_ before: [MemoryEntry], _ after: [MemoryEntry]) -> (save: [MemoryEntry], forget: [String]) {
    let old = Dictionary(before.map { ($0.id, $0) }) { first, _ in first }
    let kept = Set(after.map(\.id))
    return (after.filter { old[$0.id] != $0 }, before.filter { !kept.contains($0.id) }.map(\.id))
}

// Записать ответ человека: та же запись меняет статью, новая — добавляется
func learnMemory(_ list: [MemoryEntry], kind: Kind, name raw: String, itemId: String?, ask: Bool = false,
                 manual: Bool = false, create: (MemoryEntry) -> MemoryEntry) -> MemoryEntry? {
    let name = cleanMemoryName(raw)
    guard !memoryKey(name, kind).isEmpty else { return nil }
    if var known = exactMemory(name, kind, list) {
        known.itemId = itemId
        known.ask = ask
        return known
    }
    return create(MemoryEntry(id: "", kind: kind, name: name, names: [name], itemId: itemId, ask: ask, manual: manual))
}

// Память демо на устройстве: те же поля, что в ответе сервера
func memoryFields(_ entry: MemoryEntry) -> Fields {
    ["id": entry.id, "kind": entry.kind.rawValue, "name": entry.name, "names": entry.names, "itemId": entry.itemId ?? NSNull(),
     "ask": entry.ask, "manual": entry.manual, "createdAt": entry.createdAt]
}

func memoryOf(_ fields: Fields) -> MemoryEntry? {
    guard let kind = Kind(rawValue: fields.string("kind")), !fields.string("id").isEmpty else { return nil }
    return MemoryEntry(id: fields.string("id"), kind: kind, name: fields.string("name"), names: fields["names"] as? [String],
                       itemId: fields["itemId"] as? String, ask: fields["ask"] as? Bool ?? false,
                       manual: fields["manual"] as? Bool ?? false, createdAt: fields.string("createdAt"))
}

// Сколько раз и когда последний раз встречалась запись: по месту и карте операций, как usageOf в вебе
struct MemoryUsage: Equatable {
    var count: Int
    var last: String
}

func memoryUsage(_ book: Book) -> [String: MemoryUsage] {
    let kinds = Dictionary(book.items.map { ($0.id, $0.kind) }) { first, _ in first }
    var result: [String: MemoryUsage] = [:]
    func seen(_ id: String, _ date: String) {
        let old = result[id]
        result[id] = MemoryUsage(count: (old?.count ?? 0) + 1, last: max(old?.last ?? "", date))
    }
    for entry in book.entries {
        let kind: Kind? = kinds[entry.targetId] == .expense ? .expense : kinds[entry.sourceId] == .income ? .income : nil
        if let kind, let place = entry.place, !place.trimmingCharacters(in: .whitespaces).isEmpty,
           let found = findMemory(place, kind, book.memories) { seen(found.id, entry.date) }
        if let card = entry.card, !card.trimmingCharacters(in: .whitespaces).isEmpty,
           let found = findMemory(card, .account, book.memories) { seen(found.id, entry.date) }
    }
    return result
}

// Не встречались больше года: ни в операциях, ни с добавления
func staleMemories(_ book: Book, _ usage: [String: MemoryUsage], today: String) -> [MemoryEntry] {
    let year = (Int(today.prefix(4)) ?? 2026) - 1
    let edge = String(year) + today.dropFirst(4)
    return book.memories.filter { entry in
        let last = usage[entry.id]?.last ?? String(entry.createdAt.prefix(10))
        return !last.isEmpty && last < edge
    }
}

func searchMemories(_ list: [MemoryEntry], _ query: String) -> [MemoryEntry] {
    let words = memoryKey(query, .expense).split(separator: " ").map(String.init).filter { !$0.isEmpty }
    guard !words.isEmpty else { return [] }
    return list.filter { entry in ([entry.name] + entry.names).contains { name in words.allSatisfy { memoryKey(name, entry.kind).contains($0) } } }
}
