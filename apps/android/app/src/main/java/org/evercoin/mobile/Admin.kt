package org.evercoin.mobile

import java.text.NumberFormat
import java.util.Locale
import org.json.JSONObject

// Администратор: участники, приглашения, коды и расход помощника на его ключах — как admin и ai.team в apps/web/src/api.ts

data class Member(val id: Long, val name: String, val login: String, val admin: Boolean = false, val blocked: Boolean = false,
                  val since: String = "")
data class Invite(val id: Long, val name: String, val login: String, val until: String)
data class People(val members: List<Member>, val invites: List<Invite>) {
    // Логин уже у участника или в приглашении; except — свой прежний при правке
    fun taken(login: String, except: String? = null) =
        login != except && (members.any { it.login == login } || invites.any { it.login == login })
}

// Код показывается один раз: приглашение на 7 дней (до until) или сброс пароля на 24 часа
data class IssuedCode(val invite: Boolean, val name: String, val login: String, val code: String, val until: String = "")

// used — сколько токенов модели ушло
data class AiUsage(val costMicro: Long = 0, val used: Long = 0, val requests: Long = 0)
data class AiPerson(val userId: Long, val name: String, val login: String, val admin: Boolean, val open: Boolean,
                    val limitMicro: Long, val month: AiUsage, val previous: AiUsage = AiUsage())

// Логин, как LOGIN_RE в Settings.tsx: латиница, цифры, точка, дефис и подчеркивание, от 3 до 32 знаков
private val LOGIN = Regex("[a-z0-9][a-z0-9._-]{2,31}")
fun loginOk(login: String) = LOGIN.matches(login)
fun cleanName(name: String) = name.trim().replace(Regex("\\s+"), " ")

// Лимит в месяц на ключах администратора — в центах, 0 — без лимита. Сервер считает в микродолларах
val AI_LIMITS = listOf(100L, 200L, 500L, 1000L, 0L)
fun centsOf(micro: Long) = Math.round(micro / 10_000.0)

// «1,50 $» и «$1.50», как usd в Settings.tsx; short — круглая сумма без копеек
fun usd(cents: Long, english: Boolean, short: Boolean = false): String {
    val digits = if (short && cents % 100 == 0L) 0 else 2
    val format = NumberFormat.getNumberInstance(if (english) Locale.US else Locale.forLanguageTag("ru-RU"))
    format.minimumFractionDigits = digits
    format.maximumFractionDigits = digits
    val value = format.format(cents / 100.0)
    return if (english) "$$value" else "$value $"
}

private fun memberOf(json: JSONObject) = Member(json.getLong("id"), json.getString("name"), json.getString("login"),
    json.getString("role") == "admin", json.getString("status") == "blocked", json.getString("createdAt").take(10))
private fun inviteOf(json: JSONObject) =
    Invite(json.getLong("id"), json.getString("name"), json.getString("login"), json.getString("expiresAt").take(10))
private fun issuedOf(json: JSONObject) = inviteOf(json.getJSONObject("invite")).let {
    IssuedCode(true, it.name, it.login, json.getString("code"), it.until)
}
private fun usageOf(json: JSONObject?) =
    AiUsage(json?.optLong("costMicro") ?: 0, json?.optLong("tokens") ?: 0, json?.optLong("requests") ?: 0)

fun Api.people(): People {
    val data = JSONObject(request("/admin/people").body)
    return People(data.optJSONArray("members").records().map(::memberOf), data.optJSONArray("invites").records().map(::inviteOf))
}
fun Api.invite(name: String, login: String) =
    issuedOf(JSONObject(request("/admin/invites", "POST", JSONObject().put("name", name).put("login", login)).body))
fun Api.renew(invite: Invite) = issuedOf(JSONObject(request("/admin/invites/${invite.id}/renew", "POST", JSONObject()).body))
fun Api.revoke(invite: Invite) { request("/admin/invites/${invite.id}", "DELETE") }
fun Api.resetCode(member: Member) = IssuedCode(false, member.name, member.login,
    JSONObject(request("/admin/users/${member.id}/reset-code", "POST", JSONObject()).body).getString("code"))
fun Api.block(member: Member, blocked: Boolean) {
    request("/admin/users/${member.id}/" + if (blocked) "block" else "unblock", "POST", JSONObject())
}
fun Api.rename(member: Member, name: String, login: String) {
    request("/admin/users/${member.id}", "PATCH", JSONObject().put("name", name).put("login", login))
}
fun Api.removeMember(member: Member) { request("/admin/users/${member.id}", "DELETE") }

// Расход на ключах администратора по людям за этот и прошлый месяц
fun Api.team(): List<AiPerson> = JSONObject(request("/admin/ai").body).optJSONArray("people").records().map {
    AiPerson(it.getLong("userId"), it.getString("name"), it.getString("login"), it.getBoolean("admin"), it.getBoolean("open"),
        it.getLong("limitMicro"), usageOf(it.optJSONObject("month")), usageOf(it.optJSONObject("previous")))
}
fun Api.aiAccess(userId: Long, open: Boolean, limitMicro: Long) {
    request("/admin/ai/users/$userId", "PUT", JSONObject().put("open", open).put("limitMicro", limitMicro))
}

// Что меняет администратор на странице «Доступ»
sealed interface AccessAction {
    data class Create(val name: String, val login: String) : AccessAction
    data class Renew(val invite: Invite) : AccessAction
    data class Revoke(val invite: Invite) : AccessAction
    data class Reset(val member: Member) : AccessAction
    data class Block(val member: Member, val blocked: Boolean) : AccessAction
    data class Rename(val member: Member, val name: String, val login: String) : AccessAction
    data class Remove(val member: Member) : AccessAction
}

// Выполнить на сервере; код — для окна «показывается один раз»
fun Api.perform(action: AccessAction): IssuedCode? = when (action) {
    is AccessAction.Create -> invite(action.name, action.login)
    is AccessAction.Renew -> renew(action.invite)
    is AccessAction.Revoke -> { revoke(action.invite); null }
    is AccessAction.Reset -> resetCode(action.member)
    is AccessAction.Block -> { block(action.member, action.blocked); null }
    is AccessAction.Rename -> { rename(action.member, action.name, action.login); null }
    is AccessAction.Remove -> { removeMember(action.member); null }
}
