// Экран загрузки #boot из index.html (рисунок и стили — boot.mjs).
// При открытии он виден не меньше 3 секунд с начала загрузки и не меньше
// 2 секунд с первого кадра страницы, даже если приложение готово раньше.
// С экрана «Домой» на iPhone сначала висит заставка iPhone, и без второго
// условия наш экран после нее успевал только мелькнуть. Потом плавно гаснет.
// Для загрузки после входа показываем его же снова, уже без задержки
const OPEN_MS = 3000;
const SHOWN_MS = 2000;
const FADE_MS = 250;

let firstHide = true;
let timer = 0;

function element() {
  return document.getElementById("boot");
}

// Макет на демоданных и автотесты ждать не должны
function holdOnOpen() {
  return import.meta.env.MODE !== "mockup" && !navigator.webdriver;
}

function openWait() {
  const now = performance.now();
  // Первый кадр отмечает public/boot.js; без отметки считаем от сейчас
  const shown = (window as Window & { evercoinBootShown?: number }).evercoinBootShown ?? now;
  return Math.max(0, OPEN_MS - now, shown + SHOWN_MS - now);
}

export function hideBoot() {
  const boot = element();
  if (!boot || boot.classList.contains("is-hidden")) return;
  const wait = firstHide && holdOnOpen() ? openWait() : 0;
  firstHide = false;
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    boot.classList.add("is-hidden");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    timer = window.setTimeout(() => boot.classList.add("is-gone"), reduced ? 0 : FADE_MS);
  }, wait);
}

export function showBoot(label: string) {
  const boot = element();
  if (!boot) return;
  clearTimeout(timer);
  boot.setAttribute("aria-label", label);
  boot.classList.remove("is-gone", "is-hidden");
}
