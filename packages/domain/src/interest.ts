// Проценты по счету: вклад и вложения приносят доход «Проценты», кредит —
// расход «Проценты по кредиту». Начисляются раз в месяц в день начисления
// за дни после прошлого начисления, по остатку на конец каждого дня.
// Ставка — годовых в сотых долях процента (16,5 % = 1650), как суммы
// в копейках: без дробей. День — 1/365 года, в високосном — 1/366.
import { accountBalance, credited, type LedgerEntry, type LedgerItem } from "./balance.js";
import { addDays, daysBetween, daysIn, ymd } from "./dates.js";

// 999,99 % годовых: с запасом для микрозаймов
export const MAX_RATE = 99_999;
export const isRate = (rate: number) => Number.isSafeInteger(rate) && rate > 0 && rate <= MAX_RATE;

// Вклад и вложения — проценты на остаток в плюсе, кредит — на долг (минус)
export type InterestSide = "asset" | "debt";

// Даты начисления после after и не позже upTo: число day каждого месяца,
// в коротком месяце — последний день. С until — последнее начисление
// в день окончания, дальше ничего
export function accrualDates(day: number, after: string, upTo: string, until?: string): string[] {
  const end = until && until < upTo ? until : upTo;
  const dates: string[] = [];
  let [year, month] = after.split("-").map(Number) as [number, number];
  for (;;) {
    const date = ymd(year, month, Math.min(day, daysIn(year, month)));
    if (date > end) break;
    if (date > after) dates.push(date);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  if (until && until <= upTo && until > after && dates.at(-1) !== until) dates.push(until);
  return dates;
}

const daysInYear = (year: number) => (daysIn(year, 2) === 29 ? 366 : 365);

export interface InterestOptions {
  // month — за месяц всегда 1/12 ставки, иначе по дням
  basis?: "month";
  // min — на минимальный остаток месяца, иначе на остаток каждого дня
  base?: "min";
  // Ставку дали за день: год — всегда 365 дней
  fixedYear?: boolean;
  // Число месяца, от которого идут месяцы начисления
  day?: number;
}

// Месяцы начисления внутри (from, to], с конца: [после какого дня, по какой].
// Первый может быть неполным — тогда full раньше from
function monthsOf(from: string, to: string, day?: number): { full: string; start: string; end: string }[] {
  const clamp = (year: number, month: number, date: number) => ymd(year, month, Math.min(date, daysIn(year, month)));
  let [year, month] = to.split("-").map(Number) as [number, number];
  const own = day !== undefined && clamp(year, month, day) === to ? day : Number(to.slice(8));
  const months = [];
  for (let end = to; end > from; ) {
    month -= 1;
    if (!month) {
      month = 12;
      year -= 1;
    }
    const full = clamp(year, month, own);
    months.push({ full, start: full > from ? full : from, end });
    end = full;
  }
  return months;
}

// Проценты за дни после from по to включительно, в копейках. Сумма точная:
// Σ остаток × ставка / (10 000 × дней в году), округление до копейки,
// половина — вверх. Тот же ответ должны давать Swift и Kotlin
export function interestFor(
  account: Pick<LedgerItem, "id" | "opening">,
  entries: readonly LedgerEntry[],
  rate: number,
  side: InterestSide,
  from: string,
  to: string,
  { basis, base, fixedYear, day }: InterestOptions = {},
): number {
  if (!isRate(rate) || to <= from) return 0;
  let balance = accountBalance(account, entries.filter((entry) => entry.date <= from));
  const byDay = new Map<string, number>();
  for (const entry of entries) {
    if (entry.date <= from || entry.date > to) continue;
    const delta =
      (entry.targetId === account.id ? credited(entry) : 0) - (entry.sourceId === account.id ? entry.amount : 0);
    if (delta) byDay.set(entry.date, (byDay.get(entry.date) ?? 0) + delta);
  }
  // Остатки по знаменателям: у високосного года и у каждого месяца свой
  const sums = new Map<number, bigint>();
  const add = (parts: number, sum: number) => sums.set(parts, (sums.get(parts) ?? 0n) + BigInt(sum));
  const months = basis || base ? monthsOf(from, to, day).reverse() : [{ full: from, start: from, end: to }];
  for (const { full, start, end } of months) {
    const days: [string, number][] = [];
    for (let date = addDays(start, 1); date <= end; date = addDays(date, 1)) {
      balance += byDay.get(date) ?? 0;
      days.push([date, Math.max(side === "asset" ? balance : -balance, 0)]);
    }
    const least = base === "min" ? days.reduce((min, [, sum]) => Math.min(min, sum), Infinity) : undefined;
    const inMonth = basis === "month" ? 12 * daysBetween(full, end) : undefined;
    for (const [date, sum] of days) {
      const value = least ?? sum;
      if (value) add(inMonth ?? (fixedYear ? 365 : daysInYear(Number(date.slice(0, 4)))), value);
    }
  }
  let numerator = 0n;
  let denominator = 1n;
  for (const [parts, sum] of sums) {
    const part = 10_000n * BigInt(parts);
    numerator = numerator * part + sum * BigInt(rate) * denominator;
    denominator *= part;
  }
  return Number((2n * numerator + denominator) / (2n * denominator));
}

// Платеж по кредиту делится на проценты (расход) и долг (перевод на кредит).
// Процентов больше платежа — весь платеж проценты; в долг — не больше долга.
// Все — в копейках
export function splitPayment(payment: number, interest: number, debt: number): { interest: number; principal: number } {
  const part = Math.min(Math.max(interest, 0), payment);
  return { interest: part, principal: Math.min(payment - part, Math.max(debt, 0)) };
}
