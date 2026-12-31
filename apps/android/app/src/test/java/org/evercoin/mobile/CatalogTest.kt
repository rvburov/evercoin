package org.evercoin.mobile

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import java.time.LocalDate
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.evercoin.mobile.R.string as S

// Этап 3 сверки с макетом: иконка и цвет, удаление с переносом остатка, архив, метки, условия счета
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ru-rRU-w390dp-h844dp")
class CatalogTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    private fun text(id: Int) = ui.activity.getString(id)
    private fun click(node: SemanticsNodeInteraction) { runCatching { node.performScrollTo() }; node.performClick(); ui.waitForIdle() }
    private fun tap(id: Int) = click(ui.onNodeWithText(text(id)))

    // Рабочая книга без сети: окна только открываются, записи на сервер тест не делает
    private val day = LocalDate.now().minusDays(2).toString()
    private val book = Book(
        listOf(Item("card", Kind.account, 100_000, name = "Card", icon = "card"),
            Item("spare", Kind.account, name = "Spare", icon = "wallet"),
            Item("food", Kind.expense, name = "Food", icon = "cart", color = "s3"),
            Item("salary", Kind.income, name = "Salary", icon = "money"),
            Item("old", Kind.account, -5_000, name = "Old", archived = true)),
        listOf(Entry("card", "food", 2_000, day, tagIds = listOf("coffee"))),
        id = "00000000-0000-4000-8000-000000000001", tags = mapOf("coffee" to "Coffee"), tagOwners = mapOf("coffee" to "food"))

    // Окна статьи открывает главная в режиме правки: карандаш, крестик, «+ Добавить»
    private fun open(request: CatalogRequest? = null) {
        ui.activity.setContent {
            val model = androidx.lifecycle.viewmodel.compose.viewModel<MobileSession>()
            androidx.compose.runtime.CompositionLocalProvider(LocalBook provides book) {
                Column(Modifier.verticalScroll(rememberScrollState())) { Catalog(model, book, request) }
            }
        }
        ui.waitForIdle()
    }

    private fun item(id: String) = book.items.first { it.id == id }

    // «Для помощника»: три частых магазина, «Еще», «Забыть», «Добавить» с переносом и подсказка.
    // Названия вымышленные
    private fun memoryBook(cards: Boolean = true) = book.copy(
        items = book.items + Item("cafe", Kind.expense, name = "Cafe", icon = "coffee") +
            Item("interest", Kind.income, name = "Interest", icon = "percent", system = true),
        entries = book.entries + listOf("AUCHAN", "AUCHAN", "LENTA", "LENTA", "DIXY").mapIndexed { i, place ->
            Entry("card", "food", 100, day, id = "p$i", place = place) },
        memories = listOf("AUCHAN", "LENTA", "DIXY", "SPAR").map { MemoryEntry("m$it", Kind.expense, it, listOf(it), "food") } +
            MemoryEntry("ms", Kind.expense, "SHOKOLADNITSA", listOf("SHOKOLADNITSA"), "cafe"),
        prefs = Prefs(memoryCards = cards))

    private fun openWith(next: Book, request: CatalogRequest) {
        ui.activity.setContent {
            val model = androidx.lifecycle.viewmodel.compose.viewModel<MobileSession>()
            androidx.compose.runtime.CompositionLocalProvider(LocalBook provides next) {
                Column(Modifier.verticalScroll(rememberScrollState())) { Catalog(model, next, request) }
            }
        }
        ui.waitForIdle()
    }

    @Test fun assistantSectionInTheItemCard() {
        openWith(memoryBook(), CatalogRequest(Kind.expense, item("food")))
        ui.onNodeWithText(text(S.ec_memory_section)).performScrollTo().assertExists()
        ui.onNodeWithText(text(S.ec_memory_list_expense)).assertExists()
        ui.onNodeWithText("4").assertExists()
        // Частые — по операциям: A и B по два раза, C один; D — в «Еще»
        for (name in listOf("AUCHAN", "LENTA", "DIXY")) ui.onNodeWithText(name).assertExists()
        ui.onNodeWithText("SPAR").assertDoesNotExist()
        ui.onNodeWithText(text(S.ec_memory_more).replace("{{count}}", "1") + " ›").assertExists()
        click(ui.onNodeWithContentDescription(text(S.ec_memory_forget_name).replace("{{name}}", "AUCHAN")))
        ui.onNodeWithText("AUCHAN").assertDoesNotExist()
        ui.onNodeWithText("SPAR").assertExists()
        // «Добавить»: название другой статьи предлагают перенести
        click(ui.onNodeWithText("+ " + text(S.ec_memory_add)))
        ui.onNodeWithText(text(S.ec_memory_add_title_expense)).assertExists()
        // У статьи тоже есть «Название»: поле окна — последнее
        ui.onAllNodes(hasSetTextAction() and hasText(text(S.ec_memory_name))).onLast().performTextInput("SHOKOLADNITSA")
        ui.onNodeWithText(text(S.ec_memory_elsewhere).replace("{{item}}", "Cafe")).assertExists()
        click(ui.onNodeWithText(text(S.ec_memory_move)))
        ui.onNodeWithText("SHOKOLADNITSA").assertExists()
        ui.onNode(hasSetTextAction() and hasText(text(S.ec_memory_hint))).performScrollTo().assertExists()
    }

    @Test fun assistantSectionFollowsTheSettingAndSkipsAppItems() {
        openWith(memoryBook(cards = false), CatalogRequest(Kind.expense, item("food")))
        ui.onNodeWithText(text(S.ec_memory_section)).assertDoesNotExist()
        val book = memoryBook()
        openWith(book, CatalogRequest(Kind.income, book.items.first { it.id == "interest" }))
        ui.onNodeWithText(text(S.ec_memory_section)).assertDoesNotExist()
    }

    @Test fun iconAndColorOfAnExpense() {
        open(CatalogRequest(Kind.expense, item("food")))
        click(ui.onNodeWithContentDescription(text(S.ec_item_choose_icon)))
        ui.onNodeWithText(text(S.ec_item_pick_icon)).assertExists()
        ui.onNodeWithText(text(S.ec_item_icon_group_leisure)).assertExists()
        click(ui.onNodeWithContentDescription(text(S.ec_item_icon).replace("{{name}}", "film")))
        // Снова окно статьи: цвет — радиокнопки с названием цвета
        ui.onNodeWithContentDescription(text(S.ec_item_color_s3)).assertIsSelected()
        click(ui.onNodeWithContentDescription(text(S.ec_item_color_sky)))
        ui.onNodeWithContentDescription(text(S.ec_item_color_sky)).assertIsSelected()
        ui.onNodeWithText(text(S.ec_common_save)).assertIsEnabled()
    }

    @Test fun deletingAnAccountWithMoneyAsksWhereTheRestGoes() {
        open(CatalogRequest(Kind.account, item("card"), delete = true))
        ui.onNodeWithText(text(S.ec_remainder_title)).assertExists()
        ui.onNodeWithText(text(S.ec_remainder_to_account)).assertExists()
        ui.onAllNodesWithText("Spare", substring = true).onLast().assertExists()
        // Остаток в плюсе списывают в расход
        ui.onNodeWithText(text(S.ec_remainder_as_expense)).assertExists()
        ui.onAllNodesWithText("Food").onLast().assertExists()
    }

    @Test fun deletingAnEmptyAccountOnlyAsks() {
        open(CatalogRequest(Kind.account, item("spare"), delete = true))
        ui.onNodeWithText(text(S.ec_app_delete_item_q).replace("{{name}}", "Spare")).assertExists()
        ui.onNodeWithText(text(S.ec_app_delete_item_hint), substring = true).assertExists()
    }

    @Test fun archiveZeroesTheRestOfAnAccount() {
        open()
        tap(S.ec_archive_title)
        ui.onNodeWithText(text(S.ec_archive_not_zero)).assertExists()
        click(ui.onNodeWithText("Old"))
        tap(S.ec_archive_zero)
        // Долг архивного счета закрывают доходом
        ui.onNodeWithText(text(S.ec_remainder_title_debt)).assertExists()
        ui.onNodeWithText(text(S.ec_remainder_as_income)).assertExists()
        ui.onNodeWithText(text(S.ec_archive_zero_ask).replace("{{name}}", "Old").substringBefore("{{"), substring = true).assertExists()
    }

    @Test fun tagWindowChoosesItemAndOffersDelete() {
        ui.activity.setContent {
            val model = androidx.lifecycle.viewmodel.compose.viewModel<MobileSession>()
            androidx.compose.runtime.CompositionLocalProvider(LocalBook provides book) {
                Column(Modifier.verticalScroll(rememberScrollState())) { Catalog(model, book) }
            }
        }
        ui.waitForIdle()
        tap(S.ec_settings_tags)
        ui.onNodeWithText("Food").assertExists()
        click(ui.onNodeWithText("# Coffee"))
        ui.onNodeWithText(text(S.ec_tags_delete)).assertExists()
        ui.onNodeWithText(text(S.ec_tags_delete_hint_one).replace("{{count}}", "1")).assertExists()
        click(ui.onAllNodesWithText("Food").onLast())
        click(ui.onNodeWithText(text(S.ec_tags_general_pick)))
        ui.onNodeWithText(text(S.ec_tags_general_pick)).assertExists()
        ui.onNodeWithText(text(S.ec_common_save)).assertIsEnabled()
    }

    @Test fun newLoanShowsThePaymentByTheSchedule() {
        open(CatalogRequest(Kind.account, null))
        tap(S.ec_item_account_type_loan)
        ui.onNodeWithText(text(S.ec_acc_view_bank_loan)).assertExists()
        ui.onNodeWithText(text(S.ec_acc_sum) + " · ₽").performTextInput("500000")
        ui.onNodeWithText(text(S.ec_acc_rate) + ", %").performTextInput("18")
        ui.onNodeWithText(text(S.ec_acc_term_how_long)).performTextInput("36")
        ui.waitForIdle()
        ui.onNodeWithText(text(S.ec_acc_method_monthly).replace("{{sum}}", money(1_807_620)), substring = true).assertExists()
        ui.onNodeWithText(text(S.ec_acc_last_pay)).assertExists()
    }
}
