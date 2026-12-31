package org.evercoin.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.*
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import org.evercoin.mobile.R.string as S

// Сколько раз и когда последний раз встречалась запись: по месту и карте операций, как usageOf в вебе
internal data class Usage(val count: Int, val last: String)

internal fun memoryUsage(book: Book): Map<String, Usage> {
    val kinds = book.items.associate { it.id to it.kind }
    val result = mutableMapOf<String, Usage>()
    fun seen(id: String, date: String) {
        val old = result[id]
        result[id] = Usage((old?.count ?: 0) + 1, maxOf(old?.last.orEmpty(), date))
    }
    for (entry in book.entries) {
        val kind = when { kinds[entry.targetId] == Kind.expense -> Kind.expense; kinds[entry.sourceId] == Kind.income -> Kind.income; else -> null }
        if (kind != null && !entry.place.isNullOrBlank()) findMemory(entry.place, kind, book.memories)?.let { seen(it.id, entry.date) }
        if (!entry.card.isNullOrBlank()) findMemory(entry.card, Kind.account, book.memories)?.let { seen(it.id, entry.date) }
    }
    return result
}

// Не встречались больше года: ни в операциях, ни с добавления
internal fun staleMemories(book: Book, usage: Map<String, Usage>, today: LocalDate = LocalDate.now()): List<MemoryEntry> {
    val edge = today.minusYears(1).toString()
    return book.memories.filter { (usage[it.id]?.last ?: it.createdAt.take(10)).let { last -> last.isNotEmpty() && last < edge } }
}

internal fun searchMemories(list: List<MemoryEntry>, query: String): List<MemoryEntry> {
    val words = memoryKey(query, Kind.expense).split(' ').filter { it.isNotEmpty() }
    if (words.isEmpty()) return emptyList()
    return list.filter { entry -> (listOf(entry.name) + entry.names).any { name -> words.all { it in memoryKey(name, entry.kind) } } }
}

private const val SHOWN = 4

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MemoryPage(session: MobileSession, book: Book) {
    var list by rememberSaveable { mutableStateOf("") }
    var query by rememberSaveable { mutableStateOf("") }
    var sort by rememberSaveable { mutableStateOf("often") }
    var opened by remember { mutableStateOf<MemoryEntry?>(null) }
    var adding by remember { mutableStateOf<Pair<Kind, String?>?>(null) }
    BackHandler(list.isNotEmpty()) { list = "" }
    val usage = remember(book.entries, book.memories) { memoryUsage(book) }
    val stale = remember(usage) { staleMemories(book, usage) }
    val forgotStale = plural("memory.forgotMany", stale.size)
    fun ordered(rows: List<MemoryEntry>) = when (sort) {
        "fresh" -> rows.sortedByDescending { usage[it.id]?.last ?: it.createdAt }
        "name" -> rows.sortedBy { it.name.lowercase() }
        else -> rows.sortedWith(compareByDescending<MemoryEntry> { usage[it.id]?.count ?: 0 }.thenBy { it.name.lowercase() })
    }
    val forgot = stringResource(S.ec_memory_forgot)
    fun forget(entry: MemoryEntry) = session.memories(emptyList(), listOf(entry.id)) {
        session.toast = Toast(S.ec_memory_forgot, forgot.replace("{{name}}", entry.name)) { session.memories(listOf(entry)) }
    }
    if (list.isEmpty()) {
        OutlinedTextField(query, { query = it.take(100) }, Modifier.fillMaxWidth().padding(12.dp), singleLine = true,
            label = { Text(stringResource(S.ec_memory_find)) })
        if (query.isNotBlank()) {
            val found = searchMemories(book.memories, query)
            Caption(if (found.isEmpty()) stringResource(S.ec_memory_nothing)
                else stringResource(S.ec_memory_found).replace("{{count}}", found.size.toString()))
            Group { found.forEach { MemoryRow(it, usage[it.id], true, { opened = it }) { forget(it) } } }
            return
        }
        if (book.memories.isEmpty()) Text(stringResource(S.ec_memory_blank), Modifier.padding(16.dp), color = Ink.fg2)
        val cards = ordered(book.memories.filter { it.kind == Kind.account })
        Caption(stringResource(S.ec_memory_accounts))
        Group {
            cards.take(SHOWN).forEach { MemoryRow(it, usage[it.id], true, { opened = it }) { forget(it) } }
            if (cards.size > SHOWN) Line(stringResource(S.ec_memory_more).replace("{{count}}", (cards.size - SHOWN).toString()), click = { list = "account" })
            Line("+ " + stringResource(S.ec_memory_add), click = { adding = Kind.account to null })
        }
        for ((kind, title) in listOf(Kind.expense to S.ec_memory_shops, Kind.income to S.ec_memory_incomes)) {
            val byItem = book.memories.filter { it.kind == kind && it.itemId != null }.groupBy { it.itemId!! }
                .toList().sortedByDescending { it.second.size }
            Caption(stringResource(title))
            Group {
                byItem.take(SHOWN).forEach { (item, rows) -> Line(label(item), value = rows.size.toString(), click = { list = "item:$item" }) }
                if (byItem.size > SHOWN) Line(stringResource(S.ec_memory_all_items), click = { list = "all:${kind.name}" })
                Line("+ " + stringResource(S.ec_memory_add), click = { adding = kind to null })
            }
        }
        val ask = book.memories.filter { it.ask || it.itemId == null && it.kind != Kind.account }
        Caption(stringResource(S.ec_memory_other))
        Group {
            Line(stringResource(S.ec_memory_ask_each), stringResource(S.ec_memory_ask_each_hint), ask.size.toString(), click = { list = "ask" })
            Line(stringResource(S.ec_memory_stale), stringResource(S.ec_memory_stale_hint), stale.size.toString(), click = { list = "stale" })
        }
    } else if (list.startsWith("all:")) {
        val kind = Kind.valueOf(list.removePrefix("all:"))
        val itemNames = book.items.associate { it.id to label(it.id) }
        Group {
            book.memories.filter { it.kind == kind && it.itemId != null }.groupBy { it.itemId!! }.toList().sortedBy { itemNames[it.first].orEmpty() }
                .forEach { (item, rows) -> Line(label(item), value = rows.size.toString(), click = { list = "item:$item" }) }
        }
    } else {
        val rows = when {
            list == "account" -> book.memories.filter { it.kind == Kind.account }
            list == "ask" -> book.memories.filter { it.ask || it.itemId == null && it.kind != Kind.account }
            list == "stale" -> stale
            else -> book.memories.filter { it.itemId == list.removePrefix("item:") }
        }
        val kind = rows.firstOrNull()?.kind ?: Kind.expense
        Text(when {
            list == "account" -> stringResource(S.ec_memory_accounts)
            list == "ask" -> stringResource(S.ec_memory_ask_each)
            list == "stale" -> stringResource(S.ec_memory_stale)
            else -> label(list.removePrefix("item:"))
        }, Modifier.padding(start = 20.dp, top = 12.dp), fontSize = 20.sp, fontWeight = FontWeight.Medium)
        Text(stringResource(when (list) {
            "ask" -> S.ec_memory_list_hint_ask
            "stale" -> S.ec_memory_list_hint_stale
            else -> when (kind) { Kind.account -> S.ec_memory_list_hint_account; Kind.income -> S.ec_memory_list_hint_income; Kind.expense -> S.ec_memory_list_hint_expense }
        }), Modifier.padding(horizontal = 20.dp, vertical = 6.dp), color = Ink.fg2, fontSize = 13.sp)
        Row(Modifier.padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(S.ec_memory_sort_label), color = Ink.fg2, fontSize = 13.sp)
            for ((id, name) in listOf("often" to S.ec_memory_sort_often, "fresh" to S.ec_memory_sort_fresh, "name" to S.ec_memory_sort_name))
                FilterChip(sort == id, { sort = id }, { Text(stringResource(name)) }, Modifier.padding(start = 6.dp))
        }
        Group { ordered(rows).forEach { MemoryRow(it, usage[it.id], list in listOf("ask", "stale", "account"), { opened = it }) { forget(it) } } }
        if (list == "stale" && stale.isNotEmpty()) TextButton({
            session.memories(emptyList(), stale.map { it.id }) { session.toast = Toast(S.ec_common_saved, forgotStale) }
        }, Modifier.padding(12.dp)) { Text(stringResource(S.ec_memory_forget_all).replace("{{count}}", stale.size.toString()), color = Ink.expenseInk) }
        if (list.startsWith("item:")) TextButton({ adding = kind to list.removePrefix("item:") }, Modifier.padding(horizontal = 12.dp)) {
            Text("+ " + stringResource(S.ec_memory_add))
        }
    }
    opened?.let { entry ->
        ModalBottomSheet(onDismissRequest = { if (!session.busy) opened = null }, containerColor = Ink.surface) {
            MemorySheet(book, entry, { opened = null; forget(entry) }) { changed ->
                val (save, drop) = saveMemory(book.memories, changed)
                session.memories(save, drop) { opened = null }
            }
        }
    }
    adding?.let { (kind, item) ->
        ModalBottomSheet(onDismissRequest = { if (!session.busy) adding = null }, containerColor = Ink.surface) {
            MemorySheet(book, MemoryEntry("", kind, "", emptyList(), item, manual = true), null) { fresh ->
                val learned = learnMemory(book.memories, kind, fresh.name, fresh.itemId, fresh.ask, true) {
                    it.copy(id = UUID.randomUUID().toString(), createdAt = Instant.now().toString())
                } ?: return@MemorySheet
                val (save, drop) = saveMemory(book.memories, learned)
                session.memories(save, drop) { adding = null }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MemoryRow(entry: MemoryEntry, usage: Usage?, showItem: Boolean, open: () -> Unit, forget: () -> Unit) {
    val swipe = rememberSwipeToDismissBoxState(confirmValueChange = { value ->
        if (value == SwipeToDismissBoxValue.EndToStart) forget()
        false
    })
    val times = plural("memory.times", usage?.count ?: 0)
    val sub = listOfNotNull(
        if (showItem) entry.itemId?.let { label(it) } else null,
        when {
            usage != null -> times + " · " + stringResource(S.ec_memory_last).replace("{{date}}", usage.last)
            entry.manual -> stringResource(S.ec_memory_by_you)
            else -> stringResource(S.ec_memory_not_yet)
        }).joinToString(" · ")
    SwipeToDismissBox(swipe, enableDismissFromStartToEnd = false, backgroundContent = {
        Box(Modifier.fillMaxSize().background(Ink.expense).padding(horizontal = 16.dp), contentAlignment = Alignment.CenterEnd) {
            Text(stringResource(S.ec_memory_forget_name).replace("{{name}}", "").trim(), color = Ink.accentFg)
        }
    }) {
        Box(Modifier.background(Ink.surface2)) {
            Line(entry.name + if (entry.names.any { it != entry.name }) " · " + entry.names.filter { it != entry.name }.joinToString(", ") else "",
                sub, click = open)
        }
    }
}

// Окно записи: название, как пишет банк, куда записывать, «Спрашивать каждый раз», «Забыть»
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MemorySheet(book: Book, entry: MemoryEntry, forget: (() -> Unit)?, save: (MemoryEntry) -> Unit) {
    var name by remember { mutableStateOf(entry.name) }
    var names by remember { mutableStateOf(entry.names) }
    var bank by remember { mutableStateOf("") }
    var item by remember { mutableStateOf(entry.itemId) }
    var ask by remember { mutableStateOf(entry.ask) }
    val kind = entry.kind
    val clean = cleanMemoryName(name)
    val valid = memoryKey(clean, kind).isNotEmpty()
    val other = if (entry.id.isEmpty() && valid) exactMemory(clean, kind, book.memories) else null
    Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(stringResource(if (entry.id.isEmpty()) when (kind) {
            Kind.expense -> S.ec_memory_add_title_expense; Kind.account -> S.ec_memory_add_title_account; Kind.income -> S.ec_memory_add_title_income
        } else when (kind) {
            Kind.expense -> S.ec_memory_title_expense; Kind.account -> S.ec_memory_title_account; Kind.income -> S.ec_memory_title_income
        }), fontSize = 20.sp, fontWeight = FontWeight.Medium)
        OutlinedTextField(name, { name = it.take(MEMORY_NAME_MAX) }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text(stringResource(S.ec_memory_name)) }, isError = name.isNotEmpty() && !valid,
            supportingText = {
                Text(when {
                    name.isNotEmpty() && !valid -> stringResource(S.ec_memory_bad_name)
                    other != null && other.itemId == item -> stringResource(S.ec_memory_already)
                    other != null -> stringResource(S.ec_memory_elsewhere).replace("{{item}}", other.itemId?.let { label(it) } ?: "—")
                    entry.id.isEmpty() -> stringResource(when (kind) {
                        Kind.expense -> S.ec_memory_add_hint_expense; Kind.account -> S.ec_memory_add_hint_account; Kind.income -> S.ec_memory_add_hint_income
                    })
                    else -> ""
                })
            })
        if (entry.id.isNotEmpty()) {
            Text(stringResource(S.ec_memory_bank_names), color = Ink.fg2)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                names.forEach { raw -> InputChip(true, { names = names - raw }, { Text("$raw  ×") }) }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(bank, { bank = it.take(MEMORY_NAME_MAX) }, Modifier.weight(1f), singleLine = true,
                    label = { Text(stringResource(S.ec_memory_bank_name)) })
                TextButton({ cleanMemoryName(bank).takeIf { memoryKey(it, kind).isNotEmpty() }?.let { names = names + it }; bank = "" },
                    enabled = bank.isNotBlank() && names.size < MEMORY_NAMES_MAX) { Text(stringResource(S.ec_common_add)) }
            }
        }
        Text(stringResource(if (kind == Kind.account) S.ec_memory_where_account else S.ec_memory_where), color = Ink.fg2)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (kind != Kind.account) FilterChip(ask, { ask = true; item = null }, { Text(stringResource(S.ec_memory_ask_each)) })
            book.active.filter { it.kind == kind }.forEach { row ->
                FilterChip(item == row.id && !ask, { item = row.id; ask = false }, { Text(label(row.id), maxLines = 1, overflow = TextOverflow.Ellipsis) })
            }
        }
        Row {
            Button({ save(entry.copy(name = clean, names = names, itemId = item, ask = ask)) },
                enabled = valid && (item != null || ask) && !(other != null && other.itemId == item)) {
                Text(stringResource(if (other != null) S.ec_memory_move else S.ec_common_save))
            }
            if (forget != null) TextButton(forget) {
                Text(stringResource(when (kind) {
                    Kind.expense -> S.ec_memory_forget_expense; Kind.account -> S.ec_memory_forget_account; Kind.income -> S.ec_memory_forget_income
                }), color = Ink.expenseInk)
            }
        }
        if (forget != null) Text(stringResource(S.ec_memory_forget_hint), color = Ink.fg2, fontSize = 13.sp)
        Spacer(Modifier.height(24.dp))
    }
}

// Сколько частых записей видно в карточке статьи, как CHIPS в вебе
private const val CHIPS = 3

// Раздел «Для помощника» в карточке статьи: частые магазины, карты или кто платит,
// «Добавить» и подсказка. Все правки — черновик карточки, уходят по «Сохранить»
@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
internal fun MemorySection(book: Book, kind: Kind, itemId: String, memories: List<MemoryEntry>, hint: String,
                           onHint: (String) -> Unit, onChange: (List<MemoryEntry>) -> Unit) {
    var adding by remember { mutableStateOf(false) }
    var all by remember { mutableStateOf(false) }
    var opened by remember { mutableStateOf<MemoryEntry?>(null) }
    // Добавленные сейчас — первыми: видно, что они появились
    var fresh by remember { mutableStateOf(emptyList<String>()) }
    val draft = book.copy(memories = memories)
    val usage = remember(book.entries, memories) { memoryUsage(draft) }
    val own = memories.filter { it.itemId == itemId }
        .sortedWith(compareByDescending<MemoryEntry> { usage[it.id]?.count ?: 0 }.thenBy { it.name.lowercase() })
    val shown = (own.filter { it.id in fresh } + own.filter { it.id !in fresh }).take(CHIPS)
    val title = stringResource(when (kind) {
        Kind.expense -> S.ec_memory_list_expense; Kind.income -> S.ec_memory_list_income; Kind.account -> S.ec_memory_list_account
    })
    fun forget(entry: MemoryEntry) = onChange(memories.filterNot { it.id == entry.id })
    fun save(entry: MemoryEntry) {
        val (save, drop) = saveMemory(memories, entry)
        onChange(applyMemories(memories, save, drop))
    }
    Text(stringResource(S.ec_memory_section), color = Ink.fg2, fontSize = 13.sp)
    Column(Modifier.fillMaxWidth().clip(androidx.compose.foundation.shape.RoundedCornerShape(12.dp)).background(Ink.surface2).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row {
            Text(title, Modifier.weight(1f), color = Ink.fg2, fontSize = 12.sp)
            if (own.isNotEmpty()) Text(own.size.toString(), color = Ink.fg2, fontSize = 12.sp)
        }
        if (own.isEmpty()) Text(stringResource(S.ec_memory_empty), color = Ink.fg3, fontSize = 13.sp)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            shown.forEach { entry ->
                val openLabel = stringResource(S.ec_memory_open_name).replace("{{name}}", entry.name)
                val forgetLabel = stringResource(S.ec_memory_forget_name).replace("{{name}}", entry.name)
                InputChip(false, { opened = entry }, { Text(entry.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    Modifier.semantics { onClick(openLabel) { opened = entry; true } },
                    trailingIcon = {
                        Text("×", Modifier.clickable(onClickLabel = forgetLabel) { forget(entry) }
                            .semantics { contentDescription = forgetLabel }.padding(horizontal = 2.dp), fontSize = 16.sp)
                    })
            }
            if (own.size > shown.size) AssistChip({ all = true },
                { Text(stringResource(S.ec_memory_more).replace("{{count}}", (own.size - shown.size).toString()) + " ›") })
            val addLabel = stringResource(S.ec_memory_add)
            AssistChip({ adding = true }, { Text("+ $addLabel") },
                Modifier.semantics { contentDescription = "$addLabel: " + title.lowercase() })
        }
    }
    OutlinedTextField(hint, { onHint(it.replace(Regex("\\s*\\n\\s*"), " ").take(HINT_MAX)) }, Modifier.fillMaxWidth(),
        label = { Text(stringResource(S.ec_memory_hint)) }, placeholder = { Text(stringResource(S.ec_memory_hint_empty)) })
    if (all) ModalBottomSheet(onDismissRequest = { all = false }, containerColor = Ink.surface) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            Text(title, Modifier.padding(start = 20.dp, top = 4.dp, bottom = 8.dp), fontSize = 20.sp, fontWeight = FontWeight.Medium)
            Group { own.forEach { MemoryRow(it, usage[it.id], false, { opened = it }) { forget(it) } } }
            Spacer(Modifier.height(24.dp))
        }
    }
    opened?.let { entry ->
        ModalBottomSheet(onDismissRequest = { opened = null }, containerColor = Ink.surface) {
            MemorySheet(draft, entry, { opened = null; forget(entry) }) { changed -> opened = null; save(changed) }
        }
    }
    if (adding) ModalBottomSheet(onDismissRequest = { adding = false }, containerColor = Ink.surface) {
        AddMemorySheet(draft, kind, itemId, { adding = false }) { entry ->
            adding = false
            fresh = listOf(entry.id) + fresh
            save(entry)
        }
    }
}

// «Добавить» из карточки: одно поле. Такое название уже у другой статьи — предложим перенести
@Composable
private fun AddMemorySheet(book: Book, kind: Kind, itemId: String, cancel: () -> Unit, add: (MemoryEntry) -> Unit) {
    var value by remember { mutableStateOf("") }
    val name = cleanMemoryName(value)
    val valid = memoryKey(name, kind).isNotEmpty()
    val same = if (valid) exactMemory(name, kind, book.memories) else null
    val here = same?.itemId == itemId
    Column(Modifier.fillMaxWidth().imePadding().padding(horizontal = 18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(stringResource(when (kind) {
            Kind.expense -> S.ec_memory_add_title_expense; Kind.account -> S.ec_memory_add_title_account; Kind.income -> S.ec_memory_add_title_income
        }), fontSize = 20.sp, fontWeight = FontWeight.Medium)
        OutlinedTextField(value, { value = it.take(MEMORY_NAME_MAX) }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text(stringResource(S.ec_memory_name)) }, isError = value.isNotBlank() && !valid,
            supportingText = {
                Text(when {
                    same != null && here -> stringResource(S.ec_memory_already)
                    same != null && same.ask -> stringResource(S.ec_memory_ask_now)
                    same != null -> stringResource(S.ec_memory_elsewhere).replace("{{item}}", same.itemId?.let { label(it) }.orEmpty())
                    value.isNotBlank() && !valid -> stringResource(S.ec_memory_bad_name)
                    else -> stringResource(when (kind) {
                        Kind.expense -> S.ec_memory_add_hint_expense; Kind.account -> S.ec_memory_add_hint_account; Kind.income -> S.ec_memory_add_hint_income
                    })
                })
            })
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedButton(cancel) { Text(stringResource(S.ec_common_cancel)) }
            Button({
                add(same?.copy(itemId = itemId, ask = false)
                    ?: MemoryEntry(UUID.randomUUID().toString(), kind, name, emptyList(), itemId, false, true, Instant.now().toString()))
            }, enabled = valid && !here) {
                Text(stringResource(if (same != null && !here) S.ec_memory_move else S.ec_memory_add))
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}
