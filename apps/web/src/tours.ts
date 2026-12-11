// Показ на экране: темы «Помощи» и шаги с подсветкой. Место на экране —
// селектор, «@n» — n-й из найденных (с нуля). Шаг, места которого нет
// (нет счетов, лента пустая), пропускается.
import { t, textOf } from "./i18n";

export type TourId = "record" | "period" | "folders" | "tile" | "edit" | "center" | "search" | "swipe" | "ring";
export type TourScreen = "home" | "feed" | "stats";

// Точка жеста: центр места, сдвинутый на долю ширины и высоты
export interface TourPoint {
  sel: string;
  fx?: number;
  fy?: number;
}
export interface TourStep {
  spot: string[];
  from?: TourPoint;
  to?: TourPoint;
  // Подпись у пальца: «держите», «1 секунда»
  hold?: string;
  // Скругление подсветки: круглая кнопка — 999
  round?: number;
  title: string;
  text: string;
}

const INCOME = '.tile-button[data-kind="income"]';
const ACCOUNT = '.tile-button[data-kind="account"]';
const EXPENSE = '.tile-button[data-kind="expense"]';

export const TOUR_SCREEN: Record<TourId, TourScreen> = {
  record: "home",
  period: "home",
  folders: "home",
  tile: "home",
  edit: "home",
  center: "home",
  search: "feed",
  swipe: "feed",
  ring: "stats",
};

// При первом входе на экран — один раз
export const FIRST_RUN: Record<TourScreen, TourId[]> = {
  home: ["record", "period", "folders", "center"],
  feed: ["search", "swipe"],
  stats: ["ring"],
};

export function tourSteps(id: TourId, center: "assistant" | "add"): TourStep[] {
  const step = (key: string, rest: Omit<TourStep, "title" | "text">): TourStep => ({
    ...rest,
    title: textOf(`tour.${key}.title`),
    text: textOf(`tour.${key}.text`),
  });
  switch (id) {
    case "record":
      return [
        step("income", { spot: [INCOME, ACCOUNT], from: { sel: INCOME }, to: { sel: ACCOUNT, fy: -0.08 } }),
        step("expense", { spot: [ACCOUNT, EXPENSE], from: { sel: ACCOUNT }, to: { sel: EXPENSE, fy: -0.08 } }),
        step("transfer", {
          spot: [ACCOUNT, `${ACCOUNT}@1`],
          from: { sel: ACCOUNT },
          to: { sel: `${ACCOUNT}@1`, fx: -0.05 },
          hold: t("tour.holdOn"),
        }),
      ];
    case "period":
      return [step("period", { spot: [".period-plate-title"], from: { sel: ".period-plate-title" }, round: 999 })];
    case "folders":
      return [
        step("folders", {
          spot: [".income-band .band-tab-button"],
          from: { sel: ".income-band .band-tab-button" },
        }),
      ];
    case "tile":
      return [step("tile", { spot: [EXPENSE], from: { sel: EXPENSE } })];
    case "edit":
      return [step("edit", { spot: [EXPENSE], from: { sel: EXPENSE }, hold: t("tour.second") })];
    case "center":
      return [
        step(center === "add" ? "centerAdd" : "center", {
          spot: [".bottom-nav-assistant"],
          from: { sel: ".bottom-nav-assistant" },
          round: 999,
        }),
      ];
    case "search":
      return [step("search", { spot: [".feed-header input"], from: { sel: ".feed-header input" }, round: 999 })];
    case "swipe":
      return [
        step("swipe", {
          spot: [".feed-operation"],
          from: { sel: ".feed-operation", fx: 0.3 },
          to: { sel: ".feed-operation", fx: -0.22 },
        }),
      ];
    case "ring":
      return [
        step("ring", {
          spot: [".stats-ring-row"],
          from: { sel: ".stats-ring-row", fx: 0.16 },
          to: { sel: ".stats-ring-row", fx: -0.18 },
        }),
      ];
  }
}

// Видимый элемент по селектору «sel» или «sel@n»
export function findSpot(sel: string): HTMLElement | null {
  const [query, nth] = sel.split("@");
  const found = [...document.querySelectorAll<HTMLElement>(query!)].filter(
    (element) => element.getClientRects().length > 0,
  );
  return found[nth ? Number(nth) : 0] ?? null;
}

// Какие экраны уже показаны при первом входе — на этом устройстве
const KEY = "evercoin-tips";
export function tipsSeen(screen: TourScreen): boolean {
  try {
    const raw = localStorage.getItem(KEY);
    // Под автоматизацией (тесты, снимки макета) без явной записи — как
    // показано: иначе подсказка закроет экран. Тест показа пишет "[]"
    if (raw === null) return navigator.webdriver === true;
    return (JSON.parse(raw) as string[]).includes(screen);
  } catch {
    return true;
  }
}
export function markTipsSeen(screen: TourScreen) {
  try {
    const raw = localStorage.getItem(KEY);
    const seen = raw ? (JSON.parse(raw) as string[]) : [];
    if (!seen.includes(screen)) localStorage.setItem(KEY, JSON.stringify([...seen, screen]));
  } catch {
    // Без памяти покажем еще раз — не страшно
  }
}
