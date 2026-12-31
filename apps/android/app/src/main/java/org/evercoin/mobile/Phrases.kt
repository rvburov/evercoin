package org.evercoin.mobile

import java.time.LocalDate

// Разбор фраз в демо: простые правила на телефоне, как apps/web/src/phrases.ts.
// Рабочая книга разбирает фразы ИИ-агентом на сервере. Сверка — shared/fixtures/phrases.json

// Статья с именем на языке приложения: у демо имя берется из ресурсов
data class Named(val id: String, val kind: Kind, val name: String, val archived: Boolean = false)

// Что удалось понять из фразы. amount 0 — суммы еще нет, пустой id — не назван
data class Draft(val kind: String, val amount: Long, val sourceId: String, val targetId: String,
                 val date: String, val place: String = "")

// Буква U+0451 во вводе приравнивается к «е»
fun normalize(text: String) = text.lowercase().replace('\u0451', 'е')

val INCOME = Regex("получил|поступил|пришл|пришел|зарплат|преми|заработ|доход|аванс|стипенд|received|got paid|salary|bonus|income|earned")
val TRANSFER = Regex("перевел|перевод|перекин|transfer|moved")
// Без \b для кириллицы: он ее не видит
val QUESTION = Regex("^(сколько|какой|какая|какие|каков|покажи|что|где|как|на что|куда)(?![а-я])|^(how|what|which|show|where)\\b|\\?$SPACE*$")
val KEYWORDS = mapOf(
    "food" to "продукт|вкусвилл|пятерочк|перекрест|магазин|grocer|supermarket",
    "cafe" to "кафе|кофе|круассан|ресторан|обед|ужин|cafe|coffee|restaurant|lunch|dinner",
    "transport" to "транспорт|такси|метро|автобус|проезд|taxi|metro|subway|bus",
    "fuel" to "топлив|бензин|заправ|fuel|petrol|gas station",
    "home" to "жкх|квартир|коммунал|rent|utilit",
    "programs" to "программ|подписк|хостинг|хранилищ|software|subscription|hosting",
    "clothes" to "одежд|обув|кроссовк|куртк|clothes|shoes|sneakers",
    "health" to "здоров|аптек|лекарств|врач|pharmacy|medicine|doctor",
    "salary" to "зарплат|аванс|salary|paycheck",
    "bonus" to "преми|bonus",
    "freelance" to "фриланс|подработ|freelance|side job",
    "cashback" to "к[эе]шб[эе]к|cashback",
    "sport" to "спорт|спортзал|фитнес|трениров|бассейн|gym|fitness|workout",
    "beauty" to "красот|салон|стрижк|маникюр|парикмахер|beauty|haircut|salon",
    "card" to "с карты|на карту|картой|дебетов|(from|to|by) (my )?card|debit",
    "credit-card" to "кредитк|кредитн|credit card",
    "cash" to "налич|cash(?!back)",
    "savings" to "накоплен|копилк|savings",
    "deposit" to "вклад|deposit",
).mapValues { Regex(it.value) }

// Где в тексте упомянута статья: название, слово-подсказка или начало
// названия («кошке» — «Кошка»). -1 — не упомянута
fun mentionAt(item: Named, text: String): Int {
    val name = normalize(item.name)
    val stem = if (name.length > 4) name.substring(0, maxOf(4, name.length - 2)) else name
    val places = listOf(text.indexOf(name), KEYWORDS[item.id]?.find(text)?.range?.first ?: -1, text.indexOf(stem)).filter { it >= 0 }
    return places.minOrNull() ?: -1
}

fun findItems(items: List<Named>, text: String): List<Named> =
    items.map { it to mentionAt(it, text) }.filter { it.second >= 0 }.sortedBy { it.second }.map { it.first }

private val number = Regex("[0-9][0-9$SPACE_CHARS]*(?:[.,][0-9]{1,2})?")
private val thousands = Regex("^$SPACE*(тыс|k\\b|thousand)")

fun parseAmount(text: String): Long {
    val match = number.find(text) ?: return 0
    var units = match.value.replace(Regex(SPACE), "").replace(",", ".").toDouble()
    if (thousands.containsMatchIn(text.substring(match.range.last + 1))) units *= 1000
    val cents = Math.round(units * 100).takeIf { units * 100 < 1e15 } ?: return 0
    return if (cents in 1..99_999_999_999) cents else 0
}

fun live(items: List<Named>, kind: Kind) = items.filter { it.kind == kind && !it.archived }

// Из фразы — черновик операции: что удалось понять
fun parse(text: String, items: List<Named>, memories: List<MemoryEntry>, today: LocalDate): Draft {
    val lower = normalize(text)
    val amount = parseAmount(lower)
    val date = when {
        Regex("позавчера|day before yesterday").containsMatchIn(lower) -> today.minusDays(2)
        Regex("вчера|yesterday").containsMatchIn(lower) -> today.minusDays(1)
        else -> today
    }.toString()
    val accounts = findItems(live(items, Kind.account), lower)
    if (TRANSFER.containsMatchIn(lower))
        return Draft("transfer", amount, accounts.getOrNull(0)?.id.orEmpty(), accounts.getOrNull(1)?.id.orEmpty(), date)
    if (INCOME.containsMatchIn(lower))
        return Draft("income", amount, findItems(live(items, Kind.income), lower).firstOrNull()?.id.orEmpty(),
            accounts.firstOrNull()?.id.orEmpty(), date)
    // Что запомнил из ответов человека — важнее слов-подсказок
    val known = matchMemories(text, Kind.expense, memories).firstOrNull()
    val card = matchMemories(text, Kind.account, memories).firstOrNull()
    val target = if (known != null) known.itemId.orEmpty() else findItems(live(items, Kind.expense), lower).firstOrNull()?.id.orEmpty()
    val place = known?.name ?: if (target.isNotEmpty()) "" else placeIn(text, live(items, Kind.account))
    return Draft("expense", amount, card?.itemId?.takeIf { it.isNotEmpty() } ?: accounts.firstOrNull()?.id.orEmpty(), target, date, place)
}

// Магазин в короткой фразе «Хозмаркет 2300 с карты»: что осталось без суммы,
// дня, счета и служебных слов. Длинная фраза — не название
private val paidFrom = Regex("(^|$SPACE)(карт(?:а|ы|е|у|ой|ою)|кредитк[^$SPACE_CHARS]*|кредитн[^$SPACE_CHARS]*|дебетов[^$SPACE_CHARS]*|" +
    "наличн[^$SPACE_CHARS]*|нал|my|card|debit|credit|cash)(?=$SPACE|$)", RegexOption.IGNORE_CASE)
private val noise = Regex("(^|$SPACE)(позавчера|вчера|сегодня|купил[аи]?|потратил[аи]?|заплатил[аи]?|на|в|за|из|с|со|и|руб[^$SPACE_CHARS]*|р\\.?|" +
    "тыс[^$SPACE_CHARS]*|today|yesterday|bought|spent|paid|at|in|on|for|from|the)(?=$SPACE|$)", RegexOption.IGNORE_CASE)
private fun placeIn(text: String, accounts: List<Named>): String {
    var rest = text
    for (account in accounts) {
        val at = normalize(rest).indexOf(normalize(account.name))
        if (at >= 0) rest = rest.substring(0, at) + " " + rest.substring(minOf(rest.length, at + account.name.length))
    }
    rest = rest.replace(Regex("[0-9][0-9$SPACE_CHARS]*(?:[.,][0-9]{1,2})?$SPACE*[₽$€£¥]?"), " ").replace(Regex("[.,!?;:()]"), " ")
    var before = ""
    while (before != rest) {
        before = rest
        rest = rest.replace(paidFrom, " ").replace(noise, " ")
    }
    val name = cleanMemoryName(rest)
    return if (name.split(" ").size <= 3 && memoryKey(name, Kind.expense).length > 2) name else ""
}

// Ответ на уточнение дополняет черновик
fun complete(draft: Draft, text: String, items: List<Named>): Draft {
    val lower = normalize(text)
    var next = if (draft.amount == 0L) draft.copy(amount = parseAmount(lower)) else draft
    val accounts = findItems(live(items, Kind.account), lower)
    next = when (draft.kind) {
        "transfer" -> {
            val free = accounts.filter { it.id != next.sourceId && it.id != next.targetId }.toMutableList()
            val source = next.sourceId.ifEmpty { free.removeFirstOrNull()?.id.orEmpty() }
            next.copy(sourceId = source, targetId = next.targetId.ifEmpty { free.removeFirstOrNull()?.id.orEmpty() })
        }
        "income" -> next.copy(sourceId = next.sourceId.ifEmpty { findItems(live(items, Kind.income), lower).firstOrNull()?.id.orEmpty() },
            targetId = next.targetId.ifEmpty { accounts.firstOrNull()?.id.orEmpty() })
        else -> next.copy(targetId = next.targetId.ifEmpty { findItems(live(items, Kind.expense), lower).firstOrNull()?.id.orEmpty() },
            sourceId = next.sourceId.ifEmpty { accounts.firstOrNull()?.id.orEmpty() })
    }
    return next
}
