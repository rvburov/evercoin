// «Запланировано»: повторы, разовые операции на потом, напоминания и платежи
// из карточек кредитов и вкладов. Здесь — даты, суммы и отметки; окна —
// PlanSheets.tsx, список — страница настроек, карточки ленты — Feed.tsx
import {
  accountBalance,
  addDays,
  afterOf,
  dateAfter,
  dueDates,
  isScheduled,
  nextDates,
  payOn,
  splitPayment,
  type InterestSide,
} from "@evercoin/domain";
import {
  accountTypeOf,
  currencyOf,
  hasRule,
  inMain,
  interestItemOf,
  payRule,
  sideOfItem,
  today,
  type Entry,
  type FinanceItem,
  type FinanceState,
  type Plan,
} from "./data";

// Напоминание приходит за plan.before дней
export const remindDate = (plan: Pick<Plan, "date" | "before">) => addDays(plan.date, -plan.before);
// Пора записать или пропустить: уведомление уже пришло
export const isDue = (plan: Plan) => plan.mode === "reminder" && remindDate(plan) <= today;

// Даты операции с from по to: ближайшая и повторы после нее
export function datesOf(plan: Plan, from: string, to: string): string[] {
  const first = plan.date >= from && plan.date <= to ? [plan.date] : [];
  if (!plan.repeat || to < plan.date) return first;
  const until = plan.repeat.until && plan.repeat.until < to ? plan.repeat.until : to;
  const floor = addDays(from, -1);
  return [...first, ...nextDates(plan.date, { ...plan.repeat, until }, 100, floor > plan.date ? floor : plan.date)];
}

// Дата записана или пропущена: ближайшей становится следующая, разовая
// строка уходит из списка
export function withDone(state: FinanceState, plan: Plan): FinanceState {
  const next = plan.repeat ? dateAfter(plan.date, plan.repeat, plan.date, today) : null;
  return {
    ...state,
    plans: (state.plans ?? []).flatMap((row) => {
      if (row.id !== plan.id) return [row];
      const { op: _op, ...rest } = row;
      return next ? [{ ...rest, date: next, done: plan.date }] : [];
    }),
    ...(plan.op ? { planned: state.planned?.filter((entry) => entry.id !== plan.op) } : {}),
  };
}

// Новая или измененная строка. Повтор операции, с которой он начался, — тот же
export function withPlan(state: FinanceState, plan: Plan): FinanceState {
  const plans = state.plans ?? [];
  const { op: _op, done: _done, ...saved } = plan;
  return {
    ...state,
    plans: plans.some((row) => row.id === plan.id)
      ? plans.map((row) => (row.id === plan.id ? saved : row))
      : [...plans, saved],
    entries: state.entries.map((entry) => (entry.planId === plan.id ? { ...entry, repeat: ruleOf(plan) } : entry)),
    ...(plan.op ? { planned: state.planned?.filter((entry) => entry.id !== plan.op) } : {}),
  };
}

export function withoutPlan(state: FinanceState, id?: string): FinanceState {
  const plan = id === undefined ? undefined : state.plans?.find((row) => row.id === id);
  if (!plan) return state;
  return {
    ...state,
    plans: state.plans!.filter((row) => row !== plan),
    entries: state.entries.map((entry) => {
      if (entry.planId !== id) return entry;
      const { planId: _planId, ...rest } = entry;
      return { ...rest, repeat: null };
    }),
    ...(plan.op ? { planned: state.planned?.filter((entry) => entry.id !== plan.op) } : {}),
  };
}

// Повтор операции в ленте: расписание вместе с тем, что делать в день
export const ruleOf = (plan: Plan): Entry["repeat"] =>
  plan.repeat && {
    ...plan.repeat,
    ...(plan.mode === "reminder" ? { mode: "reminder" as const, before: plan.before } : {}),
  };

// ---------- проценты и платежи из карточек счетов ----------

export interface InterestPlan {
  account: FinanceItem;
  mode: Plan["mode"];
  side: InterestSide;
  // Ближайший день начисления или платежа; просроченный — последний из них
  date: string;
  // Примерно, до рубля
  interest: number;
  // Кредит со счетом оплаты: сколько спишется с него и сколько уйдет в долг
  payer?: FinanceItem;
  payment?: number;
  principal: number;
  // Статья процентов и счет, куда приходят проценты вклада
  item?: FinanceItem;
  payout?: FinanceItem;
}

export function interestPlan(state: FinanceState, account: FinanceItem): InterestPlan | undefined {
  const own = account.interest;
  if (!own || !hasRule(account)) return undefined;
  const { terms } = account;
  const rule = payRule(own);
  const after = afterOf(rule);
  const ahead = (to: string) => dueDates(rule, terms, after, to);
  const near = ahead(addDays(today > after ? today : after, 62));
  // Квартал, год и «все в конце» — дальше двух месяцев
  const dates = near.length ? near : ahead(rule.until ?? addDays(after, 400));
  const date = dates.filter((day) => day <= today).at(-1) ?? dates[0];
  if (!date) return undefined;
  const side = sideOfItem(account);
  const live = (id?: string) =>
    state.items.find(
      (item) =>
        item.id === id &&
        item.kind === "account" &&
        !item.archived &&
        accountTypeOf(item) !== "loan" &&
        currencyOf(item) === currencyOf(account),
    );
  const payer = side === "debt" || isScheduled(terms) ? live(own.payFromId) : undefined;
  // Платить не с чего — приложение только напомнит, как и сервер
  const mode: InterestPlan["mode"] = own.mode ?? (isScheduled(terms) && !payer ? "reminder" : "operation");
  const due = payOn(account, state.entries, rule, terms, side, after, date);
  const base = { account, mode, side, date, payer, item: interestItemOf(state.items, account) };
  if (isScheduled(terms)) {
    if (!due.interest && !due.principal) return undefined;
    return { ...base, interest: due.interest, principal: due.principal, payment: due.interest + due.principal };
  }
  const interest = Math.round(due.interest / 100) * 100;
  const payment = payer ? own.payment : undefined;
  const debt = Math.max(-accountBalance(account, state.entries), 0);
  const parts = payment ? splitPayment(payment, interest, debt) : { interest, principal: 0 };
  return { ...base, interest: parts.interest, payment, principal: parts.principal, payout: side === "asset" ? (live(own.payoutId) ?? account) : undefined };
}
// Напоминание приходит за столько дней до платежа
export const interestDue = (row: InterestPlan) =>
  row.mode === "reminder" && addDays(row.date, -(row.account.terms?.before ?? 0)) <= today;
export const interestPlans = (state: FinanceState): InterestPlan[] =>
  state.items.flatMap((item) => interestPlan(state, item) ?? []);

// Напоминание счета записано или пропущено: следующее — через месяц
export const withInterestDone = (state: FinanceState, id: string, date: string): FinanceState => ({
  ...state,
  items: state.items.map((item) =>
    item.id === id && item.interest ? { ...item, interest: { ...item.interest, last: date } } : item,
  ),
});

// ---------- список и лента ----------

export type PlanRow = { date: string } & (
  | { plan: Plan; interest?: undefined }
  | { plan?: undefined; interest: InterestPlan }
);
// Строки вкладки, ближайшие сверху
export function planRows(state: FinanceState, mode: Plan["mode"]): PlanRow[] {
  const known = new Set(state.items.map((item) => item.id));
  return [
    ...(state.plans ?? [])
      .filter((plan) => plan.mode === mode && known.has(plan.sourceId) && known.has(plan.targetId))
      .map((plan) => ({ plan, date: plan.date })),
    ...interestPlans(state)
      .filter((row) => row.mode === mode)
      .map((interest) => ({ interest, date: interest.date })),
  ].sort((left, right) => (left.date < right.date ? -1 : left.date > right.date ? 1 : 0));
}

// Операции дня начисления — как их запишет сервер
export function interestEntries(row: InterestPlan, date = row.date): Omit<Entry, "id">[] {
  const base = { date, note: "", tags: [], repeat: null, origin: "interest" as const };
  const { account, item, payer } = row;
  const debt = row.side === "debt";
  const made: Omit<Entry, "id">[] = [];
  if (item && row.interest > 0)
    made.push(
      debt
        ? { ...base, sourceId: (payer ?? account).id, targetId: item.id, amount: row.interest, forId: account.id }
        : { ...base, sourceId: item.id, targetId: (payer ?? row.payout ?? account).id, amount: row.interest, forId: account.id },
    );
  if (payer && row.principal > 0)
    made.push({ ...base, sourceId: debt ? payer.id : account.id, targetId: debt ? account.id : payer.id, amount: row.principal });
  return made;
}

// Запланированные операции ленты: с сегодня и не дальше месяца вперед —
// иначе ежедневный повтор закрыл бы собой всю ленту за год
export function plannedEntries(state: FinanceState, from: string, to: string): Entry[] {
  const start = from > today ? from : today;
  const month = addDays(today, 31);
  const end = to < month ? to : month;
  if (end < start) return [];
  const entries = planRows(state, "operation").flatMap((row): Entry[] => {
    if (!row.plan)
      return row.date < start || row.date > end
        ? []
        : interestEntries(row.interest).map((entry, index) => ({ ...entry, id: `interest:${row.interest.account.id}:${index}` }));
    const { plan } = row;
    return datesOf(plan, start, end).map((date) => ({
      id: `plan:${plan.id}:${date}`,
      planId: plan.id,
      sourceId: plan.sourceId,
      targetId: plan.targetId,
      amount: plan.amount,
      ...(plan.targetAmount === undefined ? {} : { targetAmount: plan.targetAmount }),
      note: plan.note,
      tags: plan.tags,
      ...(plan.who ? { who: plan.who, ...(plan.whoKind ? { whoKind: plan.whoKind } : {}) } : {}),
      repeat: null,
      date,
    }));
  });
  return entries.sort((left, right) => (left.date < right.date ? 1 : left.date > right.date ? -1 : 0));
}

// Доходы и расходы за будущий период — только операции: напоминания денег
// не меняют. Другие валюты — по последнему курсу
export function plannedTotals(state: FinanceState, from: string, to: string) {
  const sums = { income: 0, expense: 0 };
  const items = new Map(state.items.map((item) => [item.id, item]));
  const add = (entry: Pick<Entry, "sourceId" | "targetId" | "amount">, times = 1) => {
    const source = items.get(entry.sourceId);
    const target = items.get(entry.targetId);
    const income = source?.kind === "income";
    if (!income && target?.kind !== "expense") return;
    const sum = times * (inMain(state, entry.amount, currencyOf(income ? target : source)) ?? 0);
    if (income) sums.income += sum;
    else sums.expense += sum;
  };
  for (const row of planRows(state, "operation"))
    if (row.plan) add(row.plan, datesOf(row.plan, from, to).length);
    else if (dueDates(payRule(row.interest.account.interest!), row.interest.account.terms, addDays(from, -1), to).length)
      for (const entry of interestEntries(row.interest)) add(entry);
  return sums;
}
