// Показ на экране: все затемнено, место подсвечено, палец и стрелка
// показывают жест, внизу или вверху — что сделать. Пока идет показ, экран
// под ним не нажимается.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { findSpot, type TourPoint, type TourStep } from "./tours";
import { t } from "./i18n";
import "./tour.css";

interface Point {
  x: number;
  y: number;
}
interface Geometry {
  left: number;
  top: number;
  width: number;
  height: number;
  from?: Point;
  to?: Point;
}

const PAD = 8;

function pointOf(point: TourPoint): Point | undefined {
  const box = findSpot(point.sel)?.getBoundingClientRect();
  if (!box) return undefined;
  return {
    x: box.left + box.width * (0.5 + (point.fx ?? 0)),
    y: box.top + box.height * (0.5 + (point.fy ?? 0)),
  };
}

// Подсказка: заголовок, «1 из 3», текст и Закрыть | Далее. Отдельно —
// для витрины системы дизайна
export function TourBubble({
  step,
  number,
  count,
  style,
  onClose,
  onNext,
  autoFocus = true,
}: {
  step: Pick<TourStep, "title" | "text">;
  number: number;
  count: number;
  style?: CSSProperties;
  onClose?: () => void;
  onNext?: () => void;
  // В витрине фокус не забираем
  autoFocus?: boolean;
}) {
  // Фокус — на саму подсказку: диктор прочтет ее, а на кнопке после
  // касания не появится рамка
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (autoFocus) box.current?.focus({ preventScroll: true });
  }, [number, autoFocus]);
  return (
    <div
      ref={box}
      className="tour-bubble"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tour-title"
      tabIndex={-1}
      style={style}
    >
      <div className="tour-head">
        <b id="tour-title">{step.title}</b>
        <small>{t("tour.step", { n: number, count })}</small>
      </div>
      <p>{step.text}</p>
      <div className="op-actions tour-actions">
        <button type="button" className="op-cancel" onClick={onClose}>
          {t("tour.close")}
        </button>
        <button type="button" className="op-add" onClick={onNext}>
          {number < count ? t("tour.next") : t("common.done")}
        </button>
      </div>
    </div>
  );
}

export default function Tour({
  steps,
  onShown,
  onClose,
}: {
  steps: TourStep[];
  // Показ начался: шаги нашлись на экране
  onShown?: () => void;
  // empty — показать нечего: на экране нет ни одного места
  onClose: (empty: boolean) => void;
}) {
  const [list, setList] = useState<TourStep[] | null>(null);
  const [index, setIndex] = useState(0);
  const [geo, setGeo] = useState<Geometry | null>(null);
  const done = useRef({ onShown, onClose });
  done.current = { onShown, onClose };

  // Экран мог еще не дорисоваться (лента рисует дни после замера): места ищем чуть позже
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const ready = steps.filter((step) => step.spot.every((sel) => findSpot(sel)));
      if (!ready.length) return done.current.onClose(true);
      setList(ready);
      done.current.onShown?.();
    }, 200);
    return () => window.clearTimeout(timer);
  }, [steps]);

  const step = list?.[index];
  const measure = useCallback(() => {
    if (!step) return;
    const boxes = step.spot.flatMap((sel) => {
      const box = findSpot(sel)?.getBoundingClientRect();
      return box ? [box] : [];
    });
    if (!boxes.length) return;
    const left = Math.min(...boxes.map((box) => box.left)) - PAD;
    const top = Math.min(...boxes.map((box) => box.top)) - PAD;
    const right = Math.max(...boxes.map((box) => box.right)) + PAD;
    const bottom = Math.max(...boxes.map((box) => box.bottom)) + PAD;
    setGeo({
      left,
      top,
      width: right - left,
      height: bottom - top,
      from: step.from && pointOf(step.from),
      to: step.to && pointOf(step.to),
    });
  }, [step]);

  useLayoutEffect(() => {
    if (!step) return;
    findSpot(step.spot[0]!)?.scrollIntoView({ block: "nearest" });
    measure();
  }, [step, measure]);
  useEffect(() => {
    if (!step) return;
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [step, measure]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      done.current.onClose(false);
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  if (!list || !step || !geo) return null;
  const { from, to } = geo;
  // Подсказка — с другой стороны от подсвеченного места
  const below = window.innerHeight - (geo.top + geo.height) >= geo.top;
  const bubble: CSSProperties = below
    ? { top: geo.top + geo.height + 16 }
    : { bottom: window.innerHeight - geo.top + 16 };
  const radius = Math.min(step.round ?? 18, geo.height / 2);
  return createPortal(
    <div className="tour">
      <div
        className="tour-hole"
        style={{ left: geo.left, top: geo.top, width: geo.width, height: geo.height, borderRadius: radius }}
      />
      {from && to && (
        <svg className="tour-path" aria-hidden="true">
          <defs>
            <marker id="tour-head" markerWidth="10" markerHeight="10" refX="6" refY="5" orient="auto">
              <path d="M0,0 L8,5 L0,10 z" />
            </marker>
          </defs>
          <path d={`M${from.x},${from.y} L${to.x},${to.y}`} markerEnd="url(#tour-head)" />
        </svg>
      )}
      {from && step.hold && (
        <>
          <span className="tour-hold" style={{ left: from.x, top: from.y }} aria-hidden="true" />
          <span className="tour-hold-label" style={{ left: from.x, top: from.y + 40 }} aria-hidden="true">
            {step.hold}
          </span>
        </>
      )}
      {from && (
        <span
          className={`tour-finger ${to ? "is-moving" : ""}`}
          style={
            {
              left: from.x,
              top: from.y,
              "--tx": `${to ? to.x - from.x : 0}px`,
              "--ty": `${to ? to.y - from.y : 0}px`,
            } as CSSProperties
          }
          aria-hidden="true"
        />
      )}
      <TourBubble
        key={index}
        step={step}
        number={index + 1}
        count={list.length}
        style={bubble}
        onClose={() => onClose(false)}
        onNext={() => (index + 1 < list.length ? setIndex(index + 1) : onClose(false))}
      />
    </div>,
    document.body,
  );
}
