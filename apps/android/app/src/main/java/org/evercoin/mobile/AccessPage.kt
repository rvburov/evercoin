package org.evercoin.mobile

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.json.JSONObject
import org.evercoin.mobile.R.string as S

// Настройки → «Доступ» для администратора, как страница access в Settings.tsx:
// участники и приглашения с сервера, после каждого изменения — список заново
@Composable internal fun AccessPage(session: MobileSession) {
    var people by remember { mutableStateOf<People?>(null) }
    var self by remember { mutableLongStateOf(0L) }
    var issued by remember { mutableStateOf<IssuedCode?>(null) }
    LaunchedEffect(Unit) {
        session.fetch({ api -> JSONObject(api.request("/me").body).getLong("id") to api.people() }) { (id, list) ->
            self = id
            people = list
        }
    }
    val revoked = stringResource(S.ec_access_revoked)
    val opened = stringResource(S.ec_access_opened)
    val closed = stringResource(S.ec_access_closed)
    val renamed = stringResource(S.ec_access_renamed)
    val renamedLogin = stringResource(S.ec_access_renamed_login)
    val deleted = stringResource(S.ec_access_deleted)
    fun told(action: AccessAction) = when (action) {
        is AccessAction.Revoke -> revoked.replace("{{name}}", action.invite.name)
        is AccessAction.Block -> (if (action.blocked) closed else opened).replace("{{name}}", action.member.name)
        is AccessAction.Rename -> if (action.login != action.member.login) renamedLogin.replace("{{login}}", action.login)
            else renamed.replace("{{name}}", action.name)
        is AccessAction.Remove -> deleted.replace("{{name}}", action.member.name)
        else -> null
    }
    people?.let { list ->
        AccessView(list, self, issued, { issued = null }) { action ->
            session.fetch({ api -> api.perform(action) to api.people() }) { (code, next) ->
                people = next
                issued = code
                told(action)?.let { session.toast = Toast(0, plain = it) }
            }
        }
    }
}

// Список и окна без сервера: act — что выполнить, issued — код, который показать один раз
@Composable internal fun AccessView(people: People, self: Long, issued: IssuedCode?, closeCode: () -> Unit, act: (AccessAction) -> Unit) {
    var sheet by remember { mutableStateOf("") }
    var member by remember { mutableStateOf<Member?>(null) }
    var invite by remember { mutableStateOf<Invite?>(null) }
    val close = { sheet = "" }
    val chosen = { next: Member -> member = next; sheet = "member" }
    Caption(stringResource(S.ec_access_members))
    Group {
        people.members.forEach { one ->
            val login = if (one.blocked) stringResource(S.ec_access_login_closed).replace("{{login}}", one.login) else one.login
            // Свои имя, логин и пароль — в «Профиль»
            Line(one.name, login, if (one.admin) stringResource(S.ec_access_admin) else "",
                click = if (one.id == self) null else ({ chosen(one) }))
        }
    }
    if (people.invites.isNotEmpty()) {
        Caption(stringResource(S.ec_access_invites))
        Group {
            people.invites.forEach { one ->
                Line(one.name, stringResource(S.ec_access_login_code).replace("{{login}}", one.login).replace("{{until}}", until(one.until)),
                    click = { invite = one; sheet = "invite-member" })
            }
        }
    }
    Group { Line(stringResource(S.ec_access_invite), click = { sheet = "invite" }) }
    Note(stringResource(S.ec_access_note))
    when (sheet) {
        "invite" -> InviteSheet(people, close) { close(); act(it) }
        "member" -> member?.let { one ->
            AccessSheet(close) {
                Text(one.name, fontSize = 20.sp)
                Text(stringResource(S.ec_auth_login) + " " + one.login + " · " +
                    stringResource(S.ec_access_since).replace("{{date}}", dayMonth(one.since)), color = Ink.fg2, fontSize = 13.sp)
                Group {
                    Line(stringResource(S.ec_access_rename), stringResource(S.ec_access_rename_hint), click = { sheet = "rename" })
                    Line(stringResource(S.ec_access_reset_code), stringResource(S.ec_access_reset_hint),
                        click = { close(); act(AccessAction.Reset(one)) })
                    Line(stringResource(if (one.blocked) S.ec_access_open else S.ec_access_close),
                        stringResource(if (one.blocked) S.ec_access_can_sign_in else S.ec_access_close_hint),
                        click = { close(); act(AccessAction.Block(one, !one.blocked)) })
                    Line(stringResource(S.ec_access_delete_member), danger = true, click = { sheet = "delete" })
                }
            }
        }
        "invite-member" -> invite?.let { one ->
            AccessSheet(close) {
                Text(one.name, fontSize = 20.sp)
                Text(stringResource(S.ec_auth_login) + " " + one.login + " · " +
                    stringResource(S.ec_access_invitation).replace("{{until}}", until(one.until)), color = Ink.fg2, fontSize = 13.sp)
                Group {
                    Line(stringResource(S.ec_access_new_invite_code), stringResource(S.ec_access_old_stops),
                        click = { close(); act(AccessAction.Renew(one)) })
                    Line(stringResource(S.ec_access_revoke), danger = true, click = { close(); act(AccessAction.Revoke(one)) })
                }
            }
        }
        "rename" -> member?.let { one -> RenameSheet(people, one, { sheet = "member" }) { close(); act(it) } }
        "delete" -> member?.let { one ->
            AlertDialog(onDismissRequest = close,
                title = { Text(stringResource(S.ec_access_delete_q).replace("{{name}}", one.name)) },
                text = { Text(stringResource(S.ec_access_delete_lead) + " " + one.login + " " + stringResource(S.ec_access_delete_rest)) },
                confirmButton = { TextButton({ close(); act(AccessAction.Remove(one)) }) {
                    Text(stringResource(S.ec_common_delete), color = Ink.expenseInk)
                } },
                dismissButton = { TextButton(close) { Text(stringResource(S.ec_common_cancel)) } })
        }
    }
    issued?.let { CodeSheet(it, closeCode) }
}

@Composable private fun until(date: String) = stringResource(S.ec_people_until).replace("{{date}}", dayMonth(date))

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun AccessSheet(close: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true)) {
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
    }
}

@Composable private fun SheetButtons(close: () -> Unit, label: String, enabled: Boolean = true, save: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(close, Modifier.weight(1f).heightIn(min = 48.dp)) { Text(stringResource(S.ec_common_cancel)) }
        Button(save, Modifier.weight(1f).heightIn(min = 48.dp), enabled = enabled) { Text(label) }
    }
}

// Логин: строчные латинские буквы, без исправлений клавиатуры; занятый — красным под полем
@Composable private fun LoginField(value: String, taken: Boolean, change: (String) -> Unit) {
    OutlinedTextField(value, { change(it.take(32)) }, Modifier.fillMaxWidth(), singleLine = true, isError = taken,
        label = { Text(stringResource(S.ec_auth_login)) }, placeholder = { Text(stringResource(S.ec_access_login_placeholder)) },
        supportingText = { Text(stringResource(if (taken) S.ec_errors_admin_login_taken else S.ec_access_login_hint)) },
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii))
}

@Composable private fun InviteSheet(people: People, close: () -> Unit, act: (AccessAction) -> Unit) {
    var name by remember { mutableStateOf("") }
    var login by remember { mutableStateOf("") }
    val clean = login.trim().lowercase()
    val taken = people.taken(clean)
    AccessSheet(close) {
        Text(stringResource(S.ec_access_invite), fontSize = 20.sp)
        OutlinedTextField(name, { name = it.take(60) }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text(stringResource(S.ec_access_name)) }, placeholder = { Text(stringResource(S.ec_access_name_placeholder)) })
        LoginField(login, taken) { login = it }
        Text(stringResource(S.ec_access_invite_note), color = Ink.fg2, fontSize = 13.sp)
        SheetButtons(close, stringResource(S.ec_access_create_code), cleanName(name).isNotEmpty() && loginOk(clean) && !taken) {
            act(AccessAction.Create(cleanName(name), clean))
        }
    }
}

@Composable private fun RenameSheet(people: People, member: Member, close: () -> Unit, act: (AccessAction) -> Unit) {
    var name by remember { mutableStateOf(member.name) }
    var login by remember { mutableStateOf(member.login) }
    val clean = login.trim().lowercase()
    val taken = people.taken(clean, except = member.login)
    val ok = cleanName(name).let { it.isNotEmpty() && it.length <= 60 } && loginOk(clean) && !taken
    AccessSheet(close) {
        Text(stringResource(S.ec_access_rename), fontSize = 20.sp)
        OutlinedTextField(name, { name = it.take(60) }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text(stringResource(S.ec_access_name)) })
        LoginField(login, taken) { login = it }
        Text(stringResource(S.ec_access_rename_note), color = Ink.fg2, fontSize = 13.sp)
        SheetButtons(close, stringResource(S.ec_common_save), ok) { act(AccessAction.Rename(member, cleanName(name), clean)) }
    }
}

// Код приглашения или сброса: показывается один раз, копируется вместе с логином и адресом
@Composable private fun CodeSheet(issued: IssuedCode, close: () -> Unit) {
    val context = LocalContext.current
    var copied by remember { mutableStateOf(false) }
    val message = stringResource(if (issued.invite) S.ec_access_invite_message else S.ec_access_reset_message)
        .replace("{{login}}", issued.login).replace("{{code}}", issued.code)
    AccessSheet(close) {
        Text(stringResource(if (issued.invite) S.ec_auth_invite_code else S.ec_access_reset_code), fontSize = 20.sp)
        Text(issued.name + " · " + stringResource(S.ec_access_login_word) + " " + issued.login, color = Ink.fg2)
        Text(issued.code, fontFamily = FontFamily.Monospace, fontSize = 28.sp, fontWeight = FontWeight.Medium)
        Text(if (issued.invite) stringResource(S.ec_access_valid7_until).replace("{{date}}", dayMonth(issued.until))
            else stringResource(S.ec_access_valid24), color = Ink.fg2, fontSize = 13.sp)
        OutlinedButton({ copy(context, message, true); copied = true }, Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
            Text(stringResource(S.ec_access_copy))
        }
        if (copied) Text(stringResource(S.ec_access_copied), color = Ink.positiveInk, fontSize = 13.sp)
        Text(stringResource(if (issued.invite) S.ec_access_pass_invite else S.ec_access_pass_reset) + " " + stringResource(S.ec_access_once),
            color = Ink.fg2, fontSize = 13.sp)
        Button(close, Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(stringResource(S.ec_common_done)) }
    }
}

// ---------- расход помощника на ключах администратора, как AccountAi в Settings.tsx ----------

@Composable private fun english() = stringResource(S.ec_mobile_lang) == "en"

// «Декабрь»; next — «1 января», с какого дня снова работает исчерпанный лимит
@Composable private fun monthName(date: LocalDate = LocalDate.now()): String {
    val locale = Locale.forLanguageTag(stringResource(S.ec_mobile_lang))
    return date.format(DateTimeFormatter.ofPattern("LLLL", locale)).replaceFirstChar { it.titlecase(locale) }
}
@Composable private fun nextMonth() = dayMonth(LocalDate.now().withDayOfMonth(1).plusMonths(1).toString())

@Composable private fun tokensText(count: Long) =
    if (count >= 1000) stringResource(S.ec_ai_thousand_tokens).replace("{{count}}", Math.round(count / 1000.0).toString())
    else plural("ai.tokensCount", count.toInt())
@Composable private fun usageText(usage: AiUsage) = tokensText(usage.used) + " · " + plural("ai.requestsCount", usage.requests.toInt())

// Участник: свой ключ закрыт, открыт или открыт с лимитом. Ключи администратора для него — в окне по нажатию
@Composable internal fun TeamSpend(team: List<AiPerson>, busy: Boolean, save: (AiPerson, Boolean, Long) -> Unit) {
    var who by remember { mutableStateOf<AiPerson?>(null) }
    val en = english()
    val total = AiUsage(team.sumOf { it.month.costMicro }, team.sumOf { it.month.used }, team.sumOf { it.month.requests })
    Caption(stringResource(S.ec_ai_spend_on_your_keys))
    Group {
        Line(stringResource(S.ec_ai_all_members).replace("{{month}}", monthName()), usageText(total), usd(centsOf(total.costMicro), en))
        team.forEach { person ->
            val limit = centsOf(person.limitMicro)
            val status = if (!person.open) stringResource(S.ec_ai_keys_closed)
                else tokensText(person.month.used) + " · " + if (limit > 0) stringResource(S.ec_ai_limit_value).replace("{{sum}}", usd(limit, en, true))
                    else stringResource(S.ec_ai_no_limit_lower)
            Line(person.name + if (person.admin) " · " + stringResource(S.ec_ai_you) else "", status,
                if (person.open) usd(centsOf(person.month.costMicro), en) else "—",
                click = if (person.admin) null else ({ who = person }))
        }
    }
    Note(stringResource(S.ec_ai_price_note))
    who?.let { person -> LimitSheet(person, busy, { who = null }) { open, limit -> who = null; save(person, open, limit) } }
}

@Composable private fun LimitSheet(person: AiPerson, busy: Boolean, close: () -> Unit, save: (Boolean, Long) -> Unit) {
    var open by remember { mutableStateOf(person.open) }
    var limit by remember { mutableLongStateOf(centsOf(person.limitMicro)) }
    val en = english()
    val cost = centsOf(person.month.costMicro)
    val full = open && limit > 0 && cost >= limit
    val whose = stringResource(S.ec_ai_the_assistant)
    val next = nextMonth()
    val note = when {
        !open -> stringResource(S.ec_ai_note_closed).replace("{{whose}}", whose)
        full -> stringResource(S.ec_ai_note_full).replace("{{whose}}", whose).replace("{{date}}", next)
        limit > 0 -> stringResource(S.ec_ai_note_limit).replace("{{whose}}", whose).replace("{{date}}", next)
        else -> stringResource(S.ec_ai_no_limit_hint)
    }
    AccessSheet(close) {
        Text(person.name, fontSize = 20.sp)
        Group {
            Toggle(stringResource(S.ec_ai_your_keys), stringResource(if (open) S.ec_ai_on_your_keys else S.ec_ai_closed), open) { open = it }
        }
        Text(stringResource(S.ec_ai_monthly_limit), color = Ink.fg2, fontSize = 13.sp)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            AI_LIMITS.forEach { value ->
                FilterChip(value == limit, { limit = value }, enabled = open,
                    label = { Text(if (value > 0) usd(value, en, true) else stringResource(S.ec_ai_no_limit)) })
            }
        }
        Text(monthName(), color = Ink.fg2, fontSize = 13.sp)
        Group {
            Line(stringResource(S.ec_fact_spent), value = usd(cost, en) +
                if (limit > 0) " " + stringResource(S.ec_stats_of_plan).replace("{{plan}}", usd(limit, en, true)) else "")
            Line(stringResource(S.ec_ai_tokens), value = tokensText(person.month.used))
            Line(stringResource(S.ec_ai_requests), value = person.month.requests.toString())
            Line(monthName(LocalDate.now().minusMonths(1)),
                value = usd(centsOf(person.previous.costMicro), en) + " · " + tokensText(person.previous.used))
        }
        Text(note, color = if (full) Ink.expenseInk else Ink.fg2, fontSize = 13.sp)
        SheetButtons(close, stringResource(S.ec_common_save), !busy) { save(open, limit * 10_000) }
    }
}

// Участник: открыты ли ему ключи администратора, сколько потрачено и какой лимит
@Composable internal fun SharedKeys(admin: JSONObject) {
    val en = english()
    val open = admin.optBoolean("open")
    val limit = centsOf(admin.optLong("limitMicro"))
    val spent = admin.optJSONObject("spent")
    val usage = AiUsage(spent?.optLong("costMicro") ?: 0, spent?.optLong("tokens") ?: 0, spent?.optLong("requests") ?: 0)
    val month = monthName().let { if (en) it else it.lowercase() }
    Caption(stringResource(S.ec_ai_admin_keys))
    Group {
        val status = stringResource(when {
            !open -> S.ec_ai_closed_own_only
            admin.optBoolean("available") -> S.ec_ai_open_month
            else -> S.ec_ai_open_no_ai
        }).replace("{{month}}", month)
        if (open) {
            val cost = centsOf(usage.costMicro)
            Line(status, usageText(usage), usd(cost, en) + " " + if (limit > 0)
                stringResource(S.ec_stats_of_plan).replace("{{plan}}", usd(limit, en, true)) else stringResource(S.ec_ai_no_limit_lower))
            if (limit > 0) LinearProgressIndicator({ (cost.toFloat() / limit).coerceIn(0f, 1f) },
                Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp))
        } else Line(status)
    }
    Note(stringResource(S.ec_ai_own_key_first).replace("{{date}}", nextMonth()))
}
