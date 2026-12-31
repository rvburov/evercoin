package org.evercoin.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.time.LocalDate
import java.util.UUID
import org.evercoin.mobile.R.string as S

private enum class Field { plan, tag, currency }
private data class Editor(val field: Field, val kind: Kind? = null, val item: Item? = null)
// extend — вклад на новый срок: условия уже поменялись и уйдут на сервер
// draft — новый счет с готовыми полями (долг из «Долгов» в отдельный счет), moneyId — откуда деньги
private data class Open(val kind: Kind, val item: Item?, val extend: Boolean = false, val draft: Item? = null, val moneyId: String? = null)

// Иконка нового счета по типу, как ACCOUNT_TYPES в apps/web/src/data.ts
internal val accountTypes = listOf("cash" to "wallet", "current" to "card", "deposit" to "piggy", "investment" to "chart", "loan" to "bank")

// Цвет новой статьи: доходы синие, расходы по кругу палитры (defaultColor в вебе)
internal fun defaultColor(kind: Kind, index: Int) = when (kind) {
    Kind.income -> "s1"
    Kind.account -> "s4"
    Kind.expense -> listOf("s3", "s2", "s7", "s1", "sky", "s6", "s8", "s4", "brown", "graphite")[index % 10]
}

// Запрос с главной в режиме правки: изменить, удалить или добавить статью — окна те же, что в настройках
// plan — окно «План на месяц» статьи
// draft — новый счет с готовыми полями, moneyId — откуда деньги для его операции открытия
data class CatalogRequest(val kind: Kind, val item: Item?, val delete: Boolean = false, val plan: Boolean = false, val extend: Boolean = false,
                          val draft: Item? = null, val moneyId: String? = null)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Catalog(session: MobileSession, book: Book, request: CatalogRequest? = null, sheetsOnly: Boolean = false, consumed: () -> Unit = {}) {
    var open by remember { mutableStateOf(false) }
    var tags by remember { mutableStateOf(false) }
    var editor by remember { mutableStateOf<Editor?>(null) }
    var item by remember { mutableStateOf<Open?>(null) }
    var archived by remember { mutableStateOf<Item?>(null) }
    var remainder by remember { mutableStateOf<Item?>(null) }
    var deleting by remember { mutableStateOf<Item?>(null) }
    var tag by remember { mutableStateOf<String?>(null) }
    val names = book.items.associate { it.id to label(it.id) }
    // «Удалить»: пустая статья — вопрос, счет с остатком или долгом — «Куда перенести остаток»
    fun remove(target: Item) {
        item = null
        archived = null
        if (target.kind == Kind.account && restOf(book, target) != 0L) remainder = target else deleting = target
    }
    LaunchedEffect(request) {
        val asked = request ?: return@LaunchedEffect
        when {
            asked.delete && asked.item != null -> remove(asked.item)
            asked.plan && asked.item != null && asked.kind != Kind.account -> editor = Editor(Field.plan, asked.kind, asked.item)
            else -> item = Open(asked.kind, asked.item, asked.extend, asked.draft, asked.moneyId)
        }
        consumed()
    }
    if (!sheetsOnly) TextButton({ editor = Editor(Field.currency) }) { Text(stringResource(S.ec_settings_main_currency) + " · " + book.currency) }
    if (!sheetsOnly) TextButton({ open = !open }) { Text(stringResource(S.ec_archive_title)) }
    if (open && !sheetsOnly) {
        Archive(book, names) { archived = it }
    }
    if (!sheetsOnly) TextButton({ tags = !tags }) { Text(stringResource(S.ec_settings_tags)) }
    if (tags && !sheetsOnly) {
        OutlinedButton({ editor = Editor(Field.tag) }, Modifier.padding(horizontal = 12.dp)) { Text("+ " + stringResource(S.ec_tags_edit)) }
        Tags(book) { tag = it }
    }
    val sheet = rememberModalBottomSheetState(true)
    item?.let { (kind, current, extend, draft, moneyId) ->
        ModalBottomSheet(onDismissRequest = { if (!session.busy) item = null }, sheetState = sheet, containerColor = Ink.surface) {
            ItemSheet(book, kind, current, { item = null }, ::remove, extend, draft, moneyId) { action -> session.update(action) { item = null } }
        }
    }
    archived?.let { row ->
        ModalBottomSheet(onDismissRequest = { archived = null }, containerColor = Ink.surface) {
            ArchiveSheet(book, row, names.getValue(row.id), { remainder = row; archived = null }) {
                session.archive(row, names.getValue(row.id)) { archived = null }
            }
        }
    }
    remainder?.let { account ->
        ModalBottomSheet(onDismissRequest = { if (!session.busy) remainder = null }, containerColor = Ink.surface) {
            Remainder(book, account, names) { target -> session.closeAccount(account, target, names.getValue(account.id)) { remainder = null } }
        }
    }
    deleting?.let { row ->
        AlertDialog(onDismissRequest = { deleting = null },
            title = { Text(stringResource(S.ec_app_delete_item_q).replace("{{name}}", names.getValue(row.id))) },
            text = { Text(stringResource(S.ec_app_delete_item_hint) + if (row.kind == Kind.account && row.interest != null)
                "\n\n" + stringResource(S.ec_mobile_archive_warning) else "") },
            dismissButton = { TextButton({ deleting = null }) { Text(stringResource(S.ec_common_cancel)) } },
            confirmButton = { TextButton({ session.archive(row, names.getValue(row.id)) { deleting = null } }) {
                Text(stringResource(S.ec_common_delete), color = Ink.expenseInk)
            } })
    }
    tag?.let { id ->
        ModalBottomSheet(onDismissRequest = { if (!session.busy) tag = null }, containerColor = Ink.surface) {
            TagSheet(book, id, { tag = null }, { count -> session.removeTag(id, count) { tag = null } }) { action ->
                session.update(action) { tag = null }
            }
        }
    }
    editor?.let { edit ->
        ModalBottomSheet(onDismissRequest = { if (!session.busy) editor = null }, containerColor = Ink.surface) {
            CatalogForm(edit, book, { editor = null }) { action -> session.update(action) { editor = null } }
        }
    }
}

// Окно статьи: иконка, название, цвет; у счета — валюта, тип и «Учитывать в общем балансе». Выбор иконки — на месте окна
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ItemSheet(book: Book, kind: Kind, item: Item?, cancel: () -> Unit, delete: (Item) -> Unit, extend: Boolean,
                      draft: Item? = null, moneyId: String? = null, submit: ((Api, Book) -> Unit) -> Unit) {
    val creating = item == null
    val id = remember { item?.id ?: UUID.randomUUID().toString() }
    // Операция открытия: при повторе после обрыва связи — тот же идентификатор
    val moveId = remember { UUID.randomUUID().toString() }
    val seed = item ?: draft
    val shown = item?.let { label(it.id) } ?: draft?.name.orEmpty()
    var name by remember { mutableStateOf(shown) }
    var type by remember { mutableStateOf(seed?.type ?: "current") }
    var icon by remember { mutableStateOf(seed?.icon?.takeIf { it in itemIcons } ?: when (kind) {
        Kind.income -> "money"; Kind.account -> "card"; Kind.expense -> "cart" }) }
    var color by remember { mutableStateOf(seed?.color ?: defaultColor(kind, book.items.count { it.kind == kind })) }
    var currency by remember { mutableStateOf(seed?.currency ?: book.currency) }
    var included by remember { mutableStateOf(seed?.included ?: true) }
    var amount by remember { mutableStateOf("0") }
    var picking by remember { mutableStateOf(false) }
    var terms by remember { mutableStateOf(item?.let { TermsForm.of(it, restOf(book, it)).copy(changed = extend) }
        ?: draft?.let { TermsForm.of(it, 0).copy(changed = true, moneyId = moneyId) } ?: TermsForm(moneyId = moneyId)) }
    // «Для помощника»: подсказка и записи памяти — черновик до «Сохранить», как остальные поля
    var hint by remember { mutableStateOf(item?.hint.orEmpty()) }
    val known = remember { book.memories }
    var memories by remember { mutableStateOf(known) }
    val account = kind == Kind.account
    val value = catalogAmount(amount, account)
    val settled = if (account) terms.settle(type) { other ->
        book.active.any { it.id == other && it.id != id && it.kind == Kind.account && it.currency == currency && it.type != "loan" }
    } else null
    // Вклад и кредит заводят с суммой из условий: остаток — по графику на сегодня
    val fromTerms = creating && type == "deposit" || creating && type == "loan" && isCredit(terms.view)
    val valid = name.isNotBlank() && (!creating || fromTerms || value != null) && settled?.invalid != true
    // Условия уходят на сервер, только если их трогали или сменили тип
    val sendTerms = account && (terms.changed || (item != null && item.type != type) || (creating && type in setOf("deposit", "loan", "investment")))
    val title = when (kind) {
        Kind.income -> if (creating) S.ec_home_add_income else S.ec_item_edit_income
        Kind.account -> if (creating) S.ec_home_add_account else S.ec_item_edit_account
        Kind.expense -> if (creating) S.ec_home_add_expense else S.ec_item_edit_expense
    }
    val tint = if (account) Ink.account else Ink.of(color)
    Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (picking) {
            Text(stringResource(S.ec_item_pick_icon), fontSize = 21.sp)
            val ordered = if (kind == Kind.expense) iconGroups.drop(1).dropLast(1) + iconGroups.first() + iconGroups.last() else iconGroups
            ordered.forEach { (group, keys) ->
                Text(stringResource(iconGroupTitle(group)), color = Ink.fg2, fontSize = 13.sp)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    keys.forEach { key ->
                        val on = key == icon
                        val description = stringResource(S.ec_item_icon).replace("{{name}}", key)
                        Box(Modifier.size(46.dp).clip(CircleShape).background(if (on) tint else Ink.surface2)
                            .semantics { contentDescription = description; selected = on }
                            .clickable { icon = key; picking = false }, contentAlignment = Alignment.Center) {
                            Icon(androidx.compose.ui.res.painterResource(itemIcons.getValue(key)), null, Modifier.size(24.dp),
                                if (on) Ink.accentFg else Ink.fg2)
                        }
                    }
                }
            }
            OutlinedButton({ picking = false }) { Text(stringResource(S.ec_common_back)) }
            return@Column
        }
        Text(stringResource(title), fontSize = 21.sp)
        Row(verticalAlignment = Alignment.CenterVertically) {
            val choose = stringResource(S.ec_item_choose_icon)
            Box(Modifier.clip(CircleShape).clickable(onClickLabel = choose) { picking = true }.semantics { contentDescription = choose }) {
                ItemCircle(Item(id, kind, icon = icon), tint, 56.dp)
            }
            OutlinedTextField(name, { if (it.length <= 60) name = it }, Modifier.weight(1f).padding(start = 12.dp), singleLine = true,
                label = { Text(stringResource(S.ec_item_name)) })
        }
        if (!account) {
            Text(stringResource(S.ec_item_color_label), color = Ink.fg2, fontSize = 13.sp)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Ink.colors.forEach { choice ->
                    val on = choice == color
                    val description = stringResource(colorTitle(choice))
                    Box(Modifier.size(36.dp).clip(CircleShape).background(Ink.of(choice))
                        .semantics { contentDescription = description; selected = on; role = Role.RadioButton }
                        .clickable { color = choice }, contentAlignment = Alignment.Center) {
                        if (on) Text("✓", color = Ink.accentFg, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
        if (account) {
            if (creating) {
                Text(stringResource(S.ec_item_currency))
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    listOf("RUB", "USD", "EUR", "CNY", "GBP").forEach { code ->
                        FilterChip(currency == code, { currency = code }, { Text(code) }, Modifier.padding(end = 4.dp))
                    }
                }
            }
            Text(stringResource(S.ec_item_account_type_label), color = Ink.fg2, fontSize = 13.sp)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                accountTypes.forEach { (option, typeIcon) ->
                    FilterChip(type == option, {
                        if (creating && icon == accountTypes.first { it.first == type }.second) icon = typeIcon
                        type = option
                    }, { Text(stringResource(accountTypeTitle(option))) })
                }
            }
            Text(stringResource(accountTypeHint(type)), color = Ink.fg3, fontSize = 12.sp)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(included, { included = it }); Text(stringResource(S.ec_item_include_in_total))
            }
            AccountFields(book, type, terms, item?.id, currency) { terms = it }
            settled?.error?.let { Text(stringResource(it), color = Ink.expenseInk, fontSize = 13.sp) }
        }
        if (creating && !fromTerms) {
            OutlinedTextField(amount, { amount = it }, Modifier.fillMaxWidth(), singleLine = true,
                isError = value == null, label = { Text(stringResource(if (account) S.ec_archive_rest else S.ec_item_plan_month) +
                    " · " + sign(if (account) currency else book.currency)) })
            if (!account) Text(stringResource(S.ec_item_plan_all), color = Ink.fg3, fontSize = 12.sp)
        }
        if (book.prefs.memoryCards && item?.system != true)
            MemorySection(book, kind, id, memories, hint, { hint = it }) { memories = it }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedButton(cancel) { Text(stringResource(S.ec_common_cancel)) }
            Button({
                val text = name.trim()
                val extra = settled?.takeIf { sendTerms }?.let { AccountTerms(it.interest, it.terms) }
                // Деньги нового вклада или кредита пришли операцией: остаток счета — без нее
                val move = settled?.takeIf { creating }?.let { openingMove(terms, it, type, book, id, currency) }?.copy(id = moveId)
                val opening = (if (fromTerms) settled!!.opening else value ?: 0L) -
                    (move?.let { if (it.targetId == id) it.amount else -it.amount } ?: 0L)
                val note = hint.trim().takeIf { it != item?.hint.orEmpty() }
                val (save, forget) = memoryDiff(known, memories)
                submit { api, current ->
                    api.item(current, id, kind, text, creating, opening, currency, included, type, icon,
                        if (account) null else color, extra, note)
                    if (move != null) {
                        val made = Item(id, kind, opening, included = included, currency = currency, name = text, icon = icon, type = type)
                        api.write(current.copy(items = current.items + made), Change(move, false, settled = true))
                    }
                    if (save.isNotEmpty() || forget.isNotEmpty()) api.memories(current, save, forget)
                }
            }, enabled = valid) { Text(stringResource(S.ec_common_save)) }
        }
        if (item != null) TextButton({ delete(item) }) {
            Text(stringResource(when (kind) {
                Kind.income -> S.ec_item_delete_income; Kind.account -> S.ec_item_delete_account; Kind.expense -> S.ec_item_delete_expense
            }), color = Ink.expenseInk)
        }
    }
}

internal fun iconGroupTitle(group: String) = when (group) {
    "money" -> S.ec_item_icon_group_money; "shopping" -> S.ec_item_icon_group_shopping; "home" -> S.ec_item_icon_group_home
    "travel" -> S.ec_item_icon_group_travel; "health" -> S.ec_item_icon_group_health; "leisure" -> S.ec_item_icon_group_leisure
    else -> S.ec_item_icon_group_other
}

internal fun colorTitle(color: String) = when (color) {
    "s1" -> S.ec_item_color_s1; "s2" -> S.ec_item_color_s2; "s3" -> S.ec_item_color_s3; "s4" -> S.ec_item_color_s4
    "sky" -> S.ec_item_color_sky; "s6" -> S.ec_item_color_s6; "s7" -> S.ec_item_color_s7; "s8" -> S.ec_item_color_s8
    "brown" -> S.ec_item_color_brown; else -> S.ec_item_color_graphite
}

internal fun accountTypeTitle(type: String) = when (type) {
    "cash" -> S.ec_item_account_type_cash; "deposit" -> S.ec_item_account_type_deposit
    "investment" -> S.ec_item_account_type_investment; "loan" -> S.ec_item_account_type_loan; else -> S.ec_item_account_type_current
}

internal fun accountTypeHint(type: String) = when (type) {
    "cash" -> S.ec_item_account_type_hint_cash; "deposit" -> S.ec_item_account_type_hint_deposit
    "investment" -> S.ec_item_account_type_hint_investment; "loan" -> S.ec_item_account_type_hint_loan
    else -> S.ec_item_account_type_hint_current
}

// Архив: счета с остатком не ноль сверху, с суммой, которая входит в баланс
@Composable private fun Archive(book: Book, names: Map<String, String>, open: (Item) -> Unit) {
    val rows = book.items.filter { it.archived }
    Text(stringResource(S.ec_archive_title), Modifier.padding(14.dp), fontSize = 18.sp)
    if (rows.isEmpty()) return
    val rests = rows.associate { it.id to if (it.kind == Kind.account) restOf(book, it) else 0L }
    val loose = rows.filter { rests.getValue(it.id) != 0L }
    if (loose.isNotEmpty()) {
        val inBalance = loose.filter { it.included }.sumOf { convert(rests.getValue(it.id), it.currency, book.currency, LocalDate.now().toString(), book.rates) ?: 0L }
        Text(stringResource(S.ec_archive_not_zero), Modifier.padding(horizontal = 14.dp), fontWeight = FontWeight.Medium)
        Text(stringResource(S.ec_archive_in_balance).replace("{{sum}}", money(inBalance, currency = book.currency)),
            Modifier.padding(horizontal = 14.dp), color = Ink.fg2, fontSize = 13.sp)
    }
    (loose + rows.filter { rests.getValue(it.id) == 0L }).forEach { row ->
        val rest = rests.getValue(row.id)
        Row(Modifier.fillMaxWidth().clickable { open(row) }.padding(horizontal = 14.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically) {
            ItemCircle(row, Ink.idle, 34.dp)
            Text(names.getValue(row.id), Modifier.weight(1f).padding(horizontal = 10.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (rest != 0L) Text(money(rest, currency = row.currency), color = Ink.expenseInk)
        }
    }
}

// Статья в архиве: остаток, число операций и когда была в деле; «Обнулить остаток» и «Вернуть на главную»
@Composable private fun ArchiveSheet(book: Book, item: Item, name: String, zero: () -> Unit, restore: () -> Unit) {
    val rest = if (item.kind == Kind.account) restOf(book, item) else 0L
    val ops = book.entries.filter { it.sourceId == item.id || it.targetId == item.id }
    val locale = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]
    Column(Modifier.fillMaxWidth().padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(stringResource(when (item.kind) { Kind.account -> S.ec_archive_sheet_account; Kind.expense -> S.ec_archive_sheet_expense
            Kind.income -> S.ec_archive_sheet_income }), color = Ink.fg2, fontSize = 13.sp)
        Text(name, fontSize = 21.sp)
        if (item.kind == Kind.account) Line(stringResource(S.ec_archive_rest), money(rest, true, currency = item.currency))
        Line(stringResource(S.ec_archive_ops), ops.size.toString())
        if (ops.isNotEmpty()) Line(stringResource(S.ec_archive_span),
            rangeLabel(LocalDate.parse(ops.minOf { it.date }), LocalDate.parse(ops.maxOf { it.date }), locale))
        else Text(stringResource(S.ec_archive_no_ops), color = Ink.fg2)
        if (rest != 0L) {
            Text(stringResource(S.ec_archive_why), color = Ink.fg2, fontSize = 13.sp)
            Button(zero, Modifier.fillMaxWidth()) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(stringResource(S.ec_archive_zero))
                    Text(stringResource(if (rest > 0) S.ec_archive_zero_hint else S.ec_archive_zero_hint_debt), fontSize = 12.sp)
                }
            }
        }
        OutlinedButton(restore, Modifier.fillMaxWidth()) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(stringResource(S.ec_archive_restore))
                Text(stringResource(when (item.kind) { Kind.account -> S.ec_archive_restore_hint_account
                    Kind.expense -> S.ec_archive_restore_hint_expense; Kind.income -> S.ec_archive_restore_hint_income }),
                    fontSize = 12.sp, color = Ink.fg2)
            }
        }
    }
}

@Composable private fun Line(name: String, value: String) {
    Row { Text(name, Modifier.weight(1f), color = Ink.fg2); Text(value, fontWeight = FontWeight.Medium) }
}

// «Куда перенести остаток»: на свой счет той же валюты переводом или списать — остаток в расход, долг доходом
@Composable private fun Remainder(book: Book, account: Item, names: Map<String, String>, pick: (Item) -> Unit) {
    val rest = restOf(book, account)
    val debt = rest < 0
    var query by remember { mutableStateOf("") }
    val live = book.active.filter { it.id != account.id }
    val groups = listOf(
        S.ec_remainder_to_account to live.filter { it.kind == Kind.account && it.currency == account.currency },
        (if (debt) S.ec_remainder_as_income else S.ec_remainder_as_expense) to live.filter { it.kind == if (debt) Kind.income else Kind.expense },
    ).map { (title, rows) -> title to rows.filter { query.isBlank() || names.getValue(it.id).contains(query.trim(), true) } }
    val count = groups.sumOf { it.second.size }
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(18.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(if (debt) S.ec_remainder_title_debt else S.ec_remainder_title), fontSize = 21.sp)
        Text(stringResource(if (account.archived) S.ec_archive_zero_ask else S.ec_remainder_hint)
            .replace("{{name}}", names.getValue(account.id)).replace("{{sum}}", money(rest, currency = account.currency)), color = Ink.fg2)
        if (count > 8 || query.isNotBlank()) OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text(stringResource(S.ec_sheets_find_by_name)) })
        groups.forEach { (title, rows) ->
            if (rows.isEmpty()) return@forEach
            Text(stringResource(title), color = Ink.fg2, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
            rows.forEach { row ->
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable { pick(row) }.padding(vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    ItemCircle(row, if (row.kind == Kind.account) Ink.account else Ink.of(row.color), 36.dp)
                    Column(Modifier.padding(start = 10.dp)) {
                        Text(names.getValue(row.id), fontWeight = FontWeight.Medium)
                        if (row.kind == Kind.account) Text(stringResource(S.ec_sheets_left)
                            .replace("{{sum}}", money(restOf(book, row), currency = row.currency)), color = Ink.fg3, fontSize = 12.sp)
                    }
                }
            }
        }
        if (count == 0) Text(stringResource(if (query.isNotBlank()) S.ec_sheets_nothing_found else S.ec_remainder_nowhere), color = Ink.fg2)
    }
}

// Метки по статьям: сначала метки статей, потом «Общие»; число — операции с меткой
@Composable private fun Tags(book: Book, open: (String) -> Unit) {
    var query by remember { mutableStateOf("") }
    val counts = book.entries.flatMap { it.tagIds }.groupingBy { it }.eachCount()
    if (book.tags.isEmpty()) {
        Text(stringResource(S.ec_tags_empty), Modifier.padding(14.dp), color = Ink.fg2)
        return
    }
    OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().padding(horizontal = 14.dp), singleLine = true,
        label = { Text(stringResource(S.ec_tags_find)) })
    val found = book.tags.filter { query.isBlank() || it.value.contains(query.trim(), true) }
    val groups = found.entries.groupBy { book.tagOwner(it.key) }
        .entries.sortedWith(compareBy({ it.key == null }, { it.key?.let { id -> book.items.indexOfFirst { item -> item.id == id } } }))
    groups.forEach { (owner, rows) ->
        Text(owner?.let { label(it) } ?: stringResource(S.ec_tags_general), Modifier.padding(start = 14.dp, top = 10.dp),
            color = Ink.fg2, fontSize = 13.sp)
        rows.sortedBy { it.value.lowercase() }.forEach { (id, name) ->
            Row(Modifier.fillMaxWidth().clickable { open(id) }.padding(horizontal = 14.dp, vertical = 8.dp)) {
                Text("# $name", Modifier.weight(1f))
                Text(plural("tags.count", counts[id] ?: 0), color = Ink.fg3, fontSize = 13.sp)
            }
        }
    }
    if (found.isEmpty()) Text(stringResource(S.ec_tags_nothing), Modifier.padding(14.dp), color = Ink.fg2)
    Text(stringResource(S.ec_tags_note), Modifier.padding(14.dp), color = Ink.fg3, fontSize = 12.sp)
}

// Метка: название, статья (общая — у всех) и «Удалить метку» с числом операций
@Composable private fun TagSheet(book: Book, id: String, cancel: () -> Unit, delete: (Int) -> Unit, submit: ((Api, Book) -> Unit) -> Unit) {
    val before = book.tags.getValue(id)
    val owner = book.tagOwner(id)
    var name by remember { mutableStateOf(before) }
    var item by remember { mutableStateOf(owner) }
    var picking by remember { mutableStateOf(false) }
    val count = book.entries.count { id in it.tagIds }
    val taken = book.tags.any { (other, value) -> other != id && value.equals(name.trim(), true) }
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(stringResource(S.ec_tags_edit), fontSize = 21.sp)
        OutlinedTextField(name, { if (it.length <= 40) name = it }, Modifier.fillMaxWidth(), singleLine = true, isError = taken,
            label = { Text(stringResource(S.ec_tags_name)) },
            supportingText = { if (taken) Text(stringResource(S.ec_tags_taken).replace("{{name}}", name.trim())) })
        Text(stringResource(S.ec_tags_item), color = Ink.fg2, fontSize = 13.sp)
        OutlinedButton({ picking = !picking }, Modifier.fillMaxWidth()) {
            Text(item?.let { label(it) } ?: stringResource(S.ec_tags_general_pick), Modifier.weight(1f))
            Text(if (picking) "˄" else "˅")
        }
        if (picking) Column {
            listOf(null to stringResource(S.ec_tags_general_pick)).plus(
                listOf(Kind.expense, Kind.income).flatMap { kind -> book.active.filter { it.kind == kind }.map { it.id to label(it.id) } }
            ).forEach { (option, title) ->
                Row(Modifier.fillMaxWidth().clickable { item = option; picking = false }.padding(vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(item == option, null)
                    Text(title, Modifier.padding(start = 8.dp))
                }
            }
        }
        Text(stringResource(S.ec_tags_item_hint), color = Ink.fg3, fontSize = 12.sp)
        TextButton({ delete(count) }) {
            Column {
                Text(stringResource(S.ec_tags_delete), color = Ink.expenseInk)
                Text(plural("tags.deleteHint", count), color = Ink.fg3, fontSize = 12.sp)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedButton(cancel) { Text(stringResource(S.ec_common_cancel)) }
            Button({
                val text = name.trim()
                submit { api, current ->
                    if (text != before) api.tag(current, id, text, false)
                    if (item != owner) api.bindTag(current, id, item)
                }
            }, enabled = name.isNotBlank() && !taken) { Text(stringResource(S.ec_common_save)) }
        }
    }
}

@Composable
private fun CatalogForm(edit: Editor, book: Book, cancel: () -> Unit, submit: ((Api, Book) -> Unit) -> Unit) {
    val item = edit.item
    val id = remember { item?.id ?: UUID.randomUUID().toString() }
    var name by remember { mutableStateOf("") }
    var currency by remember { mutableStateOf(book.currency) }
    val plan = edit.field == Field.plan
    var amount by remember { mutableStateOf(if (plan) java.math.BigDecimal.valueOf(item!!.plan, 2).toPlainString() else "0") }
    val value = catalogAmount(amount, false)
    val valid = (edit.field != Field.tag || name.isNotBlank()) && (!plan || value != null)
    val title = when (edit.field) {
        Field.plan -> S.ec_item_plan_month
        Field.tag -> S.ec_tags_edit
        Field.currency -> S.ec_settings_main_currency
    }
    Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(stringResource(title), fontSize = 21.sp)
        if (edit.field == Field.tag) OutlinedTextField(name, { if (it.length <= 40) name = it },
            Modifier.fillMaxWidth(), singleLine = true, label = { Text(stringResource(S.ec_item_name)) })
        else if (item != null) Text(label(item.id))
        if (edit.field == Field.currency) Row(Modifier.horizontalScroll(rememberScrollState())) {
            listOf("RUB", "USD", "EUR", "CNY", "GBP").forEach { code ->
                FilterChip(currency == code, { currency = code }, { Text(code) }, Modifier.padding(end = 4.dp))
            }
        }
        if (plan) {
            OutlinedTextField(amount, { amount = it }, Modifier.fillMaxWidth(), singleLine = true, isError = value == null,
                label = { Text(stringResource(S.ec_item_plan_month) + " · " + sign(book.currency)) })
            Text(stringResource(S.ec_item_plan_all))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedButton(cancel) { Text(stringResource(S.ec_common_cancel)) }
            Button({
                val text = name.trim()
                submit { api, current ->
                    when (edit.field) {
                        Field.currency -> api.currency(currency)
                        Field.tag -> api.tag(current, id, text, true)
                        Field.plan -> api.budget(current, id, value!!)
                    }
                }
            }, enabled = valid) { Text(stringResource(S.ec_common_save)) }
        }
    }
}
