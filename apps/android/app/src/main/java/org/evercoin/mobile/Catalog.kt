package org.evercoin.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.*
import java.util.UUID
import org.evercoin.mobile.R.string as S

private enum class Field { item, plan, tag, currency, archive }
private data class Editor(val field: Field, val kind: Kind? = null, val item: Item? = null, val tag: String? = null)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Catalog(session: MobileSession, book: Book) {
    var open by remember { mutableStateOf(false) }
    var tags by remember { mutableStateOf(false) }
    var editor by remember { mutableStateOf<Editor?>(null) }
    TextButton({ editor = Editor(Field.currency) }) { Text(stringResource(S.ec_settings_main_currency) + " · " + book.currency) }
    TextButton({ open = !open }) { Text(stringResource(S.ec_settings_edit_home)) }
    if (open) {
        Kind.entries.forEach { kind ->
            val add = when (kind) {
                Kind.income -> S.ec_home_add_income
                Kind.account -> S.ec_home_add_account
                Kind.expense -> S.ec_home_add_expense
            }
            OutlinedButton({ editor = Editor(Field.item, kind) }, Modifier.padding(horizontal = 12.dp)) {
                Text("+ " + stringResource(add))
            }
            book.active.filter { it.kind == kind }.forEach { item ->
                Row(Modifier.padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    TextButton({ editor = Editor(Field.item, kind, item) }, Modifier.weight(1f)) { Text(label(item.id)) }
                    if (kind != Kind.account) TextButton({ editor = Editor(Field.plan, kind, item) }) {
                        Text(money(item.plan, true, currency = book.currency))
                    }
                    TextButton({ editor = Editor(Field.archive, kind, item) }) { Text(stringResource(S.ec_assistant_card_tag_archive)) }
                }
            }
        }
        Text(stringResource(S.ec_archive_title), Modifier.padding(14.dp), fontSize = 18.sp)
        book.items.filter { it.archived }.forEach { item ->
            TextButton({ editor = Editor(Field.archive, item.kind, item) }) {
                Text(label(item.id) + " · " + stringResource(S.ec_archive_restore))
            }
        }
    }
    TextButton({ tags = !tags }) { Text(stringResource(S.ec_settings_tags)) }
    if (tags) {
        OutlinedButton({ editor = Editor(Field.tag) }, Modifier.padding(horizontal = 12.dp)) { Text("+ " + stringResource(S.ec_tags_edit)) }
        book.tags.entries.sortedBy { it.value }.forEach { (id, name) ->
            TextButton({ editor = Editor(Field.tag, tag = id) }) { Text(name) }
        }
    }
    editor?.let { edit ->
        ModalBottomSheet(onDismissRequest = { if (!session.busy) editor = null },
            sheetState = rememberModalBottomSheetState(true), containerColor = Ink.surface) {
            CatalogForm(edit, book, { editor = null }) { action -> session.update(action) { editor = null } }
        }
    }
}

@Composable
private fun CatalogForm(edit: Editor, book: Book, cancel: () -> Unit, submit: ((Api, Book) -> Unit) -> Unit) {
    val item = edit.item
    val creating = item == null
    val id = remember { item?.id ?: edit.tag ?: UUID.randomUUID().toString() }
    var name by remember { mutableStateOf(item?.name ?: edit.tag?.let { book.tags[it] }.orEmpty()) }
    var currency by remember { mutableStateOf(item?.currency ?: book.currency) }
    var included by remember { mutableStateOf(item?.included ?: true) }
    var cash by remember { mutableStateOf(false) }
    val plan = edit.field == Field.plan
    val account = edit.kind == Kind.account
    val withSum = plan || (creating && edit.field == Field.item)
    var amount by remember { mutableStateOf(if (plan) java.math.BigDecimal.valueOf(item!!.plan, 2).toPlainString() else "0") }
    val withName = edit.field == Field.tag || edit.field == Field.item
    val value = catalogAmount(amount, account)
    val valid = (!withName || name.isNotBlank()) && (!withSum || value != null)
    val title = when (edit.field) {
        Field.plan -> S.ec_item_plan_month
        Field.tag -> S.ec_tags_edit
        Field.currency -> S.ec_settings_main_currency
        Field.archive -> if (item!!.archived) S.ec_archive_restore else S.ec_assistant_card_tag_archive
        Field.item -> when (edit.kind) {
            Kind.income -> if (creating) S.ec_home_add_income else S.ec_item_edit_income
            Kind.account -> if (creating) S.ec_home_add_account else S.ec_item_edit_account
            else -> if (creating) S.ec_home_add_expense else S.ec_item_edit_expense
        }
    }
    Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(stringResource(title), fontSize = 21.sp)
        if (edit.field == Field.archive && account && item?.archived == false) Text(stringResource(S.ec_mobile_archive_warning))
        if (withName) OutlinedTextField(name, { if (it.length <= (if (edit.field == Field.tag) 40 else 60)) name = it },
            Modifier.fillMaxWidth(), singleLine = true, label = { Text(stringResource(S.ec_item_name)) })
        else if (item != null) Text(label(item.id))
        if (edit.field == Field.currency || (account && creating)) {
            Text(stringResource(S.ec_item_currency))
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                listOf("RUB", "USD", "EUR", "CNY", "GBP").forEach { code ->
                    FilterChip(currency == code, { currency = code }, { Text(code) }, Modifier.padding(end = 4.dp))
                }
            }
        }
        if (account && edit.field == Field.item) {
            if (creating) Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(cash, { cash = it }); Text(stringResource(S.ec_item_account_type_cash))
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(included, { included = it }); Text(stringResource(S.ec_item_include_in_total))
            }
        }
        if (withSum) {
            OutlinedTextField(amount, { amount = it }, Modifier.fillMaxWidth(), singleLine = true,
                isError = value == null, label = { Text(stringResource(if (account) S.ec_archive_rest else S.ec_item_plan_month) +
                    " · " + sign(if (account) currency else book.currency)) })
            if (!account) Text(stringResource(S.ec_item_plan_all))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedButton(cancel) { Text(stringResource(S.ec_common_cancel)) }
            Button({
                val text = name.trim()
                submit { api, current ->
                    when (edit.field) {
                        Field.currency -> api.currency(currency)
                        Field.archive -> api.archive(current, item!!)
                        Field.tag -> api.tag(current, id, text, edit.tag == null)
                        Field.plan -> api.budget(current, id, value!!)
                        Field.item -> api.item(current, id, edit.kind!!, text, creating, value ?: 0L, currency, included, cash)
                    }
                }
            }, enabled = valid) { Text(stringResource(if (edit.field == Field.archive) title else S.ec_common_save)) }
        }
    }
}
