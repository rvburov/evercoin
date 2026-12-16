import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { ItemKind, OperationDraft } from "./data";
import { t } from "./i18n";
export interface DragSource {
  kind: "income" | "account";
  id: string;
  name: string;
  icon: string;
}
export interface DragState extends DragSource {
  x: number;
  y: number;
}
// Зона у края списка расходов, в которой он сам прокручивается при переносе.
const SCROLL_EDGE = 56;
// Счета листаются по странице: палец со счетом или доходом у левого или правого
// края полосы счетов держат PAGE_MS — полоса листается на страницу
const PAGE_EDGE = 36;
const PAGE_MS = 550;
// Палец со статьей задержали над строкой свернутой папки — она открывается
const FOLD_MS = 450;

// Куда можно перенести: доход — на счет; счет — на расход или на другой счет
// (перевод между своими счетами)
function canDrop(source: DragSource, target: HTMLElement | null | undefined): target is HTMLElement {
  if (!target) return false;
  if (source.kind === "income") return target.dataset.drop === "account";
  return target.dataset.drop === "expense" || (target.dataset.drop === "account" && target.dataset.id !== source.id);
}
// Поле, куда можно нести статью: доход — в счета, счет — в расходы и счета
const accepts = (source: DragSource, kind: string | undefined) =>
  source.kind === "income" ? kind === "account" : kind === "expense" || kind === "account";
// Видимая прокрутка поля, куда несут: расходы или открытая папка счетов
function scrollArea(source: DragSource) {
  return [...document.querySelectorAll<HTMLElement>("[data-autoscroll]")].find(
    (area) => area.getClientRects().length > 0 && accepts(source, area.dataset.autoscroll),
  );
}
// Доход или счет ведут сразу: пальцем вверх или вниз, мышью — в любую
// сторону. Вбок палец листает страницы, поэтому вбок ведут после
// удержания: через ARM_MS название плитки выделяется. Держат не двигая
// EDIT_MS — режим изменения главного экрана, как на iPhone. Это заметно
// дольше подъема, чтобы режим не включался, когда хотят перенести.
const ARM_MS = 230;
const EDIT_MS = 1000;
const MOVE_PX = 8;

// Круг под пальцем: чуть выше пальца, чтобы его было видно
export const ghostTransform = (x: number, y: number) =>
  `translate3d(${x}px, ${y}px, 0) translate(-50%, -72%) scale(1.18)`;

export function useFinanceDrag(
  onDraft: (draft: Partial<OperationDraft>) => void,
  notify: (message: string) => void,
  onEditMode: () => void,
  // Строка свернутой папки под пальцем — открыть эту папку
  onFold?: (kind: ItemKind) => void,
) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const active = useRef<DragState | null>(null);
  const ghost = useRef<HTMLDivElement | null>(null);
  const suppressedUntil = useRef(0);
  // Плитка поднята или едет: Home гасит прокрутку и листание пальцем.
  // Слушатель touchmove стоит на экране заранее — иначе Chrome начнет
  // прокрутку раньше, чем его спросят
  const holding = useRef(false);
  const cleanupRef = useRef<() => void>(() => {});
  useEffect(() => () => cleanupRef.current(), []);

  // source — что можно перенести; без него (расходы) нажатие только
  // включает режим изменения. axis — куда палец листает поле: страницы
  // вбок, открытая папка — вверх-вниз; поперек ведут сразу
  function beginHold(event: ReactPointerEvent<HTMLElement>, source?: DragSource, axis: "x" | "y" = "x") {
    if (event.button !== 0) return;
    cleanupRef.current();
    const tileElement = event.currentTarget;
    const start = { x: event.clientX, y: event.clientY };
    let armed = false;
    let moveFrame = 0;
    let scrollFrame = 0;
    let pageTimer = 0;
    let pageSide = 0;
    let foldTimer = 0;
    let foldLine: HTMLElement | null = null;
    let last = start;
    const armTimer = source
      ? setTimeout(() => {
          armed = true;
          holding.current = true;
          tileElement.classList.add("is-lifted");
          navigator.vibrate?.(10);
        }, ARM_MS)
      : 0;
    const editTimer = setTimeout(() => {
      if (active.current) return;
      cleanup();
      // Плитки сдвинулись, и под пальцем уже другая: отпускание ее не
      // открывает, сколько бы палец ни держали. Новое нажатие — обычное
      suppressedUntil.current = Infinity;
      const released = (event: PointerEvent) => {
        suppressedUntil.current = event.type === "pointerdown" ? 0 : Date.now() + 450;
        for (const type of ["pointerup", "pointercancel", "pointerdown"] as const)
          window.removeEventListener(type, released, true);
      };
      for (const type of ["pointerup", "pointercancel", "pointerdown"] as const)
        window.addEventListener(type, released, true);
      navigator.vibrate?.(20);
      onEditMode();
    }, EDIT_MS);

    function startDrag(x: number, y: number) {
      if (!source) return;
      clearTimeout(armTimer);
      clearTimeout(editTimer);
      armed = true;
      holding.current = true;
      tileElement.classList.add("is-lifted");
      active.current = { ...source, x, y };
      setDrag(active.current);
    }
    function cleanup() {
      clearTimeout(armTimer);
      clearTimeout(editTimer);
      cancelAnimationFrame(scrollFrame);
      cancelAnimationFrame(moveFrame);
      clearTimeout(pageTimer);
      clearTimeout(foldTimer);
      foldLine?.classList.remove("fold-hover");
      foldLine = null;
      tileElement.classList.remove("is-lifted");
      holding.current = false;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      document
        .querySelectorAll(".drop-hover")
        .forEach((element) => element.classList.remove("drop-hover"));
    }
    function highlight(x: number, y: number) {
      document
        .querySelectorAll(".drop-hover")
        .forEach((element) => element.classList.remove("drop-hover"));
      const target = document
        .elementFromPoint(x, y)
        ?.closest<HTMLElement>("[data-drop]");
      if (source && canDrop(source, target)) target.classList.add("drop-hover");
    }
    // Палец держат над строкой свернутой папки, куда можно нести, —
    // папка открывается, папка-источник сворачивается, перенос идет дальше
    function foldAt(x: number, y: number) {
      const line = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-fold]");
      const next = source && line && accepts(source, line.dataset.fold) ? line : null;
      if (next === foldLine) return;
      foldLine?.classList.remove("fold-hover");
      clearTimeout(foldTimer);
      foldLine = next;
      if (!next) return;
      next.classList.add("fold-hover");
      foldTimer = window.setTimeout(() => {
        next.classList.remove("fold-hover");
        foldLine = null;
        navigator.vibrate?.(10);
        onFold?.(next.dataset.fold as ItemKind);
      }, FOLD_MS);
    }
    // Палец держат у края полосы счетов — следующая страница счетов
    function pageAccounts(x: number, y: number) {
      const pages = document.querySelector<HTMLElement>(".account-pages");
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
        // Дальше листаем, пока палец у края и есть куда
        pageTimer = window.setTimeout(() => {
          const point = active.current;
          if (point) highlight(point.x, point.y);
          if (pageSide === side && pages.scrollLeft !== before) flip();
        }, PAGE_MS);
      };
      pageTimer = window.setTimeout(flip, PAGE_MS);
    }
    // Список расходов или открытая папка счетов длиннее экрана: у верхнего
    // и нижнего края он прокручивается сам, пока палец держит статью
    function autoScroll() {
      scrollFrame = 0;
      const point = active.current;
      const area = source && scrollArea(source);
      if (!point || !area) return;
      const box = area.getBoundingClientRect();
      const visibleBottom =
        box.bottom - (parseFloat(getComputedStyle(area).paddingBottom) || 0);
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
    // Круг едет за пальцем без перерисовки экрана: раз в кадр
    function paint() {
      moveFrame = 0;
      const point = active.current;
      if (!point) return;
      if (ghost.current) ghost.current.style.transform = ghostTransform(point.x, point.y);
      highlight(point.x, point.y);
      foldAt(point.x, point.y);
      pageAccounts(point.x, point.y);
      if (!scrollFrame) scrollFrame = requestAnimationFrame(autoScroll);
    }
    function move(pointer: PointerEvent) {
      last = { x: pointer.clientX, y: pointer.clientY };
      const moved = Math.hypot(last.x - start.x, last.y - start.y) > MOVE_PX;
      if (!active.current) {
        if (!moved) return;
        // Повели сразу поперек листания или мышью в любую сторону —
        // перенос; вдоль пальцем и у расходов — листание или прокрутка
        const vertical = Math.abs(last.y - start.y) > Math.abs(last.x - start.x);
        const across = axis === "x" ? vertical : !vertical;
        if (!armed && !(source && (pointer.pointerType === "mouse" || across))) return cancel();
        startDrag(last.x, last.y);
      }
      pointer.preventDefault();
      active.current = { ...active.current!, x: last.x, y: last.y };
      if (!moveFrame) moveFrame = requestAnimationFrame(paint);
    }
    function cancel() {
      cleanup();
      active.current = null;
      setDrag(null);
    }
    function end(pointer: PointerEvent) {
      const wasActive = active.current;
      const wasArmed = armed;
      const target = document
        .elementFromPoint(pointer.clientX, pointer.clientY)
        ?.closest<HTMLElement>("[data-drop]");
      cancel();
      // Подержали и отпустили, не сдвинув, — это не нажатие на плитку
      if (wasArmed && !wasActive) suppressedUntil.current = Date.now() + 450;
      if (!wasActive || !source) return;
      suppressedUntil.current = Date.now() + 450;
      if (canDrop(source, target)) onDraft({ sourceId: source.id, targetId: target.dataset.id });
      else
        notify(
          source.kind === "income" ? t("home.dragIncome") : t("home.dragAccount"),
        );
    }
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    cleanupRef.current = cleanup;
  }
  function allowClick() {
    return Date.now() > suppressedUntil.current;
  }
  return { drag, ghost, holding, beginHold, allowClick };
}
