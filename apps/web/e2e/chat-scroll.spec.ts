import { expect, test } from "@playwright/test";
import { bigBook, serveBook } from "./bigBook";

test.use({ serviceWorkers: "block", viewport: { width: 390, height: 700 } });

test("чат: быстрое листание через несколько экранов с догрузкой истории", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const data = bigBook({ operations: 0, messages: 600 });
  await serveBook(page, data);
  await page.goto("/");
  await page.getByRole("navigation").getByRole("button", { name: "Помощник" }).click();
  await expect(page.getByText("Покупка 599")).toBeInViewport();
  const visible = () => page.evaluate(() => [...document.querySelectorAll(".as-me, .as-bot")].some((node) => {
    const box = node.getBoundingClientRect();
    return box.bottom > 160 && box.top < innerHeight - 200;
  }));
  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => { document.getElementById("root")!.scrollTop = 0; });
    await expect.poll(() => page.evaluate(() => document.getElementById("root")!.scrollTop)).toBeGreaterThan(0);
  }
  await page.evaluate(async () => {
    const root = document.getElementById("root")!;
    for (const step of [0.9, 0.25, 0.8, 0.14, 0.5, 0.97, 0.18, 0.7, 0.32]) {
      root.scrollTop = step * (root.scrollHeight - root.clientHeight);
      await new Promise(requestAnimationFrame);
    }
  });
  expect(errors).toEqual([]);
  await expect.poll(visible).toBe(true);
  await page.locator(".as-down").click();
  await expect(page.getByText("Покупка 599")).toBeInViewport();
  expect(errors).toEqual([]);
});

test("чат: одна дата встречается повторно после смены часового пояса", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const data = bigBook({ operations: 0, messages: 40 });
  // Первые сообщения сохранены до смены пояса. После перевода часов
  // в переписке еще раз наступает полночь.
  const saved = data.chat.map(({ id, who, n, body }) => {
    const at = new Date(Date.UTC(2026, 11, 15, 23, 30 + n));
    return { id, who, n, ...body, at: at.toISOString(), date: n < 3 ? "2026-12-16" : at.toISOString().slice(0, 10), time: "00:00" };
  });
  await page.addInitScript((messages) => {
    localStorage.setItem("evercoin-chat-1", JSON.stringify({ messages, rev: 40, out: [] }));
  }, saved);
  await serveBook(page, data);
  await page.goto("/");
  await page.getByRole("navigation").getByRole("button", { name: "Помощник" }).click();
  await expect(page.getByText("Покупка 39")).toBeInViewport();
  await page.evaluate(() => {
    const root = document.getElementById("root")!;
    const marker = [...document.querySelectorAll(".as-day")].at(-1)!.getBoundingClientRect();
    root.scrollTop += marker.top + marker.height / 2 - 4 * root.clientHeight;
  });
  await expect(page.locator(".as-down")).toBeVisible();
  await page.locator(".as-down").click();
  await expect(page.getByText("Покупка 39")).toBeInViewport();
  expect(errors).toEqual([]);
});

test("чат: поврежденная старая карточка не закрывает соседние сообщения и меню", async ({ page }) => {
  const data = bigBook({ operations: 0, messages: 80 });
  Object.assign(data.chat[35]!.body, { text: "Старый ответ", card: { rank: {} } });
  await serveBook(page, data);
  await page.goto("/");
  await page.getByRole("navigation").getByRole("button", { name: "Помощник" }).click();
  await expect(page.getByText("Покупка 79")).toBeInViewport();
  await page.evaluate(() => { document.getElementById("root")!.scrollTop = 0; });
  await expect(page.getByText("Не удалось показать сообщение целиком")).toBeVisible();
  await expect(page.getByText("Старый ответ")).toBeVisible();
  await page.locator(".as-down").click();
  await expect(page.getByText("Покупка 79")).toBeInViewport();
  await page.getByRole("navigation").getByRole("button", { name: "Главная" }).click();
  await expect(page.locator(".home-screen")).toBeVisible();
});

test("чат: испорченная дата в старой копии не закрывает историю и меню", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const data = bigBook({ operations: 0, messages: 80 });
  const saved = data.chat.map(({ id, who, n, body, at }) => ({
    id, who, n, ...body, at, date: n === 36 ? "invalid" : at.slice(0, 10), time: "00:00",
  }));
  await page.addInitScript((messages) => {
    localStorage.setItem("evercoin-chat-1", JSON.stringify({ messages, rev: 80, out: [] }));
  }, saved);
  await serveBook(page, data);
  await page.goto("/");
  await page.getByRole("navigation").getByRole("button", { name: "Помощник" }).click();
  await expect(page.getByText("Покупка 79")).toBeInViewport();
  await page.locator("#root").evaluate((node) => { node.scrollTop = 0; });
  await expect(page.getByText("Вопрос 36")).toBeVisible();
  await expect(page.getByRole("navigation")).toBeVisible();
  expect(errors).toEqual([]);
});

test("чат: запоздалая страница истории не подменяет результаты нового поиска", async ({ page }) => {
  const data = bigBook({ operations: 0, messages: 40 });
  await serveBook(page, data);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.pathname === "/api/v1/me/chat" && url.searchParams.has("q"), async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const older = params.has("beforeN");
    if (older) await pending;
    const text = older ? "Старая страница" : params.get("q") === "первый" ? "Первый результат" : "Второй результат";
    const row = data.chat[older ? 1 : 5]!;
    await route.fulfill({ json: { messages: [{ ...row, body: { text } }], more: !older, rev: 40 } });
  });
  await page.goto("/");
  await page.getByRole("navigation").getByRole("button", { name: "Помощник" }).click();
  const search = page.getByRole("searchbox");
  await search.fill("первый");
  await search.press("Enter");
  await expect(page.getByText("Первый результат")).toBeVisible();
  const earlier = page.locator(".as-earlier");
  // В WebKit при закрытии клавиатуры страница может начать грузиться
  // сама. У уже отключенной кнопки click() ничего не делает.
  await earlier.evaluate((button: HTMLButtonElement) => button.click());
  await expect(earlier).toBeDisabled();
  await search.fill("второй");
  await search.press("Enter");
  await expect(page.getByText("Второй результат")).toBeVisible();
  release();
  await expect(earlier).toBeEnabled();
  await expect(page.getByText("Второй результат")).toBeVisible();
  await expect(page.getByText("Старая страница")).toHaveCount(0);
});
