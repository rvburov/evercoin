package org.evercoin.mobile

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.evercoin.mobile.R.string as S

// Администратор: «Доступ» и расход помощника, как страница access и AccountAi в Settings.tsx — без сервера
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ru-rRU-w390dp-h844dp")
class AdminTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()
    private fun text(id: Int) = ui.activity.getString(id)
    private fun click(node: SemanticsNodeInteraction) { runCatching { node.performScrollTo() }; node.performClick(); ui.waitForIdle() }
    private fun tap(value: String) = click(ui.onNodeWithText(value))

    private val owner = Member(1, "Owner", "owner", admin = true, since = "2026-11-01")
    private val maria = Member(2, "Maria", "maria", since = "2026-11-20")
    private val closed = Member(3, "Ivan", "ivan", blocked = true, since = "2026-12-01")
    private val olga = Invite(5, "Olga", "olga", "2027-01-05")
    private val people = People(listOf(owner, maria, closed), listOf(olga))

    @Test fun requestsMatchTheAdminRoutes() {
        val sent = mutableListOf<Pair<String, JSONObject?>>()
        val user = { id: Int, login: String, role: String -> JSONObject().put("id", id).put("login", login).put("name", login)
            .put("role", role).put("status", "active").put("totpEnabled", false).put("createdAt", "2026-11-20T10:00:00.000Z") }
        val invite = JSONObject().put("id", 5).put("login", "olga").put("name", "Olga").put("createdAt", "2026-12-29T10:00:00.000Z")
            .put("expiresAt", "2027-01-05T10:00:00.000Z")
        val usage = { cost: Long, used: Long -> JSONObject().put("costMicro", cost).put("tokens", used).put("requests", 3) }
        val api = Api { path, method, body, _ ->
            if (path == "/auth/login") Reply(200, """{"status":"ok","user":{"id":1}}""", "evercoin_session=fixture")
            else {
                sent += "$method $path" to body?.let(::JSONObject)
                when {
                    path == "/admin/people" -> Reply(200, JSONObject().put("members", JSONArray().put(user(1, "owner", "admin"))
                        .put(user(2, "maria", "member").put("status", "blocked"))).put("invites", JSONArray().put(invite)).toString())
                    path == "/admin/invites" || path.endsWith("/renew") -> Reply(200, JSONObject().put("invite", invite).put("code", "fixture").toString())
                    path.endsWith("/reset-code") -> Reply(200, JSONObject().put("code", "fixture2").put("user", user(2, "maria", "member")).toString())
                    path == "/admin/ai" -> Reply(200, JSONObject().put("people", JSONArray().put(JSONObject().put("userId", 2).put("name", "Maria")
                        .put("login", "maria").put("admin", false).put("open", true).put("limitMicro", 2_000_000)
                        .put("month", usage(1_234_567, 12_500)).put("previous", usage(10_000, 900)))).toString())
                    method == "DELETE" -> Reply(204, "")
                    else -> Reply(200, "{}")
                }
            }
        }
        api.authenticate(AuthStep.login, "test", "test", "")
        val list = api.people()
        assertEquals(listOf(true, false), list.members.map { it.admin })
        assertTrue(list.members[1].blocked)
        assertEquals("2026-11-20", list.members[1].since)
        assertEquals(Invite(5, "Olga", "olga", "2027-01-05"), list.invites.single())
        // Логин занят и участником, и приглашением; свой прежний при правке — нет
        assertTrue(list.taken("olga"))
        assertTrue(list.taken("maria"))
        assertFalse(list.taken("maria", except = "maria"))
        assertEquals(IssuedCode(true, "Olga", "olga", "fixture", "2027-01-05"), api.perform(AccessAction.Create("Olga", "olga")))
        assertEquals("POST /admin/invites", sent[1].first)
        assertEquals("olga", sent[1].second!!.getString("login"))
        api.perform(AccessAction.Renew(olga))
        assertEquals("POST /admin/invites/5/renew", sent[2].first)
        assertNull(api.perform(AccessAction.Revoke(olga)))
        assertEquals("DELETE /admin/invites/5", sent[3].first)
        assertEquals(IssuedCode(false, "Maria", "maria", "fixture2"), api.perform(AccessAction.Reset(maria)))
        assertEquals("POST /admin/users/2/reset-code", sent[4].first)
        api.perform(AccessAction.Block(maria, true))
        api.perform(AccessAction.Block(closed, false))
        assertEquals(listOf("POST /admin/users/2/block", "POST /admin/users/3/unblock"), sent.drop(5).take(2).map { it.first })
        api.perform(AccessAction.Rename(maria, "Maria K", "maria.k"))
        assertEquals("PATCH /admin/users/2", sent[7].first)
        assertEquals("maria.k", sent[7].second!!.getString("login"))
        api.perform(AccessAction.Remove(maria))
        assertEquals("DELETE /admin/users/2", sent[8].first)
        // Расход: микродоллары и токены по людям, лимит — в микродолларах
        val team = api.team().single()
        assertEquals(AiUsage(1_234_567, 12_500, 3), team.month)
        assertEquals(123L, centsOf(team.month.costMicro))
        assertEquals(200L, centsOf(team.limitMicro))
        api.aiAccess(2, false, 5_000_000)
        assertEquals("PUT /admin/ai/users/2", sent[10].first)
        assertFalse(sent[10].second!!.getBoolean("open"))
        assertEquals(5_000_000L, sent[10].second!!.getLong("limitMicro"))
    }

    @Test fun loginsAndDollarsLikeTheWeb() {
        assertTrue(loginOk("maria.k"))
        assertTrue(loginOk("a_1"))
        assertFalse(loginOk("ma"))
        assertFalse(loginOk("Maria"))
        assertFalse(loginOk(".maria"))
        assertEquals("Maria K", cleanName("  Maria   K "))
        assertEquals("$1.50", usd(150, true))
        assertEquals("$2", usd(200, true, short = true))
        assertEquals("1,50 $", usd(150, false))
        assertEquals("10 $", usd(1000, false, short = true))
    }

    @Test fun accessListsPeopleAndSendsWhatTheAdminChose() {
        val done = mutableListOf<AccessAction>()
        var issued by mutableStateOf<IssuedCode?>(null)
        ui.activity.setContent {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                AccessView(people, owner.id, issued, { issued = null }) { done += it }
            }
        }
        ui.onNodeWithText(text(S.ec_access_admin)).assertExists()
        ui.onNodeWithText(text(S.ec_access_login_closed).replace("{{login}}", "ivan")).assertExists()
        ui.onNodeWithText("Olga").assertExists()
        // Свою строку администратор не открывает: имя и логин — в «Профиль»
        ui.onNodeWithText("Owner").assertHasNoClickAction()
        // Приглашение: занятый логин — ошибка и кнопка недоступна
        tap(text(S.ec_access_invite))
        ui.onNodeWithText(text(S.ec_access_name)).performTextInput("  New   person ")
        ui.onNodeWithText(text(S.ec_auth_login)).performTextInput("maria")
        ui.onNodeWithText(text(S.ec_errors_admin_login_taken)).assertExists()
        ui.onNodeWithText(text(S.ec_access_create_code)).assertIsNotEnabled()
        ui.onNodeWithText(text(S.ec_auth_login)).performTextReplacement("Nina")
        click(ui.onNodeWithText(text(S.ec_access_create_code)).assertIsEnabled())
        assertEquals(AccessAction.Create("New person", "nina"), done.last())
        // Участник: код сброса, закрыть доступ, удалить — после подтверждения
        tap("Maria")
        ui.onNodeWithText(text(S.ec_access_close_hint)).assertExists()
        tap(text(S.ec_access_reset_code))
        assertEquals(AccessAction.Reset(maria), done.last())
        tap("Ivan")
        tap(text(S.ec_access_open))
        assertEquals(AccessAction.Block(closed, false), done.last())
        tap("Maria")
        tap(text(S.ec_access_delete_member))
        ui.onNodeWithText(text(S.ec_access_delete_q).replace("{{name}}", "Maria")).assertExists()
        tap(text(S.ec_common_delete))
        assertEquals(AccessAction.Remove(maria), done.last())
        // Приглашение: новый код взамен прежнего
        tap("Olga")
        tap(text(S.ec_access_new_invite_code))
        assertEquals(AccessAction.Renew(olga), done.last())
        // Код показывается один раз: логин, сам код и срок
        issued = IssuedCode(true, "Olga", "olga", "fixture", "2027-01-05")
        ui.waitForIdle()
        ui.onNodeWithText("fixture").assertExists()
        ui.onNodeWithText(text(S.ec_access_valid7_until).replace("{{date}}", "5 января")).assertExists()
        tap(text(S.ec_access_copy))
        ui.onNodeWithText(text(S.ec_access_copied)).assertExists()
        tap(text(S.ec_common_done))
        assertNull(issued)
    }

    @Test fun limitSheetOpensKeysAndSetsTheMonthlyLimit() {
        val saved = mutableListOf<Triple<Long, Boolean, Long>>()
        val team = listOf(AiPerson(1, "Owner", "owner", true, true, 0, AiUsage(500_000, 1200, 4)),
            AiPerson(2, "Maria", "maria", false, false, 0, AiUsage(), AiUsage(30_000, 800, 2)))
        ui.activity.setContent {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                TeamSpend(team, false) { person, open, limit -> saved += Triple(person.userId, open, limit) }
            }
        }
        ui.onNodeWithText(text(S.ec_ai_keys_closed)).assertExists()
        ui.onNodeWithText("Owner · " + text(S.ec_ai_you)).assertHasNoClickAction()
        tap("Maria")
        ui.onNodeWithText(text(S.ec_ai_note_closed).replace("{{whose}}", text(S.ec_ai_the_assistant))).assertExists()
        tap(text(S.ec_ai_your_keys))
        tap("5 $")
        ui.onNodeWithText(text(S.ec_ai_note_limit).replace("{{whose}}", text(S.ec_ai_the_assistant)).substringBefore("{{date}}"),
            substring = true).assertExists()
        tap(text(S.ec_common_save))
        assertEquals(Triple(2L, true, 5_000_000L), saved.single())
    }
}
