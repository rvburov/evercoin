package org.evercoin.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.*
import java.time.LocalDate
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.evercoin.mobile.R.string as S
import org.json.JSONObject

// Переписка с помощником. В демо отвечают правила на устройстве (DemoAssistant.kt), голос и файлы — только с аккаунтом.
// open — переход из карточки: stats, home, feed, archive, memory; edit — окно операции.
// Поиск как в вебе: строка, вид сообщений и период; в аккаунте — по всей истории на сервере, в демо — по переписке на устройстве
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun Assistant(session: MobileSession, book: Book, save: (List<Entry>) -> Unit, open: (String) -> Unit,
                       edit: (Entry) -> Unit, close: () -> Unit) {
    val page = session.chat
    var input by remember { mutableStateOf("") }
    var voice by remember { mutableStateOf<Pair<String, String?>?>(null) }
    var file by remember { mutableStateOf<JSONObject?>(null) }
    var search by remember { mutableStateOf(ChatSearch()) }
    var focused by remember { mutableStateOf(false) }
    var browsing by remember { mutableStateOf(false) }
    // Найденное на сервере; null — запрос еще идет
    var found by remember { mutableStateOf<ChatPage?>(null) }
    var earlier by remember { mutableStateOf(false) }
    val finding = search.active
    // Поле ввода скрыто в поиске; «Слушать сразу» — только при открытии чата, не после поиска
    var searched by remember { mutableStateOf(false) }
    if (finding && !searched) SideEffect { searched = true }
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val list = rememberLazyListState()
    val names = book.items.associate { it.id to label(it.id) }
    fun send(text: String) {
        if (book.demo) { session.demoTalk(text, names, save); input = ""; search = ChatSearch() }
        else session.talk(ChatCommand(text, attachment = file, second = voice?.takeIf { it.first == text }?.second)) {
            input = ""; file = null; voice = null; search = ChatSearch()
        }
    }
    if (!book.demo) LaunchedEffect(Unit) { session.loadChat() }
    LaunchedEffect(page.rows.lastOrNull()?.id) {
        if (!finding && page.rows.isNotEmpty() && (list.firstVisibleItemIndex == 0 || page.rows.last().who == "me")) list.scrollToItem(0)
    }
    // Поиск в аккаунте — на сервере, через 0,3 с после ввода; новый запрос отменяет прежний
    if (!book.demo) LaunchedEffect(search) {
        found = null
        if (!search.active) return@LaunchedEffect
        delay(300)
        found = session.findChat(search) ?: ChatPage()
    }
    // Новый поиск и его конец — внизу найденного, как в чате. При открытии чата листает только эффект выше:
    // две прокрутки до первой раскладки ленты роняют Compose
    LaunchedEffect(search, found == null) { if (search.active || searched) list.scrollToItem(0) }
    // «Показать раньше»: следующая страница найденного. Пока она грузилась, поиск мог смениться
    fun findEarlier() {
        val current = found ?: return
        val first = current.rows.firstOrNull() ?: return
        if (earlier) return
        earlier = true
        scope.launch {
            val next = session.findChat(search, first)
            if (next != null && found === current) {
                val have = current.rows.map { it.id }.toSet()
                found = ChatPage(next.rows.filterNot { it.id in have } + current.rows, next.more)
            }
            earlier = false
        }
    }
    val shown = when {
        !finding -> page.rows
        book.demo -> searchLocal(page.rows, search)
        else -> found?.rows.orEmpty()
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
            if (page.rows.isNotEmpty() || finding) Column(Modifier.fillMaxWidth().padding(horizontal = 10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(search.q, { search = search.copy(q = it.take(CHAT_QUERY_MAX)) },
                        Modifier.weight(1f).onFocusChanged { focused = it.isFocused }, singleLine = true,
                        label = { Text(stringResource(S.ec_assistant_find_label)) },
                        leadingIcon = { Icon(Icons.Outlined.Search, null) },
                        trailingIcon = if (search.q.isEmpty()) null else {
                            { IconButton({ search = search.copy(q = "") }) { Icon(Icons.Outlined.Close, stringResource(S.ec_assistant_find_clear)) } }
                        },
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }))
                    val period = search.span != null
                    IconButton({ focus.clearFocus(); browsing = true },
                        Modifier.padding(start = 4.dp).background(if (period) Ink.accentSoft else Ink.surface2, CircleShape)) {
                        Icon(Icons.Outlined.DateRange, stringResource(S.ec_assistant_find_period), tint = if (period) Ink.accent else Ink.fg2)
                    }
                }
                // Вид сообщений — пока открыта строка или идет поиск; период — отметкой с крестиком
                if (focused || finding) Row(Modifier.horizontalScroll(rememberScrollState()).padding(top = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(S.ec_assistant_find_kind), color = Ink.fg2, fontSize = 13.sp)
                    val kinds = mapOf("all" to S.ec_assistant_find_all, "sms" to S.ec_assistant_find_sms,
                        "me" to S.ec_assistant_find_me, "bot" to S.ec_assistant_find_bot)
                    chatKinds.forEach { kind ->
                        FilterChip(search.kind == kind, { search = search.copy(kind = kind) }, { Text(stringResource(kinds.getValue(kind))) })
                    }
                    search.span?.let { span ->
                        val label = rangeLabel(span.first, span.last, LocalConfiguration.current.locales[0])
                        InputChip(true, { search = search.copy(span = null) }, { Text(label) }, trailingIcon = {
                            Icon(Icons.Outlined.Close, stringResource(S.ec_assistant_find_remove_period).replace("{{period}}", label), Modifier.size(16.dp))
                        })
                    }
                }
            }
            LazyColumn(Modifier.fillMaxWidth().weight(1f), state = list, reverseLayout = true, contentPadding = PaddingValues(10.dp)) {
                items(shown.asReversed(), key = { it.id }) { row ->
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
                if (finding) {
                    if (found?.more == true) item {
                        TextButton(::findEarlier, enabled = !earlier) { Text(stringResource(S.ec_assistant_find_earlier)) }
                    }
                    if (shown.isEmpty()) item {
                        Text(stringResource(if (!book.demo && found == null) S.ec_assistant_find_loading else S.ec_assistant_find_none),
                            Modifier.fillMaxWidth().padding(24.dp), color = Ink.fg2, textAlign = TextAlign.Center)
                    }
                }
                if (!finding && page.more) item { TextButton({ session.loadChat(true) }) { Text(stringResource(S.ec_mobile_older)) } }
                // Пустая переписка: что умеет помощник, примеры фраз
                if (!finding && page.rows.isEmpty()) item {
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
            // В поиске поле ввода не нужно: видно найденное до низа экрана
            else if (!finding) {
                if (!book.demo) Row(Modifier.horizontalScroll(rememberScrollState())) {
                    if (file != null) TextButton({ file = null }) {
                        Text(file!!.text("name") + " · " + stringResource(S.ec_mobile_remove_file))
                    } else MediaButtons(session, { file = it }, { text, second -> input = text; voice = text to second },
                        listenAtOnce = book.prefs.voiceOnOpen && !searched)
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
    if (browsing) PeriodSheet(search.span ?: Span(LocalDate.now(), Step.month), { search = search.copy(span = it) }) { browsing = false }
}
