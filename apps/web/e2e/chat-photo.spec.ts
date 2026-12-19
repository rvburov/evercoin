import { expect, test, type Page } from "@playwright/test";
import { bigBook, lockStorage, serveBook } from "./bigBook";

test.use({ serviceWorkers: "block", viewport: { width: 390, height: 700 } });

async function photos(page: Page) {
  const data = bigBook({ operations: 0, messages: 600 });
  for (const row of data.chat) {
    if (row.who !== "me") continue;
    Object.assign(row.body, { file: { kind: "photo", id: row.id, w: 600, h: 3200, size: 120000 } });
  }
  const images = await page.evaluate(() => {
    const jpeg = (w: number, h: number) => {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "white";
      context.fillRect(0, 0, w, h);
      context.fillStyle = "black";
      for (let y = 0; y < h; y += 40) context.fillText("Чек", 20, y);
      return canvas.toDataURL("image/jpeg").split(",")[1]!;
    };
    return { thumb: jpeg(150, 800), full: jpeg(600, 3200) };
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const requests = { thumbs: 0, full: 0 };
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  await serveBook(page, data);
  await page.route("**/api/v1/me/chat/files/**", async (route) => {
    const thumb = route.request().url().endsWith("/thumb");
    requests[thumb ? "thumbs" : "full"]++;
    await route.fulfill({ contentType: "image/jpeg", body: Buffer.from(thumb ? images.thumb : images.full, "base64") });
  });
  await page.goto("/");
  await page.getByRole("navigation").getByRole("button", { name: "Помощник" }).click();
  await expect(page.getByText("Покупка 599")).toBeInViewport();
  const last = page.locator(".as-photo").last();
  await expect.poll(() => last.locator("img").evaluate((img: HTMLImageElement) => img.naturalHeight)).toBe(800);
  return { errors, requests, last };
}

test("чат: при замере истории загружаются только ближайшие фото, длинный чек не растягивает сообщение", async ({ page }) => {
  const { requests, last } = await photos(page);
  expect(requests.full).toBe(0);
  expect(await last.evaluate((node) => node.clientHeight)).toBeLessThan(280);
  expect(requests.thumbs).toBeLessThan(10);
});

test("чат: быстрое листание с фото, увеличение и возврат к той же строке", async ({ page }) => {
  const { errors, requests } = await photos(page);
  const root = page.locator("#root");
  const top = () => root.evaluate((node) => node.scrollTop);
  for (let i = 0; i < 5; i++) {
    await root.evaluate((node) => { node.scrollTop = 0; });
    await expect.poll(top).toBeGreaterThan(0);
  }
  for (const position of [0.36, 0.84, 0.15]) {
    await root.evaluate(async (node, end) => {
      for (const fraction of [0.95, 0.08, 0.7, 0.25, end]) {
        node.scrollTop = fraction * (node.scrollHeight - node.clientHeight);
        await new Promise(requestAnimationFrame);
      }
    }, position);
    const photo = page.locator(".as-photo");
    const visibleIndex = () => photo.evaluateAll((nodes) => nodes.findIndex((node) => {
      const { top, bottom } = node.getBoundingClientRect();
      return bottom > 140 && top < 450;
    }));
    await expect.poll(visibleIndex).toBeGreaterThanOrEqual(0);
    const button = photo.nth(await visibleIndex());
    await button.evaluate((node) => node.scrollIntoView({ block: "center" }));
    const before = await top();
    await button.click();
    const view = page.getByRole("dialog", { name: "Фото" });
    const image = view.getByRole("img");
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalHeight)).toBe(3200);
    await image.click();
    await expect(view.locator(".is-big")).toBeVisible();
    await view.locator(".as-view-body").evaluate((node) => { node.scrollTop = 900; });
    await page.locator(".as-field textarea").evaluate((node: HTMLElement) => node.focus());
    expect(await view.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    await view.getByRole("button", { name: "Закрыть" }).click();
    await expect(view).toHaveCount(0);
    expect(Math.abs(await top() - before)).toBeLessThan(2);
  }
  expect(requests.full).toBeGreaterThan(0);
  await page.locator(".as-down").click();
  await expect(page.getByText("Покупка 599")).toBeInViewport();
  expect(errors).toEqual([]);
});

test("чат: зависшее и недоступное фото можно закрыть, поле ввода и меню работают", async ({ page }) => {
  const { last, errors } = await photos(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/chat\/files\/[^/]+$/, async (route) => {
    await pending;
    await route.fulfill({ status: 503 });
  });
  const view = page.getByRole("dialog", { name: "Фото" });
  const close = view.getByRole("button", { name: "Закрыть" });
  const started = page.waitForRequest(/\/chat\/files\/[^/]+$/);
  await last.tap();
  await started;
  await close.tap();
  await expect(view).toHaveCount(0);
  release();
  await last.tap();
  await expect(view.getByText("Не получилось загрузить фото")).toBeVisible();
  await close.tap();
  await expect(page.locator("#root")).toHaveCSS("overflow-y", "auto");
  await page.locator(".as-field textarea").fill("Черновик");
  await page.getByRole("navigation").getByRole("button", { name: "Главная" }).click();
  await expect(page.locator(".home-screen")).toBeVisible();
  expect(errors).toEqual([]);
});

test("чат: сразу после свайпа по увеличенному фото крестик срабатывает с первого касания", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Для непрерывного жеста нужен CDP");
  const { errors, last } = await photos(page);
  const session = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", y = 0) =>
    session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: 280, y }] });
  await last.tap();
  const view = page.getByRole("dialog", { name: "Фото" });
  await view.getByRole("img").tap();
  await expect(view.locator(".is-big")).toBeVisible();
  await touch("touchStart", 540);
  for (let i = 1; i <= 5; i++) await touch("touchMove", 540 - i * 70);
  await touch("touchEnd");
  await view.getByRole("button", { name: "Закрыть" }).tap();
  await expect(view).toHaveCount(0);
  await expect(page.getByText("Покупка 599")).toBeInViewport();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("чат: при блокировке фото не перекрывает код-пароль", async ({ page }) => {
  const { last, errors } = await photos(page);
  await last.tap();
  await expect(page.getByRole("dialog", { name: "Фото" })).toBeVisible();
  await page.evaluate((storage) => {
    for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    const now = Date.now;
    Date.now = () => now() + 4 * 60_000;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    Date.now = now;
  }, lockStorage(1, "2468", { gracePeriod: false }));
  await expect(page.locator(".lock-layer")).toBeVisible();
  await expect(page.locator(".as-view")).toHaveCount(0);
  for (const name of "2468") await page.locator(".lock-screen").getByRole("button", { name, exact: true }).click();
  await page.getByRole("dialog", { name: "Фото" }).getByRole("button", { name: "Закрыть" }).click();
  await expect(page.getByText("Покупка 599")).toBeInViewport();
  expect(errors).toEqual([]);
});

test("чат: после сбоя окна фото можно открыть переписку заново без потери черновика", async ({ page }) => {
  const { last } = await photos(page);
  const field = page.locator(".as-field textarea");
  await field.fill("Черновик");
  await page.evaluate(() => {
    const show = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () {
      HTMLDialogElement.prototype.showModal = show;
      throw new DOMException("Сбой окна фото", "InvalidStateError");
    };
  });
  await last.tap();
  await expect(page.getByRole("navigation")).toBeVisible();
  await page.getByRole("button", { name: "Открыть чат заново" }).click();
  await expect(field).toHaveValue("Черновик");
  await expect(page.getByText("Покупка 599")).toBeInViewport();
  await last.tap();
  await page.getByRole("dialog", { name: "Фото" }).getByRole("button", { name: "Закрыть" }).click();
  await expect(page.locator("#root")).toHaveCSS("overflow-y", "auto");
});
