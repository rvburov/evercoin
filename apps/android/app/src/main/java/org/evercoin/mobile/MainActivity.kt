package org.evercoin.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.viewModels
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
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
    private val session by viewModels<MobileSession>()

    // Язык, выбранный в настройках, поверх языка системы
    override fun attachBaseContext(base: android.content.Context) = super.attachBaseContext(base.localized())

    // Код-пароль: свернули — запомнить время, вернулись — спросить код, если пора
    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) session.away()
    }

    override fun onStart() {
        super.onStart()
        session.back()
    }

    private fun save(entries: List<Entry>) {
        val data = JSONArray()
        entries.forEach { data.put(JSONArray(listOf(it.sourceId, it.targetId, it.amount, it.date, it.id, it.note, it.place.orEmpty()))) }
        prefs.edit().putString("journal", data.toString()).apply()
    }

    private fun read(): List<Entry> {
        val json = prefs.getString("journal", null) ?: return demoEntries(LocalDate.now().toString()).also(::save)
        val data = JSONArray(json)
        return List(data.length()) { i ->
            val row = data.getJSONArray(i)
            Entry(row.getString(0), row.getString(1), row.getLong(2), row.getString(3),
                id = row.optString(4, java.util.UUID.randomUUID().toString()), note = row.optString(5), place = row.optString(6).ifEmpty { null })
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
        setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Ink.accent, surface = Ink.surface,
                background = Ink.surface, onSurface = Ink.fg, onPrimary = Ink.accentFg)) {
                val book = session.book
                if (book == null) SignIn(session) { session.demo(read()) }
                else key(book.id) {
                    // Закрытое приложение не читается и не нажимается под экраном кода
                    Box(if (session.locked) Modifier.clearAndSetSemantics {} else Modifier) {
                        CompositionLocalProvider(LocalBook provides book) { Dashboard(session, book, ::save) }
                    }
                    if (session.locked) LockScreen(session)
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
    // Новая операция с готовыми полями и что отметить вместе с ней: «Записать» по напоминанию
    var template by remember { mutableStateOf<Entry?>(null) }
    var settle by remember { mutableStateOf<Settle?>(null) }
    // Окно строки «Запланировано»: сама строка и новая ли она
    var planning by remember { mutableStateOf<Pair<Plan, Boolean>?>(null) }
    fun openPlan(plan: Plan?, mode: String) {
        val accountId = book.active.firstOrNull { it.kind == Kind.account }?.id
        if (accountId == null) { session.message = S.ec_app_add_account_first; return }
        // Новая строка: сразу «Каждый месяц» с сегодняшнего дня, как в вебе
        val today = LocalDate.now().toString()
        val row = plan ?: Plan(java.util.UUID.randomUUID().toString(), accountId,
            book.active.firstOrNull { it.kind == Kind.expense }?.id.orEmpty(), 0, mode = mode,
            repeat = Schedule("month", 1, anchor = today), date = today, time = book.planTime)
        planning = row to (plan == null)
        draft = row.sourceId.takeIf { id -> book.active.any { it.id == id } } ?: accountId
    }
    // «Записать» у напоминания: операция сегодня с полями строки, вместе с ней отмечается дата
    fun recordPlan(plan: Plan) {
        if (book.active.none { it.id == plan.sourceId } || book.active.none { it.id == plan.targetId }) {
            session.message = S.ec_errors_ledger_account_archived
            return
        }
        template = plan.entry(LocalDate.now().toString()).copy(id = java.util.UUID.randomUUID().toString())
        settle = Settle(plan.target, plan.id, plan.date)
        draft = plan.sourceId
    }
    // «Записать» у процентов и платежа из карточки счета: со счетом оплаты — окно платежа, без него — окно операции
    var paying by remember { mutableStateOf<InterestPlan?>(null) }
    fun recordInterest(row: InterestPlan) {
        val account = row.account
        val payer = row.payer ?: if (row.scheduled) lastAccount(book, account.currency, account.id) else null
        if (payer != null) { paying = row.copy(payer = payer); return }
        val debt = row.side == "debt"
        val source = if (debt) account.id else row.item?.id.orEmpty()
        val target = if (debt) row.item?.id.orEmpty() else (row.payout ?: account).id
        if (book.active.none { it.id == source } || book.active.none { it.id == target }) {
            session.message = S.ec_errors_ledger_account_archived
            return
        }
        template = Entry(source, target, row.interest, LocalDate.now().toString())
        settle = Settle("interest", account.id, row.date)
        draft = source
    }
    // «Напомнить о возврате» на экране долгов: напоминание через неделю с именем и суммой
    fun remindDebt(entry: Entry) {
        if (book.active.none { it.id == entry.sourceId } || book.active.none { it.id == entry.targetId }) {
            session.message = S.ec_app_add_account_first
            return
        }
        planning = Plan(java.util.UUID.randomUUID().toString(), entry.sourceId, entry.targetId, entry.amount, mode = "reminder",
            date = LocalDate.now().plusDays(7).toString(), time = book.planTime, who = entry.who, whoKind = entry.whoKind) to true
        draft = entry.sourceId
    }
    var assistant by remember { mutableStateOf(false) }
    fun add() {
        draft = book.active.firstOrNull { it.kind == Kind.account }?.id
        if (draft == null) session.message = S.ec_app_add_account_first
    }
    var resetting by rememberSaveable { mutableStateOf(false) }
    // Подстраница настроек: "" — главная страница настроек
    var page by rememberSaveable { mutableStateOf("") }
    // Главная: открытая папка, режим правки, плитка в пальцах
    val homePrefs = remember { session.getApplication<android.app.Application>().getSharedPreferences("app", android.content.Context.MODE_PRIVATE) }
    var fold by remember { mutableStateOf(homePrefs.getString("fold", null)?.let { runCatching { Kind.valueOf(it) }.getOrNull() }) }
    var editingHome by rememberSaveable { mutableStateOf(false) }
    var pair by remember { mutableStateOf<Pair<String, String>?>(null) }
    var request by remember { mutableStateOf<CatalogRequest?>(null) }
    var feedItem by rememberSaveable { mutableStateOf<String?>(null) }
    // Экран счета: кредит, карта с лимитом, вклад, вложения, долги. Счет ушел в архив — экран закрывается
    var accountId by rememberSaveable { mutableStateOf<String?>(null) }
    val opened = accountId?.let { id -> book.items.firstOrNull { it.id == id && !it.archived } }
    BackHandler(opened != null) { accountId = null }
    val splitName = stringResource(S.ec_acc_split_name)
    val drag = remember { HomeDrag() }
    var origin by remember { mutableStateOf(Offset.Zero) }
    val scroll = rememberSaveable(tab, saver = ScrollState.Saver) { ScrollState(0) }
    var viewport by remember { mutableStateOf(androidx.compose.ui.geometry.Rect.Zero) }
    fun go(target: String) {
        editingHome = target == "edit-home"
        when (target) {
            "home", "edit-home" -> tab = 0
            "feed" -> { feedItem = null; tab = 1 }
            "stats" -> tab = 3
            "assistant" -> assistant = true
            "add" -> add()
        }
    }
    // Плитку отпустили на другой: доход → счет, счет → расход или счет; в режиме правки — новое место в папке
    fun drop(from: Item, at: Offset) {
        val to = drag.under(at, from.id)?.let { id -> book.active.firstOrNull { it.id == id } } ?: return
        if (editingHome) {
            if (to.kind == from.kind) session.reorder(from.kind, moveTile(book.active.filter { it.kind == from.kind }.map { it.id }, from.id, to.id))
        } else if (dropPair(from, to)) {
            pair = from.id to to.id
            draft = from.id
        }
    }
    // Ведут плитку к краю — лента главной едет сама
    LaunchedEffect(drag.item != null) {
        while (drag.item != null) {
            val y = drag.point.y
            if (y > viewport.bottom - 90) scroll.scrollBy(14f) else if (y < viewport.top + 60) scroll.scrollBy(-14f)
            kotlinx.coroutines.delay(16)
        }
    }
    BackHandler(editingHome && tab == 0) { editingHome = false }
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
    Box(Modifier.fillMaxSize().background(Ink.accent).safeDrawingPadding().onGloballyPositioned { origin = it.boundsInRoot().topLeft }) {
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
            } else Row(verticalAlignment = Alignment.CenterVertically) {
                if (page.isNotEmpty()) IconButton({ page = settingsParent(page) }) {
                    Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, stringResource(S.ec_common_back), tint = Ink.accentFg)
                }
                Text(settingsTitle(page), Modifier.padding(if (page.isEmpty()) 20.dp else 8.dp), color = Ink.accentFg, fontSize = 22.sp,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }

            val background = when (tab) { 0 -> Ink.infoSoft; 1 -> Ink.accent; else -> Ink.surface }
            Column(Modifier.fillMaxSize().clip(RoundedCornerShape(topStart = 16.dp, topEnd = 20.dp))
                .background(background).onGloballyPositioned { viewport = it.boundsInRoot() }.verticalScroll(scroll)) {
                when (tab) {
                    0 -> if (book.items.isEmpty()) {
                        Button(session::applyBase, Modifier.padding(18.dp)) { Text(stringResource(S.ec_templates_apply) + " · " + stringResource(S.ec_templates_base_name)) }
                    } else {
                        if (editingHome) Row(Modifier.fillMaxWidth().background(Ink.accent).padding(horizontal = 12.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            Text(stringResource(S.ec_help_topic_edit_title), Modifier.weight(1f), color = Ink.accentFg)
                            Button({ editingHome = false }, colors = ButtonDefaults.buttonColors(Ink.accentFg, Ink.accent)) {
                                Text(stringResource(S.ec_common_done))
                            }
                        }
                        val editable = editingHome && !book.demo
                        Kind.entries.forEach { kind ->
                            Folder(kind, statement, fold, drag, editingHome, toggle = {
                                fold = if (fold == kind) null else kind
                                homePrefs.edit().putString("fold", fold?.name).apply()
                            }, select = { if (hasScreen(it)) accountId = it.id else { feedItem = it.id; tab = 1 } },
                                hold = { editingHome = true }, drop = ::drop,
                                edit = if (editable) { item -> request = CatalogRequest(item.kind, item) } else null,
                                remove = if (editable) { item -> request = CatalogRequest(item.kind, item, delete = true) } else null,
                                add = if (editable) { { request = CatalogRequest(kind, null) } } else null)
                        }
                        if (!book.demo) Catalog(session, book, request, sheetsOnly = true) { request = null }
                    }
                    1 -> {
                        // Как в вебе: наступившие напоминания — в ленте без отбора за период с сегодняшним днем
                        val today = LocalDate.now().toString()
                        if (feedItem == null && today in span.first.toString()..statement.end) {
                            ReminderCards(book, ::recordPlan, { session.skipPlan(it) }, ::recordInterest) { session.skipInterest(it) }
                        }
                        if (book.plannedInFeed) {
                            val until = LocalDate.now().plusMonths(1).toString()
                            fun shown(date: String) = date <= until && date in span.first.toString()..statement.end
                            // И проценты с платежами, которые запишутся сами, как plannedEntries в вебе
                            val interest = interestPlans(book, today).filter { it.mode == "operation" && it.date >= today && shown(it.date) }
                                .flatMap { row -> interestEntries(row).mapIndexed { index, (entry, _) -> entry.copy(id = "interest:${row.account.id}:$index") } }
                            val next = (book.plans.filter { shown(it.date) } + interest).sortedBy { it.date }
                            if (next.isNotEmpty()) Column(Modifier.background(Ink.surface)) { PlanRows(book, session, next) }
                        }
                        Feed(statement, locale, feedItem, { row ->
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
                    4 -> SettingsTab(session, book, page, { page = it }, ::go, ::openPlan) { resetting = true }
                }
                Spacer(Modifier.fillMaxWidth().height(122.dp).background(if (tab == 1) Ink.accent else Ink.surface))
            }
        }
        opened?.let { account ->
            AccountScreen(session, book, account, AccountActions(
                back = { accountId = null },
                edit = if (book.demo) null else { item, extend -> request = CatalogRequest(Kind.account, item, extend = extend) },
                feed = { feedItem = it; tab = 1; accountId = null },
                draft = { entry, row ->
                    // Окно операции открывается со стороны, которая есть: счета для денег может не быть
                    val first = listOf(entry.sourceId, entry.targetId).firstOrNull { id -> book.active.any { it.id == id } }
                    if (first == null) session.message = S.ec_app_add_account_first
                    else {
                        template = entry.copy(id = java.util.UUID.randomUUID().toString())
                        settle = row?.let { Settle("interest", it.account.id, it.date) }
                        draft = first
                    }
                },
                pay = { paying = it },
                remind = ::remindDebt,
                // Долг из «Долгов» в отдельный счет: займ на имя человека, деньги — со счета «Долги»
                split = if (book.demo) null else { debts, one ->
                    val view = (if (one.org) "org-" else "person-") + if (one.sum > 0) "lent" else "loan"
                    val terms = org.json.JSONObject().put("view", view).put("who", one.name).put("sum", kotlin.math.abs(one.sum))
                    request = CatalogRequest(Kind.account, null, draft = Item("", Kind.account, included = debts.included, currency = debts.currency,
                        name = splitName.replace("{{name}}", one.name), icon = if (one.org) "building" else "person", type = "loan",
                        terms = terms.toString()), moneyId = debts.id)
                },
            ))
        }
        Column(Modifier.align(Alignment.BottomCenter)) {
            session.toast?.let { Notice(it) { session.toast = null } }
            if (opened == null) Island(tab, Modifier) { if (it == 2) {
                if (book.useAssistant) assistant = true else add()
            } else {
                if (it == 4 && tab == 4) page = ""
                if (it != 0) editingHome = false
                if (it == 1 && tab != 1) feedItem = null
                tab = it
            } }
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
    if (assistant) Assistant(session, book, save, { target ->
        when (target) { "stats" -> tab = 3; "home" -> tab = 0; "feed" -> tab = 1; "archive", "memory" -> { page = if (target == "memory") "memory" else ""; tab = 4 } }
    }, { entry ->
        if (book.active.any { it.id == entry.sourceId } && book.active.any { it.id == entry.targetId }) { editing = entry; draft = entry.sourceId }
        else session.message = S.ec_errors_ledger_account_archived
    }) { assistant = false }
    drag.item?.let { item ->
        Box(Modifier.offset { (drag.point - origin - Offset(70f, 70f)).round() }.size(56.dp)) { Ghost(item, statement) }
    }
    draft?.let { initial ->
        val close = { draft = null; editing = null; pair = null; template = null; settle = null; planning = null }
        ModalBottomSheet(onDismissRequest = { if (!session.busy) close() }, sheetState = rememberModalBottomSheetState(true),
            containerColor = Ink.accent, dragHandle = null) {
            Composer(initial, editing, close, pair, template, settle, planning?.first, planning?.second == true,
                { change, text -> session.plan(change, text) { close() } }) { change ->
                session.mutate(change, save) {
                    show(span.reveal(LocalDate.parse(change.entry.date)))
                    if (tab == 4) tab = 0
                    close()
                }
            }
        }
    }
    paying?.let { row ->
        ModalBottomSheet(onDismissRequest = { if (!session.busy) paying = null }, sheetState = rememberModalBottomSheetState(true)) {
            PaymentSheet(book, row, { session.skipInterest(row) { paying = null } }, { paying = null }) { parts ->
                session.payInterest(row, parts) { paying = null }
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
            session.clearDemo()
            session.demo(seed)
            show(Span(LocalDate.now(), step))
            tab = 0
            resetting = false
        }) { Text(stringResource(S.ec_common_reset)) } }
    )
}

@Composable internal fun Amount(value: Long, color: Color, plus: Boolean = false, currency: String = LocalBook.current.currency) {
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun Feed(statement: Statement, locale: Locale, initialOnly: String?, remove: (Entry) -> Unit, edit: (Entry) -> Unit) {
    val items = statement.byId
    val book = LocalBook.current
    var query by remember { mutableStateOf("") }
    var type by remember { mutableIntStateOf(0) }
    // Окно «Поиск и фильтр»: тип, статья или счет, сумма от и до (Feed.tsx)
    var filters by remember { mutableStateOf(false) }
    var only by remember(initialOnly) { mutableStateOf(initialOnly) }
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
