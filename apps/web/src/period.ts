import { dateLabel, isValidDate, monthLabel, today } from "./data";
import { locale, t } from "./i18n";

// Период плашки на главной и в ленте: шаг листания и опорная дата
// либо свой отрезок из календаря. Один период на все экраны.
export type Step = "day" | "week" | "month" | "year";
export interface Span {
  step: Step;
  anchor: string;
  custom: [string, string] | null;
}
// Период, с которым открываются главная, лента и статистика.
export const spanFor = (step: "week" | "month" | "year"): Span => ({
  step,
  anchor: today,
  custom: null,
});

// Клетки календаря: всегда 6 строк по 7 дней. До первого числа и после
// последнего — дни соседних месяцев, серые и без нажатия, поэтому высота
// окна не прыгает при листании.
export interface CalCell {
  day: number;
  key: string;
}
export function calCells(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const offset =
    (new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay() + 6) % 7;
  const previousDays = new Date(Date.UTC(year, monthNumber - 1, 0)).getUTCDate();
  const lead: CalCell[] = Array.from({ length: offset }, (_, index) => ({
    day: previousDays - offset + 1 + index,
    key: "lead" + index,
  }));
  const trail: CalCell[] = Array.from(
    { length: 42 - offset - days },
    (_, index) => ({ day: index + 1, key: "trail" + index }),
  );
  return { days, offset, lead, trail };
}
export const steps = (): Array<[Step, string]> =>
  (["day", "week", "month", "year"] as const).map((step) => [step, t(`period.step.${step}`)]);

const pad = (value: number) => String(value).padStart(2, "0");
export const capital = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);
export function shiftDays(date: string, days: number): string {
  const day = new Date(date + "T12:00:00Z");
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}
export function daysBetween(start: string, end: string): number {
  return Math.round(
    (Date.parse(end + "T12:00:00Z") - Date.parse(start + "T12:00:00Z")) /
      86400000,
  );
}
function daysIn(month: string): number {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year, index, 0)).getUTCDate();
}
// Месяц или год вперед и назад; 31 число становится последним днем месяца.
function shiftMonths(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const value = `${target.getUTCFullYear()}-${pad(target.getUTCMonth() + 1)}`;
  return `${value}-${pad(Math.min(day, daysIn(value)))}`;
}
export function shiftMonth(month: string, offset: number): string {
  return shiftMonths(month + "-01", offset).slice(0, 7);
}
// Неделя с понедельника.
export function weekRange(date: string): [string, string] {
  const shift = (new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7;
  const start = shiftDays(date, -shift);
  return [start, shiftDays(start, 6)];
}
export function monthRange(month: string): [string, string] {
  return [month + "-01", `${month}-${pad(daysIn(month))}`];
}
// «23 – 29 ноября», «10 ноября – 17 декабря»; год — если он не текущий.
export function rangeLabel([start, end]: [string, string]): string {
  const format = (date: string, withYear: boolean) =>
    new Intl.DateTimeFormat(locale(), {
      day: "numeric",
      month: "long",
      ...(withYear ? { year: "numeric" as const } : {}),
    })
      .format(new Date(date + "T12:00:00"))
      .replace(" г.", "");
  const crossYear = start.slice(0, 4) !== end.slice(0, 4);
  const otherYear = crossYear || start.slice(0, 4) !== today.slice(0, 4);
  if (start === end) return format(start, otherYear);
  if (start.slice(0, 7) === end.slice(0, 7))
    return `${Number(start.slice(8))} – ${format(end, otherYear)}`;
  return `${format(start, crossYear)} – ${format(end, otherYear)}`;
}

export function spanRange(span: Span): [string, string] {
  if (span.custom) return span.custom;
  const year = span.anchor.slice(0, 4);
  if (span.step === "day") return [span.anchor, span.anchor];
  if (span.step === "week") return weekRange(span.anchor);
  if (span.step === "year") return [year + "-01-01", year + "-12-31"];
  return monthRange(span.anchor.slice(0, 7));
}
// Месяц для графиков статистики и ответов помощника.
export const spanMonth = (span: Span) =>
  (span.custom ? span.custom[0] : span.anchor).slice(0, 7);
export function spanTitle(span: Span): string {
  if (span.custom) return rangeLabel(span.custom);
  if (span.step === "day") return dateLabel(span.anchor);
  if (span.step === "week") return rangeLabel(weekRange(span.anchor));
  if (span.step === "year") return t("period.yearTitle", { year: span.anchor.slice(0, 4) });
  return capital(monthLabel(span.anchor.slice(0, 7)));
}
export function arrowLabels(span: Span): [string, string] {
  const step = span.custom ? "custom" : span.step;
  return [t(`period.prev.${step}`), t(`period.next.${step}`)];
}
// Стрелки листают выбранный шаг, свой период сдвигается на свою длину.
export function shiftSpan(span: Span, direction: 1 | -1): Span {
  if (span.custom) {
    const length = daysBetween(span.custom[0], span.custom[1]) + 1;
    return {
      ...span,
      custom: [
        shiftDays(span.custom[0], direction * length),
        shiftDays(span.custom[1], direction * length),
      ],
    };
  }
  const anchor =
    span.step === "day"
      ? shiftDays(span.anchor, direction)
      : span.step === "week"
        ? shiftDays(span.anchor, direction * 7)
        : shiftMonths(span.anchor, direction * (span.step === "year" ? 12 : 1));
  return { ...span, anchor };
}
// Новый шаг строится от той же даты: из «Ноябрь 2026» с датой 25 ноября
// получаются день 25 ноября, неделя 23 – 29 ноября и 2026 год.
export function withStep(span: Span, step: Step): Span {
  return {
    step,
    anchor: span.custom ? span.custom[0] : span.anchor,
    custom: null,
  };
}
export function withMonth(span: Span, month: string): Span {
  const day = Math.min(Number(span.anchor.slice(8)), daysIn(month));
  return { ...span, anchor: `${month}-${pad(day)}`, custom: null };
}
// Сохраненная операция видна: если она вне периода, период переходит к ней.
export function reveal(span: Span, date: string): Span {
  const [start, end] = spanRange(span);
  return date >= start && date <= end
    ? span
    : { ...span, anchor: date, custom: null };
}
// Отрезок из календаря: целый день, неделя, месяц или год становится шагом.
export function fromRange(span: Span, start: string, end: string): Span {
  const anchor = start <= today && today <= end ? today : start;
  for (const [step] of steps()) {
    const range = spanRange({ step, anchor, custom: null });
    if (range[0] === start && range[1] === end)
      return { step, anchor, custom: null };
  }
  return { ...span, custom: [start, end] };
}
// Месячный план на отрезок: по дням каждого месяца отрезка, до рубля.
export function prorate(
  monthly: number,
  [start, end]: [string, string],
): number {
  let total = 0;
  for (
    let month = start.slice(0, 7);
    month <= end.slice(0, 7);
    month = shiftMonth(month, 1)
  ) {
    const [first, last] = monthRange(month);
    const from = start > first ? start : first;
    const to = end < last ? end : last;
    total += (monthly * (daysBetween(from, to) + 1)) / daysIn(month);
  }
  return Math.round(total / 100) * 100;
}

// Поле даты по шаблону дд.мм.гггг: окно «Период» и дата операции.
export const dateTemplate = () => t("format.dateTemplate");
export const dots = (date: string) =>
  `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`;
export function parseDots(text: string): string | null {
  const match = text.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!match) return null;
  const value = `${match[3]}-${match[2]}-${match[1]}`;
  return isValidDate(value) ? value : null;
}
// Цифры сами разбиваются точками: 10112026 → 10.11.2026.
export function maskDate(text: string): string {
  const digits = text.replace(/\D/g, "").slice(0, 8);
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)]
    .filter(Boolean)
    .join(".");
}
// Короткие дни недели с понедельника: «Пн» или «Mon»
export const weekdays = (width: "short" | "long" = "short") =>
  Array.from({ length: 7 }, (_, index) =>
    capital(
      new Intl.DateTimeFormat(locale(), { weekday: width, timeZone: "UTC" }).format(
        new Date(Date.UTC(2026, 10, 23 + index, 12)),
      ),
    ),
  );
