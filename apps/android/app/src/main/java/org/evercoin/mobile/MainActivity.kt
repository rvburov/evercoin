package org.evercoin.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.viewModels
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.SystemBarStyle
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import org.json.JSONArray
import java.text.NumberFormat
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import org.evercoin.mobile.R.string as S

class MainActivity : ComponentActivity() {
    private val prefs by lazy { getSharedPreferences("demo-v1", MODE_PRIVATE) }

    private fun save(entries: List<Entry>) {
        val data = JSONArray()
        entries.forEach { data.put(JSONArray(listOf(it.sourceId, it.targetId, it.amount, it.date, it.id, it.note))) }
        prefs.edit().putString("journal", data.toString()).apply()
    }

    private fun read(): List<Entry> {
        val json = prefs.getString("journal", null) ?: return demoEntries(LocalDate.now().toString()).also(::save)
        val data = JSONArray(json)
        return List(data.length()) { i ->
            val row = data.getJSONArray(i)
            Entry(row.getString(0), row.getString(1), row.getLong(2), row.getString(3),
                id = row.optString(4, java.util.UUID.randomUUID().toString()), note = row.optString(5))
        }
    }

    override fun onResume() {
        super.onResume()
        recoverUpdate(applicationContext)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT))
        window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        val session by viewModels<MobileSession>()
        setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Ink.accent, surface = Ink.surface,
                background = Ink.surface, onSurface = Ink.fg, onPrimary = Ink.accentFg)) {
                val book = session.book
                if (book == null) SignIn(session) { session.demo(read()) }
                else key(book.id) {
                    CompositionLocalProvider(LocalBook provides book) { Dashboard(session, book, ::save) }
                }
                if (session.busy) Dialog({}, properties = DialogProperties(false, false)) {
                    Surface(shape = RoundedCornerShape(16.dp)) {
                        Column(Modifier.padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            CircularProgressIndicator()
                            session.downloaded?.let { Text("$it%") }
                        }
                    }
                }
                session.message?.let { message ->
                    AlertDialog(onDismissRequest = { session.message = null },
                        text = { Text(stringResource(message)) }, confirmButton = {
                            TextButton({ session.message = null }) { Text(stringResource(S.ec_common_close)) }
                        })
                }
            }
        }
    }
}

internal val LocalBook = staticCompositionLocalOf<Book> { error("Missing book") }
private val labels = mapOf(
    "salary" to S.ec_salary, "bonus" to S.ec_bonus, "freelance" to S.ec_freelance,
    "cashback" to S.ec_cashback, "card" to S.ec_card, "cash" to S.ec_cash,
    "savings" to S.ec_savings, "credit-card" to S.ec_credit_card, "food" to S.ec_food,
    "cafe" to S.ec_cafe, "connection" to S.ec_connection, "home" to S.ec_home,
    "fuel" to S.ec_fuel, "service" to S.ec_service, "transport" to S.ec_transport,
    "fun" to S.ec_fun, "travel" to S.ec_travel, "study" to S.ec_study,
    "programs" to S.ec_programs, "household" to S.ec_household
)
@Composable internal fun label(id: String): String {
    val item = LocalBook.current.items.firstOrNull { it.id == id }
    return item?.name ?: labels[id]?.let { stringResource(it) } ?: "—"
}

internal fun sign(code: String) = when (code) {
    "RUB" -> "₽"; "USD" -> "$"; "EUR" -> "€"; "GBP" -> "£"; "CNY" -> "¥"; else -> code
}

internal fun money(value: Long, exact: Boolean = false, plus: Boolean = false, currency: String = "RUB"): String {
    val n = abs(value)
    val units = if (exact) n / 100 else (n + 50) / 100
    val prefix = if (value < 0) "−" else if (plus && value > 0) "+" else ""
    val fraction = if (exact && n % 100 != 0L) "," + (n % 100).toString().padStart(2, '0') else ""
    return prefix + NumberFormat.getIntegerInstance(Locale.forLanguageTag("ru")).format(units) + fraction + " " + sign(currency)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun Dashboard(session: MobileSession, book: Book, save: (List<Entry>) -> Unit) {
    var tab by rememberSaveable { mutableIntStateOf(0) }
    var period by rememberSaveable { mutableStateOf(LocalDate.now().toString()) }
    var step by rememberSaveable(book.defaultStep) { mutableStateOf(book.defaultStep) }
    // Свой период из календаря: «начало..конец», пусто — шаг листания
    var custom by rememberSaveable { mutableStateOf("") }
    var browsing by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf<Entry?>(null) }
    var assistant by remember { mutableStateOf(false) }
    fun add() {
        draft = book.active.firstOrNull { it.kind == Kind.account }?.id
        if (draft == null) session.message = S.ec_app_add_account_first
    }
    var plans by remember { mutableStateOf(false) }
    var resetting by rememberSaveable { mutableStateOf(false) }
    var removing by remember { mutableStateOf<Entry?>(null) }
    val span = Span(LocalDate.parse(period), step,
        custom.takeIf { it.isNotEmpty() }?.split("..")?.let { LocalDate.parse(it[0]) to LocalDate.parse(it[1]) })
    fun show(next: Span) {
        period = next.anchor.toString()
        step = next.step
        custom = next.custom?.let { (a, b) -> "$a..$b" }.orEmpty()
    }
    val statement = remember(span, book) { Statement(book.items, book.entries, YearMonth.from(span.anchor), book.currency, book.rates, span) }
    val locale = LocalConfiguration.current.locales[0]
    Box(Modifier.fillMaxSize().background(Ink.accent).safeDrawingPadding()) {
        Column {
            if (tab != 4) {
                val today = LocalDate.now()
                val next = span.last < today
                val back = if (span.custom != null) S.ec_period_prev_custom else listOf(S.ec_period_prev_day, S.ec_period_prev_week, S.ec_period_prev_month, S.ec_period_prev_year)[step.ordinal]
                val ahead = if (span.custom != null) S.ec_period_next_custom else listOf(S.ec_period_next_day, S.ec_period_next_week, S.ec_period_next_month, S.ec_period_next_year)[step.ordinal]
                // Нажатие на название открывает «Листать по», стрелки листают шаг
                Row(Modifier.fillMaxWidth(), Arrangement.Center, Alignment.CenterVertically) {
                    IconButton({ show(span.shift(-1)) }) {
                        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, stringResource(back), tint = Ink.accentFg)
                    }
                    Text(spanTitle(span), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier =
                        Modifier.weight(1f, false).clickable(role = androidx.compose.ui.semantics.Role.Button) { browsing = true }.padding(14.dp),
                        color = Ink.accentFg, fontSize = 17.sp, fontWeight = FontWeight.Medium)
                    IconButton({ show(span.shift(1)) }, enabled = next) {
                        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, stringResource(ahead),
                            tint = Ink.accentFg.copy(alpha = if (next) 1f else 0.38f))
                    }
                }
                Row(Modifier.padding(bottom = 12.dp)) {
                    listOf(S.ec_plate_balance to statement.balance, S.ec_plate_income to statement.income,
                        S.ec_plate_expense to -statement.expense, S.ec_plate_total to statement.income - statement.expense
                    ).forEachIndexed { i, (name, value) ->
                        Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(stringResource(name), fontSize = 11.sp, color = Ink.accentFg)
                            Amount(value, Ink.accentFg, plus = i > 0)
                        }
                    }
                }
            } else Text(stringResource(S.ec_nav_settings), Modifier.padding(20.dp), color = Ink.accentFg, fontSize = 22.sp)

            val background = when (tab) { 0 -> Ink.infoSoft; 1 -> Ink.accent; else -> Ink.surface }
            Column(Modifier.fillMaxSize().clip(RoundedCornerShape(topStart = 16.dp, topEnd = 20.dp))
                .background(background).verticalScroll(rememberSaveable(tab, saver = ScrollState.Saver) { ScrollState(0) })) {
                when (tab) {
                    0 -> if (book.items.isEmpty()) {
                        Button(session::applyBase, Modifier.padding(18.dp)) { Text(stringResource(S.ec_templates_apply) + " · " + stringResource(S.ec_templates_base_name)) }
                    } else Kind.entries.forEach { kind ->
                        Folder(kind, statement) { draft = it.id }
                    }
                    1 -> {
                        if (book.plannedInFeed) {
                            val until = LocalDate.now().plusMonths(1).toString()
                            val next = book.plans.filter { it.date <= until && it.date in span.first.toString()..statement.end }
                            if (next.isNotEmpty()) Column(Modifier.background(Ink.surface)) { PlanRows(book, session, next) }
                        }
                        Feed(statement, locale, { row ->
                            // Операция, начавшая повтор: спросить, удалить ее или только повтор
                            if (book.ownRepeat(row) != null) removing = row else session.remove(row, save)
                        }) { row ->
                        if (book.active.any { it.id == row.sourceId } && book.active.any { it.id == row.targetId }) {
                            editing = row
                            draft = row.sourceId
                        } else session.message = S.ec_errors_ledger_account_archived
                    }
                    }
                    3 -> Stats(book, span, statement, { show(span.shift(it)) }) { browsing = true }
                    4 -> {
                        Text(book.name, Modifier.padding(20.dp), fontSize = 22.sp, fontWeight = FontWeight.Medium)
                        if (book.demo) TextButton({ resetting = true }, Modifier.padding(horizontal = 12.dp)) {
                            Text(stringResource(S.ec_settings_restore_demo))
                        } else {
                            TextButton(session::refresh) { Text(stringResource(S.ec_settings_sync)) }
                            AccountTools(session, book, { assistant = true }, ::add)
                            Catalog(session, book)
                            TextButton({ plans = !plans }) { Text(stringResource(S.ec_settings_recurring)) }
                            if (plans) PlanRows(book, session, book.plans)
                        }
                        Text(stringResource(S.ec_mobile_channel), Modifier.padding(start = 14.dp, top = 18.dp), fontWeight = FontWeight.Medium)
                        Text("Evercoin " + BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + ")", Modifier.padding(horizontal = 14.dp))
                        Text(stringResource(when (BuildConfig.BUILD_TYPE) {
                            "release" -> S.ec_mobile_direct
                            "play" -> S.ec_mobile_store
                            else -> S.ec_mobile_debug
                        }), Modifier.padding(14.dp), color = Ink.fg2)
                        TextButton(session::logout) { Text(stringResource(if (book.demo) S.ec_settings_exit_demo else S.ec_lock_sign_out)) }
                    }
                }
                Spacer(Modifier.fillMaxWidth().height(122.dp).background(if (tab == 1) Ink.accent else Ink.surface))
            }
        }
        Column(Modifier.align(Alignment.BottomCenter)) {
            session.toast?.let { Notice(it) { session.toast = null } }
            Island(tab, Modifier) { if (it == 2) {
                if (book.useAssistant) assistant = true else add()
            } else tab = it }
        }
    }
    removing?.let { row ->
        AlertDialog(onDismissRequest = { removing = null }, title = { Text(stringResource(S.ec_composer_delete_operation_q)) },
            text = {
                Column {
                    Text(stringResource(S.ec_composer_delete_with_repeat_hint))
                    TextButton({ removing = null; session.dropRepeat(row) }) {
                        Text(stringResource(S.ec_composer_delete_repeat_only), color = Ink.expenseInk)
                    }
                }
            },
            confirmButton = { TextButton({ removing = null; session.remove(row, save) }) {
                Text(stringResource(S.ec_common_delete), color = Ink.expenseInk)
            } },
            dismissButton = { TextButton({ removing = null }) { Text(stringResource(S.ec_common_cancel)) } })
    }
    if (browsing) PeriodSheet(span, ::show) { browsing = false }
    if (assistant && !book.demo) Assistant(session, book) { assistant = false }
    draft?.let { initial ->
        val close = { draft = null; editing = null }
        ModalBottomSheet(onDismissRequest = { if (!session.busy) close() }, sheetState = rememberModalBottomSheetState(true),
            containerColor = Ink.accent, dragHandle = null) {
            Composer(initial, editing, close) { change ->
                session.mutate(change, save) {
                    show(span.reveal(LocalDate.parse(change.entry.date)))
                    if (tab == 4) tab = 0
                    close()
                }
            }
        }
    }
    if (resetting && book.demo) AlertDialog(
        onDismissRequest = { resetting = false }, title = { Text(stringResource(S.ec_app_reset_q)) },
        text = { Text(stringResource(S.ec_app_reset_hint)) },
        dismissButton = { TextButton({ resetting = false }) { Text(stringResource(S.ec_common_cancel)) } },
        confirmButton = { Button({
            val seed = demoEntries(LocalDate.now().toString())
            save(seed)
            session.demo(seed)
            show(Span(LocalDate.now(), step))
            tab = 0
            resetting = false
        }) { Text(stringResource(S.ec_common_reset)) } }
    )
}

@Composable private fun Amount(value: Long, color: Color, plus: Boolean = false, currency: String = LocalBook.current.currency) {
    val text = money(value, plus = plus, currency = currency)
    Text(text, Modifier.horizontalScroll(rememberScrollState()).semantics { contentDescription = money(value, true, currency = currency) },
        color = color, fontSize = if (text.length > 10) 11.sp else 13.sp, maxLines = 1, fontWeight = FontWeight.Medium)
}

@Composable private fun Island(tab: Int, modifier: Modifier, select: (Int) -> Unit) {
    val titles = listOf(S.ec_nav_home, S.ec_nav_feed, S.ec_nav_add, S.ec_nav_stats, S.ec_nav_settings)
    val icons = listOf(Icons.Outlined.Home, Icons.AutoMirrored.Outlined.List, Icons.Outlined.Add,
        Icons.Outlined.DateRange, Icons.Outlined.Settings)
    Row(modifier.padding(12.dp).shadow(12.dp, RoundedCornerShape(28.dp)).background(Ink.surface)
        .padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
        titles.forEachIndexed { i, name ->
            val ink = if (i == tab || i == 2) Ink.accent else Ink.fg2
            Column(Modifier.weight(1f).heightIn(min = 48.dp).semantics { selected = tab == i }
                .clickable { select(i) }, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                if (i == 2) Icon(if (LocalBook.current.useAssistant) Icons.Outlined.Email else icons[i],
                    stringResource(if (LocalBook.current.useAssistant) S.ec_nav_assistant else S.ec_nav_add_operation),
                    Modifier.size(48.dp).background(Ink.accent, CircleShape).padding(10.dp), Ink.accentFg)
                else {
                    Icon(icons[i], null, tint = ink)
                    Text(stringResource(name), fontSize = 11.sp, color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

@Composable private fun Folder(kind: Kind, statement: Statement, select: (Item) -> Unit) {
    val (title, paper, ink) = when (kind) {
        Kind.income -> Triple(S.ec_home_incomes, Ink.infoSoft, Ink.incomeInk)
        Kind.account -> Triple(S.ec_home_accounts, Ink.warnSoft, Ink.accountInk)
        Kind.expense -> Triple(S.ec_home_expenses, Ink.surface, Ink.positiveInk)
    }
    val behind = when (kind) { Kind.income -> Ink.accent; Kind.account -> Ink.infoSoft; Kind.expense -> Ink.warnSoft }
    Box(Modifier.background(behind)) {
        Column(Modifier.fillMaxWidth().padding(top = 22.dp)
            .clip(RoundedCornerShape(topEnd = 20.dp)).background(paper).padding(top = 12.dp)) {
            LocalBook.current.active.filter { it.kind == kind }.chunked(4).forEach { group ->
                Row {
                    group.forEach { row ->
                        val item = row.copy(plan = statement.span.plan(row.plan))
                        val value = statement.value(item)
                        Column(Modifier.weight(1f).clickable { select(item) }.padding(horizontal = 2.dp, vertical = 6.dp),
                            horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(label(item.id), fontSize = 11.sp, color = Ink.fg2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Orb(item, value)
                            Amount(value, when (kind) {
                                Kind.account -> Ink.accountInk
                                Kind.income -> Ink.incomeInk
                                Kind.expense -> if (LocalBook.current.colorOver && value > item.plan) Ink.expenseInk else Ink.positiveInk
                            }, currency = statement.unit(item))
                            if (kind == Kind.account && item.currency != statement.currency) {
                                convert(value, item.currency, statement.currency, statement.end, LocalBook.current.rates)?.let {
                                    Text(money(it, currency = statement.currency), fontSize = 11.sp, color = Ink.fg3, maxLines = 1)
                                }
                            }
                            if (item.plan > 0) Text(money(item.plan, currency = statement.currency), fontSize = 11.sp, color = Ink.fg3, maxLines = 1)
                        }
                    }
                    if (group.size < 4) Spacer(Modifier.weight((4 - group.size).toFloat()))
                }
            }
        }
        Text(stringResource(title), Modifier.background(paper, RoundedCornerShape(topStart = 12.dp, topEnd = 26.dp))
            .width(122.dp).padding(start = 25.dp, top = 5.dp, bottom = 5.dp), color = ink, fontSize = 12.sp)
    }
}

@Composable private fun Orb(item: Item, value: Long) {
    val color = when {
        item.kind == Kind.account -> Ink.account
        value == 0L -> Ink.idle
        item.kind == Kind.income -> Ink.income
        LocalBook.current.colorOver && value > item.plan -> Ink.expense
        else -> Ink.positive
    }
    val fill = if (item.plan == 0L) 1f else (value.toFloat() / item.plan).coerceIn(0f, 1f)
    val size = if (LocalConfiguration.current.screenHeightDp < 700) 44.dp else 50.dp
    Box(Modifier.padding(vertical = 5.dp).size(size).shadow(5.dp, CircleShape, spotColor = color)
        .background(Ink.idle), contentAlignment = Alignment.Center) {
        Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().fillMaxHeight(fill)
            .background(Brush.verticalGradient(listOf(lerp(color, Ink.accentFg, .18f), color))))
        Icon(androidx.compose.ui.res.painterResource(itemIcons[item.icon] ?: R.drawable.ic_item_money), null, Modifier.size(24.dp),
            if (item.kind == Kind.account) Ink.accountInk else Ink.accentFg)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun Feed(statement: Statement, locale: Locale, remove: (Entry) -> Unit, edit: (Entry) -> Unit) {
    val items = statement.byId
    val book = LocalBook.current
    var query by remember { mutableStateOf("") }
    var type by remember { mutableIntStateOf(0) }
    // Окно «Поиск и фильтр»: тип, статья или счет, сумма от и до (Feed.tsx)
    var filters by remember { mutableStateOf(false) }
    var only by remember { mutableStateOf<String?>(null) }
    var from by remember { mutableStateOf("") }
    var to by remember { mutableStateOf("") }
    val names = items.keys.associateWith { label(it) }
    val low = amountOf(from) ?: 0L
    val high = amountOf(to) ?: Long.MAX_VALUE
    fun kindOf(row: Entry) = when { items[row.sourceId]?.kind == Kind.income -> 2; items[row.targetId]?.kind == Kind.expense -> 1; else -> 3 }
    val filtered = statement.rows.filter { row ->
        val kind = kindOf(row)
        (type == 0 || type == kind) && (only == null || row.sourceId == only || row.targetId == only) &&
            row.amount in low..high && (query.isBlank() || (listOf(row.note, names[row.sourceId], names[row.targetId],
            money(row.amount, true, currency = items.getValue(if (kind == 2) row.targetId else row.sourceId).currency)) +
            row.tagIds.mapNotNull { book.tags[it] }).any { it?.contains(query.trim(), true) == true })
    }
    Column(Modifier.padding(8.dp).background(Ink.surface, RoundedCornerShape(18.dp)).padding(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(query, { query = it }, Modifier.weight(1f), singleLine = true,
                label = { Text(stringResource(S.ec_feed_search_and_filter)) })
            val active = type != 0 || only != null || from.isNotBlank() || to.isNotBlank()
            IconButton({ filters = true }, Modifier.padding(start = 4.dp).background(if (active) Ink.accentSoft else Ink.surface2, CircleShape)) {
                Icon(Icons.Outlined.Menu, stringResource(S.ec_feed_search_and_filter), tint = if (active) Ink.accent else Ink.fg2)
            }
        }
        only?.let { id ->
            AssistChip({ only = null }, { Text(label(id)) }, Modifier.padding(top = 6.dp),
                trailingIcon = { Icon(Icons.Outlined.Close, stringResource(S.ec_feed_remove_filter), Modifier.size(16.dp)) })
        }
    }
    if (filters) ModalBottomSheet(onDismissRequest = { filters = false }, sheetState = rememberModalBottomSheetState(true),
        containerColor = Ink.surface) {
        var expanded by remember { mutableStateOf(setOf<Kind>()) }
        val counts = statement.rows.flatMap { listOf(it.sourceId, it.targetId) }.groupingBy { it }.eachCount()
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(S.ec_feed_type), color = Ink.fg2, fontSize = 13.sp)
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                listOf(S.ec_feed_type_all, S.ec_home_expenses, S.ec_home_incomes, S.ec_feed_type_transfer).forEachIndexed { i, name ->
                    FilterChip(type == i, { type = i }, { Text(stringResource(name)) }, Modifier.padding(end = 4.dp))
                }
            }
            // У расходов — расходы и счета, у переводов — только счета
            val groups = listOfNotNull(
                (Kind.expense to S.ec_home_expenses).takeIf { type == 0 || type == 1 },
                (Kind.income to S.ec_home_incomes).takeIf { type == 0 || type == 2 },
                Kind.account to S.ec_home_accounts)
            for ((kind, title) in groups) {
                val rows = statement.items.filter { it.kind == kind && (!it.archived || (counts[it.id] ?: 0) > 0) }
                    .sortedByDescending { counts[it.id] ?: 0 }
                if (rows.isEmpty()) continue
                val shown = if (kind in expanded) rows else rows.filter { (counts[it.id] ?: 0) > 0 || it.id == only }.take(8)
                Text(stringResource(title), color = Ink.fg2, fontSize = 13.sp)
                androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    shown.forEach { item ->
                        FilterChip(item.id == only, { only = if (item.id == only) null else item.id }, { Text(label(item.id)) },
                            leadingIcon = { Box(Modifier.size(8.dp).background(when (kind) {
                                Kind.expense -> Ink.positive; Kind.income -> Ink.income; Kind.account -> Ink.account }, CircleShape)) })
                    }
                    if (rows.size > shown.size) AssistChip({ expanded = expanded + kind },
                        { Text(stringResource(S.ec_feed_more).replace("{{count}}", (rows.size - shown.size).toString())) })
                }
            }
            Text(stringResource(S.ec_feed_amount).replace("₽", sign(book.currency)), color = Ink.fg2, fontSize = 13.sp)
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(from, { from = it }, Modifier.weight(1f), singleLine = true, isError = from.isNotBlank() && amountOf(from) == null,
                    placeholder = { Text(stringResource(S.ec_feed_from)) }, label = { Text(stringResource(S.ec_feed_amount_from)) },
                    keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Decimal))
                Text("–", Modifier.padding(horizontal = 8.dp))
                OutlinedTextField(to, { to = it }, Modifier.weight(1f), singleLine = true, isError = to.isNotBlank() && amountOf(to) == null,
                    placeholder = { Text(stringResource(S.ec_feed_to)) }, label = { Text(stringResource(S.ec_feed_amount_to)) },
                    keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Decimal))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedButton({ type = 0; only = null; from = ""; to = ""; query = ""; expanded = emptySet() }) {
                    Text(stringResource(S.ec_common_reset))
                }
                Button({ filters = false }, Modifier.weight(1f)) { Text(plural("feed.show", filtered.size)) }
            }
        }
    }
    if (filtered.isEmpty()) Text(stringResource(S.ec_feed_empty), Modifier.padding(24.dp), color = Ink.accentFg)
    filtered.groupBy { it.date }.forEach { (date, rows) ->
        Column(Modifier.padding(8.dp).fillMaxWidth().background(Ink.surface, RoundedCornerShape(20.dp)).padding(14.dp)) {
            Text(LocalDate.parse(date).format(DateTimeFormatter.ofPattern("d MMMM", locale)),
                Modifier.align(Alignment.CenterHorizontally), color = Ink.accent, fontWeight = FontWeight.SemiBold)
            rows.forEach { row ->
                key(row.id) {
                val from = items.getValue(row.sourceId)
                val to = items.getValue(row.targetId)
                val income = from.kind == Kind.income
                val expense = to.kind == Kind.expense
                // Свайп влево — удалить без захода в операцию, внизу «Отменить»
                val swipe = rememberSwipeToDismissBoxState(confirmValueChange = { value ->
                    if (value == SwipeToDismissBoxValue.EndToStart) remove(row)
                    false
                })
                val removeLabel = stringResource(S.ec_feed_delete_operation)
                SwipeToDismissBox(swipe, enableDismissFromStartToEnd = false, backgroundContent = {
                    Box(Modifier.fillMaxSize().clip(RoundedCornerShape(12.dp)).background(Ink.expense).padding(end = 18.dp),
                        contentAlignment = Alignment.CenterEnd) {
                        Icon(Icons.Outlined.Delete, null, tint = Ink.accentFg)
                    }
                }) {
                Row(Modifier.background(Ink.surface).semantics {
                    customActions = listOf(CustomAccessibilityAction(removeLabel) { remove(row); true })
                }.clickable { edit(row) }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(when { income -> label(from.id); expense -> label(to.id); else -> stringResource(S.ec_feed_transfer) })
                        Text(when { income -> label(to.id); expense -> label(from.id); else -> label(from.id) + " → " + label(to.id) },
                            color = Ink.fg2, fontSize = 12.sp)
                    }
                    val unit = if (income) to.currency else from.currency
                    val amount = if (expense) -row.amount else row.amount
                    Column(horizontalAlignment = Alignment.End) {
                        Text(money(amount, true, income, unit), color = if (income) Ink.incomeInk else Ink.fg, fontSize = 15.sp)
                        row.targetAmount?.let { Text(money(it, true, true, to.currency), fontSize = 14.sp) }
                        if (unit != book.currency) convert(amount, unit, book.currency, row.date, book.rates)?.let {
                            Text(money(it, true, income, book.currency), fontSize = 12.sp, color = Ink.fg3)
                        }
                        // Справа внизу — метки; заметки в строке нет, ее видно в самой операции
                        val tags = row.tagIds.mapNotNull { book.tags[it] }
                        if (tags.isNotEmpty()) Text(tags.joinToString(" · "), fontSize = 12.sp, color = Ink.fg3,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                }
                }
            }
        }
    }
}

// Сообщение островком над нижним меню: значок слева, текст, «Отменить» зеленой кнопкой; исчезает само
@Composable private fun Notice(toast: Toast, close: () -> Unit) {
    LaunchedEffect(toast) {
        kotlinx.coroutines.delay(if (toast.undo != null) 5000 else 3000)
        close()
    }
    Row(Modifier.padding(horizontal = 12.dp).fillMaxWidth().shadow(12.dp, RoundedCornerShape(24.dp))
        .background(Ink.surface).padding(horizontal = 14.dp, vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically) {
        Icon(if (toast.undo != null) Icons.Outlined.Delete else Icons.Outlined.Info, null,
            Modifier.size(32.dp).background(Ink.surface2, CircleShape).padding(6.dp), Ink.fg2)
        Text(toast.plain ?: stringResource(toast.text), Modifier.weight(1f).padding(horizontal = 10.dp))
        toast.undo?.let { undo ->
            Button({ close(); undo() }, Modifier.heightIn(min = 40.dp)) { Text(stringResource(S.ec_app_undo)) }
        }
    }
}
