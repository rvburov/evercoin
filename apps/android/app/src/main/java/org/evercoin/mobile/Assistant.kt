package org.evercoin.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.*
import org.evercoin.mobile.R.string as S
import org.json.JSONObject

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun Assistant(session: MobileSession, book: Book, close: () -> Unit) {
    val page = session.chat
    var input by remember { mutableStateOf("") }
    var voice by remember { mutableStateOf<Pair<String, String?>?>(null) }
    var file by remember { mutableStateOf<JSONObject?>(null) }
    var search by remember { mutableStateOf("") }
    val list = rememberLazyListState()
    LaunchedEffect(Unit) { session.loadChat() }
    LaunchedEffect(page.rows.lastOrNull()?.id) {
        if (page.rows.isNotEmpty() && (list.firstVisibleItemIndex == 0 || page.rows.last().who == "me")) list.scrollToItem(0)
    }
    ModalBottomSheet(onDismissRequest = { if (!session.busy) close() }, sheetState = rememberModalBottomSheetState(true),
        containerColor = Ink.surface, dragHandle = null) {
        Column(Modifier.fillMaxSize().imePadding()) {
            Row(Modifier.fillMaxWidth().background(Ink.accent).padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(S.ec_nav_assistant), Modifier.weight(1f), color = Ink.accentFg, fontSize = 22.sp)
                TextButton(close, enabled = !session.busy) { Text(stringResource(S.ec_common_close), color = Ink.accentFg) }
            }
            OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth().padding(horizontal = 10.dp),
                singleLine = true, label = { Text(stringResource(S.ec_mobile_search)) })
            val rows = page.rows.asReversed().filter { row ->
                search.isBlank() || (row.lines + row.title).any { it.contains(search.trim(), true) }
            }
            LazyColumn(Modifier.fillMaxWidth().weight(1f), state = list, reverseLayout = true, contentPadding = PaddingValues(10.dp)) {
                items(rows, key = { it.id }) { row ->
                    Bubble(row, session, book) { input = it }
                }
                if (page.more) item { TextButton({ session.loadChat(true) }) { Text(stringResource(S.ec_mobile_older)) } }
            }
            if (page.pending) Button({ session.loadChat() }, Modifier.padding(10.dp)) { Text(stringResource(S.ec_common_try_again)) }
            else {
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    if (file != null) TextButton({ file = null }) {
                        Text(file!!.text("name") + " · " + stringResource(S.ec_mobile_remove_file))
                    } else MediaButtons(session, { file = it }) { text, second -> input = text; voice = text to second }
                }
                Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(input, { if (it.length <= 4000) input = it }, Modifier.weight(1f), maxLines = 4,
                        label = { Text(stringResource(S.ec_assistant_write_message)) })
                    Button({
                        val cmd = ChatCommand(input.trim(), attachment = file, second = voice?.takeIf { it.first == input }?.second)
                        session.talk(cmd) { input = ""; file = null; voice = null; search = "" }
                    }, enabled = !session.busy && (input.isNotBlank() || file != null)) { Text(stringResource(S.ec_nav_send)) }
                }
            }
        }
    }
}

@Composable private fun Bubble(row: ChatRow, session: MobileSession, book: Book, fill: (String) -> Unit) {
    val mine = row.who == "me"
    var choices by remember { mutableStateOf(mapOf<String, String>()) }
    var pick by remember { mutableStateOf("") }
    val action = { verb: String, fields: JSONObject -> session.talk(ChatCommand(source = row, verb = verb, fields = fields)) }
    Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start) {
        Column(Modifier.fillMaxWidth(0.92f).background(if (mine) Ink.accentSoft else Ink.surface2, RoundedCornerShape(18.dp)).padding(12.dp)) {
            if (row.title.isNotBlank()) Text(row.title, style = MaterialTheme.typography.titleMedium)
            row.lines.forEach { Text(it) }
            val op = book.entries.firstOrNull { it.id == row.entry }
            if (op != null) {
                val from = book.items.firstOrNull { it.id == op.sourceId }
                val to = book.items.firstOrNull { it.id == op.targetId }
                Text((from?.name ?: "") + " → " + (to?.name ?: "") + " · " +
                    money(op.amount, true, currency = if (from?.kind == Kind.account) from.currency else to?.currency ?: book.currency))
            }
            if (row.kind == "confirm") {
                row.choices.forEach { group ->
                    val key = group.getString("key")
                    Text(group.text("text"))
                    group.optJSONArray("groups").records().forEach { options ->
                        options.optJSONArray("options").records().forEach { option ->
                            val value = option.text("value")
                            if (value.isNotEmpty()) FilterChip(choices[key] == value, { choices = choices + (key to value) },
                                { Text(option.text("label")) })
                        }
                    }
                }
                if (row.title.isNotBlank() || row.lines.isNotEmpty()) Button({
                    action("confirm", JSONObject().put("choices", JSONObject(choices)))
                }, enabled = row.choices.all { choices.containsKey(it.text("key")) }) {
                    Text(row.card.text("button").ifBlank { stringResource(S.ec_assistant_confirm) })
                }
            }
            if (row.kind == "ask") {
                for (option in row.options) TextButton({
                    when {
                        option.has("pick") -> pick = option.text("pick")
                        option.has("item") -> action("answer", JSONObject().put("itemId", option.text("item")))
                        option.has("value") -> action("answer", JSONObject().put("choice", option.text("value")))
                        else -> fill(option.text("label").removeSuffix("…"))
                    }
                }) { Text(option.text("label")) }
                if (pick.isNotEmpty()) book.active.filter { it.kind.name == pick || (pick == "source" && it.kind != Kind.expense) }.forEach {
                    TextButton({ action("answer", JSONObject().put("itemId", it.id)) }) { Text(it.name.orEmpty()) }
                }
            }
            when (row.kind) {
                "confirm", "ask" -> TextButton({ action("cancel", JSONObject()) }) { Text(stringResource(S.ec_common_cancel)) }
                "undo" -> TextButton({ action("undo", JSONObject()) }) { Text(stringResource(S.ec_assistant_undo)) }
                "file" -> ExportButton(session, book, "csv", S.ec_assistant_download, row.key)
            }
            if (row.state.isNotBlank()) Text(stringResource(when (row.state) {
                "cancelled" -> S.ec_assistant_state_cancelled
                "undone" -> S.ec_assistant_state_undone
                else -> S.ec_assistant_state_confirmed
            }), color = Ink.fg2)
            Text(runCatching { java.time.Instant.parse(row.at).atZone(java.time.ZoneId.systemDefault())
                .format(java.time.format.DateTimeFormatter.ofPattern("dd.MM.yyyy HH:mm")) }.getOrDefault(""), fontSize = 11.sp, color = Ink.fg3)
        }
    }
}
