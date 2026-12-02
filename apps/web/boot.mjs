// Экран загрузки — один рисунок для трех мест:
// - index.html до загрузки скриптов (плагин в vite.config.ts ставит его вместо <!--boot-->);
// - заставка iPhone при запуске с экрана «Домой» (scripts/gen-icons.mjs, public/splash);
// - загрузка после входа (src/boot.ts показывает тот же #boot снова).
// Значок 112 px ровно по центру экрана, под ним надпись «Evercoin» в кривых,
// кольцо-стрелка крутится, как загрузка. На заставке iPhone — первый кадр, без движения.
// Рисунок значка — как icons/icon.svg и AppIcon в src/ui.tsx: меняя значок, правим все три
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
<g class="boot-ring" stroke="#ffffff" stroke-width="24" stroke-linecap="round" stroke-linejoin="round" fill="none" opacity=".9">
<path d="M256 86A170 170 0 1 1 108.8 171"/><path d="M68 186L108.8 171L117 214"/>
</g>
<circle cx="256" cy="256" r="112" fill="#fab219"/>
<path d="M298 198h-72v116h72M226 256h58" stroke="${BOOT_COLOR}" stroke-width="30" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
</svg>`.replace(/\n/g, "");

// --boot-shift — подъем значка в приложении с экрана «Домой» на iPhone (public/boot.js):
// страница там начинается под строкой состояния, а заставка — от верха экрана
export const bootStyle = `
html:has(#boot:not(.is-hidden)), html:has(#boot:not(.is-hidden)) body { background: ${BOOT_COLOR}; }
#boot { position: fixed; inset: 0; z-index: 200; background: ${BOOT_COLOR}; transition: opacity .25s ease; }
#boot.is-hidden { opacity: 0; pointer-events: none; }
#boot.is-gone { display: none; }
.boot-mark { position: absolute; left: 50%; top: calc(50% - var(--boot-shift, 0px)); width: 112px; height: 112px; margin: -56px 0 0 -56px; }
.boot-icon { display: block; width: 112px; height: 112px; }
.boot-word { position: absolute; left: 50%; top: 134px; width: 114.6px; height: 21.49px; margin-left: -57.3px; display: block; }
.boot-ring { transform-box: view-box; transform-origin: 50% 50%; }
@media (prefers-reduced-motion: no-preference) {
  .boot-ring { animation: boot-spin 1.1s linear infinite; }
}
@media (prefers-reduced-motion: reduce) {
  #boot { transition: none; }
}
@keyframes boot-spin { to { transform: rotate(360deg); } }
`
  .replace(/\n\s*/g, " ")
  .trim();

export const bootMarkup = `<div class="boot-mark">${icon}${wordmark}</div>`;

// Целиком для index.html: стили и сам экран, до #root
export const bootHtml = `<style>${bootStyle}</style><div id="boot" role="status" aria-label="Evercoin">${bootMarkup}</div>`;
