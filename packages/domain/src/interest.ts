// Проценты по счету: вклад и вложения приносят доход «Проценты», кредит —
// расход «Проценты по кредиту». Начисляются раз в месяц в день начисления
// за дни после прошлого начисления, по остатку на конец каждого дня.
// Ставка — годовых в сотых долях процента (16,5 % = 1650), как суммы
// в копейках: без дробей. День — 1/365 года, в високосном — 1/366.
import { accountBalance, credited, type LedgerEntry, type LedgerItem } from "./balance.js";
import { addDays, daysIn, ymd } from "./dates.js";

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
  // Остатки по годам: у високосного свой знаменатель
  const sums = new Map<number, bigint>();
  for (let date = addDays(from, 1); date <= to; date = addDays(date, 1)) {
    balance += byDay.get(date) ?? 0;
    const base = side === "asset" ? Math.max(balance, 0) : Math.max(-balance, 0);
    if (!base) continue;
    const year = Number(date.slice(0, 4));
    sums.set(year, (sums.get(year) ?? 0n) + BigInt(base));
  }
  let numerator = 0n;
  let denominator = 1n;
  for (const [year, sum] of sums) {
    const part = 10_000n * BigInt(daysInYear(year));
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
