// Значки приложения из исходников apps/web/icons/*.svg: pnpm --filter @evercoin/web gen:icons.
// PNG растеризует Chromium из Playwright (он уже стоит для e2e) — новых зависимостей нет.
// PNG коммитятся. Тот же рисунок — компонент AppIcon в src/ui.tsx: меняя значок, правим оба.
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

import { SPLASH, splashFile } from "../splash.mjs";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(web, "icons");
const out = join(web, "public/icons");

// opaque — без прозрачности: iPhone скругляет углы сам
const ICONS = [
  { file: "icon-192.png", svg: "icon.svg", size: 192 },
  { file: "icon-512.png", svg: "icon.svg", size: 512 },
  { file: "icon-maskable-512.png", svg: "icon-maskable.svg", size: 512, opaque: true },
  { file: "apple-touch-icon.png", svg: "icon-maskable.svg", size: 180, opaque: true },
  { file: "favicon-32.png", svg: "icon.svg", size: 32 },
  { file: "badge-96.png", svg: "badge.svg", size: 96 },
];

mkdirSync(out, { recursive: true });
copyFileSync(join(source, "icon.svg"), join(out, "icon.svg"));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const icon of ICONS) {
    const svg = readFileSync(join(source, icon.svg), "utf8").replace(
      /<svg\b([^>]*?)\swidth="\d+"\s+height="\d+"/,
      `<svg$1 width="${icon.size}" height="${icon.size}"`,
    );
    await page.setViewportSize({ width: icon.size, height: icon.size });
    await page.setContent(
      `<!doctype html><html><head><style>html,body{margin:0;background:transparent}svg{display:block}</style></head><body>${svg}</body></html>`,
    );
    await page.screenshot({
      path: join(out, icon.file),
      clip: { x: 0, y: 0, width: icon.size, height: icon.size },
      omitBackground: !icon.opaque,
    });
    console.log(`${icon.file}: ${icon.size}×${icon.size} из ${icon.svg}`);
  }
  // Заставки iPhone при запуске с экрана «Домой» — как экран загрузки:
  // зеленый фон, значок 112 px по центру. Размеры — в splash.json
  const splashOut = join(web, "public/splash");
  mkdirSync(splashOut, { recursive: true });
  const icon = readFileSync(join(source, "icon.svg"), "utf8").replace(/<!--[\s\S]*?-->/g, "");
  for (const screen of SPLASH) {
    const shot = await browser.newPage({
      viewport: { width: screen.width, height: screen.height },
      deviceScaleFactor: screen.ratio,
    });
    await shot.setContent(
      `<!doctype html><html><head><style>html,body{margin:0;height:100%;background:#14684a}body{display:grid;place-items:center}svg{display:block;width:112px;height:112px}</style></head><body>${icon}</body></html>`,
    );
    await shot.screenshot({ path: join(splashOut, splashFile(screen)) });
    await shot.close();
    console.log(`splash/${splashFile(screen)}`);
  }
} finally {
  await browser.close();
}
