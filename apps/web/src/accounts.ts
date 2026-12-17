// Условия счета: что ввели в карточке → что сохранить, платежи графика,
// карта, вклад, вложения и долги для экрана счета. Формулы — packages/domain
import {
  MAX_RATE, accrualStart, addDays, afterOf, cardFree, daysBetween, debtors, dueDates, investedIn, isRate, isScheduled,
  monthLater, monthlyPayment, payRows, startOf, termEnd, totalOf,
  type Debtor, type LoanView, type Method, type Paper, type PayRow, type PayRule, type TermUnit, type Terms,
} from "@evercoin/domain";
import {
  accountTypeOf, balanceOf, currencyOf, ensureSystem, newId, payRule, sideOfItem, today,
  type AccountType, type Currency, type Entry, type FinanceItem, type FinanceState, type InterestSettings,
} from "./data";

// Что показывает карточка: вид кредита или займа, вклад, вложения
export type View = LoanView | "deposit" | "invest";
export const LOAN_GROUPS = [
  ["took", ["bank-loan", "credit-card", "org-loan", "person-loan"]],
  ["gave", ["org-lent", "person-lent"]],
  ["many", ["debts"]],
] as const satisfies readonly (readonly [string, readonly LoanView[]])[];
const LENT: readonly View[] = ["org-lent", "person-lent"];
const PEOPLE: readonly View[] = ["person-loan", "org-lent", "person-lent"];
export const viewOf = (type: AccountType, terms?: Terms): View | undefined =>
  type === "deposit" ? "deposit" : type === "investment" ? "invest" : type === "loan" ? terms?.view : undefined;
// Кредит или займ с суммой и сроком, а не карта и не список долгов
export const isCredit = (view?: View) => view !== undefined && !["credit-card", "debts", "deposit", "invest"].includes(view);

// Поля карточки. Пустое (undefined) — не трогали, берется обычное для вида
export interface AccountForm {
  view: View;
  who: string;
  sum: number;
  // Остаток из банка: вписали сами, а не по графику
  left?: number;
  // Платеж в месяц у кредита без срока: вписали раньше, по графику не посчитать
  payment?: number;
  // Ставка, как ввели: сотые доли процента в год, месяц или день
  rate: number;
  rateUnit: "year" | "month" | "day";
  // Срок числом или датой; count 0 и пустая until — без срока
  count: number;
  unit: TermUnit;
  until: string;
  start: string;
  day?: number;
  method?: Method;
  basis?: "month";
  base?: "min";
  fromStart?: boolean;
  accrualDay?: number;
  every?: Terms["every"];
  before?: number;
  mode?: "operation" | "reminder";
  // Деньги пришли на счет или ушли с него; у рассрочки — расход на покупку
  moneyId: string;
  payFromId: string;
  payoutId: string;
  itemId: string;
  limit: number;
  grace: number;
  cardRate: number;
  monthStart?: number;
  minShare: number;
  put?: number;
  papers: Paper[];
  remindDay: number;
  dividendsId: string;
}

const RATE_TIMES = { year: 1, month: 12, day: 365 } as const;
export const yearRate = (form: Pick<AccountForm, "rate" | "rateUnit">) =>
  Math.min(Math.round(form.rate * RATE_TIMES[form.rateUnit]), MAX_RATE);

export function formOf(item: FinanceItem, view: View, balance: number, defaults: { moneyId?: string; payFromId?: string } = {}): AccountForm {
  const { interest, terms = {} } = item;
  const rateUnit = terms.rateUnit ?? "year";
  const fresh = !interest && !item.terms;
  // Прежней кредитке задали вид: ставка — в условия, списывать долг сам не начнет
  const turned = view === "credit-card" && !item.terms;
  return {
    view,
    who: terms.who ?? "",
    sum: terms.sum ?? Math.abs(balance),
    rate: interest ? Math.round(interest.rate / RATE_TIMES[rateUnit]) : 0,
    rateUnit,
    count: terms.term?.count ?? 0,
    unit: terms.term?.unit ?? "month",
    until: terms.term ? "" : (interest?.until ?? ""),
    start: terms.start ?? (interest ? "" : today),
    payment: interest && !interest.until ? interest.payment : undefined,
    day: interest?.day,
    method: terms.method,
    basis: terms.basis,
    base: terms.base,
    fromStart: terms.fromStart,
    accrualDay: terms.accrualDay,
    every: terms.every,
    before: terms.before,
    mode: interest && !turned ? (interest.mode ?? "operation") : undefined,
    moneyId: defaults.moneyId ?? "",
    payFromId: interest?.payFromId ?? (fresh ? (defaults.payFromId ?? "") : ""),
    payoutId: interest?.payoutId ?? "",
    itemId: interest?.itemId ?? "",
    limit: terms.limit ?? 0,
    grace: terms.grace ?? 0,
    cardRate: terms.cardRate ?? (turned ? (interest?.rate ?? 0) : 0),
    monthStart: terms.monthStart,
    minShare: terms.minShare ?? 0,
    put: terms.put,
    papers: terms.papers ?? [],
    remindDay: terms.remindDay ?? 0,
    dividendsId: terms.dividendsId ?? "",
  };
}

// Нет ставки — рассрочка или дата возврата, нет срока — просто долг
function methodOf(form: AccountForm, hasTerm: boolean): Method {
  if (!hasTerm) return form.payment ? "annuity" : "free";
  if (form.method) return form.method;
  if (form.view === "org-loan") return form.unit === "day" && form.count ? "end" : "annuity";
  if (PEOPLE.includes(form.view)) return form.rate ? "interest" : "end";
  return "annuity";
}

export interface Settled {
  side: "debt" | "asset";
  rate: number;
  day: number;
  until?: string;
  method: Method;
  mode: "operation" | "reminder";
  before: number;
  terms: Terms;
  // Расписание; нет — ни ставки, ни срока
  rule?: PayRule;
  // Без прошлых платежей: деньги можно записать переводом
  isFresh: boolean;
  // Остаток по графику на сегодня, без знака
  left: number;
  // Весь график от выдачи
  rows: PayRow[];
  passed: number;
}

const clean = (terms: Terms): Terms => Object.fromEntries(Object.entries(terms).filter(([, value]) => value !== undefined && value !== "")) as Terms;

// Карточка целиком: условия, расписание и график от суммы, ставки и срока
export function settle(form: AccountForm): Settled {
  const { view } = form;
  const lent = LENT.includes(view);
  const side = lent || view === "deposit" || view === "invest" ? "asset" : "debt";
  const rate = yearRate(form);
  const start = form.start || undefined;
  const from = start ?? today;
  const own = form.day ?? Number(from.slice(8));
  const untilRaw = form.count ? termEnd(from, { count: form.count, unit: form.unit }, isCredit(view) ? own : undefined) : form.until || undefined;
  const credit = isCredit(view);
  const until = untilRaw !== undefined && untilRaw > from ? untilRaw : undefined;
  const method = methodOf(form, until !== undefined);
  const scheduled = credit && method !== "free";
  const day = scheduled && method === "end" && until ? Number(until.slice(8)) : own;
  const people = PEOPLE.includes(view);
  const mode = form.mode ?? (people || view === "credit-card" || (credit && !form.payFromId) ? "reminder" : "operation");
  const before = form.before ?? (people || view === "deposit" || view === "credit-card" ? 3 : 0);
  const shared: Terms = {
    start,
    // Когда взяли, не знаем — срок хранится датой, иначе он сдвигался бы каждый день
    ...(form.count && start ? { term: { count: form.count, unit: form.unit } } : {}),
    ...(form.rateUnit !== "year" ? { rateUnit: form.rateUnit } : {}),
    basis: form.basis,
    fromStart: form.fromStart || undefined,
  };
  const terms: Terms = clean(
    view === "debts"
      ? { view }
      : view === "credit-card"
        ? { view, limit: form.limit || undefined, grace: form.grace || undefined, cardRate: form.cardRate || undefined, monthStart: form.monthStart, minShare: form.minShare || undefined, before: form.day ? before : undefined }
        : view === "deposit"
          ? { ...shared, sum: form.sum || undefined, base: form.base, every: form.every === "end" && !until ? undefined : form.every, before: until ? before : undefined }
          : view === "invest"
            ? { ...(rate || until ? shared : {}), put: form.put, papers: form.papers.length ? form.papers : undefined, remindDay: form.remindDay || undefined, dividendsId: form.dividendsId }
            : { ...shared, view, who: form.who.trim() || undefined, sum: form.sum || undefined, method, accrualDay: form.accrualDay, before: mode === "reminder" ? before : undefined },
  );
  const has = view === "credit-card" ? form.day !== undefined : view !== "debts" && (rate > 0 || scheduled);
  if (!has) return { side, rate, day, until, method, mode, before, terms, isFresh: from === today || !until, left: form.sum, rows: [], passed: 0 };
  if (view === "credit-card") {
    const rule = { rate: 0, day, since: today };
    return { side, rate: 0, day, method, mode, before, terms, rule, isFresh: true, left: form.sum, rows: [], passed: 0 };
  }
  const first = { rate, day, ...(until ? { until } : {}), since: accrualStart({ start: from, fromStart: form.fromStart })! };
  const payment = !until && method !== "free" ? form.payment : method === "annuity" || method === "diff" ? monthlyPayment(method, form.sum, rate, dueDates(first, terms, first.since, until ?? from).length) : undefined;
  const full = { ...first, ...(payment ? { payment } : {}) };
  const begun = startOf(full, terms, today);
  const rows = rowsOf(form.sum, side, full, terms, grows(form.view, form.payoutId, method), until);
  const passed = begun.last === undefined ? 0 : rows.filter((row) => row.date <= begun.last!).length;
  const left = passed ? rows[passed - 1]!.left : form.sum;
  return { side, rate, day, until, method, mode, before, terms, rule: { ...full, ...begun }, isFresh: passed === 0, left, rows, passed };
}
// Проценты остаются на счете: вклад с капитализацией, долг без графика
const grows = (view: View, payoutId: string, method: Method) => (isCredit(view) ? method === "free" : !payoutId);
function rowsOf(sum: number, side: "debt" | "asset", rule: PayRule, terms: Terms, grow: boolean, until?: string): PayRow[] {
  const account = { id: "x", opening: side === "debt" ? -sum : sum };
  // Без срока — год вперед от сегодняшнего дня
  return payRows(account, [], rule, terms, side, { grows: grow, ...(until || rule.payment ? {} : { upTo: monthLater(today > rule.since ? today : rule.since, 12) }) });
}

// Что сохранить: условия, расписание, остаток со знаком и операция открытия
export function accountFrom(
  form: AccountForm,
  item: FinanceItem,
  { isNew, balance, currency, items }: { isNew: boolean; balance: number; currency: Currency; items: readonly FinanceItem[] },
): { terms?: Terms; interest?: InterestSettings; balance: number; moves: Omit<Entry, "id">[] } {
  const done = settle(form);
  const { side, rule, terms } = done;
  const live = (id: string) => items.find((other) => other.id === id && other.kind === "account" && !other.archived && currencyOf(other) === currency);
  const before = item.interest;
  // Дату выдачи не трогали — счет идет дальше с того же дня
  const same = before && (terms.start === undefined || terms.start === item.terms?.start);
  const interest: InterestSettings | undefined = rule && {
    rate: rule.rate,
    day: rule.day,
    ...(rule.until ? { until: rule.until } : {}),
    since: same ? before.since : rule.since,
    ...(same ? (before.last ? { last: before.last } : {}) : rule.last ? { last: rule.last } : {}),
    ...(done.mode === "reminder" ? { mode: "reminder" as const } : {}),
    ...(rule.payment ? { payment: keptPayment(item, form) ?? rule.payment } : {}),
    ...(isScheduled(terms) && live(form.payFromId) ? { payFromId: form.payFromId } : {}),
    ...(!isCredit(form.view) && form.view !== "credit-card" && live(form.payoutId) ? { payoutId: form.payoutId } : {}),
    ...(form.itemId ? { itemId: form.itemId } : {}),
  };
  const own = { ...(Object.keys(terms).length ? { terms } : {}), interest };
  if (form.view === "debts") return { ...own, balance, moves: [] };
  const left = balanceFrom(form, { isNew, balance }, done);
  const signed = side === "debt" ? -left : left;
  // У вложений и кредитной карты строки с деньгами нет: только остаток
  const asks = isCredit(form.view) || form.view === "deposit";
  const money = asks && items.find((other) => other.id === form.moneyId && !other.archived && other.id !== item.id);
  if (!isNew || !done.isFresh || !money || !form.sum) return { ...own, balance: signed, moves: [] };
  const who = isDebts(money) && form.who.trim() ? { who: form.who.trim(), ...(form.view.startsWith("org") ? { whoKind: "org" as const } : {}) } : {};
  const pair = side === "debt" ? { sourceId: item.id, targetId: money.id } : { sourceId: money.id, targetId: item.id };
  return { ...own, balance: signed, moves: [{ ...pair, amount: form.sum, date: form.start || today, note: "", tags: [], repeat: null, ...who }] };
}
// Платеж после досрочного погашения другой, чем по договору: пока условия
// прежние, остается он
function keptPayment(item: FinanceItem, form: AccountForm): number | undefined {
  const { interest, terms } = item;
  if (!interest?.payment || !terms?.view) return undefined;
  const was = settle(formOf(item, form.view, 0));
  const now = settle(form);
  return was.rule?.payment === now.rule?.payment && was.until === now.until && was.method === now.method ? interest.payment : undefined;
}
// Остаток: вписали сами, прежний у заведенного счета, по графику у нового
export function balanceFrom(form: AccountForm, { isNew, balance }: { isNew: boolean; balance: number }, done = settle(form)): number {
  if (form.left !== undefined) return form.left;
  return isNew ? done.left : done.side === "debt" ? -balance : balance;
}

// ---------- график счета ----------

export interface Plan {
  rows: PayRow[];
  passed: number;
  // Сколько взяли, выдали или положили
  sum: number;
  left: number;
}
// Прошлые платежи — из операций, а до них по договору; будущие — от
// нынешнего остатка: досрочное погашение и правки уже учтены
export function planOf(state: FinanceState, account: FinanceItem): Plan | undefined {
  const { interest, terms } = account;
  if (!interest) return undefined;
  const side = sideOfItem(account);
  const sign = side === "debt" ? -1 : 1;
  const rule = payRule(interest);
  const left = Math.max(sign * balanceOf(state, account), 0);
  const growing = !isScheduled(terms) && !interest.payoutId;
  const coming = payRows(account, state.entries, rule, terms, side, {
    grows: growing,
    ...(rule.until || (rule.payment && !growing) ? {} : { upTo: monthLater(today, 12) }),
  });
  const sum = terms?.sum ?? left;
  const last = afterOf(rule);
  const start = terms?.start;
  if (start === undefined || rule.last === undefined) return { rows: coming, passed: 0, sum, left };
  const full: PayRule = { ...rule, since: accrualStart({ start, fromStart: terms?.fromStart })!, last: undefined };
  const theory = rowsOf(sum, side, full, terms!, growing, last);
  const dates = dueDates(full, terms, full.since, last);
  const byId = new Map(state.items.map((item) => [item.id, item]));
  const scheduled = isScheduled(terms);
  // Платеж вносят и на день раньше, и на день позже: он — у ближайшей даты
  const near = [...dates, coming[0]?.date ?? monthLater(last, 1)];
  const closest = (date: string) => near.reduce((best, _, index) => (Math.abs(daysBetween(near[index]!, date)) < Math.abs(daysBetween(near[best]!, date)) ? index : best), 0);
  const made = near.map(() => ({ interest: 0, principal: 0, change: 0, real: false }));
  for (const entry of state.entries) {
    const into = entry.targetId === account.id;
    const ours = into || entry.sourceId === account.id;
    if ((!ours && entry.forId !== account.id) || entry.date < start || entry.date > today) continue;
    const other = byId.get(into ? entry.sourceId : entry.targetId);
    const isInterest = entry.forId === account.id && other?.system !== "growth" && other?.system !== "loss";
    const back = scheduled && ours && other?.kind === "account" && into === (side === "debt");
    // Деньги при выдаче — начало счета, а не движение в графике
    if (!isInterest && !back && entry.date === start) continue;
    const row = made[closest(entry.date)]!;
    if (isInterest) row.interest += entry.amount;
    if (back) row.principal += entry.amount;
    if (ours) row.change += (into ? 1 : -1) * sign * entry.amount;
    row.real ||= isInterest || back;
  }
  // Счет завели с остатком: до первой операции — платежи по договору
  const firstReal = made.findIndex((row) => row.real);
  const past = dates.map((date, index): PayRow => {
    const row = made[index]!;
    const planned = theory[index];
    if (account.opening !== 0 && planned && (firstReal < 0 || index < firstReal)) {
      row.change += (growing ? planned.interest : 0) - planned.principal;
      return { ...planned, date };
    }
    return { date, interest: row.interest, principal: row.principal, pay: row.interest + row.principal, left: 0 };
  });
  // Остаток назад от сегодняшнего: сходится с книгой
  let rest = left - made.at(-1)!.change;
  for (let index = past.length - 1; index >= 0; index--) {
    past[index]!.left = Math.max(rest, 0);
    rest -= made[index]!.change;
  }
  return { rows: [...past, ...coming], passed: past.length, sum, left };
}
export { totalOf };

// Проценты за ближайший год, если не снимать: накопительный счет
export const yearAhead = (rows: PayRow[]) => totalOf(rows.slice(0, 12), "interest");

// ---------- экран ----------

// У каких счетов свой экран: остальные, как раньше, открывают ленту
export const hasScreen = (item: FinanceItem) => {
  if (item.kind !== "account" || item.archived) return false;
  const type = accountTypeOf(item);
  if (type === "loan") return item.terms?.view !== undefined && (item.terms.view !== "credit-card" || item.terms.limit !== undefined);
  if (type === "deposit") return isRate(item.interest?.rate ?? 0);
  return type === "investment" && item.terms?.put !== undefined;
};
export const hasLimit = (item: FinanceItem) => item.terms?.view === "credit-card" && item.terms.limit !== undefined;
// Доля лимита, которую занял долг: 0–1
export const usedShare = (limit: number, balance: number) => Math.min(Math.max(-balance / limit, 0), 1);
export const freeOn = (item: FinanceItem, balance: number) => cardFree(item.terms?.limit ?? 0, balance);

export const isDebts = (item?: FinanceItem) => item?.kind === "account" && item.terms?.view === "debts";
// Счет «Долги» среди сторон операции: у нее есть имя
export const debtsOf = (source?: FinanceItem, target?: FinanceItem) => (isDebts(source) ? source : isDebts(target) ? target : undefined);
export const peopleOf = (state: FinanceState, account: FinanceItem): Debtor<Entry>[] =>
  debtors(account.id, state.entries.filter((entry) => entry.date <= today));
export function debtTotals(people: readonly Debtor<Entry>[], balance: number) {
  const named = people.reduce((sum, one) => sum + one.sum, 0);
  // Остаток без имени: старые операции и сумма при заведении счета
  const rest = balance - named;
  const sums = [...people.map((one) => one.sum), rest];
  return {
    mine: sums.reduce((sum, one) => sum + Math.max(one, 0), 0),
    theirs: sums.reduce((sum, one) => sum + Math.max(-one, 0), 0),
    rest,
  };
}

// ---------- вложения ----------

export function putOf(state: FinanceState, account: FinanceItem, date?: string): number {
  const accounts = new Set(state.items.filter((item) => item.kind === "account").map((item) => item.id));
  return investedIn(account, state.entries, account.terms?.put ?? 0, (id) => accounts.has(id), date);
}
// Стоимость и вложенное на конец каждого из последних двенадцати месяцев
export function valueYear(state: FinanceState, account: FinanceItem) {
  return Array.from({ length: 12 }, (_, index) => {
    const month = monthLater(`${today.slice(0, 7)}-01`, index - 11);
    const end = addDays(monthLater(month, 1), -1);
    const date = end > today ? today : end;
    return { month: month.slice(0, 7), now: balanceOf(state, account, date), put: putOf(state, account, date) };
  });
}
// Дивиденды и купоны за год: доход за этот счет, кроме роста стоимости
export function dividendsOf(state: FinanceState, account: FinanceItem): number {
  const incomes = new Set(state.items.filter((item) => item.kind === "income" && item.system !== "growth").map((item) => item.id));
  const from = monthLater(today, -12);
  return state.entries.reduce(
    (sum, entry) =>
      sum + (entry.date > from && entry.date <= today && incomes.has(entry.sourceId) && (entry.forId === account.id || entry.targetId === account.id) ? entry.amount : 0),
    0,
  );
}

// Счет, с которого записывали в последний раз: для платежа, когда свой не выбран
export function lastAccount(state: FinanceState, currency: Currency, except?: string): FinanceItem | undefined {
  const open = state.items.filter(
    (item) => item.kind === "account" && !item.archived && item.id !== except && accountTypeOf(item) !== "loan" && currencyOf(item) === currency,
  );
  const everyday = open.filter((item) => accountTypeOf(item) === "current" || accountTypeOf(item) === "cash");
  const list = everyday.length ? everyday : open;
  const ids = new Set(list.map((item) => item.id));
  let last: Entry | undefined;
  for (const entry of state.entries) if (ids.has(entry.sourceId) && (!last || entry.date > last.date)) last = entry;
  return list.find((item) => item.id === last?.sourceId) ?? list[0];
}

// ---------- что записывают окна экрана счета ----------

type Move = Pick<Entry, "sourceId" | "targetId" | "amount"> & Partial<Pick<Entry, "who" | "whoKind" | "forId">>;
// Операция сегодня. settled — не платеж по графику: дату напоминания не закрывает
export const withMove = (state: FinanceState, move: Move): FinanceState => ({
  ...state,
  entries: [{ id: newId(), date: today, note: "", tags: [], repeat: null, settled: true, ...move }, ...state.entries],
});
const withItem = (state: FinanceState, id: string, change: (item: FinanceItem) => FinanceItem): FinanceState => ({
  ...state,
  items: state.items.map((item) => (item.id === id ? change(item) : item)),
});
// Досрочно: сумма сверх платежа гасит долг. payment — новый платеж, если
// уменьшают его, а не срок
export function withPrepaid(state: FinanceState, account: FinanceItem, payerId: string, sum: number, payment?: number): FinanceState {
  const debt = sideOfItem(account) === "debt";
  const next = withMove(state, { sourceId: debt ? payerId : account.id, targetId: debt ? account.id : payerId, amount: sum });
  return payment === undefined ? next : withItem(next, account.id, (item) => ({ ...item, interest: item.interest && { ...item.interest, payment } }));
}
// Новая стоимость вложений: разница — доход или расход «Вложения»
export function withValue(state: FinanceState, account: FinanceItem, now: number, papers?: Paper[]): FinanceState {
  const diff = now - balanceOf(state, account, today);
  const system = diff > 0 ? "growth" : "loss";
  const items = diff ? ensureSystem(state.items, [system]) : state.items;
  const tile = items.find((item) => item.system === system)?.id ?? "";
  const next = withItem({ ...state, items }, account.id, (item) => ({ ...item, terms: { ...item.terms, valued: today, ...(papers ? { papers } : {}) } }));
  return diff ? withMove(next, { sourceId: diff > 0 ? tile : account.id, targetId: diff > 0 ? account.id : tile, amount: Math.abs(diff), forId: account.id }) : next;
}
// Деньги, которые не вернут, или потерянные проценты — расход
export const withLoss = (state: FinanceState, account: FinanceItem, tileId: string, sum: number) =>
  withMove(state, { sourceId: account.id, targetId: tileId, amount: sum, forId: account.id });
// Вклад остается на счете без процентов
export const withoutInterest = (state: FinanceState, id: string) => withItem(state, id, (item) => ({ ...item, interest: undefined, terms: undefined }));
export const withArchived = (state: FinanceState, id: string) => withItem(state, id, (item) => ({ ...item, archived: true, interest: undefined }));
// Вклад на новый срок: карточка с сегодняшней датой и нынешней суммой
export function extended(state: FinanceState, account: FinanceItem): FinanceItem {
  const { last: _last, ...interest } = account.interest!;
  return { ...account, terms: { ...account.terms, start: today, sum: balanceOf(state, account, today) }, interest: { ...interest, since: today } };
}
