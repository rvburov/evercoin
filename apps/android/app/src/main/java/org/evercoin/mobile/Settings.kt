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

@Composable
internal fun AccountTools(session: MobileSession, book: Book, assistant: () -> Unit, add: () -> Unit) {
    var profile by remember { mutableStateOf<JSONObject?>(null) }
    var templates by remember { mutableStateOf(false) }
    var chosen by remember { mutableStateOf<String?>(null) }
    var export by remember { mutableStateOf(false) }
    TextButton({ session.fetch({ JSONObject(it.request("/me").body) }) { profile = it } }) { Text(stringResource(S.ec_profile_title)) }
    profile?.let { Profile(session, it) { profile = null } }
    UpdatePanel(session)
    TextButton(assistant) { Text(stringResource(S.ec_nav_assistant)) }
    TextButton(add) { Text(stringResource(S.ec_nav_add_operation)) }
    fun toggle(key: String, value: Any) = session.update({ api, _ ->
        api.request("/me/settings", "PATCH", JSONObject().put(key, value))
    }) {}
    Text(stringResource(S.ec_settings_period), Modifier.padding(horizontal = 12.dp))
    Row {
        for (step in listOf(Step.week, Step.month, Step.year)) {
            FilterChip(book.defaultStep == step, { toggle("period", step.name) },
                label = { Text(stringResource(step.label())) }, modifier = Modifier.padding(horizontal = 4.dp))
        }
    }
    Preference(S.ec_settings_center_assistant, book.useAssistant) { toggle("center", if (it) "assistant" else "add") }
    Preference(S.ec_plans_in_feed, book.plannedInFeed) { toggle("plannedInFeed", it) }
    Preference(S.ec_settings_color_over, book.colorOver) { toggle("colorOverspend", it) }
    TextButton({ templates = !templates }) { Text(stringResource(S.ec_settings_templates)) }
    if (templates) {
        val options = listOf("base" to S.ec_templates_base_name, "family" to S.ec_templates_family_name,
            "student" to S.ec_templates_student_name, "business" to S.ec_templates_business_name, "full" to S.ec_templates_full_name)
        for ((id, name) in options) TextButton({ chosen = id }, Modifier.padding(start = 16.dp)) { Text(stringResource(name)) }
        chosen?.let { key ->
            AlertDialog(onDismissRequest = { chosen = null },
                title = { Text(stringResource(options.first { it.first == key }.second)) },
                text = { Text(stringResource(S.ec_templates_apply_note)) },
                confirmButton = { Button({ session.update({ api, value -> api.template(value, key) }) { chosen = null; templates = false } }) {
                    Text(stringResource(S.ec_templates_apply))
                } }, dismissButton = { TextButton({ chosen = null }) { Text(stringResource(S.ec_common_cancel)) } })
        }
    }
    TextButton({ export = !export }) { Text(stringResource(S.ec_app_export)) }
    if (export) {
        ExportButton(session, book, "csv", S.ec_app_export_csv)
        ExportButton(session, book, "json", S.ec_app_export_json)
    }
}

@Composable private fun Preference(label: Int, value: Boolean, change: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(label), Modifier.weight(1f))
        Switch(value, change)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun Profile(session: MobileSession, data: JSONObject, close: () -> Unit) {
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
