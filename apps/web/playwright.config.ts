import { defineConfig, devices } from "@playwright/test";

// Дымовая проверка собранного сайта (vite preview) на четырех ширинах телефона.
// Адрес другого стенда — EVERCOIN_E2E_URL, тогда vite preview не запускается.
const url = process.env.EVERCOIN_E2E_URL;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // github — упавший тест виден в сводке проверки, без журнала
  reporter: process.env.CI ? [["list"], ["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: url || "http://127.0.0.1:3000", locale: "ru-RU" },
  projects: [{ name: "chromium", use: { ...devices["Pixel 7"] } }],
  webServer: url
    ? undefined
    : { command: "pnpm preview", url: "http://127.0.0.1:3000", reuseExistingServer: !process.env.CI },
});
