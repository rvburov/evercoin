// Длинный список в прокрутке #root: рисуются только блоки у экрана и запас
// по два экрана сверху и снизу, вместо остальных — пустое место их высоты.
// Лента за год или за все время — несколько десятков строк в разметке,
// а не тысячи: телефон не тратит секунды на отрисовку и память.
// Высоту нарисованного блока меряем, остальных — оцениваем: блок из n строк —
// база + n строк, обе величины берем из уже нарисованных блоков.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

// Запас сверху и снизу, в экранах
const SPARE = 2;
// Пока ничего не нарисовано: дата и итоги дня, строка операции
const BASE = 110;
const UNIT = 62;

// Первый индекс, у которого tops[index] > value
function upper(tops: readonly number[], value: number): number {
  let low = 0;
  let high = tops.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (tops[middle]! <= value) low = middle + 1;
    else high = middle;
  }
  return low;
}

export interface Virtual {
  // Контейнер списка: в нем подряд пустое место, блоки, пустое место
  listRef: React.RefObject<HTMLDivElement | null>;
  start: number;
  end: number;
  before: number;
  after: number;
}

// keys — ключи блоков по порядку, sizes — сколько строк в каждом.
// Блоки в разметке — прямые потомки listRef с data-key
export function useVirtual(keys: readonly string[], sizes: readonly number[], unitSelector: string): Virtual {
  const listRef = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const unit = useRef(0);
  const base = useRef(0);
  const [measured, setMeasured] = useState(0);
  const [range, setRange] = useState<[number, number]>([0, Math.min(keys.length, 8)]);

  // Верх каждого блока от начала списка; последний — высота всего списка
  const tops = useMemo(() => {
    const tops = new Array<number>(keys.length + 1);
    tops[0] = 0;
    const one = unit.current || UNIT;
    const rest = unit.current ? base.current : BASE;
    keys.forEach((key, index) => {
      tops[index + 1] = tops[index]! + (heights.current.get(key) ?? rest + one * (sizes[index] ?? 1));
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
    const spare = root.clientHeight * SPARE;
    const start = Math.max(0, upper(tops, offset - spare) - 1);
    const end = Math.min(keys.length, Math.max(start + 1, upper(tops, offset + root.clientHeight + spare)));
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

  // После отрисовки — высоты нарисованных блоков; изменились — пересчет мест
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    let changed = false;
    if (!unit.current) {
      const row = list.querySelector<HTMLElement>(unitSelector);
      if (row?.offsetHeight) unit.current = row.offsetHeight;
    }
    let spare = 0;
    let count = 0;
    for (const node of list.children) {
      const key = (node as HTMLElement).dataset.key;
      if (!key) continue;
      const height = (node as HTMLElement).offsetHeight;
      if (Math.abs((heights.current.get(key) ?? -1) - height) > 0.5) {
        heights.current.set(key, height);
        changed = true;
      }
      const index = Number((node as HTMLElement).dataset.index);
      spare += height - unit.current * (sizes[index] ?? 1);
      count++;
    }
    if (count && unit.current) base.current = spare / count;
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
