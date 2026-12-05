import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
} from "lucide-react";
import {
  colorCss,
  entriesBetween,
  money,
  entriesIn,
  otherCurrencies,
  otherCurrenciesText,
  today,
  totalBalance,
  totals,
  type FinanceItem,
  type FinanceState,
  type ReportKind,
} from "./data";
import { Icon } from "./ui";
import { PeriodPlate } from "./PeriodPlate";
import {
  arrowLabels,
  capital,
  monthRange,
  prorate,
  shiftDays,
  shiftMonth,
  shiftSpan,
  spanRange,
  weekRange,
  withStep,
  type Span,
  type Step,
} from "./period";
import "./feed.css";
import "./stats.css";
import { locale, t } from "./i18n";

// Статистика: та же плашка периода, что на главной и в ленте, шаг
// Неделя | Месяц | Год, категории кольцом и списком, ниже таблица
// по частям периода с итогом.
type Kind = ReportKind;
type StatsStep = Exclude<Step, "day">;
const steps = (): Array<[StatsStep, string]> =>
  (["week", "month", "year"] as const).map((step) => [step, t(`period.step.${step}`)]);
const kinds = (): Array<[Kind, string]> => [
  ["expense", t("plate.expense")],
  ["income", t("plate.income")],
];
// Цветных долей в кольце; остальные категории — одна серая доля.
// Столько же строк видно до «Показать все», поэтому у всех видимых
// строк свой цвет.
const TOP = 7;
const LIMIT = 7;
// Подписи под столбиками графика.
const monthTicks = () => t("format.monthsShort").split(",");
// С воскресенья, как Date.getDay()
const weekdayTicks = () => t("format.weekdaysShort").split(",");

// Дня и своего периода в статистике нет: день показываем его неделей,
// свой период — месяцем, в котором он начинается.
export function statsSpan(span: Span): Span {
  if (span.custom)
    return { step: "month", anchor: span.custom[0], custom: null };
  return span.step === "day" ? { ...span, step: "week" } : span;
}

const operations = (count: number) => t("stats.operations", { count });
const rub = (kopeks: number, currency?: string) =>
  money(Math.round(kopeks / 100) * 100, currency);
const dayMonth = (date: string) =>
  new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long" }).format(
    new Date(date + "T12:00:00"),
  );
const monthName = (month: string) =>
  new Intl.DateTimeFormat(locale(), { month: "long" }).format(
    new Date(month + "-15T12:00:00"),
  );
const weekday = (date: string) =>
  new Intl.DateTimeFormat(locale(), { weekday: "long" }).format(
    new Date(date + "T12:00:00"),
  );
// Номер недели в году по ISO: неделя с понедельника, ее номер — по четвергу.
// Неделя на стыке месяцев в обоих месяцах с одним номером.
function weekNumber(date: string): number {
  const thursday = shiftDays(weekRange(date)[0], 3);
  const days =
    (Date.parse(thursday + "T12:00:00Z") -
      Date.parse(thursday.slice(0, 4) + "-01-01T12:00:00Z")) /
    86400000;
  return Math.floor(days / 7) + 1;
}
// Короткая сумма для таблицы: 860, 7,8к, 174к, 2 018к.
function short(kopeks: number): string {
  const rubles = Math.abs(kopeks) / 100;
  if (rubles < 1000) return String(Math.round(rubles));
  const thousands = rubles / 1000;
  const digits = thousands < 10 ? 1 : 0;
  return (
    new Intl.NumberFormat(locale(), { maximumFractionDigits: digits }).format(
      Number(thousands.toFixed(digits)),
    ) + t("format.thousand")
  );
}

interface Part {
  key: string;
  label: string;
  sub?: string;
  // Подпись под столбиками графика.
  tick: string;
  range: [string, string];
}
const isNow = (range: [string, string]) =>
  range[0] <= today && today <= range[1];
// Части периода целиком, по порядку: год — все месяцы, месяц — все недели
// с понедельника (неполная неделя не выходит за месяц), неделя — все дни.
// Будущие части тоже видны, с прочерками.
function partsOf(span: Span): Part[] {
  const [start, end] = spanRange(span);
  const parts: Part[] = [];
  if (span.step === "year") {
    for (
      let month = start.slice(0, 7);
      month <= end.slice(0, 7);
      month = shiftMonth(month, 1)
    )
      parts.push({
        key: month,
        label: capital(monthName(month)),
        tick: monthTicks()[Number(month.slice(5)) - 1],
        range: monthRange(month),
      });
  } else if (span.step === "month") {
    for (let day = start; day <= end; ) {
      const last = weekRange(day)[1];
      const to = last < end ? last : end;
      parts.push({
        key: day,
        label:
          day === to
            ? dayMonth(day)
            : `${Number(day.slice(8))} – ${dayMonth(to)}`,
        sub: t("stats.weekNumber", { number: weekNumber(day) }),
        tick:
          day === to
            ? String(Number(day.slice(8)))
            : `${Number(day.slice(8))}–${Number(to.slice(8))}`,
        range: [day, to],
      });
      day = shiftDays(to, 1);
    }
  } else {
    for (let day = start; day <= end; day = shiftDays(day, 1))
      parts.push({
        key: day,
        label: dayMonth(day),
        sub: weekday(day),
        tick: weekdayTicks()[new Date(day + "T12:00:00").getDay()],
        range: [day, day],
      });
  }
  return parts;
}

interface Row {
  item: FinanceItem;
  amount: number;
  count: number;
}
function categoryRows(
  state: FinanceState,
  kind: Kind,
  range: [string, string],
): Row[] {
  const byId = new Map(state.items.map((item) => [item.id, item]));
  const rows = new Map<string, Row>();
  // Доли и планы — в основной валюте
  for (const entry of entriesIn(state, entriesBetween(state.entries, range))) {
    const item = byId.get(kind === "expense" ? entry.targetId : entry.sourceId);
    if (!item || item.kind !== kind) continue;
    const row = rows.get(item.id) || { item, amount: 0, count: 0 };
    row.amount += entry.amount;
    row.count += 1;
    rows.set(item.id, row);
  }
  return [...rows.values()].sort((left, right) => right.amount - left.amount);
}

interface Slice {
  id: string;
  value: number;
  color: string;
}
// Кольцо без выбора доли: доли со скругленными углами и узким зазором,
// в центре общая сумма.
const RING = { outer: 86, inner: 66, corner: 4, gap: 3 };
const point = (angle: number, radius: number) =>
  `${(100 + radius * Math.sin(angle)).toFixed(2)} ${(100 - radius * Math.cos(angle)).toFixed(2)}`;
// Сектор кольца от угла from до to (по часовой от верха) со скругленными
// углами; у узкой доли скругление меньше, чтобы углы не сходились.
function sector(from: number, to: number): string {
  const { outer, inner } = RING;
  const span = to - from;
  const corner = Math.max(0, Math.min(RING.corner, (span / 2) * inner * 0.9));
  const dOut = Math.asin(corner / (outer - corner));
  const dIn = Math.asin(corner / (inner + corner));
  const edgeOut = Math.sqrt((outer - corner) ** 2 - corner ** 2);
  const edgeIn = Math.sqrt((inner + corner) ** 2 - corner ** 2);
  const big = span - 2 * dOut > Math.PI ? 1 : 0;
  const c = `A ${corner} ${corner} 0 0 1`;
  return [
    `M ${point(from + dOut, outer)}`,
    `A ${outer} ${outer} 0 ${big} 1 ${point(to - dOut, outer)}`,
    `${c} ${point(to, edgeOut)}`,
    `L ${point(to, edgeIn)}`,
    `${c} ${point(to - dIn, inner)}`,
    `A ${inner} ${inner} 0 ${big} 0 ${point(from + dIn, inner)}`,
    `${c} ${point(from, edgeIn)}`,
    `L ${point(from, edgeOut)}`,
    `${c} ${point(from + dOut, outer)}`,
    "Z",
  ].join(" ");
}
function Donut({ slices }: { slices: Slice[] }) {
  const total = slices.reduce((value, slice) => value + slice.value, 0);
  const { outer, inner, gap } = RING;
  const middle = (outer + inner) / 2;
  // Одна доля или пусто — целое кольцо без зазоров.
  if (slices.length < 2)
    return (
      <svg className="stats-donut" viewBox="0 0 200 200" aria-hidden="true">
        <circle
          className={total ? undefined : "stats-donut-empty"}
          cx="100"
          cy="100"
          r={middle}
          fill="none"
          strokeWidth={outer - inner}
          style={total ? { stroke: slices[0].color } : undefined}
        />
      </svg>
    );
  const half = gap / middle / 2;
  let angle = 0;
  return (
    <svg className="stats-donut" viewBox="0 0 200 200" aria-hidden="true">
      {slices.map((slice) => {
        const size = (slice.value / total) * 2 * Math.PI;
        const from = angle + half;
        const to = Math.max(from + 0.004, angle + size - half);
        angle += size;
        return (
          <path
            key={slice.id}
            d={sector(from, to)}
            style={{ fill: slice.color }}
          />
        );
      })}
    </svg>
  );
}

type PartSums = Part & { income: number; expense: number };
// Столбики доходов и расходов по частям периода, как в таблице под ними.
// Значения есть в таблице, поэтому для чтения с экрана график скрыт.
function Bars({ parts }: { parts: PartSums[] }) {
  const max = Math.max(
    1,
    ...parts.flatMap((part) => [part.income, part.expense]),
  );
  const height = (value: number) =>
    value ? `max(3px, ${(value / max) * 100}%)` : "0px";
  return (
    <div className="stats-chart" aria-hidden="true">
      {parts.map((part) => (
        <div
          key={part.key}
          className={`stats-bar ${isNow(part.range) ? "is-now" : ""}`}
        >
          <span className="stats-bar-pair">
            <i
              className="stats-bar-in"
              style={{ height: height(part.income) }}
            />
            <i
              className="stats-bar-out"
              style={{ height: height(part.expense) }}
            />
          </span>
          <small>{part.tick}</small>
        </div>
      ))}
    </div>
  );
}

function Seg<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<[T, string]>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="stats-seg" role="radiogroup" aria-label={label}>
      {options.map(([id, text]) => (
        <button
          key={id}
          role="radio"
          aria-checked={value === id}
          className={value === id ? "is-on" : ""}
          onClick={() => onChange(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
function Heading({ title, aside }: { title: string; aside: ReactNode }) {
  return (
    <h2 className="stats-h">
      <span>{title}</span>
      <small>{aside}</small>
    </h2>
  );
}
// Доход | Расход | Итог строки таблицы; пустая ячейка — прочерк.
function Sums({ income, expense }: { income: number; expense: number }) {
  const net = income - expense;
  const empty = !income && !expense;
  return (
    <>
      <span className={income ? "stats-in" : "stats-none"}>
        {income ? short(income) : "—"}
      </span>
      <span className={expense ? "expense-text" : "stats-none"}>
        {expense ? short(expense) : "—"}
      </span>
      <span
        className={
          empty ? "stats-none" : net >= 0 ? "income-text" : "expense-text"
        }
      >
        {empty ? "—" : (net > 0 ? "+" : net < 0 ? "−" : "") + short(net)}
      </span>
    </>
  );
}

export default function Stats({
  state,
  span,
  onSpan,
  initialKind,
}: {
  state: FinanceState;
  span: Span;
  onSpan: (span: Span) => void;
  initialKind: Kind;
}) {
  const view = statsSpan(span);
  const step = view.step as StatsStep;
  const range = spanRange(view);
  const [kind, setKind] = useState<Kind>(initialKind);
  const [allRows, setAllRows] = useState(false);
  // Свайп по кольцу листает период, как стрелки на плашке.
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const [back, next] = arrowLabels(view);
  const sums = totals(state, entriesBetween(state.entries, range));

  const rows = categoryRows(state, kind, range);
  const total = rows.reduce((value, row) => value + row.amount, 0);
  const rest = rows.slice(TOP).reduce((value, row) => value + row.amount, 0);
  const slices: Slice[] = [
    ...rows.slice(0, TOP).map((row) => ({
      id: row.item.id,
      value: row.amount,
      color: colorCss(row.item.color),
    })),
    ...(rest ? [{ id: "rest", value: rest, color: "var(--idle)" }] : []),
  ];
  // Цвет значка — цвет доли в кольце; категории из серой доли серые.
  const color = (id: string) =>
    slices.find((slice) => slice.id === id)?.color ?? "var(--idle)";

  const parts = partsOf(view).map((part) => ({
    ...part,
    ...totals(state, entriesBetween(state.entries, part.range)),
  }));
  const [partTitle, partColumn, totalLabel] =
    step === "year"
      ? [t("stats.byMonths"), t("period.step.month"), t("stats.totalYear", { year: view.anchor.slice(0, 4) })]
      : step === "month"
        ? [t("stats.byWeeks"), t("period.step.week"), t("stats.totalMonth", { month: monthName(view.anchor.slice(0, 7)) })]
        : [t("stats.byDays"), t("period.step.day"), t("stats.totalWeek")];

  return (
    <div className="feed-screen stats-screen">
      <PeriodPlate
        span={view}
        onSpan={onSpan}
        balance={totalBalance(state, range[1])}
        income={sums.income}
        expense={sums.expense}
        currency={state.preferences.currency}
        other={otherCurrenciesText(
          otherCurrencies(state, entriesBetween(state.entries, range), range[1]),
        )}
      />
      <div className="stats-steps">
        <Seg
          label={t("plate.browseBy")}
          options={steps()}
          value={step}
          onChange={(value) => onSpan(withStep(view, value))}
        />
      </div>

      <section className="stats-categories" aria-label={t("stats.categories")}>
        <Heading
          title={t("stats.categories")}
          aside={t("stats.categoriesCount", { count: rows.length })}
        />
        <div className="stats-ring">
          <div
            className="stats-ring-row"
            onPointerDown={(event) => {
              swipe.current = { x: event.clientX, y: event.clientY };
            }}
            onPointerCancel={() => {
              swipe.current = null;
            }}
            onPointerUp={(event) => {
              const from = swipe.current;
              swipe.current = null;
              if (!from) return;
              const dx = event.clientX - from.x;
              const dy = event.clientY - from.y;
              if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5)
                onSpan(shiftSpan(view, dx < 0 ? 1 : -1));
            }}
          >
            <button
              className="stats-ring-arrow"
              aria-label={back}
              onClick={() => onSpan(shiftSpan(view, -1))}
            >
              <ChevronLeft size={22} aria-hidden="true" />
            </button>
            <div className="stats-ring-chart">
              <Donut slices={slices} />
              <div className="stats-ring-center">
                <small>{kind === "expense" ? t("home.expenses") : t("home.incomes")}</small>
                <b className={total >= 100000000 ? "is-long" : ""}>
                  {rub(total, state.preferences.currency)}
                </b>
              </div>
            </div>
            <button
              className="stats-ring-arrow"
              aria-label={next}
              onClick={() => onSpan(shiftSpan(view, 1))}
            >
              <ChevronRight size={22} aria-hidden="true" />
            </button>
          </div>
          <Seg
            label={t("stats.whatToShow")}
            options={kinds()}
            value={kind}
            onChange={(value) => {
              setKind(value);
              setAllRows(false);
            }}
          />
        </div>
        <div className="stats-list">
          {(allRows ? rows : rows.slice(0, LIMIT)).map((row) => {
            const plan = prorate(row.item.budget, range);
            const percent = total ? (row.amount / total) * 100 : 0;
            return (
              <div key={row.item.id} className="stats-cat">
                <span
                  className="circle-icon"
                  style={{ background: color(row.item.id), "--orb": color(row.item.id) } as CSSProperties}
                  aria-hidden="true"
                >
                  <Icon name={row.item.icon} size={24} />
                </span>
                <span className="stats-cat-names">
                  <strong>{row.item.name}</strong>
                  <small>
                    {operations(row.count)} ·{" "}
                    {percent > 0 && percent < 1 ? "<1" : Math.round(percent)}%
                  </small>
                </span>
                <span className="stats-cat-values">
                  <strong>{rub(row.amount, state.preferences.currency)}</strong>
                  {plan > 0 && <small>{t("stats.ofPlan", { plan: rub(plan, state.preferences.currency) })}</small>}
                </span>
              </div>
            );
          })}
          {!rows.length && (
            <p className="stats-empty">{t("stats.empty")}</p>
          )}
          {rows.length > LIMIT && (
            <button
              className="stats-more"
              aria-expanded={allRows}
              onClick={() => setAllRows(!allRows)}
            >
              {allRows ? t("stats.collapse") : t("stats.showAll", { count: rows.length })}
              {allRows ? (
                <ChevronUp size={16} aria-hidden="true" />
              ) : (
                <ChevronDown size={16} aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </section>

      <section className="stats-parts" aria-label={partTitle}>
        <Heading
          title={partTitle}
          aside={
            <span className="stats-legend">
              <i className="stats-bar-in" />
              {t("stats.legendIncome")}
              <i className="stats-bar-out" />
              {t("stats.legendExpense")}
            </span>
          }
        />
        <Bars parts={parts} />
        {/* Названия столбцов на сером поле вместо заголовка таблицы. */}
        <h2 className="stats-tr stats-head">
          <span>{partColumn}</span>
          <span>{t("plate.income")}</span>
          <span>{t("plate.expense")}</span>
          <span>{t("plate.total")}</span>
        </h2>
        <div className="stats-table">
          {parts.map((part) => (
            <div
              key={part.key}
              className={`stats-tr ${isNow(part.range) ? "is-now" : ""}`}
            >
              <span className="stats-part">
                <strong>{part.label}</strong>
                {part.sub && <small>{part.sub}</small>}
              </span>
              <Sums income={part.income} expense={part.expense} />
            </div>
          ))}
          <div className="stats-tr stats-total">
            <span>{totalLabel}</span>
            <Sums income={sums.income} expense={sums.expense} />
          </div>
        </div>
      </section>
    </div>
  );
}
