// Экран загрузки — один рисунок для трех мест:
// - index.html: стили и скрипт в <head>, сам экран вместо <!--boot--> (vite.config.ts).
//   Первый кадр ничего не ждет из сети: иначе при запуске с экрана «Домой» iPhone
//   гасит свою заставку раньше, чем нарисована страница, и просвечивает белый;
// - заставка iPhone при запуске с экрана «Домой» (scripts/gen-icons.mjs, public/splash);
// - загрузка после входа (src/boot.ts показывает тот же #boot снова).
// Значок 112 px ровно по центру экрана, под ним надпись «Evercoin» в кривых,
// кольцо-стрелка крутится, как загрузка, и при «уменьшить движение»: это индикатор
// загрузки, как системный на iPhone, а не украшение. На заставке iPhone — первый
// кадр, без движения.
// Рисунок значка — как icons/icon.svg и AppIcon в src/ui.tsx: меняя значок, правим все три
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const BOOT_COLOR = "#14684a";

const wordmark = readFileSync(join(here, "icons/wordmark.svg"), "utf8")
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace("<svg ", '<svg class="boot-word" aria-hidden="true" ')
  .replace(/\s+/g, " ")
  .trim();

const icon = `<svg class="boot-icon" viewBox="0 0 512 512" width="112" height="112" aria-hidden="true">
<rect width="512" height="512" rx="112" fill="${BOOT_COLOR}"/>
<path class="boot-ring" d="M256 86A170 170 0 1 1 108.8 171M68 186L108.8 171L117 214" stroke="#e8f0ed" stroke-width="24" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
<circle cx="256" cy="256" r="112" fill="#fab219"/>
<path d="M298 198h-72v116h72M226 256h58" stroke="${BOOT_COLOR}" stroke-width="30" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
</svg>`.replace(/\n/g, "");

// Приложение с экрана «Домой» на iPhone: заставка iPhone рисует значок по центру
// всего экрана (H — высота экрана), а страница начинается под полосой с часами
// (T), низ страницы — низ экрана. Значок должен стоять на H/2 − T от верха страницы.
// В первом кадре iPhone дает странице высоту всего экрана и только потом
// исправляет, поэтому от высоты страницы зависеть нельзя. --boot-top ставит
// bootScript: T известна — H/2 − T (ее запоминает src/boot.ts), иначе — H/2
// от низа страницы (верно после исправления, первый запуск может дернуться).
// clamp: значок поднимается не больше чем на 100 px (полоса с часами ниже
// 100 точек) и не опускается; без --boot-top — ровно по центру. Кольцо крутится и при «уменьшить движение»:
// style.css гасит там все анимации, для кольца возвращаем длительность.
// Фон страницы зеленый, пока экран загрузки не скрыт, — и до того, как он разобран
export const bootStyle = `
html:not(:has(#boot.is-hidden)), html:not(:has(#boot.is-hidden)) body { background: ${BOOT_COLOR}; }
#boot { position: fixed; inset: 0; z-index: 200; background: ${BOOT_COLOR}; transition: opacity .25s ease; }
#boot.is-hidden { opacity: 0; pointer-events: none; }
#boot.is-gone { display: none; }
.boot-mark { position: absolute; left: 50%; top: 50%; width: 112px; height: 112px; margin: -56px 0 0 -56px; }
@media (orientation: portrait) {
  .boot-mark { top: clamp(calc(50% - 100px), var(--boot-top, 50%), 50%); }
}
.boot-icon { display: block; width: 112px; height: 112px; }
.boot-word { position: absolute; left: 50%; top: 134px; width: 114.6px; height: 21.49px; margin-left: -57.3px; display: block; }
.boot-ring { transform-box: view-box; transform-origin: 50% 50%; animation: boot-spin 1.1s linear infinite; }
@media (prefers-reduced-motion: reduce) {
  #boot { transition: none; }
  #boot .boot-ring { animation-duration: 1.1s !important; }
}
@keyframes boot-spin { to { transform: rotate(360deg); } }
`
  .replace(/\n\s*/g, " ")
  .trim();

// Ключ, под которым src/boot.ts запоминает высоту полосы с часами
export const STATUS_BAR_KEY = "evercoin-status-bar";

// Скрипт в <head>, до первого кадра. Встроен в страницу, а не файлом: файл первый
// кадр ждал бы из сети. CSP разрешает его по хешу (deploy/Caddyfile): меняя
// текст, меняем хеш — src/boot.test.ts сверяет и подскажет новый.
// Время первого кадра нужно src/boot.ts: после него экран держится еще 2 с
export const bootScript = `(function () {
  requestAnimationFrame(function () {
    window.evercoinBootShown = performance.now();
  });
  var app = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
  if (!app || !/iPhone|iPod/.test(navigator.userAgent)) return;
  var half = screen.height / 2, bar = 0;
  try {
    bar = Number(localStorage.getItem("${STATUS_BAR_KEY}")) || 0;
  } catch (error) {}
  document.documentElement.style.setProperty(
    "--boot-top",
    bar > 0 && bar < 100 ? half - bar + "px" : "calc(100% - " + half + "px)"
  );
})();`;

// Хеш скрипта для CSP: 'sha256-…' в script-src
export const bootScriptHash = `sha256-${createHash("sha256").update(bootScript).digest("base64")}`;

export const bootMarkup = `<div class="boot-mark">${icon}${wordmark}</div>`;

// Для index.html: в <head> — стили и скрипт, в <body> до #root — сам экран
export const bootHead = `<style>${bootStyle}</style><script>${bootScript}</script>`;
export const bootHtml = `<div id="boot" role="status" aria-label="Evercoin">${bootMarkup}</div>`;
