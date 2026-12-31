package org.evercoin.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import org.evercoin.mobile.R.string as S
import org.json.JSONObject

internal fun Step.label() = when (this) {
    Step.day -> S.ec_period_step_day
    Step.week -> S.ec_period_step_week
    Step.month -> S.ec_period_step_month
    Step.year -> S.ec_period_step_year
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun Profile(session: MobileSession, data: JSONObject, close: () -> Unit) {
    val oldLogin = data.getString("login")
    var login by remember { mutableStateOf(oldLogin) }
    var name by remember { mutableStateOf(data.getString("name")) }
    var password by remember { mutableStateOf("") }
    var next by remember { mutableStateOf("") }
    var repeat by remember { mutableStateOf("") }
    var changing by remember { mutableStateOf(false) }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true)) {
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(S.ec_profile_title), style = MaterialTheme.typography.titleLarge)
            if (!changing) {
                OutlinedTextField(name, { name = it.take(200) }, Modifier.fillMaxWidth(), singleLine = true, label = { Text(stringResource(S.ec_mobile_profile_name)) })
                OutlinedTextField(login, { login = it.take(64) }, Modifier.fillMaxWidth(), singleLine = true, label = { Text(stringResource(S.ec_auth_login)) })
            }
            if (changing || login != oldLogin)
                Secret(password, { password = it }, S.ec_profile_current_password, session.busy)
            if (changing) {
                Secret(next, { next = it }, S.ec_auth_new_password, session.busy)
                Secret(repeat, { repeat = it }, S.ec_password_repeat, session.busy)
            } else TextButton({ changing = true; password = "" }) { Text(stringResource(S.ec_auth_change_password)) }
            Row {
                TextButton(close) { Text(stringResource(S.ec_common_cancel)) }
                Button({
                    session.fetch({ api ->
                        if (changing) api.password(password, next) else api.profile(name.trim(), login.trim(), oldLogin, password)
                    }) { close(); session.message = if (changing) S.ec_profile_password_changed else S.ec_profile_saved }
                }, enabled = if (changing) password.isNotEmpty() && next.isNotEmpty() && next == repeat
                    else name.isNotBlank() && login.isNotBlank() && (login == oldLogin || password.isNotEmpty())) {
                    Text(stringResource(S.ec_common_save))
                }
            }
        }
    }
}

@Composable internal fun PlanRows(book: Book, session: MobileSession, entries: List<Entry>) {
    var skip by remember { mutableStateOf<Entry?>(null) }
    if (entries.isEmpty()) Text(stringResource(S.ec_feed_empty), Modifier.padding(12.dp))
    entries.forEach { row ->
        val from = book.items.firstOrNull { it.id == row.sourceId }
        val target = book.items.firstOrNull { it.id == row.targetId }
        val unit = if (from?.kind == Kind.account) from.currency else target?.currency
        Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(row.date + " · " + label(row.sourceId) + " → " + label(row.targetId) + "\n" +
                money(row.amount, true, currency = unit ?: book.currency) + " " + row.note, Modifier.weight(1f), color = Ink.fg2)
            if (row.id in book.rules) TextButton({ skip = row }) { Text(stringResource(S.ec_plans_skip)) }
        }
    }
    skip?.let { row ->
        AlertDialog(onDismissRequest = { skip = null }, title = { Text(stringResource(S.ec_mobile_skip_confirm)) },
            text = { Text(row.date + " · " + label(row.sourceId) + " → " + label(row.targetId)) },
            confirmButton = { Button({ session.update({ api, current -> api.skip(current, row) }) { skip = null } }) {
                Text(stringResource(S.ec_plans_skip))
            } }, dismissButton = { TextButton({ skip = null }) { Text(stringResource(S.ec_common_cancel)) } })
    }
}
