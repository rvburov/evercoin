import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronUp, Hash } from "lucide-react";
import {
  colorCss,
  entriesBetween,
  money,
  monthlyBudget,
  entriesIn,
  otherCurrencies,
  otherCurrenciesText,
  sharePercent,
  today,
  totalBalance,
  totals,
  type FinanceItem,
  type FinanceState,
  type ReportKind,
} from "./data";
import { FolderTab, Icon } from "./ui";
import { PeriodPlate, PeriodSheet, type SheetKind } from "./PeriodPlate";
import {
  arrowLabels,
  capital,
  monthRange,
  periodParts,
  prorate,
  shiftDays,
  shiftSpan,
  spanRange,
  weekRange,
  type DateRange,
  type PartUnit,
  type Span,
} from "./period";
import "./feed.css";
import "./stats.css";
import { locale, t } from "./i18n";

// Статистика: та же плашка периода, что на главной и в ленте, — нажатие
// на название открывает «Листать по». Ниже папки, как на главной:
// категории кольцом и списком, график и таблица по частям периода.
type Kind = ReportKind;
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

const operations = (count: number) => t("stats.operations", { count });
const rub = (kopeks: number, currency?: string) =>
  money(Math.round(kopeks / 100) * 100, currency);
const dayMonth = (date: string) =>
  new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long" }).format(
    new Date(date + "T12:00:00"),
  );
// «28 сент.» — неделя на стыке месяцев помещается в строку таблицы
const dayMonthShort = (date: string) =>
  new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short" }).format(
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
// Части периода целиком, по порядку (period.ts — periodParts): год — все
// месяцы, месяц — все недели с понедельника, неделя — все дни, свой
// период — дни, недели, месяцы или годы. Будущие части тоже видны,
// с прочерками.
// many — столбиков больше 7: у недели под столбиком только первое число.
function partOf(
  unit: PartUnit,
  [from, to]: DateRange,
  span: Span,
  many: boolean,
): Part {
  const day = (date: string) => String(Number(date.slice(8)));
  if (unit === "year") {
    const whole = from.slice(5) === "01-01" && to.slice(5) === "12-31";
    return {
      key: from,
      label: from.slice(0, 4),
      sub: whole ? undefined : `${dayMonth(from)} – ${dayMonth(to)}`,
      tick: from.slice(0, 4),
      range: [from, to],
    };
  }
  if (unit === "month") {
    const month = from.slice(0, 7);
    const whole = from === monthRange(month)[0] && to === monthRange(month)[1];
    const [start, end] = spanRange(span);
    return {
      key: from,
      label: whole ? capital(monthName(month)) : `${day(from)} – ${dayMonth(to)}`,
      // Свой период через Новый год — у месяцев год
      sub: start.slice(0, 4) === end.slice(0, 4) ? undefined : month.slice(0, 4),
      tick: monthTicks()[Number(month.slice(5)) - 1],
      range: [from, to],
    };
  }
  if (unit === "week")
    return {
      key: from,
      label:
        from === to
          ? dayMonth(from)
          : from.slice(0, 7) === to.slice(0, 7)
            ? `${day(from)} – ${dayMonth(to)}`
            : `${dayMonthShort(from)} – ${dayMonthShort(to)}`,
      sub: t("stats.weekNumber", { number: weekNumber(from) }),
      tick: from === to || many ? day(from) : `${day(from)}–${day(to)}`,
      range: [from, to],
    };
  return {
    key: from,
    label: dayMonth(from),
    sub: weekday(from),
    // У недели — дни недели; у своего периода дни могут повторяться — числа
    tick: span.custom
      ? day(from)
      : weekdayTicks()[new Date(from + "T12:00:00").getDay()],
    range: [from, to],
  };
}
const PART_TITLE = {
  day: "stats.byDays",
  week: "stats.byWeeks",
  month: "stats.byMonths",
  year: "stats.byYears",
} as const;

interface Sum {
  amount: number;
  count: number;
}
interface Row extends Sum {
  item: FinanceItem;
  // Метки статьи: сумма и число операций. Операция с двумя метками входит в обе
  tags: Map<string, Sum>;
  untagged: number;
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
    const row = rows.get(item.id) || { item, amount: 0, count: 0, tags: new Map(), untagged: 0 };
    row.amount += entry.amount;
    row.count += 1;
    if (!entry.tags.length) row.untagged += entry.amount;
    for (const tag of entry.tags) {
      const part = row.tags.get(tag) || { amount: 0, count: 0 };
      part.amount += entry.amount;
      part.count += 1;
      row.tags.set(tag, part);
    }
    rows.set(item.id, row);
  }
  return [...rows.values()].sort((left, right) => right.amount - left.amount);
}

interface Slice {
  id: string;
  value: number;
  color: string;
}
interface Ring {
  rows: Row[];
  total: number;
  slices: Slice[];
}
// Кольцо периода: семь крупных долей в цвете категории, остальные — одна
// серая доля.
function ringOf(state: FinanceState, kind: Kind, range: [string, string]): Ring {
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
  return { rows, total, slices };
}
const shiftBy = (span: Span, steps: number): Span => {
  let next = span;
  for (let i = 0; i < Math.abs(steps); i++)
    next = shiftSpan(next, steps < 0 ? -1 : 1);
  return next;
};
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

// Кольца соседних периодов видны по краям, меньше и бледнее, — вместо
// стрелок. Палец ведет все кольца сразу: текущее уезжает, соседнее
// въезжает следом и растет. Отпустили дальше трети шага или быстрым
// движением — кольцо доезжает и период меняется, иначе возвращается.
// Нажатие на соседнее кольцо листает так же. Колец пять: при переходе
// следующее за соседним уже на краю.
const STEP = 196; // между центрами колец, px
const NEAR = 0.7; // размер соседнего кольца
const FADE = 0.55; // насколько бледнее соседнее кольцо
const SLIDE_MS = 240;
function RingCarousel({
  rings,
  label,
  currency,
  labels: [back, next],
  onShift,
}: {
  rings: Ring[];
  label: string;
  currency: string;
  labels: [string, string];
  onShift: (direction: 1 | -1) => void;
}) {
  const [offset, setOffset] = useState(0);
  const drag = useRef<{
    x: number;
    y: number;
    moved: boolean;
    // Последние точки — для скорости в конце движения
    trail: Array<[number, number]>;
  } | null>(null);
  const frame = useRef(0);
  const moving = useRef(false);
  // После свайпа отпускание пальца на соседнем кольце не нажимает его
  const swiped = useRef(false);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // Довести кольца до сдвига to; на соседнем периоде — сменить период
  function settle(from: number, to: number) {
    const direction = to > 0 ? -1 : to < 0 ? 1 : 0;
    const finish = () => {
      moving.current = false;
      if (direction) onShift(direction);
      setOffset(0);
    };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || from === to) {
      finish();
      return;
    }
    moving.current = true;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / SLIDE_MS);
      const eased = 1 - (1 - p) ** 3;
      if (p < 1) {
        setOffset(from + (to - from) * eased);
        frame.current = requestAnimationFrame(tick);
      } else finish();
    };
    frame.current = requestAnimationFrame(tick);
  }

  const bodies = useMemo(
    () =>
      rings.map((ring, index) => (
        <span key={index} className="stats-ring-body">
          <Donut slices={ring.slices} />
          <span className="stats-ring-center">
            <small>{label}</small>
            <b className={ring.total >= 100000000 ? "is-long" : ""}>
              {rub(ring.total, currency)}
            </b>
          </span>
        </span>
      )),
    [rings, label, currency],
  );

  return (
    <div
      className="stats-ring-row"
      onPointerDown={(event) => {
        if (moving.current || !event.isPrimary) return;
        swiped.current = false;
        drag.current = {
          x: event.clientX,
          y: event.clientY,
          moved: false,
          trail: [[event.timeStamp, event.clientX]],
        };
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (!state) return;
        const dx = event.clientX - state.x;
        const dy = event.clientY - state.y;
        if (!state.moved) {
          // Вертикальное движение — прокрутка экрана, ее не трогаем
          if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
            drag.current = null;
            return;
          }
          if (Math.abs(dx) < 8) return;
          state.moved = true;
          swiped.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        state.trail = [...state.trail, [event.timeStamp, event.clientX] as [number, number]].filter(
          ([time]) => event.timeStamp - time < 120,
        );
        setOffset(Math.max(-STEP, Math.min(STEP, dx)));
      }}
      onPointerUp={(event) => {
        const state = drag.current;
        drag.current = null;
        if (!state?.moved) return;
        const dx = Math.max(-STEP, Math.min(STEP, event.clientX - state.x));
        const [time, x] = state.trail[0];
        const speed = (event.clientX - x) / Math.max(1, event.timeStamp - time);
        const flick = Math.abs(speed) > 0.4 && Math.sign(speed) === Math.sign(dx);
        settle(dx, Math.abs(dx) > STEP / 3 || flick ? Math.sign(dx) * STEP : 0);
      }}
      onPointerCancel={() => {
        const state = drag.current;
        drag.current = null;
        if (state?.moved) settle(offset, 0);
      }}
    >
      {bodies.map((body, index) => {
        const place = index - 2;
        const x = place * STEP + offset;
        const far = Math.min(1, Math.abs(x) / STEP);
        const style: CSSProperties = {
          transform: `translateX(${x}px) scale(${1 - (1 - NEAR) * far})`,
          opacity: 1 - FADE * far,
        };
        if (Math.abs(place) !== 1)
          return (
            <div
              key={place}
              className="stats-ring-chart"
              style={style}
              aria-hidden={place !== 0 || undefined}
            >
              {body}
            </div>
          );
        return (
          <button
            key={place}
            type="button"
            className="stats-ring-chart"
            style={style}
            aria-label={place < 0 ? back : next}
            onClick={() => {
              if (swiped.current || moving.current) return;
              settle(0, -place * STEP);
            }}
          >
            {body}
          </button>
        );
      })}
    </div>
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
    <div
      className={`stats-chart ${parts.length > 7 ? "is-many" : ""}`}
      aria-hidden="true"
    >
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
  const range = spanRange(span);
  const [kind, setKind] = useState<Kind>(initialKind);
  const [sheet, setSheet] = useState<SheetKind>("none");
  const [allRows, setAllRows] = useState(false);
  // Статья, раскрытая по меткам
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [from, to] = range;
  // Итоги периода и его частей — при смене данных или периода, а не на каждую
  // отрисовку: операций бывают тысячи
  const { sums, other } = useMemo(() => {
    const periodEntries = entriesBetween(state.entries, [from, to]);
    return {
      sums: totals(state, periodEntries),
      other: otherCurrenciesText(otherCurrencies(state, periodEntries, to)),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.entries, state.items, state.preferences.currency, from, to]);

  // Текущий период и по два соседних с каждой стороны — для карусели колец
  const rings = useMemo(
    () => [-2, -1, 0, 1, 2].map((steps) => ringOf(state, kind, spanRange(shiftBy(span, steps)))),
    [state, kind, span],
  );
  const { rows, total, slices } = rings[2];
  // Цвет значка — цвет доли в кольце; категории из серой доли серые.
  const color = (id: string) =>
    slices.find((slice) => slice.id === id)?.color ?? "var(--idle)";

  // У дня графика и таблицы нет — только категории
  const split = useMemo(() => periodParts(span), [span]);
  const parts = useMemo(
    () =>
      (split?.ranges ?? []).map((part) => {
        const item = partOf(split!.unit, part, span, split!.ranges.length > 7);
        return { ...item, ...totals(state, entriesBetween(state.entries, item.range)) };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [split, span, state.entries, state.items, state.preferences.currency],
  );
  const partTitle = split ? t(PART_TITLE[split.unit]) : "";
  const partColumn = split ? t(`period.step.${split.unit}`) : "";
  const totalLabel = span.custom
    ? t("stats.totalPeriod")
    : span.step === "year"
      ? t("stats.totalYear", { year: span.anchor.slice(0, 4) })
      : span.step === "month"
        ? t("stats.totalMonth", { month: monthName(span.anchor.slice(0, 7)) })
        : t("stats.totalWeek");

  return (
    <div className="feed-screen stats-screen">
      <PeriodPlate
        span={span}
        onSpan={onSpan}
        onStep={() => setSheet("step")}
        balance={totalBalance(state, to)}
        income={sums.income}
        expense={sums.expense}
        currency={state.preferences.currency}
        other={other}
      />
      <section className="band stats-categories" aria-label={t("stats.categories")}>
        <FolderTab title={t("stats.categories")} />
        <span className="stats-aside">
          {t("stats.categoriesCount", { count: rows.length })}
        </span>
        <div className="stats-ring">
          <RingCarousel
            rings={rings}
            label={kind === "expense" ? t("home.expenses") : t("home.incomes")}
            currency={state.preferences.currency}
            labels={arrowLabels(span)}
            onShift={(direction) => onSpan(shiftSpan(span, direction))}
          />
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
            const plan = prorate((month) => monthlyBudget(row.item, month), range);
            const open = openRow === row.item.id;
            const parts = [...row.tags.entries()].sort((x, y) => y[1].amount - x[1].amount);
            const body = (
              <>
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
                    {operations(row.count)} · {sharePercent(row.amount, total)}
                  </small>
                </span>
                <span className="stats-cat-values">
                  <strong>{rub(row.amount, state.preferences.currency)}</strong>
                  {plan > 0 && <small>{t("stats.ofPlan", { plan: rub(plan, state.preferences.currency) })}</small>}
                </span>
              </>
            );
            if (!parts.length)
              return (
                <div key={row.item.id} className="stats-cat">
                  {body}
                </div>
              );
            return (
              <div key={row.item.id} className={`stats-cat-box ${open ? "is-open" : ""}`}>
                <button
                  type="button"
                  className="stats-cat"
                  aria-expanded={open}
                  aria-label={t("stats.byTags", { name: row.item.name })}
                  onClick={() => setOpenRow(open ? null : row.item.id)}
                >
                  {body}
                  <ChevronDown className="stats-cat-chev" size={16} aria-hidden="true" />
                </button>
                {open && (
                  <ul className="stats-tags">
                    {[...parts, ...(row.untagged ? [["", { amount: row.untagged, count: 0 }] as const] : [])].map(
                      ([tag, part]) => (
                        <li key={tag || "-"} className={tag ? "" : "is-none"}>
                          <Hash size={14} aria-hidden="true" />
                          <span className="stats-tag-name">
                            {tag || t("stats.noTag")}
                            <small>
                              {part.count ? `${operations(part.count)} · ` : ""}
                              {sharePercent(part.amount, row.amount)}
                            </small>
                          </span>
                          <strong>{rub(part.amount, state.preferences.currency)}</strong>
                        </li>
                      ),
                    )}
                  </ul>
                )}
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

      {split && (
      <section className="band stats-parts" aria-label={partTitle}>
        <FolderTab title={partTitle} />
        <span className="stats-aside stats-legend">
          <i className="stats-bar-in" />
          {t("stats.legendIncome")}
          <i className="stats-bar-out" />
          {t("stats.legendExpense")}
        </span>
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
      )}
      {sheet !== "none" && (
        <PeriodSheet
          kind={sheet}
          span={span}
          onSpan={onSpan}
          onKind={setSheet}
        />
      )}
    </div>
  );
}
