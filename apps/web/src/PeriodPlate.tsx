import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { compactMoney, monthLabel, today } from "./data";
import {
  dateTemplate,
  arrowLabels,
  calCells,
  capital,
  currentSpan,
  dots,
  fromRange,
  isCurrent,
  maskDate,
  parseDots,
  rangeLabel,
  shiftMonth,
  shiftSpan,
  shortMonth,
  spanRange,
  spanTitle,
  steps,
  weekdays,
  withStep,
  type CalCell,
  type Span,
} from "./period";
import "./period.css";
import { t } from "./i18n";

// День соседнего месяца в календаре: серый и без нажатия.
export const otherDay = (cell: CalCell) => (
  <span key={cell.key} className="period-cal-day is-other" aria-hidden="true">
    <b>{cell.day}</b>
  </span>
);

export type SumKind = "balance" | "income" | "expense" | "total";
export type SheetKind = "none" | "step" | "period";

// Суммы плашки до рубля, копейки видны в операциях. Один знак минуса:
// «−1 223к ₽», «−370 ₽», «+25 000 ₽».
const rounded = (kopeks: number, currency: string) =>
  compactMoney(Math.round(kopeks / 100) * 100, currency);

// Зеленая плашка главной и ленты: стрелки листают шаг, нажатие на период
// открывает «Листать по». Ниже четыре суммы: Баланс | Доход | Расход | Итог.
export function PeriodPlate({
  span,
  onSpan,
  balance,
  income,
  expense,
  currency = "RUB",
  onStep,
  onSum,
}: {
  span: Span;
  onSpan: (span: Span) => void;
  balance: number;
  income: number;
  expense: number;
  // Основная валюта: другие пересчитаны по курсу
  currency?: string;
  onStep?: () => void;
  onSum?: (kind: SumKind) => void;
}) {
  const [back, next] = arrowLabels(span);
  const rubles = (kopeks: number) => rounded(kopeks, currency);
  const signed = (value: number) =>
    (value < 0 ? "−" : value > 0 ? "+" : "") + rubles(Math.abs(value));
  const sums: Array<[SumKind, string, string]> = [
    ["balance", t("plate.balance"), rubles(balance).replace("-", "−")],
    ["income", t("plate.income"), signed(income)],
    ["expense", t("plate.expense"), signed(-expense)],
    ["total", t("plate.total"), signed(income - expense)],
  ];
  return (
    <div className="period-plate">
      <div className="period-plate-row">
        <button aria-label={back} onClick={() => onSpan(shiftSpan(span, -1))}>
          <ChevronLeft size={22} />
        </button>
        {onStep ? (
          <button
            className="period-plate-title"
            aria-haspopup="dialog"
            onClick={onStep}
          >
            {spanTitle(span)}
          </button>
        ) : (
          <strong className="period-plate-title">{spanTitle(span)}</strong>
        )}
        <button aria-label={next} onClick={() => onSpan(shiftSpan(span, 1))}>
          <ChevronRight size={22} />
        </button>
      </div>
      <div className="period-plate-sums">
        {sums.map(([kind, label, value]) =>
          onSum ? (
            <button key={kind} onClick={() => onSum(kind)}>
              <small>{label}</small>
              <b>{value}</b>
            </button>
          ) : (
            <div key={kind}>
              <small>{label}</small>
              <b>{value}</b>
            </div>
          ),
        )}
      </div>
    </div>
  );
}

// Окна «Листать по» и «Период» без крестика: закрываются выбором,
// свайпом вниз за верхнюю часть или нажатием вне окна.
export function PeriodSheet({
  kind,
  span,
  onSpan,
  onKind,
}: {
  kind: Exclude<SheetKind, "none">;
  span: Span;
  onSpan: (span: Span) => void;
  onKind: (kind: SheetKind) => void;
}) {
  const drag = useRef<{ y: number; dy: number } | null>(null);
  const [shift, setShift] = useState(0);
  const onKindRef = useRef(onKind);
  onKindRef.current = onKind;
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Escape закрывает только окно, а не весь экран.
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onKindRef.current("none");
    }
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);
  const style: CSSProperties | undefined = shift
    ? { transform: `translateY(${shift}px)`, transition: "none" }
    : undefined;
  const swipe = {
    onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
      if ((event.target as HTMLElement).closest("button, input, label")) return;
      drag.current = { y: event.clientY, dy: 0 };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
      if (!drag.current) return;
      drag.current.dy = Math.max(0, event.clientY - drag.current.y);
      setShift(drag.current.dy);
    },
    onPointerUp() {
      const distance = drag.current?.dy || 0;
      drag.current = null;
      setShift(0);
      if (distance > 80) onKind("none");
    },
    onPointerCancel() {
      drag.current = null;
      setShift(0);
    },
  };
  const title = kind === "period" ? t("plate.period") : t("plate.browseBy");
  // Серым под шагом — то, что появится в плашке.
  const options: Array<{
    id: string;
    label: string;
    hint: string;
    on: boolean;
    pick: () => void;
  }> = [
    ...steps().map(([step, label]) => ({
      id: step,
      label,
      hint: spanTitle(withStep(span, step)),
      on: !span.custom && span.step === step,
      pick: () => {
        onSpan(withStep(span, step));
        onKind("none");
      },
    })),
    {
      id: "custom",
      label: t("plate.custom"),
      hint: span.custom ? rangeLabel(span.custom) : t("plate.customHint"),
      on: !!span.custom,
      pick: () => onKind("period"),
    },
  ];
  return (
    <div className="period-sheet-backdrop" onClick={() => onKind("none")}>
      <div
        className="period-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={style}
        {...swipe}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="period-sheet-grip" />
        <h2 className="period-sheet-title">{title}</h2>
        {kind === "period" ? (
          <RangePicker
            span={span}
            onApply={(start, end) => {
              onSpan(fromRange(span, start, end));
              onKind("none");
            }}
          />
        ) : (
          <>
            {!isCurrent(span) && (
              <button
                className="period-today"
                onClick={() => {
                  onSpan(currentSpan(span));
                  onKind("none");
                }}
              >
                <span className="period-today-leaf" aria-hidden="true">
                  <i>{shortMonth(today)}</i>
                  <b>{Number(today.slice(8))}</b>
                </span>
                <span>
                  <strong>{t("plate.today")}</strong>
                  <small>{spanTitle(currentSpan(span))}</small>
                </span>
                <ChevronRight aria-hidden="true" />
              </button>
            )}
            <div className="period-steps" role="radiogroup" aria-label={title}>
              {options.map((option) => (
                <button
                  key={option.id}
                  role="radio"
                  aria-checked={option.on}
                  className={option.on ? "is-on" : ""}
                  onClick={option.pick}
                >
                  <span className="period-step-radio" />
                  <span>
                    <strong>{option.label}</strong>
                    <small>{option.hint}</small>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Календарь и поля дат. Первое нажатие — начало, второе — конец,
// то же число дважды — один день.
function RangePicker({
  span,
  onApply,
}: {
  span: Span;
  onApply: (start: string, end: string) => void;
}) {
  const [initialStart, initialEnd] = spanRange(span);
  const [pick, setPick] = useState<{ start: string; end: string | null }>({
    start: initialStart,
    end: initialEnd,
  });
  const [calMonth, setCalMonth] = useState(
    initialStart <= today && today <= initialEnd
      ? today.slice(0, 7)
      : initialStart.slice(0, 7),
  );
  const [fromText, setFromText] = useState(dots(initialStart));
  const [toText, setToText] = useState(dots(initialEnd));
  function setRange(start: string, end: string | null) {
    setPick({ start, end });
    setFromText(start ? dots(start) : "");
    setToText(end ? dots(end) : "");
  }
  function tapDay(value: string) {
    if (!pick.start || pick.end) setRange(value, null);
    else if (value < pick.start) setRange(value, pick.start);
    else setRange(pick.start, value);
  }
  function typeFrom(text: string) {
    const masked = maskDate(text);
    setFromText(masked);
    const value = parseDots(masked);
    if (!value) return;
    setPick((previous) => ({
      start: value,
      end: previous.end && previous.end >= value ? previous.end : null,
    }));
    setCalMonth(value.slice(0, 7));
  }
  function typeTo(text: string) {
    const masked = maskDate(text);
    setToText(masked);
    const value = parseDots(masked);
    if (value && pick.start && value >= pick.start)
      setPick((previous) => ({ ...previous, end: value }));
  }
  // Поле даты: точки шаблона видны сразу, цифры встают на место букв.
  function dateField(
    id: string,
    label: string,
    text: string,
    onText: (value: string) => void,
    next: boolean,
  ) {
    return (
      <label className={`period-date ${next ? "is-next" : ""}`}>
        <span className="period-date-box">
          <span className="period-date-size" aria-hidden="true">
            00.00.0000
          </span>
          <span className="period-date-ghost" aria-hidden="true">
            <span>{text}</span>
            {dateTemplate().slice(text.length)}
          </span>
          <input
            id={id}
            aria-label={label}
            inputMode="numeric"
            autoComplete="off"
            value={text}
            onChange={(event) => onText(event.target.value)}
          />
        </span>
      </label>
    );
  }
  const { days, offset, lead, trail } = calCells(calMonth);
  const last = pick.end || pick.start;
  const cells: ReactNode[] = lead.map(otherDay);
  for (let day = 1; day <= days; day++) {
    const column = (offset + day - 1) % 7;
    const value = `${calMonth}-${String(day).padStart(2, "0")}`;
    const inside = !!pick.start && value >= pick.start && value <= last;
    cells.push(
      <button
        key={day}
        type="button"
        aria-label={dots(value)}
        aria-pressed={inside}
        onClick={() => tapDay(value)}
        className={[
          "period-cal-day",
          inside ? "in" : "",
          value === pick.start ? "start" : "",
          value === last ? "end" : "",
          column === 0 ? "row-start" : "",
          column === 6 ? "row-end" : "",
          value === today ? "today" : "",
          inside && day === days && value < last ? "cont-right" : "",
          inside && day === 1 && value > pick.start ? "cont-left" : "",
        ].join(" ")}
      >
        <b>{day}</b>
      </button>,
    );
  }
  cells.push(...trail.map(otherDay));
  return (
    <>
      <div className="period-cal-nav">
        <button
          aria-label={t("period.prev.month")}
          onClick={() => setCalMonth(shiftMonth(calMonth, -1))}
        >
          <ChevronLeft size={22} />
        </button>
        <strong>{capital(monthLabel(calMonth))}</strong>
        <button
          aria-label={t("period.next.month")}
          onClick={() => setCalMonth(shiftMonth(calMonth, 1))}
        >
          <ChevronRight size={22} />
        </button>
      </div>
      <div className="period-cal-grid">
        {weekdays().map((label) => (
          <span key={label} className="period-cal-weekday">
            {label}
          </span>
        ))}
        {cells}
      </div>
      <div className="period-dates">
        {dateField("period-from", t("plate.from"), fromText, typeFrom, false)}
        <span aria-hidden="true">–</span>
        {dateField(
          "period-to",
          t("plate.to"),
          toText,
          typeTo,
          !!pick.start && !pick.end,
        )}
      </div>
      <button
        className="period-sheet-primary"
        disabled={!pick.end}
        onClick={() => pick.end && onApply(pick.start, pick.end)}
      >
        {pick.end
          ? t("plate.showRange", { range: rangeLabel([pick.start, pick.end]) })
          : t("plate.pickEnd")}
      </button>
    </>
  );
}
