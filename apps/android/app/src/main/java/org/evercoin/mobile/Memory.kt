package org.evercoin.mobile

import java.text.Normalizer
import java.util.Locale

// Память помощника: какой магазин к какой статье, какая карта к какому счету.
// Порт packages/domain/src/memory.ts: «LENTA», «Лента-1201» и «лента» — один
// магазин, «MIR-0001» и «*0001» — одна карта. Сверка — shared/fixtures/domain.json
data class MemoryEntry(
    val id: String,
    // Чья запись: магазин — расхода, отправитель — дохода, карта — счета
    val kind: Kind,
    val name: String,
    val names: List<String> = listOf(name),
    // null — статья не выбрана («Спрашивать каждый раз»)
    val itemId: String?,
    val ask: Boolean = false,
    val manual: Boolean = false,
    val createdAt: String = "",
) {
    // Ключи считаются один раз: записей тысячи, а спрашивают их на каждый текст
    val keys: List<String> by lazy { (listOf(name) + names).map { memoryKey(it, kind) }.filter { it.isNotEmpty() }.distinct() }
}

const val MEMORY_NAME_MAX = 40
const val MEMORY_NAMES_MAX = 20
// Подсказка помощнику в карточке статьи, как HINT_MAX в packages/domain
const val HINT_MAX = 200
private const val GRAM = 5

private val LATIN = mapOf(
    'а' to "a", 'б' to "b", 'в' to "v", 'г' to "g", 'д' to "d", 'е' to "e", '\u0451' to "e", 'ж' to "zh", 'з' to "z",
    'и' to "i", 'й' to "i", 'к' to "k", 'л' to "l", 'м' to "m", 'н' to "n", 'о' to "o", 'п' to "p", 'р' to "r", 'с' to "s",
    'т' to "t", 'у' to "u", 'ф' to "f", 'х' to "h", 'ц' to "ts", 'ч' to "ch", 'ш' to "sh", 'щ' to "sch", 'ъ' to "",
    'ы' to "i", 'ь' to "", 'э' to "e", 'ю' to "iu", 'я' to "ia",
)

// Пробел как \s в JavaScript: Java без флага видит только ASCII, а цифры у JS — только ASCII
internal const val SPACE_CHARS = "\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
internal const val SPACE = "[$SPACE_CHARS]"
private val sticky = Regex("(\\p{L})['’`.](?=\\p{L})")
private val split = Regex("[^\\p{L}\\p{N}]+")
private val repeats = Regex("([a-z])\\1+")
private val digitsOnly = Regex("^[0-9]+$")
private val shopNumber = Regex("[0-9]{3,}$")
private val cardWord = Regex("^(kart[a-z]*|card)$")

// Буквы одного звука — одинаково: банк пишет название латиницей по-своему
private fun fold(word: String): String {
    val out = StringBuilder()
    word.codePoints().forEach { point ->
        val char = if (Character.isBmpCodePoint(point)) point.toChar() else null
        out.append(char?.let { LATIN[it] } ?: String(Character.toChars(point)))
    }
    return out.toString().replace("shch", "sch").replace("kh", "h").replace(Regex("[yj]"), "i")
        .replace("x", "ks").replace("w", "v").replace(repeats, "$1")
}

private fun words(text: String): List<String> =
    Normalizer.normalize(text, Normalizer.Form.NFC).lowercase(Locale.forLanguageTag("ru"))
        // Апостроф и точка внутри слова слово не делят: «O'KEY», «Н.Ж.Т.И.»
        .replace(sticky, "$1").split(split).map(::fold).filter { it.isNotEmpty() }

// Магазин без номера точки: «LENTA-1201», «LENTA1201» → «lenta»
private fun plain(word: String) = if (digitsOnly.matches(word)) "" else word.replace(shopNumber, "")

// Ключ сравнения; пустой — сравнивать нечего
fun memoryKey(raw: String, kind: Kind): String {
    val all = words(raw)
    if (kind == Kind.account) return (if (all.size > 1 && cardWord.matches(all[0])) all.drop(1) else all).joinToString("")
    return all.joinToString("") { plain(it) }.ifEmpty { all.joinToString("") }
}

private const val CURRENCY = "(?:р(?!\\p{L})|руб|₽|rub|rur|\\$|usd|€|eur|коп)"
private val amount = Regex("(?<![0-9\\p{L}*•·-])[0-9][0-9$SPACE_CHARS]*(?:[.,][0-9]+)?$SPACE*$CURRENCY\\p{L}*\\.?",
    setOf(RegexOption.IGNORE_CASE))

private data class Gram(val from: Int, val to: Int) { val size get() = to - from }

// Все сочетания до пяти слов подряд: «ВКУСНО И ТОЧКА» — это «VKUSNOITOCHKA»
private fun grams(text: String, kind: Kind): Map<String, Gram> {
    val all = words(text.replace(amount, " "))
    val found = LinkedHashMap<String, Gram>()
    fun add(list: List<Pair<String, Int>>) {
        for (from in list.indices) {
            var key = ""
            for (to in from until minOf(from + GRAM, list.size)) {
                key += list[to].first
                if (key !in found) found[key] = Gram(list[from].second, list[to].second)
            }
        }
    }
    add(all.mapIndexed { at, word -> word to at })
    if (kind != Kind.account) add(all.mapIndexed { at, word -> plain(word) to at }.filter { it.first.isNotEmpty() })
    return found
}

// Запись целиком с таким названием: «Магнит Косметик» — не «Магнит»
fun exactMemory(raw: String, kind: Kind, list: List<MemoryEntry>): MemoryEntry? {
    val key = memoryKey(raw, kind)
    return if (key.isEmpty()) null else list.firstOrNull { it.kind == kind && key in it.keys }
}

// Записи, которые есть в тексте. Длинное название важнее короткого внутри него
fun matchMemories(text: String, kind: Kind, list: List<MemoryEntry>): List<MemoryEntry> {
    val found = grams(text, kind)
    val hits = mutableListOf<Pair<MemoryEntry, Gram>>()
    for (entry in list) {
        if (entry.kind != kind) continue
        var best: Gram? = null
        for (key in entry.keys) {
            val span = if (key.length > 1) found[key] else null
            if (span != null && (best == null || span.size > best.size)) best = span
        }
        best?.let { hits.add(entry to it) }
    }
    return hits.filter { (_, span) -> hits.none { (_, other) -> other.size > span.size && other.from <= span.from && other.to >= span.to } }
        .sortedWith(compareByDescending<Pair<MemoryEntry, Gram>> { it.second.size }.thenBy { it.second.from })
        .map { it.first }
}

// Магазин или карта по названию. Карта — еще и по четырем цифрам, если банк
// пишет ее то «MIR-0001», то «*0001», а счет с такими цифрами один
fun findMemory(raw: String, kind: Kind, list: List<MemoryEntry>): MemoryEntry? {
    val found = exactMemory(raw, kind, list) ?: matchMemories(raw, kind, list).firstOrNull()
    if (found != null || kind != Kind.account) return found
    val key = memoryKey(raw, kind)
    val tail = Regex("[0-9]{4}$").find(key)?.value ?: return null
    val near = list.filter { entry ->
        entry.kind == Kind.account && entry.keys.any { it.endsWith(tail) && (digitsOnly.matches(it) || digitsOnly.matches(key)) }
    }
    return if (near.map { it.itemId }.toSet().size == 1) near[0] else null
}

// Карта или счет в SMS: «MIR-0001», «СЧЕТ4321», «*1234». Не сумма и не дата
private val card = Regex("(?<![\\p{L}0-9])(?:(?:mir|мир|visa|mc|mastercard|maestro|ecmc|сч[е\\u0451]т|счет|сч)[$SPACE_CHARS*•·.№x-]{0,4}|" +
    "(?:карт\\p{L}*|card)$SPACE?[*•·x№.-]{0,4}$SPACE?|[*•·]{1,4}$SPACE?)[0-9]{4}(?![0-9]|[.,][0-9]|$SPACE?$CURRENCY)",
    setOf(RegexOption.IGNORE_CASE))
fun cardIn(text: String): String? {
    val found = card.find(text)?.value?.trim() ?: return null
    // «Карта *1234» и «**1234» — «*1234»: слово «карта» не название
    return if (Regex("^(?:карт|card|[*•·])", RegexOption.IGNORE_CASE).containsMatchIn(found)) "*" + found.takeLast(4) else found
}

fun cleanMemoryName(raw: String): String =
    raw.trim().replace(Regex("$SPACE+"), " ").let { if (it.length > MEMORY_NAME_MAX) it.substring(0, MEMORY_NAME_MAX) else it }.trim()

// Что изменить, чтобы записать entry: сама запись без повторов и другие
// записи без ее названий. У магазина одна статья, у карты один счет
fun saveMemory(list: List<MemoryEntry>, entry: MemoryEntry): Pair<List<MemoryEntry>, List<String>> {
    val seen = mutableSetOf<String>()
    val names = entry.names.map(::cleanMemoryName).filter { raw ->
        val key = memoryKey(raw, entry.kind)
        key.isNotEmpty() && seen.add(key)
    }.take(MEMORY_NAMES_MAX)
    val next = entry.copy(name = cleanMemoryName(entry.name), names = names)
    val keys = next.keys.toSet()
    val save = mutableListOf(next)
    val forget = mutableListOf<String>()
    for (other in list) {
        if (other.id == entry.id || other.kind != entry.kind || other.keys.none { it in keys }) continue
        val rest = other.names.filter { memoryKey(it, other.kind) !in keys }
        val own = memoryKey(other.name, other.kind) !in keys
        if (own || rest.isNotEmpty()) save.add(other.copy(name = if (own) other.name else rest[0], names = rest))
        else forget.add(other.id)
    }
    return save to forget
}

// Список после правок: save заменяет записи с тем же id или добавляется, forget — убирает
fun applyMemories(list: List<MemoryEntry>, save: List<MemoryEntry>, forget: List<String>): List<MemoryEntry> {
    val fresh = save.associateBy { it.id }
    return list.filterNot { it.id in forget }.map { fresh[it.id] ?: it } + save.filter { entry -> list.none { it.id == entry.id } }
}

// Что отправить на сервер после правок в карточке: измененные и новые записи, забытые id.
// Только разница: пока карточка открыта, помощник мог запомнить новое
fun memoryDiff(before: List<MemoryEntry>, after: List<MemoryEntry>): Pair<List<MemoryEntry>, List<String>> {
    val old = before.associateBy { it.id }
    val kept = after.map { it.id }.toSet()
    return after.filter { old[it.id] != it } to before.filter { it.id !in kept }.map { it.id }
}

// Записать ответ человека: та же запись меняет статью, новая — добавляется
fun learnMemory(list: List<MemoryEntry>, kind: Kind, raw: String, itemId: String?, ask: Boolean = false,
                manual: Boolean = false, create: (MemoryEntry) -> MemoryEntry): MemoryEntry? {
    val name = cleanMemoryName(raw)
    if (memoryKey(name, kind).isEmpty()) return null
    exactMemory(name, kind, list)?.let { return it.copy(itemId = itemId, ask = ask) }
    return create(MemoryEntry("", kind, name, listOf(name), itemId, ask, manual))
}
