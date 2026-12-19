// Файлы в приложении с экрана «Домой» на iPhone: переход по ссылке на файл там
// открывает его вместо приложения и без кнопки «Назад». Поэтому файл уходит
// в меню «Поделиться», а приложение остается на месте. Само меню — системное,
// в тесте вместо него запись о том, что ему отдали.
import { expect, test, type Page } from "@playwright/test";
import { bigBook, serveBook } from "./bigBook";

test.use({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });

const PDF = "%PDF-1.4\n%%EOF\n";
const PDF_ID = "00000000-0000-4000-8000-000000900038";
const ACTION = "00000000-0000-4000-8000-000000000077";
type Shared = { name: string; type: string; text: string };

async function iphone(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const downloads: string[] = [];
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  await page.addInitScript(() => {
    const define = (name: string, value: unknown) => Object.defineProperty(navigator, name, { value, configurable: true });
    define("userAgent", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148");
    define("standalone", true);
    const w = window as unknown as { shared: Shared[]; refuse: string };
    w.shared = [];
    w.refuse = "";
    define("canShare", () => true);
    define("share", async ({ files }: { files: File[] }) => {
      const reason = w.refuse;
      w.refuse = "";
      if (reason) throw new DOMException("отказ", reason);
      for (const file of files) w.shared.push({ name: file.name, type: file.type, text: await file.text() });
    });
  });
  const data = bigBook({ operations: 50, messages: 40 });
  Object.assign(data.chat[38]!.body, { file: { kind: "pdf", id: PDF_ID, name: "Выписка за ноябрь.pdf", size: 48_000 } });
  Object.assign(data.chat[37]!.body, { title: "Файл готов", text: "12 операций", action: { id: ACTION, kind: "file" } });
  await serveBook(page, data);
  let loads = 0;
  let status = 200;
  await page.route(`**/api/v1/me/chat/files/${PDF_ID}`, (route) => {
    loads++;
    return status === 200 ? route.fulfill({ contentType: "application/pdf", body: PDF }) : route.fulfill({ status, json: { error: "x", message: "x" } });
  });
  await page.route(`**/api/v1/ai/actions/${ACTION}/file`, (route) =>
    route.fulfill({ contentType: "text/csv", headers: { "content-disposition": 'attachment; filename="evercoin-2026.csv"' }, body: "a;b" }));
  await page.route("**/api/v1/books/*/export.*", (route) =>
    route.fulfill({ contentType: route.request().url().endsWith("csv") ? "text/csv" : "application/json", body: "{}" }));
  await page.goto("/");
  await expect(page.locator(".home-screen")).toBeVisible({ timeout: 30_000 });
  return {
    errors,
    downloads,
    loads: () => loads,
    answer: (next: number) => { status = next; },
    refuse: (reason: string) => page.evaluate((reason) => { (window as unknown as { refuse: string }).refuse = reason; }, reason),
    shared: () => page.evaluate(() => (window as unknown as { shared: Shared[] }).shared),
  };
}
const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name }).click();

test("iPhone с экрана «Домой»: PDF и файл помощника уходят в «Поделиться», чат остается на месте", async ({ page }) => {
  const app = await iphone(page);
  await nav(page, "Помощник");
  const pdf = page.locator("a.as-file");
  await expect(pdf).toBeInViewport();
  const top = () => page.locator("#root").evaluate((node) => node.scrollTop);
  const before = await top();
  await pdf.click();
  await expect.poll(app.shared).toEqual([{ name: "Выписка за ноябрь.pdf", type: "application/pdf", text: PDF }]);
  await expect(pdf).not.toHaveAttribute("aria-busy");

  const made = page.getByRole("link", { name: "Скачать" });
  await made.click();
  await expect.poll(async () => (await app.shared()).at(-1)).toEqual({ name: "evercoin-2026.csv", type: "text/csv", text: "a;b" });

  // Меню закрыли — это не ошибка, и файл открывается снова
  await app.refuse("AbortError");
  await pdf.click();
  await pdf.click();
  await expect.poll(async () => (await app.shared()).length).toBe(3);
  await expect(page.getByText("Не получилось загрузить файл")).toHaveCount(0);

  expect(new URL(page.url()).pathname).toBe("/");
  expect(Math.abs(await top() - before)).toBeLessThan(2);
  expect(app.downloads).toEqual([]);
  await page.locator(".as-field textarea").fill("кофе 250");
  await nav(page, "Главная");
  await expect(page.locator(".home-screen")).toBeVisible();
  expect(app.errors).toEqual([]);
});

test("iPhone с экрана «Домой»: долгая загрузка — второе нажатие без повторной загрузки, сбой — сообщение", async ({ page }) => {
  const app = await iphone(page);
  await nav(page, "Помощник");
  const pdf = page.locator("a.as-file");
  // Между нажатием и меню прошло много времени: iOS меню не открывает
  await app.refuse("NotAllowedError");
  await pdf.click();
  await expect(page.getByText("Файл готов — нажмите еще раз")).toBeVisible();
  expect(app.loads()).toBe(1);
  await pdf.click();
  await expect.poll(async () => (await app.shared()).length).toBe(1);
  expect(app.loads()).toBe(1);

  // Забытый файл не отдаем: через минуту загружается свежий
  await app.refuse("NotAllowedError");
  await pdf.click();
  await expect.poll(app.loads).toBe(2);
  await expect(pdf).not.toHaveAttribute("aria-busy");
  await page.clock.setFixedTime(Date.now() + 61_000);
  await pdf.click();
  await expect.poll(async () => (await app.shared()).length).toBe(2);
  expect(app.loads()).toBe(3);

  app.answer(503);
  await pdf.click();
  await expect(page.getByText("Не получилось загрузить файл")).toBeVisible();
  await expect(pdf).not.toHaveAttribute("aria-busy");
  app.answer(200);
  await pdf.click();
  await expect.poll(async () => (await app.shared()).length).toBe(3);
  expect(app.downloads).toEqual([]);
  expect(app.errors).toEqual([]);
});

test("iPhone с экрана «Домой»: выгрузка учета в CSV и JSON уходит в «Поделиться»", async ({ page }) => {
  const app = await iphone(page);
  for (const [button, name] of [["CSV", "evercoin.csv"], ["JSON", "evercoin.json"]] as const) {
    await nav(page, "Настройки");
    await page.locator("button.st-row", { hasText: "Экспорт" }).click();
    await page.locator(".sheet-option", { hasText: button }).click();
    await expect.poll(async () => (await app.shared()).at(-1)?.name).toBe(name);
  }
  expect(app.downloads).toEqual([]);
  expect(app.errors).toEqual([]);
});
