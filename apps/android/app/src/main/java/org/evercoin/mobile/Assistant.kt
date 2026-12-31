package org.evercoin.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.*
import org.evercoin.mobile.R.string as S
import org.json.JSONObject

// Переписка с помощником. В демо отвечают правила на устройстве (DemoAssistant.kt), голос и файлы — только с аккаунтом.
// open — переход из карточки: stats, home, feed, archive, memory; edit — окно операции
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun Assistant(session: MobileSession, book: Book, save: (List<Entry>) -> Unit, open: (String) -> Unit,
                       edit: (Entry) -> Unit, close: () -> Unit) {
    val page = session.chat
    var input by remember { mutableStateOf("") }
    var voice by remember { mutableStateOf<Pair<String, String?>?>(null) }
    var file by remember { mutableStateOf<JSONObject?>(null) }
    var search by remember { mutableStateOf("") }
    val list = rememberLazyListState()
    val names = book.items.associate { it.id to label(it.id) }
    fun send(text: String) {
        if (book.demo) { session.demoTalk(text, names, save); input = ""; search = "" }
        else session.talk(ChatCommand(text, attachment = file, second = voice?.takeIf { it.first == text }?.second)) {
            input = ""; file = null; voice = null; search = ""
        }
    }
    if (!book.demo) LaunchedEffect(Unit) { session.loadChat() }
    LaunchedEffect(page.rows.lastOrNull()?.id) {
        if (page.rows.isNotEmpty() && (list.firstVisibleItemIndex == 0 || page.rows.last().who == "me")) list.scrollToItem(0)
    }
    val actions = CardActions(
        act = { _, _ -> },
        option = { option ->
            if (book.demo) send(option.text("label").removeSuffix("…"))
        },
        file = { key -> ExportButton(session, book, "csv", S.ec_assistant_download, key) },
        open = { target -> close(); open(target) },
        edit = { entry -> close(); edit(entry) },
    )
    ModalBottomSheet(onDismissRequest = { if (!session.busy) close() }, sheetState = rememberModalBottomSheetState(true),
        containerColor = Ink.surface, dragHandle = null) {
        Column(Modifier.fillMaxSize().imePadding()) {
            Row(Modifier.fillMaxWidth().background(Ink.accent).padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(S.ec_nav_assistant), Modifier.weight(1f), color = Ink.accentFg, fontSize = 22.sp)
                TextButton(close, enabled = !session.busy) { Text(stringResource(S.ec_common_close), color = Ink.accentFg) }
            }
            if (page.rows.isNotEmpty()) OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth().padding(horizontal = 10.dp),
                singleLine = true, label = { Text(stringResource(S.ec_mobile_search)) })
            val rows = page.rows.asReversed().filter { row ->
                search.isBlank() || (row.lines + row.title + row.body.text("text")).any { it.contains(search.trim(), true) }
            }
            LazyColumn(Modifier.fillMaxWidth().weight(1f), state = list, reverseLayout = true, contentPadding = PaddingValues(10.dp)) {
                items(rows, key = { it.id }) { row ->
                    val own = if (book.demo) actions else CardActions(
                        act = { verb, fields -> session.talk(ChatCommand(source = row, verb = verb, fields = fields)) },
                        option = { option ->
                            when {
                                option.has("item") -> session.talk(ChatCommand(source = row, verb = "answer", fields = JSONObject().put("itemId", option.text("item"))))
                                option.has("value") -> session.talk(ChatCommand(source = row, verb = "answer", fields = JSONObject().put("choice", option.text("value"))))
                                else -> input = option.text("label").removeSuffix("…")
                            }
                        }, file = actions.file, open = actions.open, edit = actions.edit)
                    Bubble(row, book, session.busy, own)
                }
                if (page.more) item { TextButton({ session.loadChat(true) }) { Text(stringResource(S.ec_mobile_older)) } }
                // Пустая переписка: что умеет помощник, примеры фраз
                if (page.rows.isEmpty()) item {
                    Column(Modifier.padding(6.dp)) {
                        Text(stringResource(S.ec_assistant_skills_title), fontSize = 18.sp)
                        if (book.demo) Text(stringResource(S.ec_assistant_skills_demo), color = Ink.fg2, modifier = Modifier.padding(vertical = 6.dp))
                        val samples = if (book.demo) listOf(S.ec_assistant_skills_record1, S.ec_assistant_skills_record2, S.ec_assistant_skills_record3,
                            S.ec_assistant_skills_ask_demo1, S.ec_assistant_skills_ask_demo2, S.ec_assistant_skills_ask_demo3)
                        else listOf(S.ec_assistant_skills_record1, S.ec_assistant_skills_record2, S.ec_assistant_skills_ask1,
                            S.ec_assistant_skills_ask2, S.ec_assistant_skills_items1, S.ec_assistant_skills_export1)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            samples.forEach { id -> val sample = stringResource(id); SuggestionChip({ input = sample }, { Text(sample) }) }
                        }
                        if (!book.demo) Text(stringResource(S.ec_assistant_skills_never), color = Ink.fg2, fontSize = 13.sp,
                            modifier = Modifier.padding(top = 6.dp))
                    }
                }
            }
            if (page.pending) Button({ session.loadChat() }, Modifier.padding(10.dp)) { Text(stringResource(S.ec_common_try_again)) }
            else {
                if (!book.demo) Row(Modifier.horizontalScroll(rememberScrollState())) {
                    if (file != null) TextButton({ file = null }) {
                        Text(file!!.text("name") + " · " + stringResource(S.ec_mobile_remove_file))
                    } else MediaButtons(session, { file = it }, { text, second -> input = text; voice = text to second },
                        listenAtOnce = book.prefs.voiceOnOpen)
                }
                Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(input, { if (it.length <= 4000) input = it }, Modifier.weight(1f), maxLines = 4,
                        label = { Text(stringResource(S.ec_assistant_write_message)) })
                    Button({ send(input.trim()) }, enabled = !session.busy && (input.isNotBlank() || file != null)) {
                        Text(stringResource(S.ec_nav_send))
                    }
                }
            }
        }
    }
}
