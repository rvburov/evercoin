package org.evercoin.mobile

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.math.BigDecimal
import java.time.LocalDate
import org.evercoin.mobile.R.string as S

// Название строки процентов или платежа из карточки счета, как interestName в PlanSheets.tsx
internal fun interestName(row: InterestPlan) = when {
    row.terms?.view == "credit-card" -> S.ec_acc_pay_card
    row.side == "asset" && row.scheduled -> S.ec_acc_pay_lent
    row.payer != null || row.scheduled -> S.ec_plans_payment
    row.side == "debt" -> S.ec_plans_interest_loan
    else -> S.ec_plans_interest_deposit
}

private fun sumText(value: Long) = if (value <= 0) "" else BigDecimal.valueOf(value, 2).stripTrailingZeros().toPlainString().replace('.', ',')
private fun sumOf(text: String) = if (text.isBlank()) 0L else cents(text.trim()) ?: 0L

// Один платеж — две части: проценты в расход, остальное гасит долг. Правка одной суммы пересчитывает другую,
// правка платежа — долг. Выданный займ — наоборот: деньги приходят на счет, проценты — доход
@Composable
internal fun PaymentSheet(book: Book, row: InterestPlan, skip: () -> Unit, close: () -> Unit,
                          save: (List<Pair<Entry, String?>>) -> Unit) {
    val account = row.account
    val item = if (row.interest > 0 || !row.scheduled) row.item else null
    var payer by remember { mutableStateOf(row.payer) }
    var picking by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(false) }
    val lent = row.side == "asset"
    val payers = book.items.filter {
        it.kind == Kind.account && !it.archived && it.id != account.id && it.type != "loan" && it.currency == account.currency
    }
    val total = (row.interest + row.principal).takeIf { it > 0 } ?: row.payment ?: 0
    var sums by remember { mutableStateOf(mapOf("total" to sumText(total), "interest" to sumText(row.interest),
        "principal" to sumText(row.principal))) }
    // Потерялся ответ — при повторе того же платежа UUID остаются прежними
    val ids = remember { List(2) { java.util.UUID.randomUUID().toString() } }
    fun edit(field: String, raw: String) {
        val text = raw.filter { it.isDigit() || it == ',' || it == '.' }.replace('.', ',')
        val next = sums.toMutableMap().apply { put(field, text) }
        fun rest(part: String) = sumText(maxOf(sumOf(next.getValue("total")) - sumOf(part), 0))
        if (field == "principal") next["interest"] = rest(text) else next["principal"] = rest(next.getValue("interest"))
        sums = next
        error = false
    }
    fun record() {
        val interest = sumOf(sums.getValue("interest"))
        val principal = sumOf(sums.getValue("principal"))
        if (interest + principal !in 1..MAX_CENTS || interest + principal != sumOf(sums.getValue("total"))) {
            error = true
            return
        }
        val today = LocalDate.now().toString()
        save(interestEntries(row.copy(interest = interest, principal = principal, payer = payer), today)
            .mapIndexed { index, (entry, forId) -> entry.copy(id = ids[index]) to forId })
    }
    val currency = account.currency
    @Composable fun line(field: String, who: Item?, sub: Int) {
        who ?: return
        val name = label(who.id)
        val subText = stringResource(sub)
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(name)
                Text(subText, color = Ink.fg3, fontSize = 13.sp)
            }
            OutlinedTextField(sums.getValue(field), { edit(field, it) }, Modifier.width(150.dp).semantics { contentDescription = "$name: $subText" },
                placeholder = { Text("0") }, suffix = { Text(sign(currency)) }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
        }
    }
    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(interestName(row)), fontSize = 20.sp, color = Ink.fg)
        if (picking) {
            Text(stringResource(if (lent) S.ec_acc_pay_to else S.ec_acc_pay_from), color = Ink.fg2)
            payers.forEach { other ->
                Row(Modifier.fillMaxWidth().clickable { payer = other; picking = false }.heightIn(min = 48.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(label(other.id), Modifier.weight(1f))
                    if (other.id == payer?.id) Text("✓", color = Ink.accent)
                }
            }
            TextButton({ picking = false }) { Text(stringResource(S.ec_common_cancel)) }
            return@Column
        }
        line("total", payer, if (lent) S.ec_acc_pay_into else S.ec_plans_pay_from)
        if (payers.size > 1) TextButton({ picking = true }) { Text(stringResource(S.ec_acc_pay_other)) }
        HorizontalDivider(color = Ink.surface2)
        line("interest", item, if (lent) S.ec_acc_pay_gain else S.ec_plans_pay_interest)
        line("principal", account, if (lent) S.ec_acc_pay_back else S.ec_plans_pay_debt)
        Text(stringResource(S.ec_plans_pay_hint), color = Ink.fg2, fontSize = 13.sp)
        if (error) Text(stringResource(S.ec_plans_payment_error), color = Ink.expenseInk, fontSize = 13.sp)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(skip, Modifier.weight(1f).heightIn(min = 48.dp)) { Text(stringResource(S.ec_plans_skip)) }
            Button(::record, Modifier.weight(1f).heightIn(min = 48.dp)) { Text(stringResource(S.ec_plans_record)) }
        }
        TextButton(close, Modifier.align(Alignment.CenterHorizontally)) { Text(stringResource(S.ec_common_cancel)) }
    }
}
