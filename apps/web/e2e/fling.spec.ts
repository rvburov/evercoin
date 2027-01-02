// Быстрая прокрутка ленты и чата, фото и PDF в переписке. Взмах — как пальцем:
// каждый кадр список уезжает дальше, скорость падает. На каждом кадре смотрим,
// есть ли на экране строки: пустой кадр — человек видит фон вместо ленты.
// В Chromium процессор замедлен в 4 раза, как у телефона, и меряются зависания.
// Итоги — строками «FLING …» в выводе.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { bigBook, serveBook } from "./bigBook";

test.use({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
test.setTimeout(120_000);

const note = (name: string, value: unknown) => console.log(`FLING ${test.info().project.name} ${name}: ${JSON.stringify(value)}`);
const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name });

async function prepare(page: Page, browserName: string) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    // В Safari долгие задачи не измеряются — остаются проверки кадров
    if (PerformanceObserver.supportedEntryTypes.includes("longtask"))
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) w.__long.push(entry.duration);
      }).observe({ type: "longtask" });
  });
  if (browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  }
  return errors;
}

// Взмахи подряд: speed — пикселей за первый кадр, минус — вверх
async function fling(page: Page, rows: string, speeds: number[]) {
  return page.evaluate(async ({ rows, speeds }) => {
    const root = document.getElementById("root")!;
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    const result = { frames: 0, blank: 0, most: 0, path: 0, long: 0, frame: 0 };
    const start = performance.now();
    for (const first of speeds)
      for (let speed = first; Math.abs(speed) > 8; speed *= 0.9) {
        const from = root.scrollTop;
        root.scrollTop += speed;
        result.path += Math.abs(root.scrollTop - from);
        // Сразу после кадра: то, что увидел человек
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
        const nodes = [...document.querySelectorAll(rows)];
        result.frames++;
        result.most = Math.max(result.most, nodes.length);
        if (!nodes.some((node) => {
          const box = node.getBoundingClientRect();
          return box.bottom > 200 && box.top < innerHeight - 200;
        })) result.blank++;
      }
    result.frame = Math.round((performance.now() - start) / result.frames);
    // Наблюдатель отдает долгие задачи не сразу
    await new Promise((resolve) => setTimeout(resolve, 100));
    result.long = Math.round(Math.max(0, ...w.__long));
    result.path = Math.round(result.path);
    return result;
  }, { rows, speeds });
}

// Переписка за месяцы: фото, выписки PDF, вопросы и карточки
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
async function chat(page: Page, browserName: string, messages = 600) {
  const errors = await prepare(page, browserName);
  const data = bigBook({ operations: 500, messages });
  for (const row of data.chat) {
    if (row.n % 6 === 0) Object.assign(row.body, { file: { kind: "photo", id: row.id, w: 900, h: row.n % 12 ? 1200 : 3200, size: 120_000 } });
    if (row.n % 6 === 2) Object.assign(row.body, { file: { kind: "pdf", id: row.id, name: `Выписка-${row.n}.pdf`, size: 48_000 } });
  }
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 900;
    canvas.height = 1200;
    const context = canvas.getContext("2d")!;
    for (let y = 0; y < 1200; y += 20) {
      context.fillStyle = `hsl(${y % 360} 60% 70%)`;
      context.fillRect(0, y, 900, 20);
    }
    return canvas.toDataURL("image/jpeg").split(",")[1]!;
  });
  // Скачивание по ссылке браузер ведет сам, мимо подмены: сюда попал бы запрос
  // PDF без нажатия
  const requests = { thumbs: 0, photos: 0, pdf: 0 };
  await serveBook(page, data);
  await page.route("**/api/v1/me/chat/files/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const id = pathname.split("/files/")[1]!.replace("/thumb", "");
    const file = data.chat.find((row) => row.id === id)!.body as { file?: { kind: string; name?: string } };
    if (file.file!.kind === "pdf") {
      requests.pdf++;
      // Заголовки — как у сервера (apps/api/src/modules/me/routes.ts)
      return route.fulfill({
        contentType: "application/pdf",
        headers: { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.file!.name!)}` },
        body: PDF,
      });
    }
    requests[pathname.endsWith("/thumb") ? "thumbs" : "photos"]++;
    await route.fulfill({ contentType: "image/jpeg", body: Buffer.from(jpeg, "base64") });
  });
  await page.goto("/");
  await nav(page, "Помощник").click();
  await expect(page.getByText(`Покупка ${messages - 1}`)).toBeInViewport({ timeout: 30_000 });
  return { errors, requests };
}
const BUBBLES = ".as-me, .as-bot";

// Год в ленте — календарный: в начале января в нем пара дней, и листать нечего.
// Часы браузера стоят на середине декабря, книга кончается тем же днем
const DECEMBER = "2026-12-15";

test("лента за год: быстрые взмахи вниз и вверх без пустых кадров и зависаний", async ({ page, browserName }) => {
  const errors = await prepare(page, browserName);
  await page.clock.setFixedTime(new Date(DECEMBER + "T12:00:00"));
  await serveBook(page, bigBook({ period: "year", until: DECEMBER }));
  await page.goto("/");
  await nav(page, "Лента").click({ timeout: 30_000 });
  await expect(page.locator(".feed-operation").first()).toBeVisible();
  const down = await fling(page, ".feed-operation", [200, 400, 700, 700]);
  const back = await fling(page, ".feed-operation", [-700, 500, -400, -700, 200]);
  note("feed.down", down);
  note("feed.back", back);
  for (const run of [down, back]) {
    expect(run.path).toBeGreaterThan(5_000);
    expect(run.blank).toBe(0);
    expect(run.most).toBeLessThan(200);
    expect(run.long).toBeLessThan(1000);
  }
  // После взмахов лента жива: операция открывается и возвращает на то же место
  const root = page.locator("#root");
  const index = await page.locator(".feed-operation").evaluateAll((nodes) =>
    nodes.findIndex((node) => node.getBoundingClientRect().top > 250));
  const before = await root.evaluate((node) => node.scrollTop);
  await page.locator(".feed-operation").nth(index).click();
  await expect(page.locator(".operation-screen")).toBeVisible();
  await page.getByRole("button", { name: "Отмена" }).click();
  await expect(page.locator(".feed-operation").first()).toBeAttached();
  await expect.poll(async () => Math.abs((await root.evaluate((node) => node.scrollTop)) - before)).toBeLessThan(3);
  expect(errors).toEqual([]);
});

test("чат с фото и PDF: быстрые взмахи с догрузкой истории без пустых кадров и зависаний", async ({ page, browserName }) => {
  const { errors, requests } = await chat(page, browserName);
  const up = await fling(page, BUBBLES, [-200, -400, -700, -700, -700]);
  const back = await fling(page, BUBBLES, [500, -700, 400, -200, 700, 700]);
  note("chat.up", up);
  note("chat.back", back);
  note("chat.requests", requests);
  for (const run of [up, back]) {
    expect(run.path).toBeGreaterThan(5_000);
    expect(run.blank).toBe(0);
    expect(run.most).toBeLessThan(200);
    expect(run.long).toBeLessThan(1000);
  }
  // Листание не скачивает ни полные фото, ни выписки
  expect(requests).toMatchObject({ photos: 0, pdf: 0 });
  await page.locator(".as-down").click();
  await expect(page.getByText("Покупка 599")).toBeInViewport();
  expect(errors).toEqual([]);
});

test("чат: PDF и фото открываются после взмаха, чат стоит на месте и отвечает", async ({ page, browserName }) => {
  const { errors, requests } = await chat(page, browserName, 240);
  // Место файла на экране, а не число прокрутки: догрузка истории сверху его
  // меняет, а сообщение под пальцем должно стоять
  const placeOf = (file: Locator) => file.evaluate((node) => node.getBoundingClientRect().top);
  // Ближайший к середине экрана файл: палец попадает в то, что видно.
  // Помечаем сам узел: пока он на экране, номер по порядку может сдвинуться
  let marks = 0;
  const near = async (selector: string) => {
    const mark = `near-${++marks}`;
    await page.locator(selector).evaluateAll((nodes, mark) => {
      const far = (node: Element) => {
        const box = node.getBoundingClientRect();
        return Math.abs((box.top + box.bottom) / 2 - innerHeight / 2);
      };
      const node = nodes.reduce((best, node) => (far(node) < far(best) ? node : best));
      node.setAttribute("data-near", mark);
      node.scrollIntoView({ block: "center", behavior: "instant" });
    }, mark);
    const file = page.locator(`[data-near="${mark}"]`);
    await expect(file).toBeInViewport();
    return file;
  };
  for (const speed of [-600, -400, 500]) {
    await fling(page, BUBBLES, [speed]);

    const pdf = await near("a.as-file");
    const name = await pdf.locator("b").innerText();
    const place = await placeOf(pdf);
    const waiting = page.waitForEvent("download");
    await pdf.click();
    expect((await waiting).suggestedFilename()).toBe(name);
    // Приложение не ушло на адрес файла
    expect(new URL(page.url()).pathname).toBe("/");
    expect(Math.abs(await placeOf(pdf) - place)).toBeLessThan(2);

    const photo = await near(".as-photo");
    const before = await placeOf(photo);
    await photo.click();
    const view = page.getByRole("dialog", { name: "Фото" });
    await expect.poll(() => view.getByRole("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(900);
    await view.getByRole("button", { name: "Закрыть" }).click();
    await expect(view).toHaveCount(0);
    expect(Math.abs(await placeOf(photo) - before)).toBeLessThan(2);
  }
  expect(requests.photos).toBeGreaterThan(0);
  const field = page.locator(".as-field textarea");
  await field.fill("кофе 250");
  await expect(field).toHaveValue("кофе 250");
  expect(errors).toEqual([]);
});
