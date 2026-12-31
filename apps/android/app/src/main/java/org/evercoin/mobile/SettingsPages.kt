package org.evercoin.mobile

import android.app.Activity
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.*
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import org.evercoin.mobile.R.string as S
import org.json.JSONObject

// Строки настроек, как в вебе: группа на светлой подложке, строка — название, подпись и значение справа
@Composable internal fun Caption(text: String) {
    Text(text, Modifier.padding(start = 26.dp, top = 18.dp, bottom = 6.dp), color = Ink.fg2, fontSize = 13.sp)
}

@Composable internal fun Group(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.padding(horizontal = 12.dp, vertical = 4.dp).fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Ink.surface2),
        content = content)
}

@Composable internal fun Line(label: String, hint: String = "", value: String = "", danger: Boolean = false,
                              enabled: Boolean = true, click: (() -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp)
        .then(if (click != null) Modifier.clickable(enabled = enabled, role = Role.Button, onClick = click) else Modifier)
        .padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(label, color = if (danger) Ink.expenseInk else if (enabled) Ink.fg else Ink.fg3)
            if (hint.isNotEmpty()) Text(hint, color = Ink.fg2, fontSize = 13.sp)
        }
        if (value.isNotEmpty()) Text(value, Modifier.padding(start = 8.dp).widthIn(max = 180.dp), color = Ink.fg2, fontSize = 14.sp,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (click != null && !danger) Text("›", Modifier.padding(start = 8.dp), color = Ink.fg3, fontSize = 20.sp)
    }
}

@Composable internal fun Toggle(label: String, hint: String, value: Boolean, enabled: Boolean = true, change: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).toggleable(value = value, enabled = enabled, role = Role.Switch, onValueChange = change)
        .padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(label, color = if (enabled) Ink.fg else Ink.fg3)
            if (hint.isNotEmpty()) Text(hint, color = Ink.fg2, fontSize = 13.sp)
        }
        Switch(value, null, enabled = enabled)
    }
}

@Composable internal fun Choice(label: String, hint: String, on: Boolean, choose: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).selectable(on, role = Role.RadioButton, onClick = choose)
        .padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(label)
            if (hint.isNotEmpty()) Text(hint, color = Ink.fg2, fontSize = 13.sp)
        }
        RadioButton(on, null)
    }
}

@Composable internal fun Note(text: String) {
    Text(text, Modifier.padding(horizontal = 26.dp, vertical = 6.dp), color = Ink.fg2, fontSize = 13.sp)
}

// Куда ведет «Назад» с подстраницы настроек
internal fun settingsParent(page: String) = when {
    page.startsWith("pin") -> "passcode"
    page.startsWith("sms:") -> "sms"
    page in listOf("connect", "memory", "sms") || page.startsWith("connect:") || page.startsWith("key:") -> "assistant"
    else -> ""
}

@Composable internal fun settingsTitle(page: String): String = when {
    page == "" -> stringResource(S.ec_nav_settings)
    page == "assistant" -> stringResource(S.ec_nav_assistant)
    page.startsWith("connect") -> stringResource(S.ec_ai_connect_title)
    page.startsWith("key:") -> providerName(page.removePrefix("key:"))
    page == "memory" -> stringResource(S.ec_memory_all)
    page == "sms" -> stringResource(S.ec_sms_title)
    page == "sms:ios" -> stringResource(S.ec_sms_ios_title)
    page == "sms:droid" -> stringResource(S.ec_sms_droid_title)
    page == "help" -> stringResource(S.ec_help_title)
    page == "passcode" -> stringResource(S.ec_settings_passcode_title)
    page == "pin" -> stringResource(S.ec_passcode_set_button)
    page == "pin-change" -> stringResource(S.ec_passcode_change)
    page == "recurring" -> stringResource(S.ec_plans_all)
    page == "access" -> stringResource(S.ec_access_title)
    else -> stringResource(S.ec_nav_settings)
}

internal fun providerName(id: String) = when (id) {
    "deepseek" -> "DeepSeek"; "openai" -> "ChatGPT"; "anthropic" -> "Claude"; "google" -> "Gemini"; else -> id
}

private fun providerWhere(id: String) = when (id) {
    "deepseek" -> S.ec_ai_where_deepseek; "openai" -> S.ec_ai_where_openai
    "anthropic" -> S.ec_ai_where_anthropic; else -> S.ec_ai_where_google
}

internal fun languageOf(context: Context): String? =
    context.getSharedPreferences("app", Context.MODE_PRIVATE).getString("language", null)

// Выбранный в приложении язык поверх языка системы
internal fun Context.localized(): Context {
    val language = languageOf(this) ?: return this
    val config = android.content.res.Configuration(resources.configuration)
    config.setLocale(Locale.forLanguageTag(language))
    return createConfigurationContext(config)
}

internal fun copy(context: Context, text: String, secret: Boolean) {
    val clip = ClipData.newPlainText("Evercoin", text)
    if (secret && Build.VERSION.SDK_INT >= 33)
        clip.description.extras = PersistableBundle().apply { putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true) }
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(clip)
}

@Composable
internal fun SettingsTab(session: MobileSession, book: Book, page: String, open: (String) -> Unit, go: (String) -> Unit,
                         plan: (Plan?, String) -> Unit = { _, _ -> }, reset: () -> Unit) {
    BackHandler(page.isNotEmpty()) { open(settingsParent(page)) }
    when {
        page == "" -> SettingsHome(session, book, open, go, reset)
        page == "assistant" -> AssistantPage(session, book, open)
        page.startsWith("connect") -> ConnectPage(session, page.substringAfter(':', "")) { open("assistant") }
        page.startsWith("key:") -> KeyPage(session, page.removePrefix("key:"), open)
        page == "memory" -> MemoryPage(session, book)
        page == "access" -> AccessPage(session)
        page == "sms" -> SmsPage(session, open)
        page.startsWith("sms:") -> SmsGuide(page.removePrefix("sms:"))
        page == "help" -> HelpPage(book, go, open)
        page == "passcode" -> PasscodePage(session, open)
        page.startsWith("pin") -> PinPage(session, page == "pin-change") { open("passcode") }
        page == "recurring" -> {
            // Проценты и платеж открывают свой счет — там их условия
            var account by remember { mutableStateOf<CatalogRequest?>(null) }
            PlanPage(book, plan) { account = CatalogRequest(Kind.account, it) }
            if (!book.demo) Catalog(session, book, account, sheetsOnly = true) { account = null }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SettingsHome(session: MobileSession, book: Book, open: (String) -> Unit, go: (String) -> Unit, reset: () -> Unit) {
    val context = LocalContext.current
    var profile by remember { mutableStateOf<JSONObject?>(null) }
    // Администратору — строка «Доступ»: участники, приглашения и коды
    var admin by remember { mutableStateOf(false) }
    if (!book.demo) LaunchedEffect(Unit) { admin = session.isAdmin() }
    var templates by remember { mutableStateOf(false) }
    var chosen by remember { mutableStateOf<String?>(null) }
    var export by remember { mutableStateOf(false) }
    var language by remember { mutableStateOf(false) }
    var start by remember { mutableStateOf(false) }
    var time by remember { mutableStateOf(false) }
    val locale = Locale.forLanguageTag(stringResource(S.ec_mobile_lang))
    Text(book.name, Modifier.padding(start = 20.dp, top = 16.dp), fontSize = 22.sp, fontWeight = FontWeight.Medium)
    if (!book.demo) Group {
        Line(stringResource(S.ec_profile_title), click = { session.fetch({ JSONObject(it.request("/me").body) }) { profile = it } })
        if (admin) Line(stringResource(S.ec_access_title), stringResource(S.ec_access_summary), click = { open("access") })
        UpdatePanel(session)
    }
    profile?.let { Profile(session, it) { profile = null } }
    Group {
        Line(stringResource(S.ec_nav_assistant), value = stringResource(if (book.useAssistant) S.ec_common_on_one else S.ec_settings_assistant_off),
            click = { open("assistant") })
        Line(stringResource(S.ec_settings_edit_home), click = { go("edit-home") })
        if (!book.demo) {
            Line(stringResource(S.ec_settings_templates), stringResource(S.ec_settings_templates_hint), click = { templates = !templates })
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
            Catalog(session, book)
        }
    }
    if (!book.demo) {
        Caption(stringResource(S.ec_settings_recurring))
        Group {
            Line(stringResource(S.ec_plans_all), value = book.planned.size.toString(), click = { open("recurring") })
            // В это время операции запишутся сами, а напоминания придут уведомлением
            Line(stringResource(S.ec_settings_default_time), stringResource(S.ec_settings_repeats_at).replace("{{time}}", book.planTime),
                book.planTime, click = { time = true })
        }
    }
    if (time) {
        val (hour, minute) = book.planTime.split(":").map { it.toIntOrNull() ?: 0 }.let { it.getOrElse(0) { 9 } to it.getOrElse(1) { 0 } }
        val state = rememberTimePickerState(hour, minute, is24Hour = true)
        AlertDialog(onDismissRequest = { time = false }, title = { Text(stringResource(S.ec_settings_repeat_time)) },
            text = { TimePicker(state) },
            confirmButton = { Button({
                session.preference("repeatTime", "%02d:%02d".format(state.hour, state.minute)) { time = false }
            }) { Text(stringResource(S.ec_common_save)) } },
            dismissButton = { TextButton({ time = false }) { Text(stringResource(S.ec_common_cancel)) } })
    }
    Caption(stringResource(S.ec_settings_main))
    Group {
        Line(stringResource(S.ec_settings_language), value = if (stringResource(S.ec_mobile_lang) == "en") "English" else "Русский",
            click = { language = true })
        Line(stringResource(S.ec_settings_passcode_title),
            value = stringResource(if (session.lock.has(session.lockScope)) S.ec_common_on_one else S.ec_passcode_not_set),
            click = { open("passcode") })
        if (!book.demo) {
            Line(stringResource(S.ec_app_export), click = { export = !export })
            if (export) {
                ExportButton(session, book, "csv", S.ec_app_export_csv)
                ExportButton(session, book, "json", S.ec_app_export_json)
            }
        }
    }
    Caption(stringResource(S.ec_settings_period))
    Group {
        Row(Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
            for (step in listOf(Step.week, Step.month, Step.year)) {
                FilterChip(book.defaultStep == step, { session.preference("period", step.name) },
                    label = { Text(stringResource(step.label())) }, modifier = Modifier.padding(horizontal = 4.dp))
            }
        }
        val first = runCatching { LocalDate.parse(book.prefs.startDate) }.getOrNull()
        Line(stringResource(S.ec_settings_start), stringResource(S.ec_settings_start_caption),
            first?.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale)).orEmpty(), click = { start = true })
    }
    Caption(stringResource(S.ec_settings_look))
    Group {
        Toggle(stringResource(S.ec_settings_color_over), stringResource(S.ec_settings_color_over_hint), book.colorOver) {
            session.preference("colorOverspend", it)
        }
        Toggle(stringResource(S.ec_plans_in_feed), "", book.plannedInFeed) { session.preference("plannedInFeed", it) }
    }
    Caption(stringResource(S.ec_settings_support))
    Group {
        Line(stringResource(S.ec_help_title), stringResource(S.ec_settings_how_to), click = { open("help") })
        if (!book.demo) Line(stringResource(S.ec_settings_sync), click = session::refresh)
    }
    Group {
        if (book.demo) Line(stringResource(S.ec_settings_restore_demo), click = reset)
        Line(stringResource(if (book.demo) S.ec_settings_exit_demo else S.ec_lock_sign_out), danger = true, click = session::logout)
    }
    Caption(stringResource(S.ec_mobile_channel))
    Note("Evercoin " + BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + ") · " + stringResource(when (BuildConfig.BUILD_TYPE) {
        "release" -> S.ec_mobile_direct
        "play" -> S.ec_mobile_store
        else -> S.ec_mobile_debug
    }))
    if (language) ModalBottomSheet(onDismissRequest = { language = false }, containerColor = Ink.surface) {
        Text(stringResource(S.ec_settings_language), Modifier.padding(horizontal = 20.dp), fontSize = 20.sp)
        val current = stringResource(S.ec_mobile_lang)
        Group {
            for ((id, name, hint) in listOf(Triple("ru", "Русский", "Russian"), Triple("en", "English", "English"))) {
                Choice(name, hint, current == id) {
                    language = false
                    if (current != id) {
                        context.getSharedPreferences("app", Context.MODE_PRIVATE).edit().putString("language", id).commit()
                        session.preference("language", id) { (context as? Activity)?.recreate() }
                    }
                }
            }
        }
        Spacer(Modifier.height(24.dp))
    }
    if (start) {
        val state = rememberDatePickerState(runCatching { LocalDate.parse(book.prefs.startDate) }.getOrDefault(LocalDate.now())
            .atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
        DatePickerDialog(onDismissRequest = { start = false }, confirmButton = {
            TextButton({
                state.selectedDateMillis?.let { millis ->
                    val day = Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate()
                    if (!day.isAfter(LocalDate.now())) session.preference("startDate", day.toString())
                }
                start = false
            }) { Text(stringResource(S.ec_common_save)) }
        }, dismissButton = { TextButton({ start = false }) { Text(stringResource(S.ec_common_cancel)) } }) {
            DatePicker(state, title = { Text(stringResource(S.ec_settings_start), Modifier.padding(start = 24.dp, top = 16.dp)) })
        }
    }
}

private val confirmLabels = mapOf(
    "record" to S.ec_settings_confirm_record, "editOne" to S.ec_settings_confirm_edit_one, "editMany" to S.ec_settings_confirm_edit_many,
    "deleteOps" to S.ec_settings_confirm_delete_ops, "itemNew" to S.ec_settings_confirm_item_new, "itemEdit" to S.ec_settings_confirm_item_edit,
    "itemDelete" to S.ec_settings_confirm_item_delete, "tagEdit" to S.ec_settings_confirm_tag_edit, "tagMerge" to S.ec_settings_confirm_tag_merge,
    "repeat" to S.ec_settings_confirm_repeat, "settings" to S.ec_settings_confirm_settings, "template" to S.ec_settings_confirm_template,
)
// Как DEFAULT_CONFIRM в вебе
private val confirmDefaults = setOf("editOne", "editMany", "deleteOps", "itemDelete", "tagMerge", "template")

// Настройки → «Помощник»: кнопка в центре, запись, подтверждения, ключи ИИ, память, импорт SMS
@Composable
private fun AssistantPage(session: MobileSession, book: Book, open: (String) -> Unit) {
    var status by remember { mutableStateOf<JSONObject?>(null) }
    // У администратора еще расход на его ключах по людям: у него поля admin в ответе нет
    var team by remember { mutableStateOf<List<AiPerson>?>(null) }
    if (!book.demo) LaunchedEffect(Unit) {
        session.fetch({ api -> api.ai().let { it to if (it.isNull("admin")) api.team() else null } }) { (ai, people) ->
            status = ai
            team = people
        }
    }
    Caption(stringResource(S.ec_settings_center_button))
    Group {
        Choice(stringResource(S.ec_settings_center_assistant), stringResource(S.ec_settings_center_assistant_hint), book.useAssistant) {
            session.preference("center", "assistant")
        }
        Choice(stringResource(S.ec_app_center_add), stringResource(S.ec_settings_center_add_hint), !book.useAssistant) {
            session.preference("center", "add")
        }
    }
    if (!book.demo) Group {
        Toggle(stringResource(S.ec_settings_voice_on_open),
            stringResource(if (book.prefs.voiceOnOpen) S.ec_settings_voice_on_open_on else S.ec_settings_voice_on_open_off), book.prefs.voiceOnOpen) {
            session.preference("voiceOnOpen", it)
        }
    }
    status?.let { ai ->
        Caption(stringResource(S.ec_ai_for_assistant))
        Group {
            val keys = ai.optJSONArray("keys").records()
            keys.forEach { key ->
                val provider = key.text("provider")
                Line(providerName(provider), value = stringResource(S.ec_ai_model_key).replace("{{model}}", key.text("model"))
                    .replace("{{tail}}", key.text("tail")), click = { open("key:$provider") })
            }
            if (keys.isEmpty()) Line(stringResource(if (ai.text("source") == "admin") S.ec_ai_admin_key else S.ec_settings_need_key),
                value = ai.optJSONObject("active")?.text("model").orEmpty())
            Line(stringResource(if (keys.isEmpty()) S.ec_ai_connect_key else S.ec_ai_connect_service), stringResource(S.ec_ai_own_key_hint),
                click = { open("connect") })
        }
        ai.optJSONObject("admin")?.let { SharedKeys(it) }
    }
    team?.let { people ->
        val saved = stringResource(S.ec_common_saved)
        val shut = stringResource(S.ec_ai_closed_for)
        TeamSpend(people, session.busy) { person, open, limit ->
            session.fetch({ api -> api.aiAccess(person.userId, open, limit); api.team() }) {
                team = it
                session.toast = Toast(0, plain = if (open) saved else shut.replace("{{name}}", person.name))
            }
        }
    }
    Caption(stringResource(S.ec_settings_confirm_caption))
    Group {
        val values = CONFIRM_KEYS.associateWith { key -> key in CONFIRM_REQUIRED || (book.prefs.confirm[key] ?: (key in confirmDefaults)) }
        CONFIRM_KEYS.forEach { key ->
            val required = key in CONFIRM_REQUIRED
            Toggle(stringResource(confirmLabels.getValue(key)), when {
                required -> stringResource(S.ec_settings_confirm_required)
                key == "record" -> stringResource(S.ec_settings_confirm_record_hint)
                else -> ""
            }, values.getValue(key), enabled = !required) { on -> session.preference("confirm", JSONObject(values + (key to on))) }
        }
    }
    Note(stringResource(S.ec_settings_confirm_hint))
    Caption(stringResource(S.ec_memory_caption))
    Group {
        Toggle(stringResource(S.ec_memory_cards), stringResource(S.ec_memory_cards_hint), book.prefs.memoryCards) {
            session.preference("memoryCards", it)
        }
        Line(stringResource(S.ec_memory_all), stringResource(S.ec_memory_all_hint), book.memories.size.toString(), click = { open("memory") })
    }
    Note(stringResource(S.ec_memory_note))
    if (!book.demo) {
        Caption(stringResource(S.ec_sms_caption))
        Group { Line(stringResource(S.ec_sms_title), stringResource(S.ec_sms_row_hint), click = { open("sms") }) }
    }
}

// Подключенный ключ: модель, смена ключа, отключение
@Composable
private fun KeyPage(session: MobileSession, provider: String, open: (String) -> Unit) {
    var models by remember { mutableStateOf<JSONObject?>(null) }
    var drop by remember { mutableStateOf(false) }
    val name = providerName(provider)
    val saved = stringResource(S.ec_ai_model_saved)
    val gone = stringResource(S.ec_ai_disconnected).replace("{{name}}", name)
    LaunchedEffect(provider) { session.fetch({ it.aiModels(provider) }) { models = it } }
    Group {
        Line(stringResource(S.ec_ai_change_key), click = { open("connect:$provider") })
        Line(stringResource(S.ec_ai_disconnect).replace("{{name}}", name), danger = true, click = { drop = true })
    }
    models?.let { data ->
        Caption(stringResource(S.ec_ai_change_model))
        Note(stringResource(S.ec_ai_model_lead).replace("{{name}}", name))
        Group {
            val list = data.strings("models")
            if (list.isEmpty()) Line(stringResource(S.ec_ai_no_models))
            list.forEach { model ->
                Choice(model, "", model == data.text("model")) {
                    session.fetch({ it.aiModel(provider, model) }) {
                        models = JSONObject(data.toString()).put("model", model)
                        session.toast = Toast(S.ec_common_saved, saved.replace("{{model}}", model))
                    }
                }
            }
        }
    }
    if (drop) AlertDialog(onDismissRequest = { drop = false }, title = { Text(stringResource(S.ec_ai_disconnect).replace("{{name}}", name)) },
        confirmButton = { TextButton({
            drop = false
            session.fetch({ it.aiRemove(provider) }) { session.toast = Toast(S.ec_common_saved, gone); open("assistant") }
        }) { Text(stringResource(S.ec_common_delete), color = Ink.expenseInk) } },
        dismissButton = { TextButton({ drop = false }) { Text(stringResource(S.ec_common_cancel)) } })
}

// «Подключить ИИ»: сервис, ключ, проверка у сервиса, модель
@Composable
private fun ConnectPage(session: MobileSession, preset: String, done: () -> Unit) {
    val context = LocalContext.current
    var provider by remember { mutableStateOf(preset.ifEmpty { "deepseek" }) }
    var key by remember { mutableStateOf("") }
    var models by remember { mutableStateOf<List<String>?>(null) }
    var model by remember { mutableStateOf("") }
    val works = stringResource(S.ec_ai_works).replace("{{name}}", providerName(provider))
    Caption(stringResource(S.ec_ai_service))
    Group {
        for (id in AI_PROVIDERS) Choice(providerName(id), "", provider == id) { provider = id; models = null }
    }
    Note(stringResource(S.ec_ai_where).replace("{{where}}", stringResource(providerWhere(provider))))
    Row(Modifier.padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(key, { key = it.take(400).trim(); models = null }, Modifier.weight(1f), singleLine = true,
            visualTransformation = PasswordVisualTransformation(), label = { Text(stringResource(S.ec_ai_api_key)) },
            placeholder = { Text(stringResource(S.ec_ai_paste_key)) })
        TextButton({
            context.getSystemService(ClipboardManager::class.java)?.primaryClip?.takeIf { it.itemCount > 0 }
                ?.getItemAt(0)?.coerceToText(context)?.toString()?.trim()?.take(400)?.let { key = it; models = null }
        }) { Text(stringResource(S.ec_ai_paste)) }
    }
    Note(stringResource(S.ec_ai_check_note))
    val list = models
    if (list == null) Button({
        session.fetch({ it.aiCheck(provider, key) }) { result ->
            models = result.strings("models")
            model = result.text("suggested").takeIf { it in models.orEmpty() } ?: models.orEmpty().firstOrNull().orEmpty()
        }
    }, Modifier.padding(16.dp), enabled = key.length >= 8 && !session.busy) { Text(stringResource(S.ec_ai_check_key)) }
    else {
        Caption(stringResource(S.ec_ai_model))
        Group {
            if (list.isEmpty()) Line(stringResource(S.ec_ai_no_models))
            list.forEach { Choice(it, "", it == model) { model = it } }
        }
        Button({
            session.fetch({ it.aiSave(provider, key, model) }) { key = ""; session.toast = Toast(S.ec_common_saved, works); done() }
        }, Modifier.padding(16.dp), enabled = model.isNotEmpty() && !session.busy) { Text(stringResource(S.ec_ai_connect)) }
    }
}

// Импорт из SMS: ключ, адрес и заголовок для телефона, памятки
@Composable
private fun SmsPage(session: MobileSession, open: (String) -> Unit) {
    val context = LocalContext.current
    var key by remember { mutableStateOf<JSONObject?>(null) }
    // Ключ целиком — только сразу после создания и только в памяти экрана
    var full by remember { mutableStateOf("") }
    var revoke by remember { mutableStateOf(false) }
    val copied = stringResource(S.ec_sms_copied)
    LaunchedEffect(Unit) { session.fetch({ it.smsKey() ?: JSONObject() }) { key = it.takeIf { data -> data.has("tail") } } }
    fun create() = session.fetch({ it.newSmsKey() }) { created -> full = created.text("key"); key = created.apply { remove("key") } }
    Note(stringResource(S.ec_sms_lead))
    Caption(stringResource(S.ec_sms_key_caption))
    val current = key
    Group {
        if (current != null) {
            val used = current.text("usedAt").let { at ->
                runCatching { Instant.parse(at).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("dd.MM.yyyy HH:mm")) }.getOrNull()
            }
            Line("evk_…" + current.text("tail"), if (used != null) stringResource(S.ec_sms_used_at).replace("{{when}}", used)
                else stringResource(S.ec_sms_not_used))
            Line(stringResource(S.ec_sms_new_key), click = ::create)
            Line(stringResource(S.ec_sms_revoke), danger = true, click = { revoke = true })
        } else Line(stringResource(S.ec_sms_create_key), click = ::create)
    }
    if (current != null) {
        Caption(stringResource(S.ec_sms_for_phone))
        val address = "$API_ROOT/import/sms"
        Group {
            Line(stringResource(S.ec_sms_address), address, stringResource(S.ec_sms_copy), click = {
                copy(context, address, false); session.toast = Toast(S.ec_sms_copied, copied)
            })
            if (full.isNotEmpty()) Line("X-Evercoin-Key", full, stringResource(S.ec_sms_copy), click = {
                copy(context, full, true); session.toast = Toast(S.ec_sms_copied, copied)
            }) else Line("X-Evercoin-Key", "evk_…" + current.text("tail"))
        }
        Note(stringResource(if (full.isNotEmpty()) S.ec_sms_once_note else S.ec_sms_lost_note))
    }
    Caption(stringResource(S.ec_sms_setup_caption))
    Group {
        Line(stringResource(S.ec_sms_ios_title), stringResource(S.ec_sms_ios_hint), click = { open("sms:ios") })
        Line(stringResource(S.ec_sms_droid_title), stringResource(S.ec_sms_droid_hint), click = { open("sms:droid") })
    }
    Note(stringResource(S.ec_sms_privacy))
    if (revoke) AlertDialog(onDismissRequest = { revoke = false }, title = { Text(stringResource(S.ec_sms_revoke)) },
        confirmButton = { TextButton({
            revoke = false
            session.fetch({ it.dropSmsKey() }) { key = null; full = ""; session.toast = Toast(S.ec_sms_revoked) }
        }) { Text(stringResource(S.ec_sms_revoke), color = Ink.expenseInk) } },
        dismissButton = { TextButton({ revoke = false }) { Text(stringResource(S.ec_common_cancel)) } })
}

private val iosSteps = listOf(S.ec_sms_ios_steps_1_title to S.ec_sms_ios_steps_1_text, S.ec_sms_ios_steps_2_title to S.ec_sms_ios_steps_2_text,
    S.ec_sms_ios_steps_3_title to S.ec_sms_ios_steps_3_text, S.ec_sms_ios_steps_4_title to S.ec_sms_ios_steps_4_text,
    S.ec_sms_ios_steps_5_title to S.ec_sms_ios_steps_5_text, S.ec_sms_ios_steps_6_title to S.ec_sms_ios_steps_6_text,
    S.ec_sms_ios_steps_7_title to S.ec_sms_ios_steps_7_text, S.ec_sms_ios_steps_8_title to S.ec_sms_ios_steps_8_text)
private val droidSteps = listOf(S.ec_sms_droid_steps_1_title to S.ec_sms_droid_steps_1_text, S.ec_sms_droid_steps_2_title to S.ec_sms_droid_steps_2_text,
    S.ec_sms_droid_steps_3_title to S.ec_sms_droid_steps_3_text, S.ec_sms_droid_steps_4_title to S.ec_sms_droid_steps_4_text)

// Памятка: шаги с номером, текст — простая разметка: **жирный**, `код`, строки «- »
@Composable
private fun SmsGuide(kind: String) {
    val url = "$API_ROOT/import/sms"
    (if (kind == "ios") iosSteps else droidSteps).forEachIndexed { index, (title, text) ->
        Row(Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
            Text((index + 1).toString(), Modifier.padding(end = 12.dp).widthIn(min = 22.dp), color = Ink.accent, fontWeight = FontWeight.Bold)
            Column {
                Text(stringResource(title), fontWeight = FontWeight.Medium)
                Markdown(stringResource(text).replace("{{url}}", url))
            }
        }
    }
    if (kind == "ios") {
        Caption(stringResource(S.ec_sms_ios_trouble_title))
        Column(Modifier.padding(horizontal = 16.dp)) { Markdown(stringResource(S.ec_sms_ios_trouble).replace("{{url}}", url)) }
    }
}

@Composable internal fun Markdown(text: String) {
    text.split("\n").filter { it.isNotBlank() }.forEach { line ->
        val bullet = line.trimStart().startsWith("- ")
        Text(inline(if (bullet) "• " + line.trimStart().removePrefix("- ") else line), Modifier.padding(top = 4.dp, start = if (bullet) 6.dp else 0.dp),
            color = Ink.fg2, fontSize = 14.sp)
    }
}

internal fun inline(text: String): AnnotatedString = buildAnnotatedString {
    var rest = text
    while (rest.isNotEmpty()) {
        val bold = rest.indexOf("**")
        val code = rest.indexOf('`')
        val next = listOf(bold, code).filter { it >= 0 }.minOrNull()
        if (next == null) { append(rest); break }
        append(rest.substring(0, next))
        if (next == bold) {
            val end = rest.indexOf("**", next + 2).takeIf { it > 0 } ?: run { append(rest.substring(next)); return@buildAnnotatedString }
            withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = Ink.fg)) { append(rest.substring(next + 2, end)) }
            rest = rest.substring(end + 2)
        } else {
            val end = rest.indexOf('`', next + 1).takeIf { it > 0 } ?: run { append(rest.substring(next)); return@buildAnnotatedString }
            withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = Ink.surface2)) { append(rest.substring(next + 1, end)) }
            rest = rest.substring(end + 1)
        }
    }
}

// «Помощь»: темы по экранам; тема — окно с подсказкой и «Открыть», которое ведет на нужный экран
private class Topic(val title: Int, val sub: Int, val steps: List<Pair<Int?, Int>>, val target: String)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HelpPage(book: Book, go: (String) -> Unit, open: (String) -> Unit) {
    var topic by remember { mutableStateOf<Topic?>(null) }
    val center = if (book.useAssistant) Topic(S.ec_help_topic_center_title, S.ec_help_topic_center_sub,
        listOf(S.ec_tour_center_title to S.ec_tour_center_text), "assistant")
    else Topic(S.ec_help_topic_center_add_title, S.ec_help_topic_center_add_sub, listOf(S.ec_tour_center_add_title to S.ec_tour_center_add_text), "add")
    val groups = listOf(
        S.ec_help_group_home to listOf(
            Topic(S.ec_help_topic_record_title, S.ec_help_topic_record_sub, listOf(S.ec_tour_income_title to S.ec_tour_income_text,
                S.ec_tour_expense_title to S.ec_tour_expense_text, S.ec_tour_transfer_title to S.ec_tour_transfer_text), "home"),
            Topic(S.ec_help_topic_period_title, S.ec_help_topic_period_sub, listOf(S.ec_tour_period_title to S.ec_tour_period_text), "home"),
            Topic(S.ec_help_topic_tile_title, S.ec_help_topic_tile_sub, listOf(S.ec_tour_tile_title to S.ec_tour_tile_text), "home"),
            Topic(S.ec_help_topic_folders_title, S.ec_help_topic_folders_sub, listOf(S.ec_tour_folders_title to S.ec_tour_folders_text), "home"),
            Topic(S.ec_help_topic_edit_title, S.ec_help_topic_edit_sub, listOf(S.ec_tour_edit_title to S.ec_tour_edit_text), "edit-home")),
        S.ec_help_group_center to listOf(center),
        S.ec_help_group_feed to listOf(
            Topic(S.ec_help_topic_search_title, S.ec_help_topic_search_sub, listOf(S.ec_tour_search_title to S.ec_tour_search_text), "feed"),
            Topic(S.ec_help_topic_swipe_title, S.ec_help_topic_swipe_sub, listOf(S.ec_tour_swipe_title to S.ec_tour_swipe_text), "feed")),
        S.ec_help_group_stats to listOf(
            Topic(S.ec_help_topic_ring_title, S.ec_help_topic_ring_sub, listOf(S.ec_tour_ring_title to S.ec_tour_ring_text), "stats")),
        S.ec_help_group_settings to listOfNotNull(
            Topic(S.ec_help_topic_repeats_title, S.ec_help_topic_repeats_sub,
                listOf(null to S.ec_help_topic_repeats_step1, null to S.ec_help_topic_repeats_step2), if (book.demo) "" else "recurring"),
            if (book.demo) null else Topic(S.ec_help_topic_sms_title, S.ec_help_topic_sms_sub,
                listOf(null to S.ec_help_topic_sms_step1, null to S.ec_help_topic_sms_step2), "sms")),
    )
    Note(stringResource(S.ec_help_lead))
    groups.forEach { (title, topics) ->
        Caption(stringResource(title))
        Group { topics.forEach { Line(stringResource(it.title), stringResource(it.sub), click = { topic = it }) } }
    }
    Note(stringResource(if (book.demo) S.ec_help_ai_demo else S.ec_help_ai_app))
    topic?.let { shown ->
        ModalBottomSheet(onDismissRequest = { topic = null }, containerColor = Ink.surface) {
            Column(Modifier.padding(horizontal = 20.dp).verticalScroll(rememberScrollState())) {
                Text(stringResource(shown.title), fontSize = 20.sp, fontWeight = FontWeight.Medium)
                shown.steps.forEachIndexed { index, (title, text) ->
                    if (title != null) Text(stringResource(title), Modifier.padding(top = 14.dp), fontWeight = FontWeight.Medium)
                    else if (shown.steps.size > 1) Text((index + 1).toString(), Modifier.padding(top = 12.dp), color = Ink.accent)
                    Text(stringResource(text), color = Ink.fg2)
                }
                if (shown.target == "add" || shown.target == "assistant") Note(stringResource(S.ec_help_center_add))
                if (shown.target.isNotEmpty()) Button({
                    topic = null
                    if (shown.target in listOf("recurring", "sms")) open(shown.target) else go(shown.target)
                }, Modifier.padding(vertical = 16.dp)) {
                    Text(stringResource(if (shown.target == "assistant") S.ec_help_open_assistant else S.ec_help_open))
                }
                Spacer(Modifier.height(16.dp))
            }
        }
    }
}
