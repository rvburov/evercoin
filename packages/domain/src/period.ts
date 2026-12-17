// Период плашки на главной, в ленте и статистике: шаг листания и опорная
// дата либо свой отрезок из календаря. Подписи периода — у экранов.
import { addDays, daysBetween, monthDays, pad, shiftMonths, weekdayOf } from "./dates.js";

export type Step = "day" | "week" | "month" | "year";
export const STEPS: readonly Step[] = ["day", "week", "month", "year"];
export interface Span {
  step: Step;
  anchor: string;
  custom: [string, string] | null;
}

export const shiftMonth = (month: string, offset: number) => shiftMonths(`${month}-01`, offset).slice(0, 7);

// Неделя с понедельника
export function weekRange(date: string): [string, string] {
  const start = addDays(date, 1 - weekdayOf(date));
  return [start, addDays(start, 6)];
}

export const monthRange = (month: string): [string, string] => [`${month}-01`, `${month}-${pad(monthDays(month))}`];

export function spanRange(span: Span): [string, string] {
  if (span.custom) return span.custom;
  const year = span.anchor.slice(0, 4);
  if (span.step === "day") return [span.anchor, span.anchor];
  if (span.step === "week") return weekRange(span.anchor);
  if (span.step === "year") return [`${year}-01-01`, `${year}-12-31`];
  return monthRange(span.anchor.slice(0, 7));
}

// Стрелки листают выбранный шаг, свой период сдвигается на свою длину
export function shiftSpan(span: Span, direction: 1 | -1): Span {
  if (span.custom) {
    const length = daysBetween(span.custom[0], span.custom[1]) + 1;
    return { ...span, custom: [addDays(span.custom[0], direction * length), addDays(span.custom[1], direction * length)] };
  }
  const anchor =
    span.step === "day"
      ? addDays(span.anchor, direction)
      : span.step === "week"
        ? addDays(span.anchor, direction * 7)
        : shiftMonths(span.anchor, direction * (span.step === "year" ? 12 : 1));
  return { ...span, anchor };
}

// Новый шаг строится от той же даты: из «Ноябрь 2026» с датой 25 ноября
// получаются день 25 ноября, неделя 23 – 29 ноября и 2026 год
// Другой шаг на том же месте. После своего периода — сегодня, если оно
// внутри, иначе начало периода
export function withStep(span: Span, step: Step, today: string): Span {
  if (!span.custom) return { step, anchor: span.anchor, custom: null };
  const [start, end] = span.custom;
  return { step, anchor: start <= today && today <= end ? today : start, custom: null };
}

// Текущий день, неделя, месяц или год; свой период текущим не бывает
export function isCurrent(span: Span, today: string): boolean {
  const [start, end] = spanRange(span);
  return !span.custom && start <= today && today <= end;
}

// Тот же шаг на сегодня; после своего периода — текущий месяц
export const currentSpan = (span: Span, today: string): Span => ({ step: span.custom ? "month" : span.step, anchor: today, custom: null });

export function withMonth(span: Span, month: string): Span {
  const day = Math.min(Number(span.anchor.slice(8)), monthDays(month));
  return { ...span, anchor: `${month}-${pad(day)}`, custom: null };
}

// Сохраненная операция видна: если она вне периода, период переходит к ней
export function reveal(span: Span, date: string): Span {
  const [start, end] = spanRange(span);
  return date >= start && date <= end ? span : { ...span, anchor: date, custom: null };
}

// Отрезок из календаря: целый день, неделя, месяц или год становится шагом.
// today — опорная дата, если отрезок ее содержит
export function fromRange(span: Span, start: string, end: string, today: string): Span {
  const anchor = start <= today && today <= end ? today : start;
  for (const step of STEPS) {
    const range = spanRange({ step, anchor, custom: null });
    if (range[0] === start && range[1] === end) return { step, anchor, custom: null };
  }
  return { ...span, custom: [start, end] };
}

// Месячный план на отрезок: по дням каждого месяца отрезка, до рубля
export function prorate(monthly: number | ((month: string) => number), [start, end]: [string, string]): number {
  let total = 0;
  for (let month = start.slice(0, 7); month <= end.slice(0, 7); month = shiftMonth(month, 1)) {
    const [first, last] = monthRange(month);
    const from = start > first ? start : first;
    const to = end < last ? end : last;
    const amount = typeof monthly === "number" ? monthly : monthly(month);
    total += (amount * (daysBetween(from, to) + 1)) / monthDays(month);
  }
  return Math.round(total / 100) * 100;
}
