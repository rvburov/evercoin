import {
  addDays,
  fromRange as fromRangeAt,
  monthRange,
  spanRange,
  weekRange,
  type Span,
  type Step,
} from "@evercoin/domain";
import { dateLabel, isValidDate, monthLabel, today } from "./data";
import { locale, t } from "./i18n";

// Период плашки на главной и в ленте: шаг листания и опорная дата
// либо свой отрезок из календаря. Один период на все экраны. Расчеты
// периода — в packages/domain, здесь подписи и «сегодня» экрана.
export {
  addDays as shiftDays,
  daysBetween,
  monthRange,
  prorate,
  reveal,
  shiftMonth,
  shiftSpan,
  spanRange,
  weekRange,
  withMonth,
  withStep,
  type Span,
  type Step,
} from "@evercoin/domain";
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

export const capital = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);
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

// Части периода для графика и таблицы статистики — по порядку, крайние
// обрезаны по краям периода; неделя — с понедельника.
export type PartUnit = "day" | "week" | "month" | "year";
export type DateRange = [string, string];
// Столбиков у своего периода — не больше
const MAX_PARTS = 14;
// Больше limit частей — null, дальше не считаем.
export function splitRange(
  [start, end]: DateRange,
  unit: PartUnit,
  limit = Infinity,
): DateRange[] | null {
  const parts: DateRange[] = [];
  for (let from = start; from <= end; ) {
    const last =
      unit === "day"
        ? from
        : unit === "week"
          ? weekRange(from)[1]
          : unit === "month"
            ? monthRange(from.slice(0, 7))[1]
            : from.slice(0, 4) + "-12-31";
    const to = last < end ? last : end;
    parts.push([from, to]);
    if (parts.length > limit) return null;
    from = addDays(to, 1);
  }
  return parts;
}
// Год — по месяцам, месяц — по неделям, неделя — по дням, у дня частей
// нет. Свой период — самые мелкие части, которых не больше 14: дни,
// недели, месяцы, иначе годы.
export function periodParts(
  span: Span,
): { unit: PartUnit; ranges: DateRange[] } | null {
  const range = spanRange(span);
  if (span.custom) {
    for (const unit of ["day", "week", "month"] as const) {
      const ranges = splitRange(range, unit, MAX_PARTS);
      if (ranges) return { unit, ranges };
    }
    return { unit: "year", ranges: splitRange(range, "year")! };
  }
  const unit = ({ year: "month", month: "week", week: "day", day: null } as const)[
    span.step
  ];
  return unit ? { unit, ranges: splitRange(range, unit)! } : null;
}

// Месяц для графиков статистики и ответов помощника.
export const spanMonth = (span: Span) =>
  (span.custom ? span.custom[0] : span.anchor).slice(0, 7);
// Месяц для «С ноября», «From November»; год — если он не year
export function monthFrom(month: string, year: string): string {
  const name = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long" })
    .formatToParts(new Date(`${month}-15T12:00:00`))
    .find((part) => part.type === "month")!.value;
  return month.slice(0, 4) === year ? name : `${name} ${month.slice(0, 4)}`;
}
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
// Отрезок из календаря: целый день, неделя, месяц или год становится шагом.
export const fromRange = (span: Span, start: string, end: string): Span =>
  fromRangeAt(span, start, end, today);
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
