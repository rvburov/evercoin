// Следующие даты повтора — так же, как в макете (apps/web/src/RepeatSheet.tsx, nextDates).
import { addDays, daysIn, weekdayOf, ymd } from "./dates.js";

export interface RepeatSchedule {
  unit: "day" | "week" | "month" | "year";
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
