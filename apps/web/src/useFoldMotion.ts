import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { ItemKind } from "./data";

// Папки главной переезжают: после нажатия экран сразу стоит по-новому,
// а папки едут со старых мест сдвигом (transform) — высоты не меняются
// по кадрам, на iPhone без рывков. Прежнее содержимое папки (плитки или
// строка) уходит бледнеющей копией поверх, новое проступает.
// Переезд показываем и при «уменьшить движение» — так решил хозяин.
const MOVE_MS = 380;
// Папка открылась под пальцем при переносе — быстрее, чтобы не мешать
const DRAG_MS = 220;
const EASE = "cubic-bezier(0.3, 0.75, 0.2, 1)";
const KINDS: ItemKind[] = ["income", "account", "expense"];
const PAGES = ".income-pages, .account-pages, .expense-scroll";
// Плитки проступают рядами; дальше шестого ряда задержка не растет
const LAST_ROW = 5;

interface Shot {
  top: number;
  height: number;
  scrolled: boolean;
  scrollTop: number;
  scrollLeft: number;
  ghost: HTMLElement;
}

const bandOf = (root: HTMLElement, kind: ItemKind) =>
  root.querySelector<HTMLElement>(`:scope > section.${kind}-band`);
const pagesOf = (band: HTMLElement) => band.querySelector<HTMLElement>(PAGES);

// Как папка показана: строкой, одним рядом или во всю высоту
type Look = "line" | "row" | "open";
const lookOf = (fold: ItemKind | null, kind: ItemKind): Look =>
  fold === null ? "row" : fold === kind ? "open" : "line";

export function useFoldMotion(rootRef: RefObject<HTMLElement | null>, fold: ItemKind | null) {
  const before = useRef<{ fold: ItemKind | null; shots: Map<ItemKind, Shot>; ms: number } | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  // До смены папки: где папки сейчас (и посреди движения тоже) и копии
  // того, что в них видно
  function capture(dragging: boolean) {
    const root = rootRef.current;
    if (!root) return;
    const rootTop = root.getBoundingClientRect().top;
    const moving = stop.current !== null;
    const shots = new Map<ItemKind, Shot>();
    for (const kind of KINDS) {
      const band = bandOf(root, kind);
      if (!band) return;
      const box = band.getBoundingClientRect();
      const pages = pagesOf(band);
      const ghost = document.createElement("div");
      ghost.className = `${band.className} fold-ghost`;
      ghost.inert = true;
      ghost.setAttribute("aria-hidden", "true");
      for (const child of band.children) ghost.append(child.cloneNode(true));
      // Нажали посреди движения: копия такая же бледная, как оригинал
      if (moving) {
        const parts = ".finance-tile, .fold-line";
        const copies = ghost.querySelectorAll<HTMLElement>(parts);
        band.querySelectorAll(parts).forEach((part, index) => {
          copies[index].style.opacity = getComputedStyle(part).opacity;
        });
      }
      // Копия не цель переноса и не прокрутка
      for (const name of ["data-drop", "data-fold", "data-autoscroll"])
        ghost.querySelectorAll(`[${name}]`).forEach((element) => element.removeAttribute(name));
      shots.set(kind, {
        top: box.top - rootTop,
        height: box.height,
        scrolled: !!pages && (pages.scrollLeft > 0 || pages.scrollTop > 0),
        scrollTop: pages?.scrollTop ?? 0,
        scrollLeft: pages?.scrollLeft ?? 0,
        ghost,
      });
    }
    before.current = { fold, shots, ms: dragging ? DRAG_MS : MOVE_MS };
  }

  useLayoutEffect(() => {
    const root = rootRef.current;
    const from = before.current;
    before.current = null;
    stop.current?.();
    if (!root || !from || from.fold === fold) return;

    const { ms } = from;
    const animations: Animation[] = [];
    const restore: (() => void)[] = [];
    const animate = (element: Element, frames: Keyframe[], options: KeyframeAnimationOptions) =>
      animations.push(element.animate(frames, { fill: "backwards", ...options }));
    const appear = (element: Element, delay: number, shift = 0) =>
      animate(
        element,
        [
          { opacity: 0, translate: `0 ${shift}px` },
          { opacity: 1, translate: "0 0" },
        ],
        { delay: ms * delay, duration: ms * 0.6, easing: "ease-out" },
      );

    // Сначала все замеры, потом правки — иначе браузер считает раскладку
    // по нескольку раз
    const rootTop = root.getBoundingClientRect().top;
    const places = KINDS.flatMap((kind) => {
      const band = bandOf(root, kind);
      const shot = from.shots.get(kind);
      if (!band || !shot) return [];
      const box = band.getBoundingClientRect();
      const padding = parseFloat(getComputedStyle(band).paddingBottom) || 0;
      return [{ kind, band, shot, top: box.top - rootTop, height: box.height, padding }];
    });

    for (const { kind, band, shot, top, height, padding } of places) {
      const was = lookOf(from.fold, kind);
      const now = lookOf(fold, kind);
      const shift = shot.top - top;
      const move = (element: Element) =>
        Math.abs(shift) > 0.5 &&
        animate(element, [{ transform: `translateY(${shift}px)` }, { transform: "none" }], {
          duration: ms,
          easing: EASE,
        });
      move(band);

      // Папка стала ниже: пока передняя едет, под ней видно прежнее поле.
      // Отрицательный отступ — соседи стоят, как без этого запаса
      const extra = shot.height - height;
      if (extra > 0.5) {
        Object.assign(band.style, {
          flex: "none",
          height: `${height + extra}px`,
          paddingBottom: `${padding + extra}px`,
          marginBottom: `${-extra}px`,
        });
        restore.push(() => {
          for (const name of ["flex", "height", "padding-bottom", "margin-bottom"])
            band.style.removeProperty(name);
        });
      }

      if (was === now) continue;
      const pages = pagesOf(band);
      // Расходы в ряду и открытые — один и тот же список, меняется только
      // высота. У доходов и счетов первый ряд стоит, остальные проступают
      const sameList = was !== "line" && now !== "line";
      if (sameList && kind === "expense") continue;
      const keepFirst = sameList && !shot.scrolled;

      // Прежнее содержимое — копией поверх папки
      const { ghost } = shot;
      Object.assign(ghost.style, { top: `${top}px`, height: `${shot.height}px` });
      root.append(ghost);
      restore.push(() => ghost.remove());
      const ghostPages = pagesOf(ghost);
      ghostPages?.scrollTo({ top: shot.scrollTop, left: shot.scrollLeft, behavior: "instant" });
      if (keepFirst)
        ghostPages
          ?.querySelectorAll<HTMLElement>(".item-grid:first-child > .finance-tile")
          .forEach((tile) => (tile.style.visibility = "hidden"));
      move(ghost);
      animate(ghost, [{ opacity: 1 }, { opacity: 0 }], {
        duration: ms * (was === "line" ? 0.2 : 0.4),
        easing: "linear",
        fill: "both",
      });

      // Новое содержимое — когда прежнее уже почти ушло: подписи не двоятся
      if (now === "line") {
        const line = band.querySelector(".fold-line");
        if (line) appear(line, 0.4);
        continue;
      }
      const tiles = pages?.querySelectorAll(".finance-tile") ?? [];
      // В ряду видна одна страница, остальные — за краем экрана
      const shown = now === "row" && kind !== "expense" ? 4 : tiles.length;
      const start = was === "line" ? 0.18 : keepFirst ? 0.06 : 0.3;
      for (let index = keepFirst ? 4 : 0; index < shown && index < tiles.length; index++)
        appear(tiles[index], start + 0.06 * Math.min(LAST_ROW, Math.floor(index / 4)), 10);
      const dots = band.querySelector(".income-page-control, .account-page-control");
      if (dots && now === "row") appear(dots, 0.4);
    }

    const finish = () => {
      if (stop.current !== finish) return;
      stop.current = null;
      for (const animation of animations) animation.cancel();
      for (const undo of restore) undo();
    };
    stop.current = finish;
    // Отмена (новое нажатие, уход с экрана) сюда приходит ошибкой — она
    // уже убрала за собой
    Promise.all(animations.map((animation) => animation.finished)).then(finish, () => {});
  }, [fold, rootRef]);

  return capture;
}
