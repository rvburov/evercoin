// Следующие даты повтора: окно «Повтор» веба и операции по повторам на сервере.
import { addDays, daysIn, weekdayOf, ymd } from "./dates.js";

export interface RepeatSchedule {
  // once — один раз: дат после base нет
  unit: "once" | "day" | "week" | "month" | "year";
  every: number;
  // Неделя: дни 1 (понедельник) … 7
  days?: number[] | null;
  // Месяц и год: дата, от которой считаются повторы
  anchor?: string | null;
  until?: string | null;
}

// До limit дат повтора после after (и после base). base — дата первой операции
export function nextDates(base: string, rule: RepeatSchedule, limit: number, after = base): string[] {
  const found: string[] = [];
  if (rule.unit === "once") return found;
  const every = Math.max(1, rule.every);
  const floor = after > base ? after : base;
  // false — дальше искать не нужно
  const accept = (date: string) => {
    if (date <= floor) return true;
    if (rule.until && date > rule.until) return false;
    found.push(date);
    return found.length < limit;
  };
  if (rule.unit === "day") {
    // Сразу к нужному шагу: повтор мог начаться давно
    const skip = Math.max(0, Math.floor((Date.parse(floor) - Date.parse(base)) / 86_400_000 / every) - 1);
    for (let step = skip + 1; step < skip + 40_000; step++) if (!accept(addDays(base, step * every))) break;
  } else if (rule.unit === "week") {
    const monday = addDays(base, 1 - weekdayOf(base));
    const days = [...(rule.days?.length ? rule.days : [weekdayOf(base)])].sort((left, right) => left - right);
    outer: for (let week = 0; week < 6000; week += every)
      for (const day of days) if (!accept(addDays(monday, week * 7 + day - 1))) break outer;
  } else {
    const [year, month, day] = (rule.anchor || base).split("-").map(Number) as [number, number, number];
    const months = rule.unit === "month" ? every : every * 12;
    for (let step = 0; step < 2400; step++) {
      const total = month - 1 + step * months;
      const y = year + Math.floor(total / 12);
      const m = (total % 12) + 1;
      if (!accept(ymd(y, m, Math.min(day, daysIn(y, m))))) break;
    }
  }
  return found;
}

// Запланировано: date — ближайшая дата, на которую еще ничего не записано.
// Дату отметили (записали или пропустили) — следующая после нее, но не раньше
// today: пропущенные дни по одному не догоняем. null — повтор закончился
export const dateAfter = (base: string, rule: RepeatSchedule, done: string, today: string): string | null => {
  const yesterday = addDays(today, -1);
  return nextDates(base, rule, 1, done > yesterday ? done : yesterday)[0] ?? null;
};

// Расписание с новой ближайшей датой: месяц и год считаются от нее, у недели
// день даты обязательно среди дней повтора
export function scheduleAt<T extends RepeatSchedule>(rule: T, date: string): T {
  if (rule.unit === "month" || rule.unit === "year") return { ...rule, days: null, anchor: anchorAt(rule, date) };
  if (rule.unit !== "week") return { ...rule, days: null, anchor: null };
  const days = rule.days?.length ? rule.days : [weekdayOf(date)];
  return { ...rule, anchor: null, days: days.includes(weekdayOf(date)) ? days : [weekdayOf(date)] };
}
// «31-го» в коротком месяце приходится на 28–30: дата совпала с расписанием —
// число остается прежним, иначе весна сдвинула бы повтор навсегда
function anchorAt(rule: RepeatSchedule, date: string): string {
  if (!rule.anchor) return date;
  const [year, month] = date.split("-").map(Number) as [number, number];
  const day = Number(rule.anchor.slice(8));
  const same = rule.unit === "month" || rule.anchor.slice(5, 7) === date.slice(5, 7);
  if (!same || ymd(year, month, Math.min(day, daysIn(year, month))) !== date) return date;
  // Дата с таким числом не позже date: от нее и считаем
  return rule.anchor <= date && monthsBetween(rule.anchor, date) % (rule.unit === "month" ? rule.every : rule.every * 12) === 0
    ? rule.anchor
    : date;
}
const monthsBetween = (from: string, to: string) =>
  (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
