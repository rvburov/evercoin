// Экран загрузки #boot из index.html (рисунок, стили и скрипт — boot.mjs).
// При открытии он виден не меньше 3 секунд с начала загрузки и не меньше
// 2 секунд с первого кадра страницы, даже если приложение готово раньше.
// С экрана «Домой» на iPhone сначала висит заставка iPhone, и без второго
// условия наш экран после нее успевал только мелькнуть. Потом плавно гаснет.
// Для загрузки после входа показываем его же снова, уже без задержки
import { isStandalone } from "./pwa";

const OPEN_MS = 3000;
const SHOWN_MS = 2000;
const FADE_MS = 250;
// Тот же ключ читает скрипт экрана загрузки (STATUS_BAR_KEY в boot.mjs)
export const STATUS_BAR_KEY = "evercoin-status-bar";

let firstHide = true;
let timer = 0;
// Номер последнего показа или скрытия: запоздалое скрытие не гасит показанный снова экран
let turn = 0;
let styles: Promise<void> = Promise.resolve();

function element() {
  return document.getElementById("boot");
}

// Макет на демоданных и автотесты ждать не должны
function holdOnOpen() {
  return import.meta.env.MODE !== "mockup" && !navigator.webdriver;
}

function openWait() {
  const now = performance.now();
  // Первый кадр отмечает скрипт экрана загрузки; без отметки считаем от сейчас
  const shown = (window as Window & { evercoinBootShown?: number }).evercoinBootShown ?? now;
  return Math.max(0, OPEN_MS - now, shown + SHOWN_MS - now);
}

// Стили приложения: в index.html сайта они только предзагружаются
// (vite.config.ts), чтобы первый кадр с экраном загрузки не ждал файл.
// Ставим их здесь; приложение рисуем и экран загрузки гасим, когда они на месте.
// В разработке и в макете стили уже в странице — ждать нечего
export function loadStyles(): Promise<void> {
  const preload = document.querySelector<HTMLLinkElement>('link[rel="preload"][as="style"]');
  if (!preload) return styles;
  styles = new Promise((resolve) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    if (preload.crossOrigin !== null) link.crossOrigin = preload.crossOrigin;
    link.href = preload.href;
    // Без стилей приложение хотя бы откроется
    link.addEventListener("load", () => resolve(), { once: true });
    link.addEventListener("error", () => resolve(), { once: true });
    document.head.append(link);
  });
  return styles;
}

// Высота полосы с часами в приложении с экрана «Домой» на iPhone: страница
// начинается под ней, а низ страницы — низ экрана. В первом кадре iPhone дает
// странице высоту всего экрана, поэтому меряем позже, когда экран загрузки
// гаснет, и запоминаем: со следующего запуска значок стоит на месте с первого кадра
function rememberStatusBar(boot: HTMLElement) {
  if (!isStandalone() || !/iPhone|iPod/.test(navigator.userAgent)) return;
  if (!matchMedia("(orientation: portrait)").matches) return;
  const bar = Math.round((screen.height - boot.getBoundingClientRect().height) * 100) / 100;
  try {
    if (bar > 0 && bar < 100) localStorage.setItem(STATUS_BAR_KEY, String(bar));
    else localStorage.removeItem(STATUS_BAR_KEY);
  } catch {
    // Без памяти значок ставится от низа страницы
  }
}

export function hideBoot() {
  const boot = element();
  if (!boot || boot.classList.contains("is-hidden")) return;
  const wait = firstHide && holdOnOpen() ? openWait() : 0;
  firstHide = false;
  const mine = ++turn;
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    void styles.then(() => {
      if (mine !== turn) return;
      rememberStatusBar(boot);
      boot.classList.add("is-hidden");
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      timer = window.setTimeout(() => boot.classList.add("is-gone"), reduced ? 0 : FADE_MS);
    });
  }, wait);
}

export function showBoot(label: string) {
  const boot = element();
  if (!boot) return;
  turn++;
  clearTimeout(timer);
  boot.setAttribute("aria-label", label);
  boot.classList.remove("is-gone", "is-hidden");
}
