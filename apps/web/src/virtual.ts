// Длинный список в прокрутке #root: рисуются только блоки у экрана и запас
// по три экрана сверху и снизу, вместо остальных — пустое место их высоты.
// Лента за год или за все время — несколько десятков строк в разметке,
// а не тысячи: телефон не тратит секунды на отрисовку и память.
// Высоту нарисованного блока меряем, остальных — оцениваем: блок из n строк —
// база + n строк. Оценка не плавает: иначе при прокрутке вверх место над
// экраном меняется и лента прыгает (Safari не держит строку на месте сам).
// Набор блоков меняется, только когда до края нарисованного меньше экрана:
// реже перерисовка — при быстрой прокрутке телефон успевает рисовать.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

// Запас сверху и снизу, в экранах; новый набор — когда запаса меньше KEEP
const SPARE = 3;
const KEEP = 1;
// Пока ничего не нарисовано: дата и итоги дня, строка операции
const BASE = 110;
const UNIT = 62;

// Первый индекс, у которого tops[index] > value
export function upper(tops: readonly number[], value: number): number {
  let low = 0;
  let high = tops.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (tops[middle]! <= value) low = middle + 1;
    else high = middle;
  }
  return low;
}

// Измеренные высоты: ключ блока, строка, самая маленькая база
export interface Sizes {
  heights: Map<string, number>;
  unit: number;
  base: number;
}
export const newSizes = (): Sizes => ({ heights: new Map(), unit: 0, base: Infinity });

export interface Virtual {
  // Контейнер списка: в нем подряд пустое место, блоки, пустое место
  listRef: React.RefObject<HTMLDivElement | null>;
  start: number;
  end: number;
  before: number;
  after: number;
}

// keys — ключи блоков по порядку, sizes — сколько строк в каждом.
// Блоки в разметке — прямые потомки listRef с data-key. known — высоты с прошлого
// раза: список вернулся на экран и стоит на том же месте
export function useVirtual(
  keys: readonly string[],
  sizes: readonly number[],
  unitSelector: string,
  known?: Sizes,
): Virtual {
  const listRef = useRef<HTMLDivElement>(null);
  // База — у самого простого блока: меньшая
  // из измеренных, кроме первого. Блоки сложнее меряются, когда видны
  const [seen] = useState(() => known ?? newSizes());
  const [measured, setMeasured] = useState(0);
  const [range, setRange] = useState<[number, number]>([0, Math.min(keys.length, 8)]);
  const rangeRef = useRef(range);
  rangeRef.current = range;

  // Верх каждого блока от начала списка; последний — высота всего списка
  const tops = useMemo(() => {
    const tops = new Array<number>(keys.length + 1);
    tops[0] = 0;
    const one = seen.unit || UNIT;
    const rest = Number.isFinite(seen.base) ? seen.base : BASE;
    keys.forEach((key, index) => {
      tops[index + 1] = tops[index]! + (seen.heights.get(key) ?? rest + one * (sizes[index] ?? 1));
    });
    return tops;
    // measured — новые высоты: пересчет
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, sizes, measured]);

  // Какие блоки у экрана: по прокрутке #root и месту списка в нем
  const update = useCallback(() => {
    const list = listRef.current;
    const root = document.getElementById("root");
    if (!list || !root) return;
    const offset = root.getBoundingClientRect().top - list.getBoundingClientRect().top;
    const screen = root.clientHeight;
    const total = tops[keys.length] ?? 0;
    const [from, to] = rangeRef.current;
    // Запаса хватает с обеих сторон — набор тот же
    if (
      to <= keys.length &&
      from < to &&
      (tops[from] ?? 0) <= Math.max(0, offset - screen * KEEP) &&
      (tops[to] ?? 0) >= Math.min(total, offset + screen * (1 + KEEP))
    )
      return;
    const start = Math.max(0, upper(tops, offset - screen * SPARE) - 1);
    const end = Math.min(keys.length, Math.max(start + 1, upper(tops, offset + screen * (1 + SPARE))));
    setRange((current) => (current[0] === start && current[1] === end ? current : [start, end]));
  }, [tops, keys.length]);

  useLayoutEffect(update, [update]);
  useEffect(() => {
    const root = document.getElementById("root");
    if (!root) return;
    let frame = 0;
    const onScroll = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          update();
        });
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [update]);

  // После отрисовки — высоты нарисованных блоков; изменились — пересчет мест.
  // Высоты дробные (getBoundingClientRect): с округленными оценка дня
  // в десятки строк ошибается на пиксели
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    let changed = false;
    if (!seen.unit) {
      const row = list.querySelector<HTMLElement>(unitSelector);
      const height = row?.getBoundingClientRect().height;
      if (height) {
        seen.unit = height;
        changed = true;
      }
    }
    for (const node of list.children) {
      const element = node as HTMLElement;
      const key = element.dataset.key;
      if (!key) continue;
      const height = element.getBoundingClientRect().height;
      if (Math.abs((seen.heights.get(key) ?? -1) - height) > 0.25) {
        seen.heights.set(key, height);
        changed = true;
      }
      const index = Number(element.dataset.index);
      // У первого блока свой отступ сверху: по нему остальные не оцениваем
      if (seen.unit && index > 0) {
        const rest = height - seen.unit * (sizes[index] ?? 1);
        if (rest > 0 && rest < seen.base - 0.25) {
          seen.base = rest;
          changed = true;
        }
      }
    }
    if (changed) setMeasured((value) => value + 1);
  });

  const [start, end] = [Math.min(range[0], keys.length), Math.min(range[1], keys.length)];
  return {
    listRef,
    start,
    end,
    before: tops[start] ?? 0,
    after: (tops[keys.length] ?? 0) - (tops[end] ?? 0),
  };
}
