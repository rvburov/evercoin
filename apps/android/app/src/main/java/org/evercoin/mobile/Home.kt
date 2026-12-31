package org.evercoin.mobile

import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitLongPressOrCancellation
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import org.evercoin.mobile.R.string as S

// Плитку держат и ведут на другую: доход → счет, счет → расход или другой счет — откроется новая операция.
// Подержать плитку секунду, не двигая, — режим правки: карандаш, крестик и перенос внутри папки
internal class HomeDrag {
    var item by mutableStateOf<Item?>(null)
    var point by mutableStateOf(Offset.Zero)
    val tiles = mutableMapOf<String, Rect>()
    fun under(point: Offset, except: String) = tiles.entries.firstOrNull { it.key != except && it.value.contains(point) }?.key
}

// Куда можно перетащить: как в вебе — доход на счет, счет на расход или счет
internal fun dropPair(from: Item, to: Item): Boolean = from.id != to.id && when (from.kind) {
    Kind.income -> to.kind == Kind.account
    Kind.account -> to.kind == Kind.expense || to.kind == Kind.account
    Kind.expense -> false
}

// Новое место плитки внутри папки
internal fun moveTile(ids: List<String>, from: String, to: String): List<String> {
    val index = ids.indexOf(to)
    if (from !in ids || index < 0) return ids
    return ids.filter { it != from }.toMutableList().apply { add(index, from) }
}

@Composable
internal fun Folder(kind: Kind, statement: Statement, fold: Kind?, drag: HomeDrag, editing: Boolean, toggle: () -> Unit,
                    select: (Item) -> Unit, hold: () -> Unit, drop: (Item, Offset) -> Unit, edit: ((Item) -> Unit)?,
                    remove: ((Item) -> Unit)?, add: (() -> Unit)?) {
    val (title, paper, ink) = when (kind) {
        Kind.income -> Triple(S.ec_home_incomes, Ink.infoSoft, Ink.incomeInk)
        Kind.account -> Triple(S.ec_home_accounts, Ink.warnSoft, Ink.accountInk)
        Kind.expense -> Triple(S.ec_home_expenses, Ink.surface, Ink.positiveInk)
    }
    val behind = when (kind) { Kind.income -> Ink.accent; Kind.account -> Ink.infoSoft; Kind.expense -> Ink.warnSoft }
    val folded = fold != null && fold != kind
    val tiles = LocalBook.current.active.filter { it.kind == kind }
    Box(Modifier.background(behind)) {
        Column(Modifier.fillMaxWidth().padding(top = 22.dp).clip(RoundedCornerShape(topEnd = 20.dp)).background(paper).padding(top = 12.dp)) {
            if (folded) Row(Modifier.horizontalScroll(rememberScrollState())) {
                tiles.forEach { Tile(it, statement, drag, editing, Modifier.width(84.dp), select, hold, drop, edit, remove) }
            } else tiles.chunked(4).forEach { group ->
                Row {
                    group.forEach { Tile(it, statement, drag, editing, Modifier.weight(1f), select, hold, drop, edit, remove) }
                    if (group.size < 4) Spacer(Modifier.weight((4 - group.size).toFloat()))
                }
            }
            if (editing && add != null) TextButton(add, Modifier.padding(horizontal = 8.dp)) {
                Text("+ " + stringResource(when (kind) {
                    Kind.income -> S.ec_home_add_income; Kind.account -> S.ec_home_add_account; Kind.expense -> S.ec_home_add_expense
                }))
            }
        }
        // Вкладка папки: открыть всю папку, нажать еще раз — вернуть все в ряд
        Text(stringResource(title), Modifier.background(paper, RoundedCornerShape(topStart = 12.dp, topEnd = 26.dp))
            .semantics { selected = fold == kind }.clickable(role = Role.Tab, onClick = toggle)
            .width(122.dp).padding(start = 25.dp, top = 5.dp, bottom = 5.dp), color = ink, fontSize = 12.sp)
    }
}

@Composable
private fun Tile(item: Item, statement: Statement, drag: HomeDrag, editing: Boolean, modifier: Modifier, select: (Item) -> Unit,
                 hold: () -> Unit, drop: (Item, Offset) -> Unit, edit: ((Item) -> Unit)?, remove: ((Item) -> Unit)?) {
    val shown = item.copy(plan = statement.span.plan(item.plan))
    val value = statement.value(shown)
    val book = LocalBook.current
    val wobble = if (editing) rememberInfiniteTransition("wobble").animateFloat(-1.5f, 1.5f,
        infiniteRepeatable(tween(140), RepeatMode.Reverse), "angle").value else 0f
    val lifted = drag.item?.id == item.id
    // Жест живет дольше одной перерисовки: режим правки и обработчики — всегда последние
    val editNow by rememberUpdatedState(editing)
    val holdNow by rememberUpdatedState(hold)
    val dropNow by rememberUpdatedState(drop)
    Box(modifier.onGloballyPositioned { drag.tiles[item.id] = it.boundsInRoot() }) {
        Column(Modifier.fillMaxWidth().rotate(wobble).alpha(if (lifted) .35f else 1f)
            .clickable(onClickLabel = label(item.id)) { if (editing) edit?.invoke(item) else select(item) }
            .pointerInput(item.id) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    val long = awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
                    val origin = drag.tiles[item.id]?.topLeft ?: Offset.Zero
                    var moving = false
                    var held = editNow
                    // Секунда от касания по времени событий: долгое нажатие уже прошло
                    var last = down.uptimeMillis + viewConfiguration.longPressTimeoutMillis
                    try {
                        while (true) {
                            val left = down.uptimeMillis + 1000 - last
                            val event = if (held || moving) awaitPointerEvent() else withTimeoutOrNull(maxOf(1L, left)) { awaitPointerEvent() }
                            if (event == null) { held = true; holdNow(); continue }
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            last = change.uptimeMillis
                            if (!change.pressed) {
                                change.consume()
                                if (moving) dropNow(item, origin + change.position)
                                break
                            }
                            if (!moving && (change.position - long.position).getDistance() > viewConfiguration.touchSlop) {
                                moving = true
                                drag.item = item
                            }
                            if (moving) { drag.point = origin + change.position; change.consume() }
                        }
                    } finally { drag.item = null }
                }
            }.padding(horizontal = 2.dp, vertical = 6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(label(item.id), fontSize = 11.sp, color = Ink.fg2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Orb(shown, value)
            Amount(value, when (item.kind) {
                Kind.account -> Ink.accountInk
                Kind.income -> Ink.incomeInk
                Kind.expense -> if (book.colorOver && value > shown.plan) Ink.expenseInk else Ink.positiveInk
            }, currency = statement.unit(shown))
            if (item.kind == Kind.account && item.currency != statement.currency) {
                convert(value, item.currency, statement.currency, statement.end, book.rates)?.let {
                    Text(money(it, currency = statement.currency), fontSize = 11.sp, color = Ink.fg3, maxLines = 1)
                }
            }
            if (shown.plan > 0) Text(money(shown.plan, currency = statement.currency), fontSize = 11.sp, color = Ink.fg3, maxLines = 1)
        }
        if (editing) {
            if (edit != null) SmallIcon(Icons.Outlined.Edit, stringResource(S.ec_assistant_edit) + " " + label(item.id), Alignment.TopStart) { edit(item) }
            if (remove != null) SmallIcon(Icons.Outlined.Close, stringResource(S.ec_common_delete) + " " + label(item.id), Alignment.TopEnd) { remove(item) }
        }
    }
}

@Composable private fun BoxScope.SmallIcon(icon: androidx.compose.ui.graphics.vector.ImageVector, name: String, at: Alignment, click: () -> Unit) {
    Icon(icon, name, Modifier.align(at).padding(2.dp).size(26.dp).shadow(3.dp, CircleShape).background(Ink.surface, CircleShape)
        .clickable(role = Role.Button, onClick = click).padding(5.dp), Ink.fg2)
}

// Плитка под пальцем, пока ее ведут
@Composable internal fun Ghost(item: Item, statement: Statement) {
    Orb(item.copy(plan = statement.span.plan(item.plan)), statement.value(item.copy(plan = statement.span.plan(item.plan))))
}

@Composable internal fun Orb(item: Item, value: Long) {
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
        Icon(painterResource(itemIcons[item.icon] ?: R.drawable.ic_item_money), null, Modifier.size(24.dp),
            if (item.kind == Kind.account) Ink.accountInk else Ink.accentFg)
    }
}
