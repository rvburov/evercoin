// Условия счета: кредиты и займы (взяли и выдали), кредитная карта, мелкие
// долги, вклад, вложения. Платеж дня, график до конца срока и предпросмотр
// в карточке счета считает одна функция — payOn: сервер записывает то же,
// что показывает экран. Суммы в копейках, ставка — сотые доли процента в год
import { accountBalance, credited, type LedgerEntry, type LedgerItem } from "./balance.js";
import { addDays, daysIn, ymd } from "./dates.js";
import { accrualDates, interestFor, isRate, splitPayment, type InterestOptions, type InterestSide } from "./interest.js";

export const LOAN_VIEWS = ["bank-loan", "credit-card", "org-loan", "person-loan", "org-lent", "person-lent", "debts"] as const;
export type LoanView = (typeof LOAN_VIEWS)[number];
// annuity — платеж одинаковый, diff — долг равными частями, interest — проценты
// каждый раз, долг в конце, end — все в конце срока, free — без графика
export const METHODS = ["annuity", "diff", "interest", "end", "free"] as const;
export type Method = (typeof METHODS)[number];
export const TERM_UNITS = ["day", "month", "year"] as const;
export type TermUnit = (typeof TERM_UNITS)[number];
export const PAYOUTS = ["day", "quarter", "year", "end"] as const;

export interface Paper {
  id: string;
  name: string;
  icon: string;
  // Сколько вложили и сколько стоит сейчас
  put: number;
  now: number;
}
export interface Terms {
  view?: LoanView | undefined;
  // У кого взяли или кому выдали
  who?: string | undefined;
  // Сумма по договору и день выдачи или открытия. Последний день — until ставки
  sum?: number | undefined;
  start?: string | undefined;
  // Срок, как его ввели; нет, а until есть — ввели датой
  term?: { count: number; unit: TermUnit } | undefined;
  // Ставку ввели в месяц или в день; хранится всегда годовая
  rateUnit?: "month" | "day" | undefined;
  method?: Method | undefined;
  // Проценты: month — 1/12 ставки за месяц, min — на минимальный остаток месяца,
  // fromStart — день выдачи тоже считается
  basis?: "month" | undefined;
  base?: "min" | undefined;
  fromStart?: boolean | undefined;
  // Начисляются в другое число месяца, а платеж — в свой день
  accrualDay?: number | undefined;
  // Вклад: проценты не каждый месяц
  every?: (typeof PAYOUTS)[number] | undefined;
  // Напомнить за столько дней
  before?: number | undefined;
  // Кредитная карта. Проценты по ней сами не записываются
  limit?: number | undefined;
  grace?: number | undefined;
  cardRate?: number | undefined;
  monthStart?: number | undefined;
  minShare?: number | undefined;
  // Вложения: вложено к заведению счета; дальше — переводы
  put?: number | undefined;
  papers?: Paper[] | undefined;
  remindDay?: number | undefined;
  valued?: string | undefined;
  dividendsId?: string | undefined;
}
// Расписание платежей или начислений счета
export interface PayRule {
  rate: number;
  day: number;
  since: string;
  last?: string | undefined;
  until?: string | undefined;
  payment?: number | undefined;
}
export interface PayRow {
  date: string;
  interest: number;
  principal: number;
  pay: number;
  // Остаток после платежа, без знака
  left: number;
}

export const isLent = (terms?: Terms | null) => terms?.view === "org-lent" || terms?.view === "person-lent";
// Выдали и вклад — проценты на плюс, доход; взяли — на долг, расход
export const sideOf = (accountType: string | null | undefined, terms?: Terms | null): InterestSide =>
  accountType === "loan" && !isLent(terms) ? "debt" : "asset";
// Платежи со счетом оплаты: долг гасится, а не только растут проценты
export const isScheduled = (terms?: Terms | null) =>
  terms?.view === "credit-card" || (terms?.method !== undefined && terms.method !== "free");

const clampDay = (year: number, month: number, day: number) => ymd(year, month, Math.min(day, daysIn(year, month)));
// Тот же день через n месяцев; в коротком месяце — последний
export function monthLater(date: string, n: number, day = Number(date.slice(8))): string {
  const index = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 + n;
  return clampDay(Math.floor(index / 12), (((index % 12) + 12) % 12) + 1, day);
}
// Последний платеж: срок от дня выдачи, в месяцах — в день платежа
export function termEnd(start: string, term: { count: number; unit: TermUnit }, day?: number): string {
  if (term.unit === "day") return addDays(start, term.count);
  return monthLater(start, term.count * (term.unit === "year" ? 12 : 1), day);
}
// Проценты до первого дня: со следующего дня после выдачи или с самого дня
export const accrualStart = (terms: Pick<Terms, "start" | "fromStart">) =>
  terms.start === undefined ? undefined : terms.fromStart ? addDays(terms.start, -1) : terms.start;

const STEP = { quarter: 3, year: 12 } as const;
// Дни платежей или начислений после after и не позже upTo
export function dueDates(rule: PayRule, terms: Terms | null | undefined, after: string, upTo: string): string[] {
  const end = rule.until !== undefined && rule.until < upTo ? rule.until : upTo;
  if (terms?.method === "end" || terms?.every === "end")
    return rule.until !== undefined && rule.until > after && rule.until <= upTo ? [rule.until] : [];
  if (terms?.every === "day") {
    const dates: string[] = [];
    for (let date = addDays(after, 1); date <= end; date = addDays(date, 1)) dates.push(date);
    return dates;
  }
  const dates = accrualDates(rule.day, after, upTo, rule.until);
  const start = terms?.start;
  if (start === undefined) return dates;
  const month = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  if (terms?.every !== undefined)
    return dates.filter((date) => date === rule.until || (date > start && (month(date) - month(start)) % STEP[terms.every as "quarter" | "year"] === 0));
  // Первый платеж — не раньше следующего месяца после выдачи
  return isScheduled(terms) && terms?.view !== "credit-card"
    ? dates.filter((date) => date === rule.until || month(date) > month(start))
    : dates;
}

// Прошлый платеж, а до первого — начало счета процентов
export const afterOf = (rule: Pick<PayRule, "since" | "last">) =>
  rule.last !== undefined && rule.last > rule.since ? rule.last : rule.since;

// С какого дня считать новый счет. Старый кредит заводят с остатком: прошлые
// платежи не записываются, last — последний из них
export function startOf(rule: Omit<PayRule, "since" | "last">, terms: Terms | null | undefined, today: string): { since: string; last?: string } {
  const since = terms ? accrualStart(terms) : undefined;
  if (since === undefined) return { since: today };
  const last = dueDates({ ...rule, since }, terms, since, addDays(today, -1)).at(-1);
  return last === undefined ? { since } : { since, last };
}

// По какой день посчитаны проценты платежа date
function accrualEnd(rule: PayRule, terms: Terms | null | undefined, date: string): string {
  const day = terms?.accrualDay;
  if (day === undefined || date === rule.until) return date;
  const own = clampDay(Number(date.slice(0, 4)), Number(date.slice(5, 7)), day);
  return own <= date ? own : monthLater(date, -1, day);
}
export const interestOptions = (rule: Pick<PayRule, "day">, terms?: Terms | null): InterestOptions => ({
  ...(terms?.basis === "month" ? { basis: "month" } : {}),
  ...(terms?.base === "min" ? { base: "min" } : {}),
  ...(terms?.rateUnit === "day" ? { fixedYear: true } : {}),
  day: terms?.accrualDay ?? rule.day,
});

type Account = Pick<LedgerItem, "id" | "opening">;
const restOn = (account: Account, entries: readonly LedgerEntry[], side: InterestSide, date?: string) => {
  const balance = accountBalance(account, date === undefined ? entries : entries.filter((entry) => entry.date <= date));
  return Math.max(side === "debt" ? -balance : balance, 0);
};

// Что платят в день date: проценты и часть долга. after — прошлый платеж
export function payOn(
  account: Account,
  entries: readonly LedgerEntry[],
  rule: PayRule,
  terms: Terms | null | undefined,
  side: InterestSide,
  after: string,
  date: string,
): { interest: number; principal: number } {
  if (terms?.view === "credit-card") return { interest: 0, principal: cardDue(account, entries, terms, date, date) };
  const from = after === rule.since ? after : accrualEnd(rule, terms, after);
  const interest = isRate(rule.rate)
    ? interestFor(account, entries, rule.rate, side, from, accrualEnd(rule, terms, date), interestOptions(rule, terms))
    : 0;
  if (!isScheduled(terms)) return { interest, principal: 0 };
  const left = restOn(account, entries, side, date);
  if (!left) return { interest, principal: 0 };
  if (date === rule.until) return { interest, principal: left };
  if (terms!.method === "diff") return { interest, principal: Math.min(rule.payment ?? 0, left) };
  if (terms!.method === "annuity") return splitPayment(rule.payment ?? 0, interest, left);
  return { interest, principal: 0 };
}

// График от прошлого платежа до конца срока или пока долг не кончится.
// grows — проценты остаются на счете: вклад с капитализацией, долг без графика
export function payRows(
  account: Account,
  entries: readonly LedgerEntry[],
  rule: PayRule,
  terms: Terms | null | undefined,
  side: InterestSide,
  { grows = false, limit = 600, upTo }: { grows?: boolean; limit?: number; upTo?: string } = {},
): PayRow[] {
  const own = entries.filter((entry) => entry.sourceId === account.id || entry.targetId === account.id);
  const rows: PayRow[] = [];
  let after = afterOf(rule);
  const end = upTo ?? rule.until ?? monthLater(after, 600);
  for (const date of dueDates(rule, terms, after, end)) {
    if (rows.length >= limit) break;
    const { interest, principal } = payOn(account, own, rule, terms, side, after, date);
    after = date;
    const change = (grows ? interest : 0) - principal;
    if (change) {
      const into = side === "asset" ? change > 0 : change < 0;
      own.push({ sourceId: into ? "" : account.id, targetId: into ? account.id : "", amount: Math.abs(change), date });
    }
    const left = restOn(account, own, side, date);
    if (!interest && !principal && !left) break;
    rows.push({ date, interest, principal, pay: interest + principal, left });
    if (!left && principal) break;
  }
  return rows;
}

// Платеж в месяц на n месяцев: аннуитетный или равная часть долга
export function monthlyPayment(method: Method, sum: number, rate: number, n: number): number {
  if (n < 1) return sum;
  if (method !== "annuity" || !rate) return Math.round(sum / n);
  const month = rate / 120_000;
  return Math.round((sum * month) / (1 - (1 + month) ** -n));
}
// Сколько платежей от after до конца срока
export const paymentsLeft = (rule: PayRule, terms: Terms | null | undefined, after = afterOf(rule)) =>
  rule.until === undefined ? 0 : dueDates(rule, terms, after, rule.until).length;

export const totalOf = (rows: readonly PayRow[], key: "interest" | "principal" | "pay") =>
  rows.reduce((sum, row) => sum + row[key], 0);

// Досрочно: долг уже меньше на extra. shorter — платеж прежний, срок меньше,
// lighter — срок прежний, платеж меньше
export function prepay(
  account: Account,
  entries: readonly LedgerEntry[],
  rule: PayRule,
  terms: Terms,
  side: InterestSide,
  extra: number,
  date: string,
) {
  const before = payRows(account, entries, rule, terms, side);
  const paid = [
    ...entries,
    side === "debt"
      ? { sourceId: "", targetId: account.id, amount: extra, date }
      : { sourceId: account.id, targetId: "", amount: extra, date },
  ];
  const left = restOn(account, paid, side);
  const shorter = payRows(account, paid, rule, terms, side);
  const payment = monthlyPayment(terms.method ?? "annuity", left, rule.rate, paymentsLeft(rule, terms));
  const lighter = payRows(account, paid, { ...rule, payment }, terms, side);
  const saved = (rows: PayRow[]) => totalOf(before, "interest") - totalOf(rows, "interest");
  return {
    left,
    shorter: { rows: shorter, until: shorter.at(-1)?.date, months: before.length - shorter.length, saved: saved(shorter) },
    lighter: { rows: lighter, payment, saved: saved(lighter) },
  };
}

// ---------- кредитная карта ----------

// Доступно: лимит минус долг; переплата прибавляется
export const cardFree = (limit: number, balance: number) => limit + balance;
// Начало расчетного месяца банка, в который попадает день
const periodStart = (day: string, start: number) => {
  const own = clampDay(Number(day.slice(0, 4)), Number(day.slice(5, 7)), start);
  return own <= day ? own : monthLater(day, -1, start);
};
// Сколько внести до date, чтобы не было процентов: долг на конец прошлого
// расчетного месяца без того, что уже внесли после. today — по какой день есть операции
export function cardDue(account: Account, entries: readonly LedgerEntry[], terms: Terms, date: string, today: string): number {
  const debt = restOn(account, entries, "debt", today);
  const closed = addDays(periodStart(date, terms.monthStart ?? 1), -1);
  if (closed >= today) return debt;
  const paid = entries.reduce(
    (sum, entry) => sum + (entry.targetId === account.id && entry.date > closed && entry.date <= today ? credited(entry) : 0),
    0,
  );
  return Math.min(debt, Math.max(restOn(account, entries, "debt", closed) - paid, 0));
}
// До какого дня без процентов: начало месяца покупок плюс льготный период
export const graceEnd = (terms: Terms, today: string) =>
  terms.grace === undefined ? undefined : addDays(periodStart(today, terms.monthStart ?? 1), terms.grace - 1);
export const minPayment = (debt: number, share: number) => Math.round((debt * share) / 10_000);

// ---------- вложения ----------

// Вложено: сколько было при заведении счета и переводы туда и обратно
export function investedIn(
  account: Account,
  entries: readonly LedgerEntry[],
  put: number,
  isAccount: (id: string) => boolean,
  date?: string,
): number {
  let sum = put;
  for (const entry of entries) {
    if (date !== undefined && entry.date > date) continue;
    if (entry.targetId === account.id && isAccount(entry.sourceId)) sum += credited(entry);
    else if (entry.sourceId === account.id && isAccount(entry.targetId)) sum -= entry.amount;
  }
  return sum;
}

// ---------- мелкие долги ----------

export interface WhoEntry extends LedgerEntry {
  who?: string | undefined;
  whoKind?: "org" | undefined;
}
export const whoKey = (name: string) => name.trim().toLowerCase().replaceAll("ё", "е");
export interface Debtor<T extends WhoEntry = WhoEntry> {
  name: string;
  org: boolean;
  // С плюсом — должны вам, с минусом — должны вы
  sum: number;
  entries: T[];
}
// Кто кому должен внутри счета «Долги»: остаток по каждому имени
export function debtors<T extends WhoEntry>(accountId: string, entries: readonly T[]): Debtor<T>[] {
  const people = new Map<string, Debtor<T>>();
  for (const entry of entries) {
    if (!entry.who || (entry.sourceId !== accountId && entry.targetId !== accountId)) continue;
    const key = whoKey(entry.who);
    const one = people.get(key) ?? { name: entry.who, org: entry.whoKind === "org", sum: 0, entries: [] };
    one.sum += entry.targetId === accountId ? credited(entry) : -entry.amount;
    one.entries.push(entry);
    people.set(key, one);
  }
  return [...people.values()].sort((left, right) => Math.abs(right.sum) - Math.abs(left.sum));
}
