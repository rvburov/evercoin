import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { FinanceItem, ItemKind } from "./data";
import { ghostTransform } from "./useFinanceDrag";

export interface ReorderState {
  kind: ItemKind;
  id: string;
  x: number;
  y: number;
}
export interface ReorderOrder {
  kind: ItemKind;
  ids: string[];
}
// Режим изменения главного экрана: плитку держат LIFT_MS — ее название
// выделяется, копия круга едет за пальцем. Палец задержали над другой
// плиткой своего поля на HOVER_MS — плитка встает на ее место, остальные
// плавно сдвигаются, как значки на Mac; над плюсиком — в конец. Палец
// просто проходит над плитками — они стоят. Отпустили на плитке — встает
// на ее место сразу; порядок сохраняется. Сразу повести пальцем —
// листание страниц или прокрутка расходов; мышью ведут сразу
const LIFT_MS = 220;
const HOVER_MS = 350;
const MOVE_PX = 8;
// Сдвиг соседей; пока он идет, новую цель не ищем — плитки в пути
const SHIFT_MS = 200;
const SCROLL_EDGE = 56;
const PAGE_EDGE = 36;
const PAGE_MS = 550;
const PAGES = { income: ".income-pages", account: ".account-pages" } as const;

// Плитка id встает на место target (null — в конец)
export function moveId(ids: string[], id: string, target: string | null): string[] {
  const from = ids.indexOf(id);
  const to = target ? ids.indexOf(target) : ids.length - 1;
  if (from < 0 || to < 0 || from === to) return ids;
  const next = ids.filter((other) => other !== id);
  next.splice(to, 0, id);
  return next;
}

const tilesOf = (kind: ItemKind) =>
  document.querySelectorAll<HTMLElement>(`.finance-tile[data-kind="${kind}"][data-id]`);

export function useReorder(onOrder: (kind: ItemKind, ids: string[]) => void) {
  const [lifted, setLifted] = useState<ReorderState | null>(null);
  const [order, setOrder] = useState<ReorderOrder | null>(null);
  const active = useRef<ReorderState | null>(null);
  const ghost = useRef<HTMLDivElement | null>(null);
  // Копия круга плитки с заливкой и волной — она едет под пальцем
  const circle = useRef<Node | null>(null);
  const holding = useRef(false);
  const suppressedUntil = useRef(0);
  // Где плитки стояли до перестановки — для сдвига
  const shiftFrom = useRef<{ kind: ItemKind; rects: Map<string, DOMRect> } | null>(null);
  const cleanupRef = useRef<() => void>(() => {});
  useEffect(() => () => cleanupRef.current(), []);

  useLayoutEffect(() => {
    if (lifted && ghost.current && circle.current && !ghost.current.firstChild)
      ghost.current.append(circle.current.cloneNode(true));
  }, [lifted]);
  // Сдвиг: плитка рисуется на старом месте и едет на новое
  useLayoutEffect(() => {
    const from = shiftFrom.current;
    shiftFrom.current = null;
    if (!from || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    tilesOf(from.kind).forEach((tile) => {
      const old = from.rects.get(tile.dataset.id!);
      tile.style.transition = "none";
      tile.style.translate = "";
      if (!old) return;
      const now = tile.getBoundingClientRect();
      const dx = old.left - now.left;
      const dy = old.top - now.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      tile.style.translate = `${dx}px ${dy}px`;
      tile.getBoundingClientRect();
      tile.style.transition = `translate ${SHIFT_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`;
      tile.style.translate = "0px 0px";
    });
  }, [order]);

  function remember(kind: ItemKind) {
    const rects = new Map<string, DOMRect>();
    tilesOf(kind).forEach((tile) => rects.set(tile.dataset.id!, tile.getBoundingClientRect()));
    shiftFrom.current = { kind, rects };
  }
  function settle(kind: ItemKind) {
    tilesOf(kind).forEach((tile) => {
      tile.style.transition = "";
      tile.style.translate = "";
    });
  }

  // ids — порядок плиток поля сейчас
  function begin(event: ReactPointerEvent<HTMLElement>, item: FinanceItem, ids: string[]) {
    if (event.button !== 0) return;
    cleanupRef.current();
    const start = { x: event.clientX, y: event.clientY };
    const source = { kind: item.kind, id: item.id };
    circle.current = event.currentTarget.querySelector(".circle-icon");
    let current = ids;
    let frame = 0;
    let scrollFrame = 0;
    let pageTimer = 0;
    let pageSide = 0;
    let shiftUntil = 0;
    let shiftTimer = 0;
    // Над чем палец сейчас и таймер задержки над ним
    let hover: string | null | undefined;
    let hoverTimer = 0;
    const liftTimer = window.setTimeout(() => lift(start.x, start.y), LIFT_MS);

    function lift(x: number, y: number) {
      clearTimeout(liftTimer);
      holding.current = true;
      navigator.vibrate?.(10);
      active.current = { ...source, x, y };
      setLifted(active.current);
      setOrder({ kind: item.kind, ids: current });
    }
    // Плитка того же поля под пальцем (и под ее крестиком или карандашом);
    // плюсик — конец поля, null в target
    function targetAt(x: number, y: number) {
      const button = document
        .elementFromPoint(x, y)
        ?.closest(".finance-tile")
        ?.querySelector<HTMLElement>(".tile-button");
      if (!button || button.dataset.kind !== item.kind || button.dataset.id === item.id) return undefined;
      return button.dataset.id ?? null;
    }
    function reorderAt(x: number, y: number, animate: boolean) {
      const target = targetAt(x, y);
      if (target === undefined) return;
      const next = moveId(current, item.id, target);
      if (next === current) return;
      if (animate) remember(item.kind);
      current = next;
      setOrder({ kind: item.kind, ids: next });
      shiftUntil = Date.now() + SHIFT_MS;
      hover = undefined;
    }
    // Палец над новой плиткой — ждем HOVER_MS; ушел раньше — ничего
    function dwell(x: number, y: number) {
      const target = targetAt(x, y);
      if (target === hover) return;
      hover = target;
      clearTimeout(hoverTimer);
      if (target === undefined) return;
      hoverTimer = window.setTimeout(() => {
        const point = active.current;
        if (point && targetAt(point.x, point.y) === hover) reorderAt(point.x, point.y, true);
      }, HOVER_MS);
    }
    // Палец держат у края полосы доходов или счетов — соседняя страница
    function page(x: number, y: number) {
      const pages = item.kind === "expense" ? null : document.querySelector<HTMLElement>(PAGES[item.kind]);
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
          if (pageSide === side && pages.scrollLeft !== before) flip();
        }, PAGE_MS);
      };
      pageTimer = window.setTimeout(flip, PAGE_MS);
    }
    // Расходов или плиток открытой папки больше, чем видно: у верхнего
    // и нижнего края список прокручивается сам
    function autoScroll() {
      scrollFrame = 0;
      const point = active.current;
      const area = [...document.querySelectorAll<HTMLElement>(`[data-autoscroll="${item.kind}"]`)].find(
        (element) => element.getClientRects().length > 0,
      );
      if (!point || !area) return;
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
      scrollFrame = requestAnimationFrame(autoScroll);
    }
    function paint() {
      frame = 0;
      const point = active.current;
      if (!point) return;
      if (ghost.current) ghost.current.style.transform = ghostTransform(point.x, point.y);
      const wait = shiftUntil - Date.now();
      if (wait > 0) {
        clearTimeout(shiftTimer);
        shiftTimer = window.setTimeout(() => {
          if (!frame) frame = requestAnimationFrame(paint);
        }, wait);
      } else dwell(point.x, point.y);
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
      clearTimeout(shiftTimer);
      clearTimeout(hoverTimer);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(scrollFrame);
      holding.current = false;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      if (active.current) {
        active.current = null;
        setLifted(null);
        setOrder(null);
      }
    }
    function cancel() {
      if (active.current && current !== ids) remember(item.kind);
      cleanup();
    }
    function end(pointer: PointerEvent) {
      const was = active.current;
      if (was) {
        // Плитки — на свои места без сдвига: цель под пальцем точная
        settle(item.kind);
        reorderAt(pointer.clientX, pointer.clientY, false);
      }
      const final = current;
      cleanup();
      if (!was) return;
      // Подняли — это уже не нажатие на плитку, карточка не открывается
      suppressedUntil.current = Date.now() + 450;
      if (final !== ids) onOrder(item.kind, final);
    }
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    cleanupRef.current = cleanup;
  }
  function allowClick() {
    return Date.now() > suppressedUntil.current;
  }
  return { lifted, order, ghost, holding, begin, allowClick };
}
