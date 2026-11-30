import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

// Обычная сборка — сайт: файлы в /assets, строгая CSP без встроенных скриптов.
// Режим mockup — один автономный HTML для mockup/index.html, открывается без сервера.
export default defineConfig(({ mode }) => {
  const mockup = mode === "mockup";
  return {
    plugins: mockup ? [react(), viteSingleFile()] : [react()],
    base: mockup ? "./" : "/",
    build: { outDir: mockup ? "dist-mockup" : "dist" },
    server: { host: "0.0.0.0", port: 3000, strictPort: true },
    preview: { host: "0.0.0.0", port: 3000, strictPort: true },
  };
});
