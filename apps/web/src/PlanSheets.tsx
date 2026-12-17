// «Запланировано»: карточки напоминаний над лентой и окно «Платеж по кредиту»
import { useState } from "react";
import { Bell } from "lucide-react";
import { addDays, isAmount, isScheduled } from "@evercoin/domain";
import { accountTypeOf, currencyOf, money, signOf, today, type FinanceItem, type FinanceState, type Plan } from "./data";
import { PickSheet, amountText, formatAmount, parseAmount } from "./fields";
import { ItemCircle, dayMonth } from "./OperationSheets";
import { interestDue, interestPlans, isDue, type InterestPlan } from "./plans";
import { BottomSheet } from "./ui";
import { t } from "./i18n";
import "./plans.css";

// «Запишется 22 декабря в 09:00», «Напомним 23 декабря в 09:00»
export function planWhen(plan: Pick<Plan, "mode" | "before" | "date">, time: string, late: boolean): string {
  const reminder = plan.mode === "reminder";
  const date = reminder ? addDays(plan.date, -plan.before) : plan.date;
  if (date < today || (date === today && late)) return t(reminder ? "plans.remindNow" : "plans.writeNow");
  return t(reminder ? "plans.remindAt" : "plans.writeAt", { date: date === today ? t("plans.today") : dayMonth(date), time });
}

// Название строки: заметка напоминания или статья; у перевода — счет, куда
export function planName(state: FinanceState, plan: Plan): string {
  const item = planItem(state, plan);
  return (plan.mode === "reminder" && plan.note) || item?.name || "";
}
export function planItem(state: FinanceState, plan: Pick<Plan, "sourceId" | "targetId">): FinanceItem | undefined {
  const source = state.items.find((item) => item.id === plan.sourceId);
  return source?.kind === "income" ? source : state.items.find((item) => item.id === plan.targetId);
}
export const interestName = (row: InterestPlan) =>
  t(
    row.account.terms?.view === "credit-card"
      ? "acc.pay.card"
      : row.side === "asset" && isScheduled(row.account.terms)
        ? "acc.pay.lent"
        : row.payer || isScheduled(row.account.terms)
          ? "plans.payment"
          : row.side === "debt"
            ? "plans.interestLoan"
            : "plans.interestDeposit",
  );

export interface ReminderActions {
  onRecord: (plan: Plan) => void;
  onSkip: (plan: Plan) => void;
  onRecordInterest: (row: InterestPlan) => void;
  onSkipInterest: (row: InterestPlan) => void;
}

// Наступившие напоминания: записать операцию или пропустить эту дату
export function ReminderCards({ state, onRecord, onSkip, onRecordInterest, onSkipInterest }: ReminderActions & { state: FinanceState }) {
  const cards = [
    ...(state.plans ?? []).filter(isDue).map((plan) => {
      const account = state.items.find((item) => item.id === (planItem(state, plan)?.id === plan.sourceId ? plan.targetId : plan.sourceId));
      return {
        key: plan.id,
        date: plan.date,
        name: planName(state, plan),
        sub: [account?.name, plan.amount ? money(plan.amount, currencyOf(account)) : ""],
        record: () => onRecord(plan),
        skip: () => onSkip(plan),
      };
    }),
    ...interestPlans(state)
      .filter(interestDue)
      .map((row) => ({
        key: `interest-${row.account.id}`,
        date: row.date,
        name: interestName(row),
        sub: [row.account.name, row.payment || row.interest ? t("plans.about", { sum: money(row.payment ?? row.interest, currencyOf(row.account)) }) : ""],
        record: () => onRecordInterest(row),
        skip: () => onSkipInterest(row),
      })),
  ].sort((left, right) => (left.date < right.date ? -1 : 1));
  return cards.map((card) => (
    <section className="feed-remind" key={card.key} aria-label={card.name}>
      <h2>{card.date === today ? t("plans.dueToday") : t("plans.dueOn", { date: dayMonth(card.date) })}</h2>
      <div className="feed-remind-row">
        <span className="feed-remind-icon" aria-hidden="true">
          <Bell />
        </span>
        <span className="feed-remind-names">
          <strong>{card.name}</strong>
          <small>{card.sub.filter(Boolean).join(" · ")}</small>
        </span>
      </div>
      <div className="feed-remind-actions">
        <button type="button" onClick={card.skip}>
          {t("plans.skip")}
        </button>
        <button type="button" className="is-main" onClick={card.record}>
          {t("plans.record")}
        </button>
      </div>
    </section>
  ));
}

// Один платеж — две части: проценты в расход, остальное гасит долг.
// Правка одной суммы пересчитывает другую, правка платежа — долг
// Выданный займ — наоборот: деньги приходят на счет, проценты — доход
export function PaymentSheet({
  row,
  state,
  onSave,
  onSkip,
  onClose,
  onError,
}: {
  row: InterestPlan;
  // Книга: другой счет оплаты — нажатием на его строку
  state?: FinanceState;
  onSave: (interest: number, principal: number, payer?: FinanceItem) => void;
  onSkip: () => void;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const { account } = row;
  const item = row.interest > 0 || !isScheduled(account.terms) ? row.item : undefined;
  const [payer, setPayer] = useState(row.payer);
  const [picking, setPicking] = useState(false);
  const lent = row.side === "asset";
  const payers = state?.items.filter(
    (other) => other.kind === "account" && !other.archived && other.id !== account.id && accountTypeOf(other) !== "loan" && currencyOf(other) === currencyOf(account),
  );
  const total = row.interest + row.principal || row.payment || 0;
  const show = (sum: number) => amountText(sum, false);
  const [sums, setSums] = useState({ total: show(total), interest: show(row.interest), principal: show(row.principal) });
  type Field = keyof typeof sums;
  const value = (text: string) => parseAmount(text) ?? 0;
  function edit(field: Field, raw: string) {
    const text = formatAmount(raw, false);
    const next = { ...sums, [field]: text };
    const rest = (part: string) => show(Math.max(value(next.total) - value(part), 0));
    if (field === "principal") next.interest = rest(text);
    else next.principal = rest(next.interest);
    setSums(next);
  }
  function save() {
    const interest = value(sums.interest);
    const principal = value(sums.principal);
    if (!isAmount(interest + principal) || interest + principal !== value(sums.total)) return onError(t("plans.paymentError"));
    onSave(interest, principal, payer);
  }
  const line = (field: Field, who: FinanceItem | undefined, sub: string) =>
    who && (
      <label className="pay-row">
        <ItemCircle item={who} />
        <span className="pay-names">
          <strong>{who.name}</strong>
          <small>{sub}</small>
        </span>
        <span className="pay-sum">
          <input
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            aria-label={`${who.name}: ${sub}`}
            size={Math.max(sums[field].length, 1)}
            value={sums[field]}
            onChange={(event) => edit(field, event.target.value)}
          />
          {signOf(currencyOf(account))}
        </span>
      </label>
    );
  if (picking && payers)
    return (
      <PickSheet
        title={t(lent ? "acc.payTo" : "acc.payFrom")}
        options={payers}
        value={payer?.id ?? ""}
        onPick={(id) => {
          setPayer(payers.find((other) => other.id === id));
          setPicking(false);
        }}
        onClose={() => setPicking(false)}
      />
    );
  return (
    <BottomSheet title={interestName(row)} className="op-sheet pay" onClose={onClose}>
      <div className="pay-group">{line("total", payer, t(lent ? "acc.pay.into" : "plans.payFrom"))}</div>
      {payers && payers.length > 1 && (
        <button type="button" className="op-text-button" onClick={() => setPicking(true)}>{t("acc.pay.other")}</button>
      )}
      <div className="pay-group">
        {line("interest", item, t(lent ? "acc.pay.gain" : "plans.payInterest"))}
        {line("principal", account, t(lent ? "acc.pay.back" : "plans.payDebt"))}
      </div>
      <p className="op-hint">{t("plans.payHint")}</p>
      <div className="op-sheet-actions">
        <button type="button" className="op-cancel" onClick={onSkip}>
          {t("plans.skip")}
        </button>
        <button type="button" className="op-add" onClick={save}>
          {t("plans.record")}
        </button>
      </div>
    </BottomSheet>
  );
}
