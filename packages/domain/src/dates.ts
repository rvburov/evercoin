// Даты учета — строки «2026-11-30» без часового пояса. Пояс нужен, только чтобы
// узнать, какой сегодня день у книги. Общие для веба и сервера; примеры,
// которые проверяют и Swift с Kotlin, — shared/fixtures/domain.json.

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return year >= 1900 && year <= 2200 && month >= 1 && month <= 12 && day >= 1 && day <= daysIn(year, month);
}

export const pad = (value: number) => String(value).padStart(2, "0");
export const ymd = (year: number, month: number, day: number) => `${year}-${pad(month)}-${pad(day)}`;

export function daysIn(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const toUtc = (date: string) => {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return Date.UTC(year, month - 1, day);
};
const fromUtc = (time: number) => new Date(time).toISOString().slice(0, 10);

export const addDays = (date: string, days: number) => fromUtc(toUtc(date) + days * 86_400_000);

// Сколько дней от start до end: у соседних дней — 1
export const daysBetween = (start: string, end: string) => Math.round((toUtc(end) - toUtc(start)) / 86_400_000);

// Дней в месяце «2026-02»
export function monthDays(month: string): number {
  const [year, index] = month.split("-").map(Number) as [number, number];
  return daysIn(year, index);
}

// На months месяцев вперед или назад; 31 число становится последним днем месяца
export function shiftMonths(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const total = month - 1 + months;
  const y = year + Math.floor(total / 12);
  const m = (((total % 12) + 12) % 12) + 1;
  return ymd(y, m, Math.min(day, daysIn(y, m)));
}

// 1 — понедельник … 7 — воскресенье
export function weekdayOf(date: string): number {
  const day = new Date(toUtc(date)).getUTCDay();
  return day === 0 ? 7 : day;
}

export const monthStart = (date: string) => `${date.slice(0, 7)}-01`;

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

// Дата и время «на часах» пояса: { date: "2026-11-30", time: "09:05" }
export function localNow(timeZone: string, now = new Date()): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}
