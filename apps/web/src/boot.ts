// Экран загрузки #boot из index.html (рисунок и стили — boot.mjs).
// При холодном открытии он виден не меньше 3 секунд, даже если приложение
// готово раньше: заставка не моргает. Потом плавно гаснет. Для загрузки после
// входа показываем его же снова, уже без задержки
const MIN_MS = 3000;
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

export function hideBoot() {
  const boot = element();
  if (!boot || boot.classList.contains("is-hidden")) return;
  const wait = firstHide && holdOnOpen() ? Math.max(0, MIN_MS - performance.now()) : 0;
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
