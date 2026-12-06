import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { FinanceItem, ItemKind } from "./data";
import { ghostTransform } from "./useFinanceDrag";

export interface ReorderState {
  kind: ItemKind;
  id: string;
  icon: string;
  // Класс круга плитки: копия под пальцем того же цвета
  circle: string;
  x: number;
  y: number;
}
// Режим изменения главного экрана: плитку держат LIFT_MS — она
// приподнимается и едет за пальцем, отпустили на другой плитке своего
// поля — встает на ее место, на плюсике — в конец. Сразу повести пальцем —
// это листание страниц или прокрутка расходов; мышью ведут сразу
const LIFT_MS = 220;
const MOVE_PX = 8;
const SCROLL_EDGE = 56;
const PAGE_EDGE = 36;
const PAGE_MS = 550;
const PAGES = { income: ".income-pages", account: ".account-pages" } as const;

export function useReorder(onMove: (id: string, targetId: string | null) => void) {
  const [lifted, setLifted] = useState<ReorderState | null>(null);
  const active = useRef<ReorderState | null>(null);
  const ghost = useRef<HTMLDivElement | null>(null);
  const holding = useRef(false);
  const suppressedUntil = useRef(0);
  const cleanupRef = useRef<() => void>(() => {});
  useEffect(() => () => cleanupRef.current(), []);

  function begin(event: ReactPointerEvent<HTMLElement>, item: FinanceItem) {
    if (event.button !== 0) return;
    cleanupRef.current();
    const tileElement = event.currentTarget;
    const start = { x: event.clientX, y: event.clientY };
    const source = {
      kind: item.kind,
      id: item.id,
      icon: item.icon,
      circle: tileElement.querySelector(".circle-icon")?.className ?? "circle-icon",
    };
    let frame = 0;
    let scrollFrame = 0;
    let pageTimer = 0;
    let pageSide = 0;
    const liftTimer = window.setTimeout(() => lift(start.x, start.y), LIFT_MS);

    function lift(x: number, y: number) {
      clearTimeout(liftTimer);
      holding.current = true;
      tileElement.classList.add("is-lifted");
      navigator.vibrate?.(10);
      active.current = { ...source, x, y };
      setLifted(active.current);
    }
    // Цель — плитка того же поля под пальцем (и под ее крестиком
    // или карандашом), плюсик — конец поля
    function targetAt(x: number, y: number) {
      const button = document
        .elementFromPoint(x, y)
        ?.closest(".finance-tile")
        ?.querySelector<HTMLElement>(".tile-button");
      return button && button.dataset.kind === item.kind && button.dataset.id !== item.id
        ? button
        : null;
    }
    function highlight(x: number, y: number) {
      document.querySelectorAll(".drop-hover").forEach((element) => element.classList.remove("drop-hover"));
      targetAt(x, y)?.classList.add("drop-hover");
    }
    // Палец держат у края полосы доходов или счетов — соседняя страница
    function page(x: number, y: number) {
      const pages =
        item.kind === "expense" ? null : document.querySelector<HTMLElement>(PAGES[item.kind]);
      const box = pages?.getBoundingClientRect();
      const side =
        pages && box && y >= box.top && y <= box.bottom && pages.scrollWidth > pages.clientWidth
          ? x < box.left + PAGE_EDGE
            ? -1
            : x > box.right - PAGE_EDGE
              ? 1
              : 0
          : 0;
      if (side === pageSide) return;
      pageSide = side;
      clearTimeout(pageTimer);
      if (!side || !pages) return;
      const flip = () => {
        const before = pages.scrollLeft;
        pages.scrollBy({ left: side * pages.clientWidth, behavior: "smooth" });
        pageTimer = window.setTimeout(() => {
          const point = active.current;
          if (point) highlight(point.x, point.y);
          if (pageSide === side && pages.scrollLeft !== before) flip();
        }, PAGE_MS);
      };
      pageTimer = window.setTimeout(flip, PAGE_MS);
    }
    // Расходов больше, чем видно: у верхнего и нижнего края список
    // прокручивается сам
    function autoScroll() {
      scrollFrame = 0;
      const point = active.current;
      const area = document.querySelector<HTMLElement>("[data-autoscroll]");
      if (!point || item.kind !== "expense" || !area) return;
      const box = area.getBoundingClientRect();
      const visibleBottom = box.bottom - (parseFloat(getComputedStyle(area).paddingBottom) || 0);
      let step = 0;
      if (point.y > visibleBottom - SCROLL_EDGE)
        step = Math.min(14, (point.y - visibleBottom + SCROLL_EDGE) / 5);
      else if (point.y < box.top + SCROLL_EDGE && point.y > box.top - 40)
        step = -Math.min(14, (box.top + SCROLL_EDGE - point.y) / 5);
      if (!step) return;
      const before = area.scrollTop;
      area.scrollTop += step;
      if (area.scrollTop === before) return;
      highlight(point.x, point.y);
      scrollFrame = requestAnimationFrame(autoScroll);
    }
    function paint() {
      frame = 0;
      const point = active.current;
      if (!point) return;
      if (ghost.current) ghost.current.style.transform = ghostTransform(point.x, point.y);
      highlight(point.x, point.y);
      page(point.x, point.y);
      if (!scrollFrame) scrollFrame = requestAnimationFrame(autoScroll);
    }
    function move(pointer: PointerEvent) {
      const point = { x: pointer.clientX, y: pointer.clientY };
      if (!active.current) {
        if (Math.hypot(point.x - start.x, point.y - start.y) <= MOVE_PX) return;
        if (pointer.pointerType !== "mouse") return cleanup();
        lift(point.x, point.y);
      }
      pointer.preventDefault();
      active.current = { ...active.current!, ...point };
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function cleanup() {
      clearTimeout(liftTimer);
      clearTimeout(pageTimer);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(scrollFrame);
      tileElement.classList.remove("is-lifted");
      holding.current = false;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      document.querySelectorAll(".drop-hover").forEach((element) => element.classList.remove("drop-hover"));
      if (active.current) {
        active.current = null;
        setLifted(null);
      }
    }
    function cancel() {
      cleanup();
    }
    function end(pointer: PointerEvent) {
      const was = active.current;
      const target = was ? targetAt(pointer.clientX, pointer.clientY) : null;
      cleanup();
      if (!was) return;
      // Подняли — это уже не нажатие на плитку, карточка не открывается
      suppressedUntil.current = Date.now() + 450;
      if (target) onMove(item.id, target.dataset.id ?? null);
    }
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    cleanupRef.current = cleanup;
  }
  function allowClick() {
    return Date.now() > suppressedUntil.current;
  }
  return { lifted, ghost, holding, begin, allowClick };
}
