// Скорость на большой книге: 12 000 операций за семь лет, 71 счет (58 закрыты),
// 61 метка. Процессор замедлен в 4 раза — как у телефона. Время меряет сам
// браузер: от нажатия до кадра с результатом. Пороги с запасом: тест ловит
// возврат к прежней медлительности (секунды), а не колебания в десятки мс.
// Итоги — строками «PERF …» в выводе.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { bigBook, lockStorage, serveBook } from "./bigBook";

const SLOWDOWN = 4;
test.use({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
test.describe.configure({ mode: "serial" });
test.setTimeout(Number(process.env.PERF_TIMEOUT) || 120_000);

const report: Record<string, number> = {};
function note(name: string, value: number) {
  report[name] = Math.round(value);
  console.log(`PERF ${name}: ${Math.round(value)}`);
}
test.afterAll(() => console.log("PERF " + JSON.stringify(report)));

// До скриптов страницы: долгие задачи (зависания) и время появления экранов
async function prepare(page: Page, storage: Record<string, string> = {}) {
  await page.addInitScript((storage) => {
    // Только при первом открытии: перезагрузка не стирает то, что сделали в тесте
    for (const [key, value] of Object.entries(storage)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
    const w = window as unknown as { __long: number[]; __marks: Record<string, number> };
    w.__long = [];
    w.__marks = {};
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) w.__long.push(entry.duration);
    }).observe({ type: "longtask", buffered: true });
    const watch = new MutationObserver(() => {
      for (const [name, selector] of [
        ["home", ".home-screen"],
        ["lock", ".lock-screen"],
      ] as const)
        if (!w.__marks[name] && document.querySelector(selector)) w.__marks[name] = performance.now();
      const boot = document.getElementById("boot");
      if (!w.__marks.boot && boot?.classList.contains("is-gone")) w.__marks.boot = performance.now();
    });
    watch.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  }, storage);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: SLOWDOWN });
  return cdp;
}

// Самая долгая задача с прошлого замера: столько экран не отвечал
async function longest(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { __long: number[] };
    const max = Math.max(0, ...w.__long);
    w.__long = [];
    return max;
  });
}

// Нажатие и время до кадра, на котором виден результат (ready — селектор)
async function tap(target: Locator, ready: string): Promise<number> {
  return target.evaluate(async (node, ready) => {
    const start = performance.now();
    (node as HTMLElement).click();
    while (!document.querySelector(ready)) await new Promise((resolve) => setTimeout(resolve, 4));
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    return performance.now() - start;
  }, ready);
}

const nav = (page: Page) => page.getByRole("navigation", { name: "Основное меню" });
const rows = (page: Page) => page.locator(".feed-operation").count();

test("большая книга: открытие, экраны, лента за месяц", async ({ page }) => {
  const book = bigBook({ period: "month" });
  const calls = await serveBook(page, book);
  await prepare(page);
  await page.goto("/");
  await expect(page.locator(".home-screen")).toBeVisible({ timeout: 30_000 });
  const marks = await page.evaluate(() => (window as unknown as { __marks: Record<string, number> }).__marks);
  note("open.home", marks.home!);
  note("open.long", await longest(page));

  note("tab.feed", await tap(nav(page).getByRole("button", { name: "Лента" }), ".feed-screen"));
  note("feed.month.rows", await rows(page));
  note("tab.feed.long", await longest(page));
  note("feed.prevMonth", await tap(page.getByRole("button", { name: "Предыдущий месяц" }), ".feed-screen"));
  // Операция открывается и закрывается обратно в ленту
  note("feed.openOperation", await tap(page.locator(".feed-operation").first(), ".operation-screen"));
  note("feed.closeOperation", await tap(page.getByRole("button", { name: "Отмена" }), ".feed-screen"));
  note("tab.stats", await tap(nav(page).getByRole("button", { name: "Статистика" }), ".stats-screen"));
  note("tab.assistant", await tap(nav(page).getByRole("button", { name: "Помощник" }), ".as-chat"));
  note("tab.home", await tap(nav(page).getByRole("button", { name: "Главная" }), ".home-screen"));
  note("screens.long", await longest(page));
  await expect(page.locator(".finance-tile").first()).toBeVisible();

  // Было: лента за месяц 7,6 с, листание месяца 25 с, возврат из операции 20 с
  expect(report["tab.feed"]).toBeLessThan(2500);
  expect(report["feed.prevMonth"]).toBeLessThan(1500);
  expect(report["feed.closeOperation"]).toBeLessThan(2500);
  expect(report["screens.long"]).toBeLessThan(1500);

  // Второе открытие — с копии книги на устройстве: вся книга не качается,
  // с сервера — только изменения
  await page.waitForTimeout(2500);
  calls.length = 0;
  await page.reload();
  await expect(page.locator(".home-screen")).toBeVisible({ timeout: 30_000 });
  const again = await page.evaluate(() => (window as unknown as { __marks: Record<string, number> }).__marks);
  note("open.again", again.home!);
  await expect.poll(() => calls.some((call) => /changes\?since=[1-9]/.test(call))).toBe(true);
  expect(calls.filter((call) => call.includes("changes?since=0"))).toEqual([]);
  await expect(page.locator(".finance-tile").first()).toBeVisible();
});

test("большая книга: лента за год, листание и прокрутка до конца", async ({ page }) => {
  const book = bigBook({ period: "year" });
  await serveBook(page, book);
  await prepare(page);
  await page.goto("/");
  await expect(page.locator(".home-screen")).toBeVisible({ timeout: 30_000 });
  await longest(page);
  note("year.tab.feed", await tap(nav(page).getByRole("button", { name: "Лента" }), ".feed-screen"));
  note("year.rows", await rows(page));
  note("year.tab.feed.long", await longest(page));
  note("year.prevYear", await tap(page.getByRole("button", { name: "Предыдущий год" }), ".feed-screen"));
  note("year.prevYear.long", await longest(page));
  note("year.openOperation", await tap(page.locator(".feed-operation").first(), ".operation-screen"));
  note("year.closeOperation", await tap(page.getByRole("button", { name: "Отмена" }), ".feed-screen"));
  // Было: лента за год 248 с и 2 989 строк в разметке, листание года 148 с
  expect(report["year.tab.feed"]).toBeLessThan(3000);
  expect(report["year.prevYear"]).toBeLessThan(2000);
  expect(report["year.rows"]).toBeLessThan(150);
  // Быстрый взмах: сразу в середину года, дни по пути не нарисованы — их
  // высота пока оценка. Потом вверх по экрану: когда сверху дорисовываются
  // дни, день на экране стоит на месте. Safari сам строку не держит —
  // неточная оценка дергает ленту
  let jump = 0;
  for (let step = 0; step < 31; step++) {
    const shift = await page.evaluate(async (first) => {
      const root = document.getElementById("root")!;
      if (first) root.scrollTop = root.scrollHeight / 2;
      else root.scrollTop -= root.clientHeight * 0.7;
      // Место дня сразу после прокрутки — до перерисовки ленты
      const anchor = [...document.querySelectorAll<HTMLElement>(".feed-day-slot")].find(
        (slot) => slot.getBoundingClientRect().bottom > 100,
      );
      const top = anchor?.getBoundingClientRect().top ?? 0;
      for (let frame = 0; frame < 6; frame++)
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      return anchor?.isConnected && !first ? Math.abs(anchor.getBoundingClientRect().top - top) : 0;
    }, step === 0);
    jump = Math.max(jump, shift);
  }
  note("year.scrollUp.jump", jump);
  expect(jump).toBeLessThan(2);
  // Прокрутка до конца года прыжками по два экрана: последний день виден,
  // в разметке — только дни у экрана
  const start = Date.now();
  for (let step = 0; step < 200; step++) {
    const done = await page.evaluate(() => {
      const root = document.getElementById("root")!;
      root.scrollTop += root.clientHeight * 2;
      return root.scrollTop + root.clientHeight >= root.scrollHeight - 2;
    });
    if (done) break;
    await page.waitForTimeout(16);
  }
  note("year.scrollToEnd", Date.now() - start);
  note("year.scroll.long", await longest(page));
  note("year.rowsAfterScroll", await rows(page));
  await expect(page.locator(".feed-day").last()).toBeVisible();
  expect(report["year.rowsAfterScroll"]).toBeLessThan(150);
  expect(report["year.scroll.long"]).toBeLessThan(1500);

});

test("большая книга: код-пароль при открытии и при возврате", async ({ page }) => {
  const book = bigBook({ period: "month" });
  await serveBook(page, book);
  await prepare(page, lockStorage(book.user.id, "2468", { gracePeriod: true }));
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Код-пароль" })).toBeVisible({ timeout: 30_000 });
  const marks = await page.evaluate(() => (window as unknown as { __marks: Record<string, number> }).__marks);
  note("lock.shown", marks.lock!);
  // Приложение под кодом закрыто слоем, а не visibility: hidden — после него
  // Safari 26 не рисует подписи меню и названия плиток (WebKit, ошибка 321588)
  const under = await page.evaluate(() => ({
    visibility: getComputedStyle(document.querySelector(".app-shell")!).visibility,
    top: Boolean(document.elementFromPoint(innerWidth / 2, innerHeight - 30)?.closest(".lock-layer")),
  }));
  expect(under).toEqual({ visibility: "visible", top: true });
  const digit = (value: string) => page.locator(".lock-screen").getByRole("button", { name: value, exact: true });
  for (const value of "246") await digit(value).click();
  await longest(page);
  note("lock.unlock", await tap(digit("8"), ".home-screen"));
  note("lock.unlock.long", await longest(page));
  await expect(nav(page)).toBeVisible();

  // Ушли в ленту, вернулись через 4 минуты — снова код
  await nav(page).getByRole("button", { name: "Лента" }).click();
  await page.evaluate(() => {
    (document.querySelector(".feed-screen") as HTMLElement & { __mark?: number }).__mark = 1;
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    const now = Date.now;
    Date.now = () => now() + 4 * 60_000;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("region", { name: "Код-пароль" })).toBeVisible();
  for (const value of "246") await digit(value).click();
  await longest(page);
  note("lock.return.unlock", await tap(digit("8"), ".feed-screen"));
  note("lock.return.long", await longest(page));
  // Лента та же: после кода экран не строится заново
  const same = await page.evaluate(() => (document.querySelector(".feed-screen") as HTMLElement & { __mark?: number }).__mark === 1);
  note("lock.keptScreen", same ? 1 : 0);
  // Было: 5,3 с после кода, приложение строилось заново
  expect(same).toBe(true);
  expect(report["lock.return.unlock"]).toBeLessThan(1000);
});

test("большая книга: Face ID открывает сразу, отказ — работают цифры", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "виртуальный ключ — только Chromium");
  const book = bigBook({ period: "month" });
  await serveBook(page, book);
  const cdp = await prepare(page, lockStorage(book.user.id, "2468", { gracePeriod: true }));
  // Ключ устройства с проверкой лица: как Face ID, только в браузере теста
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  // WebAuthn не работает на адресе-IP: открываем по имени
  const base = (test.info().project.use.baseURL ?? "http://127.0.0.1:3000").replace("127.0.0.1", "localhost");
  await page.goto(base + "/");
  const digit = (value: string) => page.locator(".lock-screen").getByRole("button", { name: value, exact: true });
  await expect(page.getByRole("region", { name: "Код-пароль" })).toBeVisible({ timeout: 30_000 });
  for (const value of "2468") await digit(value).click();
  await expect(nav(page)).toBeVisible();

  // Включаем Face ID в настройках
  await nav(page).getByRole("button", { name: "Настройки" }).click();
  await page.locator(".st-row", { hasText: "Код-пароль" }).click();
  const bio = page.getByRole("switch", { name: /Отпечаток или Face ID/ });
  await bio.click();
  await expect(bio).toBeChecked();

  // Возврат через 4 минуты: Face ID сам, без нажатий
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    const now = Date.now;
    Date.now = () => now() + 4 * 60_000;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const start = Date.now();
  await expect(page.locator(".lock-screen")).toBeHidden({ timeout: 10_000 });
  await expect(page.getByRole("region", { name: "Код-пароль" })).toBeHidden();
  note("faceid.return", Date.now() - start);

  // Лицо не узнано: экран кода остается, цифры открывают
  await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: false });
  await page.reload();
  await expect(page.getByRole("region", { name: "Код-пароль" })).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(500);
  for (const value of "2468") await digit(value).click();
  await expect(nav(page)).toBeVisible();
  // Кнопка Face ID снова спрашивает: узнали — открыто
  await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: true });
  await page.reload();
  // Меню появляется после загрузки книги; экран кода к этому времени ушел сам
  await expect(nav(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".lock-screen")).toBeHidden({ timeout: 10_000 });
});

// Переписка за годы: рисуются только сообщения у экрана, при листании
// вверх и обратно видимое сообщение стоит на месте
test("большая переписка: листание до начала, ввод текста, возврат вниз", async ({ page }) => {
  // Листает до первого сообщения по экрану: на загруженной машине это минуты
  test.setTimeout(300_000);
  const total = 2000;
  await serveBook(page, bigBook({ period: "month", operations: 2000, messages: total }));
  await prepare(page);
  await page.goto("/");
  await expect(page.locator(".home-screen")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2500);
  await longest(page);
  note("chat.open", await tap(nav(page).getByRole("button", { name: "Помощник" }), ".as-chat"));
  const cancel = page.locator(".as-rec-cancel");
  if (await cancel.count()) await cancel.click();
  await expect(page.getByText(`Покупка ${total - 1}`)).toBeVisible();
  await expect(page.getByText(`Покупка ${total - 1}`)).toBeInViewport();
  await page.waitForTimeout(1000);
  note("chat.open.long", await longest(page));

  // До самого начала: вверх по экрану. Сообщение, которое было видно,
  // после догрузки сдвигается ровно на прокрутку
  const result = await page.evaluate(async () => {
    const root = document.getElementById("root")!;
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const bubbles = () => [...document.querySelectorAll<HTMLElement>(".as-me, .as-bot")];
    let jump = 0;
    let most = 0;
    let blank = 0;
    for (let step = 0; step < 900; step++) {
      if (document.body.textContent!.includes("Вопрос 0") && bubbles()[0]?.textContent!.startsWith("Вопрос 0") && root.scrollTop === 0) break;
      const seen = bubbles().find((node) => node.getBoundingClientRect().top > 300);
      const top = seen?.getBoundingClientRect().top ?? 0;
      const by = Math.min(400, root.scrollTop);
      root.scrollTop -= by;
      await frame();
      await frame();
      if (seen?.isConnected) jump = Math.max(jump, Math.abs(seen.getBoundingClientRect().top - top - by));
      most = Math.max(most, bubbles().length);
      if (!bubbles().some((node) => node.getBoundingClientRect().bottom > 200 && node.getBoundingClientRect().top < 700)) blank++;
      if (!by) await new Promise((resolve) => setTimeout(resolve, 60));
    }
    return { jump, most, blank, first: bubbles()[0]?.textContent ?? "" };
  });
  expect(result.first).toContain("Вопрос 0");
  note("chat.jump", result.jump);
  note("chat.bubbles", result.most);
  note("chat.blank", result.blank);
  note("chat.up.long", await longest(page));
  expect(result.jump).toBeLessThanOrEqual(2);
  expect(result.most).toBeLessThan(160);
  expect(result.blank).toBe(0);

  // Вся переписка листалась: ввод текста ее не перерисовывает
  const field = page.getByRole("textbox", { name: "Сообщение помощнику" });
  await field.focus();
  await page.waitForTimeout(500);
  await longest(page);
  await page.keyboard.type("кофе 250", { delay: 60 });
  await page.waitForTimeout(300);
  note("chat.type.long", await longest(page));

  // Сразу вниз: последнее сообщение на экране
  await page.evaluate(() => {
    const root = document.getElementById("root")!;
    root.scrollTop = root.scrollHeight;
  });
  await expect(page.getByText(`Покупка ${total - 1}`)).toBeInViewport();
  await page.waitForTimeout(500);
  const gap = await page.evaluate(() => {
    const root = document.getElementById("root")!;
    return root.scrollHeight - root.scrollTop - root.clientHeight;
  });
  expect(gap).toBeLessThanOrEqual(2);
  note("chat.down.long", await longest(page));
  // Было при 4 000 сообщений: 3 с на букву и на догрузку, 56 000 узлов
  expect(report["chat.up.long"]).toBeLessThan(900);
  expect(report["chat.type.long"]).toBeLessThan(300);
});

test("чат: читаешь старое — новое не сбивает место, «Вниз» возвращает", async ({ page }) => {
  const total = 120;
  const data = bigBook({ period: "month", operations: 200, messages: total });
  await serveBook(page, data);
  await page.goto("/");
  await nav(page).getByRole("button", { name: "Помощник" }).click();
  const cancel = page.locator(".as-rec-cancel");
  if (await cancel.count()) await cancel.click();
  await expect(page.getByText(`Покупка ${total - 1}`)).toBeInViewport();
  const down = page.locator(".as-down");
  await page.waitForTimeout(500);
  await expect(down).toHaveCount(0);
  const distance = () =>
    page.evaluate(() => {
      const root = document.getElementById("root")!;
      return root.scrollHeight - root.scrollTop - root.clientHeight;
    });
  // Чат плавно едет к концу доли секунды; колесо в этот миг браузер теряет
  const wheelUp = async () => {
    let last = -1;
    await expect
      .poll(async () => {
        const top = await page.evaluate(() => document.getElementById("root")!.scrollTop);
        const still = top === last;
        last = top;
        return still;
      }, { intervals: [150] })
      .toBe(true);
    await page.mouse.move(195, 400);
    await page.mouse.wheel(0, -1500);
  };
  const arrive = (n: number) =>
    data.arrived.push({ ...data.chat[1]!, id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, at: new Date(Date.now() + n).toISOString(), n: total + n, rev: 1000 + n, body: { text: `Новое ${n}` } });

  // Внизу: новое сообщение само на экране, кнопки нет
  arrive(1);
  await expect(page.getByText("Новое 1", { exact: true })).toBeInViewport({ timeout: 15_000 });
  await expect(down).toHaveCount(0);

  // Ушел вверх: кнопка без числа
  await wheelUp();
  await expect(down).toHaveAccessibleName("Вниз, к последнему сообщению");
  await page.waitForTimeout(500);
  const place = () =>
    page.evaluate(() => {
      const node = [...document.querySelectorAll<HTMLElement>(".as-me, .as-bot")].find((node) => node.getBoundingClientRect().top > 300)!;
      return `${node.textContent} ${Math.round(node.getBoundingClientRect().top)}`;
    });
  const before = await place();
  arrive(2);
  arrive(3);
  await expect(down).toHaveAccessibleName("Вниз, новых сообщений: 2", { timeout: 15_000 });
  await expect(down.locator("b")).toHaveText("2");
  expect(await place()).toBe(before);

  // «Вниз»: последнее сообщение, кнопки больше нет
  await down.click();
  await expect(page.getByText("Новое 3", { exact: true })).toBeInViewport();
  await expect(down).toHaveCount(0);
  await expect.poll(distance).toBeLessThanOrEqual(2);

  // Свое сообщение из старого места листает к себе
  await wheelUp();
  await expect(down).toBeVisible();
  await page.getByRole("textbox", { name: "Сообщение помощнику" }).fill("кофе 250");
  await page.keyboard.press("Enter");
  await expect(page.getByText("кофе 250", { exact: true })).toBeInViewport();
  await expect(down).toHaveCount(0);
  await expect.poll(distance).toBeLessThanOrEqual(2);
});
