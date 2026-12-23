/// <reference types="vitest/config" />
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { SPLASH, splashFile, splashMedia } from "./splash.mjs";
import { bootHead, bootHtml } from "./boot.mjs";
import { viteSingleFile } from "vite-plugin-singlefile";

const PUBLIC = join(import.meta.dirname, "public");

function publicFiles(dir = PUBLIC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? publicFiles(join(dir, entry.name)) : [relative(PUBLIC, join(dir, entry.name))],
  );
}

// Экран загрузки — и на сайте, и в макете: стили и скрипт в <head>,
// сам экран вместо <!--boot--> (boot.mjs)
function boot(): Plugin {
  return {
    name: "evercoin-boot",
    transformIndexHtml: {
      order: "pre",
      handler: (html) => {
        if (!html.includes("<!--boot-->")) throw new Error("в index.html нет <!--boot-->");
        return html.replace("</head>", `${bootHead}</head>`).replace("<!--boot-->", bootHtml);
      },
    },
  };
}

// Ссылка на стили сборки → предзагрузка: стиль из разметки задерживает первый
// кадр, пока файл не придет. Ровно одна, иначе сборка поменялась — проверить
function preloadStyles(html: string): string {
  const links = html.match(/<link rel="stylesheet"[^>]*>/g) ?? [];
  if (links.length !== 1) throw new Error(`в index.html ${links.length} ссылок на стили вместо одной`);
  return html.replace(links[0], links[0].replace('rel="stylesheet"', 'rel="preload" as="style"'));
}

// PWA сайта: манифест и значки в <head>, sw.js со списком файлов сборки.
// Версия sw.js — хеш всех файлов: новая выкладка обновляет кэш на устройствах
function pwa(): Plugin {
  return {
    name: "evercoin-pwa",
    // После плагинов Vite: к этому моменту index.html уже в сборке
    enforce: "post",
    transformIndexHtml: {
      // После вставки файлов сборки: к этому моменту ссылка на стили уже в <head>
      order: "post",
      handler: (html) => ({
        // Стили приложения не задерживают первый кадр с экраном загрузки:
        // здесь только предзагрузка, ставит их src/boot.ts (loadStyles)
        html: preloadStyles(html),
        tags: [
          { tag: "link", attrs: { rel: "manifest", href: "/manifest.webmanifest" }, injectTo: "head" },
          { tag: "link", attrs: { rel: "icon", href: "/icons/icon.svg", type: "image/svg+xml" }, injectTo: "head" },
          { tag: "link", attrs: { rel: "icon", href: "/icons/favicon-32.png", type: "image/png", sizes: "32x32" }, injectTo: "head" },
          { tag: "link", attrs: { rel: "apple-touch-icon", href: "/icons/apple-touch-icon.png" }, injectTo: "head" },
          ...SPLASH.map((screen) => ({
            tag: "link",
            attrs: { rel: "apple-touch-startup-image", media: splashMedia(screen), href: `/splash/${splashFile(screen)}` },
            injectTo: "head" as const,
          })),
        ],
      }),
    },
    generateBundle(_options, bundle) {
      const hash = createHash("sha256");
      const built = Object.values(bundle)
        .filter((file) => !file.fileName.endsWith(".map"))
        .sort((a, b) => a.fileName.localeCompare(b.fileName));
      for (const file of built) hash.update(file.fileName).update(file.type === "chunk" ? file.code : file.source);
      // Заставки iPhone берет один раз при добавлении на экран «Домой» — в кэш их не кладем
      const extra = publicFiles()
        .filter((name) => !name.startsWith("splash"))
        .sort();
      for (const name of extra) hash.update(name).update(readFileSync(join(PUBLIC, name)));
      // Страницу кэшируем по адресу «/»: Caddy переадресует /index.html туда,
      // а ответ с переадресацией браузер для открытия страницы не примет
      const precache = [...built.map((file) => file.fileName), ...extra].map((name) =>
        name === "index.html" ? "/" : `/${name.split("\\").join("/")}`,
      );
      if (!precache.includes("/")) this.error("в сборке нет index.html для sw.js");
      const template = readFileSync(join(import.meta.dirname, "src/sw.js"), "utf8");
      hash.update(template);
      const source = template
        .replace('"__VERSION__"', JSON.stringify(hash.digest("hex").slice(0, 12)))
        .replace("__PRECACHE__", JSON.stringify(precache));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

// Автономный макет: значок вкладки встроен в страницу, шрифты — ссылкой на Google,
// чтобы файл не вырос на сотни килобайт. Сайт берет шрифты из src/fonts.css
const GOOGLE_FONTS =
  "https://fonts.googleapis.com/css2?family=Geologica:wght@500;600;700&family=Golos+Text:wght@400;500;600&display=swap";

function mockupIcon(): Plugin {
  const svg = readFileSync(join(import.meta.dirname, "icons/icon.svg"), "utf8").replace(/<!--[\s\S]*?-->/g, "");
  return {
    name: "evercoin-mockup-icon",
    enforce: "pre",
    load: (id) => (id.endsWith("/src/fonts.css") ? "" : undefined),
    transformIndexHtml: () => [
      { tag: "link", attrs: { rel: "preconnect", href: "https://fonts.googleapis.com" }, injectTo: "head" },
      { tag: "link", attrs: { rel: "preconnect", href: "https://fonts.gstatic.com", crossorigin: true }, injectTo: "head" },
      { tag: "link", attrs: { rel: "stylesheet", href: GOOGLE_FONTS }, injectTo: "head" },
      {
        tag: "link",
        attrs: { rel: "icon", type: "image/svg+xml", href: `data:image/svg+xml,${encodeURIComponent(svg.replace(/\s+/g, " ").trim())}` },
        injectTo: "head",
      },
    ],
  };
}

// Обычная сборка — сайт: файлы в /assets, строгая CSP (из встроенных скриптов —
// только экран загрузки, по хешу), PWA.
// Режим mockup — один автономный HTML для mockup/index.html, открывается без сервера.
export default defineConfig(({ mode }) => {
  // Режим design — витрина системы дизайна (src/design/) тем же способом,
  // файл mockup/design-system.html
  if (mode === "downloads") return {
    plugins: [react()], publicDir: false,
    build: { outDir: "dist/downloads", rollupOptions: { input: "downloads.html" } },
  };
  const design = mode === "design";
  const mockup = mode === "mockup" || design;
  return {
    plugins: design
      ? [react(), mockupIcon(), viteSingleFile()]
      : mockup
        ? [react(), boot(), mockupIcon(), viteSingleFile()]
        : [react(), boot(), pwa()],
    base: mockup ? "./" : "/",
    publicDir: mockup ? false : "public",
    build: design
      ? { outDir: "dist-design", rollupOptions: { input: "design.html" } }
      : { outDir: mockup ? "dist-mockup" : "dist" },
    server: { host: "0.0.0.0", port: 3000, strictPort: true },
    preview: { host: "0.0.0.0", port: 3000, strictPort: true },
    // Тесты считают по-русски: язык системы на них не влияет
    test: { setupFiles: ["src/test-setup.ts"] },
  };
});
