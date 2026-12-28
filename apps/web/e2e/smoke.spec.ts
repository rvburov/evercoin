import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const widths = [360, 375, 390, 430];

// Ошибки страницы и консоли — тест не проходит
function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

for (const width of widths) {
  test(`демо: главная и меню на ${width} px`, async ({ page }) => {
    const errors = watchErrors(page);
    // Демо без сервера: как после кнопки «Посмотреть демо»
    await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");

    const nav = page.getByRole("navigation", { name: "Основное меню" });
    await expect(nav).toBeVisible();
    for (const tab of ["Главная", "Лента", "Статистика", "Настройки"]) {
      await nav.getByRole("button", { name: tab }).click();
      await expect(nav.getByRole("button", { name: tab })).toHaveAttribute("aria-current", "page");
      // Страница не прокручивается вбок, экран — тоже. Обрезает вбок только
      // #root: у .app-shell нет overflow: clip (с ним на iPhone дрожат шапки)
      const overflow = await page.evaluate(() => {
        const root = document.getElementById("root")!;
        return Math.max(document.documentElement.scrollWidth - window.innerWidth, root.scrollWidth - root.clientWidth);
      });
      expect(overflow, tab).toBeLessThanOrEqual(0);
    }

    // Главная стоит ровно по видимой области: палец вверх-вниз и вбок ее не сдвигает
    await nav.getByRole("button", { name: "Главная" }).click();
    const touch = await touches(page);
    const plate = await page.locator(".home-screen .period-plate").boundingBox();
    await touch.swipe({ x: width / 2, y: plate!.y + 40 }, { x: width / 2 + 60, y: plate!.y + 300 });
    await touch.swipe({ x: width - 20, y: plate!.y + 40 }, { x: 20, y: plate!.y + 60 });
    const shift = await page.evaluate(() => {
      const root = document.getElementById("root")!;
      const screen = document.querySelector(".home-screen")!.getBoundingClientRect();
      return [scrollX, scrollY, root.scrollTop, root.scrollLeft, screen.top, screen.left, innerHeight - screen.bottom];
    });
    expect(shift).toEqual([0, 0, 0, 0, 0, 0, 0]);
    // Полоса под часами в цвет верха экрана — зеленой плашки периода
    await expect(page.locator("#top-strip")).toHaveCSS("background-color", "rgb(20, 104, 74)");
    expect(errors).toEqual([]);
  });
}

// Настоящие касания (CDP): Pixel 7 в конфиге — Chromium
async function touches(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  return {
    async swipe(from: { x: number; y: number }, to: { x: number; y: number }, hold = 0) {
      await send("touchStart", from.x, from.y);
      if (hold) await page.waitForTimeout(hold);
      for (let step = 1; step <= 12; step++)
        await send("touchMove", from.x + ((to.x - from.x) * step) / 12, from.y + ((to.y - from.y) * step) / 12);
      await send("touchEnd");
    },
    async hold(at: { x: number; y: number }, ms: number) {
      await send("touchStart", at.x, at.y);
      await page.waitForTimeout(ms);
      await send("touchEnd");
    },
    // По шагам: палец лежит, пока не вызовут up()
    async down(at: { x: number; y: number }) {
      await send("touchStart", at.x, at.y);
    },
    async move(to: { x: number; y: number }) {
      await send("touchMove", to.x, to.y);
    },
    async up() {
      await send("touchEnd");
    },
  };
}
const middle = (box: { x: number; y: number; width: number; height: number } | null) => ({
  x: box!.x + box!.width / 2,
  y: box!.y + box!.height / 2,
});

test("демо: выдуманные данные, экран загрузки и зеленый верх", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Дебетовая карта", exact: true })).toBeVisible();
  // Ничего личного: ни банков владельца, ни родных, ни его имени
  await expect(page.locator("body")).not.toContainText(/Сбер|ВТБ|Тбанк|Озон|Михаил|MacBook|Полина|Мама|Папа|Кошка/);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#14684a");
  // Масштаб зафиксирован
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /maximum-scale=1/);
  // Экран загрузки до скриптов — зеленый, значок с надписью. Первый кадр
  // не ждет файлов: скрипт экрана встроен, стили приложения только
  // предзагружаются. Готово — экран загрузки гаснет
  const html = await (await page.request.get("/")).text();
  expect(html).toContain('<div id="boot"');
  expect(html).toContain('class="boot-word"');
  expect(html).toContain("evercoinBootShown");
  expect(html).not.toMatch(/<script src=|<link rel="stylesheet"/);
  expect(html).toMatch(/<link rel="preload" as="style"/);
  expect(html).toMatch(/apple-touch-startup-image/);
  await expect(page.locator("#boot")).toBeHidden();
  expect(errors).toEqual([]);
});

// Полоса под часами (#top-strip, src/topColor.ts): Safari 26 красит ее в цвет
// закрепленного элемента выше 10 px, который сверху всех. Цвет — верх экрана,
// под окном снизу — с затемнением. Меню висит над списком без подложки,
// полосы прокрутки нет
test("демо: полоса под часами в цвет верха, меню над списком, «Помощь»", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.setViewportSize({ width: 402, height: 874 });
  await page.goto("/");
  const strip = page.locator("#top-strip");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await expect(strip).toHaveCSS("background-color", "rgb(20, 104, 74)");
  const box = await strip.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { top: rect.top, height: rect.height, z: Number(getComputedStyle(element).zIndex) };
  });
  expect(box.height).toBeGreaterThan(10);
  expect(box.top + box.height).toBeLessThanOrEqual(6);
  expect(box.z).toBeGreaterThan(200);

  // «Листать по»: зеленый верх под затемнением
  await page.locator(".home-screen .period-plate-title").click();
  await expect(page.getByRole("dialog", { name: "Листать по" })).toBeVisible();
  await expect(strip).toHaveCSS("background-color", "rgb(19, 69, 50)");
  await page.keyboard.press("Escape");
  await expect(strip).toHaveCSS("background-color", "rgb(20, 104, 74)");

  // Под меню нет подложки, у экрана нет полосы прокрутки
  const under = await page.evaluate(() => [
    getComputedStyle(document.querySelector(".bottom-nav")!, "::before").content,
    getComputedStyle(document.getElementById("root")!).getPropertyValue("scrollbar-width"),
  ]);
  expect(under).toEqual(["none", "none"]);

  // Лента на зеленом фоне, дни — белые блоки с зеленым по бокам.
  // Прокрутили — сверху зеленая строка поиска, полоса тоже зеленая
  await nav.getByRole("button", { name: "Лента" }).click();
  await expect(page.locator(".feed-screen")).toHaveCSS("background-color", "rgb(20, 104, 74)");
  const side = await page.locator(".feed-day").first().evaluate((day) => day.getBoundingClientRect().left);
  expect(side).toBeGreaterThan(8);
  await page.evaluate(() => (document.getElementById("root")!.scrollTop = 900));
  const header = await page.locator(".feed-header").first().evaluate((element) => getComputedStyle(element).backgroundColor);
  await expect(strip).toHaveCSS("background-color", header);

  // Статистика: кнопок шага нет, шаг — нажатием на название периода, пять
  // шагов, как на главной; у дня только «Категории», без графика
  await nav.getByRole("button", { name: "Статистика" }).click();
  await expect(page.locator(".stats-seg")).toHaveCount(1);
  const pickStep = async (step: RegExp) => {
    await page.locator(".stats-screen .period-plate-title").click();
    const steps = page.getByRole("dialog", { name: "Листать по" }).getByRole("radio");
    await expect(steps).toHaveCount(5);
    await steps.filter({ hasText: step }).click();
  };
  await pickStep(/^День/);
  await expect(page.locator(".stats-screen > section")).toHaveCount(1);
  await pickStep(/^Месяц/);
  await expect(page.getByRole("region", { name: "По неделям" })).toBeVisible();
  // Кольцо: вместо стрелок соседние месяцы по краям; нажатие — переход
  const title = page.locator(".stats-screen .period-plate-title");
  const before = await title.textContent();
  await page.locator(".stats-ring-row").getByRole("button", { name: "Предыдущий месяц" }).click();
  await expect(title).not.toHaveText(before!);
  await page.locator(".stats-ring-row").getByRole("button", { name: "Следующий месяц" }).click();
  await expect(title).toHaveText(before!);

  // «Помощь» — темы по экранам строками настроек; шапка зеленая,
  // полоса под часами тоже
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощь/ }).first().click();
  await expect(page.locator(".help-screen .st-cap")).toHaveText(["Главная", "Кнопка по центру", "Лента", "Статистика", "Настройки"]);
  await expect(page.locator(".help-screen .help-play")).toHaveCount(9);
  await expect(strip).toHaveCSS("background-color", "rgb(20, 104, 74)");
  expect(errors).toEqual([]);
});

// Экран загрузки на iPhone 16 Pro: экран 874 точки, страница с экрана «Домой» —
// под полосой с часами (54), заставка iPhone рисует значок по центру всего
// экрана (437). Значок страницы встает туда же: 437 − 54 = 383 от верха
// страницы. В первом кадре iPhone дает странице высоту всего экрана (874),
// потом исправляет (820); innerHeight при запуске тоже неверный. Без скриптов
// приложения экран загрузки не гаснет — так и меряем. В Safari — по центру (410)
test.describe("экран загрузки", () => {
  test.use({
    viewport: { width: 402, height: 820 },
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1",
  });
  const asHomeScreenApp = (page: Page, bar?: number) =>
    page.addInitScript((bar) => {
      Object.defineProperty(navigator, "standalone", { value: true });
      Object.defineProperty(screen, "height", { value: 874 });
      Object.defineProperty(window, "innerHeight", { value: 874 });
      if (bar) localStorage.setItem("evercoin-status-bar", String(bar));
    }, bar);
  const iconCenter = async (page: Page) => {
    await page.route(/\/assets\/.+\.js$/, (route) => route.abort());
    await page.goto("/");
    const box = await page.locator(".boot-icon").boundingBox();
    return box!.y + box!.height / 2;
  };

  test("с экрана «Домой» на iPhone значок там же, где на заставке", async ({ page }) => {
    await asHomeScreenApp(page);
    expect(await iconCenter(page)).toBeCloseTo(383, 0);
  });

  test("с запомненной полосой с часами значок на месте и в первом кадре", async ({ page }) => {
    await page.setViewportSize({ width: 402, height: 874 });
    await asHomeScreenApp(page, 54);
    expect(await iconCenter(page)).toBeCloseTo(383, 0);
  });

  test("приложение запоминает высоту полосы с часами", async ({ page }) => {
    await asHomeScreenApp(page);
    await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
    await page.goto("/");
    await expect(page.locator("#boot")).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem("evercoin-status-bar"))).toBe("54");
  });

  test("в Safari значок по центру, стрелка крутится и при «уменьшить движение»", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await iconCenter(page)).toBeCloseTo(410, 0);
    // Стили приложения (в них «уменьшить движение» гасит анимации) — как их ставит src/boot.ts
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          const link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = document.querySelector<HTMLLinkElement>('link[rel="preload"][as="style"]')!.href;
          link.onload = resolve;
          document.head.append(link);
        }),
    );
    const ring = await page.locator(".boot-ring").evaluate((path) => {
      const style = getComputedStyle(path);
      return [style.animationName, style.animationDuration];
    });
    expect(ring).toEqual(["boot-spin", "1.1s"]);
  });
});

test("демо: перенос счета сразу вниз, вбок после удержания, режим изменения — через секунду", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const touch = await touches(page);
  const card = middle(await page.getByRole("button", { name: "Дебетовая карта", exact: true }).boundingBox());
  const food = middle(await page.getByRole("button", { name: "Продукты", exact: true }).boundingBox());
  // Счет ведут вниз сразу, без удержания
  await touch.swipe(card, food);
  // Окно операции: с карты на продукты
  await expect(page.getByText("Новый расход")).toBeVisible();
  await page.getByRole("button", { name: "Отмена" }).click();

  // Счет на другой счет — перевод между своими счетами
  const cash = middle(await page.getByRole("button", { name: "Наличные", exact: true }).boundingBox());
  await touch.swipe(card, cash, 320);
  await expect(page.getByText("Новый перевод")).toBeVisible();
  await page.getByRole("button", { name: "Отмена" }).click();
  // На себя же — не перевод: подсказка, окна нет
  await touch.swipe(card, { x: card.x + 2, y: card.y + 30 }, 320);
  await expect(page.getByText("Новый перевод")).toHaveCount(0);

  // Подержали счет и отпустили — плитка поднялась, но режим изменения не включился
  await touch.hold(card, 800);
  await expect(page.locator(".home-editing")).toHaveCount(0);
  await expect(page.getByText("Новый перевод")).toHaveCount(0);

  // Долгое нажатие на расход — режим изменения, верх экрана не зеленый: плашки периода нет
  const cafe = middle(await page.getByRole("button", { name: "Кафе и рестораны", exact: true }).boundingBox());
  // Палец лежит, пока режим не включится: на загруженной машине секунда
  // приложения длиннее секунды теста
  await touch.down(cafe);
  await expect(page.locator(".home-editing")).toBeVisible();
  // Держали и дальше: под пальцем уже другая плитка, ее карточка не открылась
  await page.waitForTimeout(600);
  await touch.up();
  await expect(page.getByRole("button", { name: "Удалить Кафе и рестораны" })).toBeVisible();
  await expect(page.locator('meta[name="theme-color"]')).not.toHaveAttribute("content", "#14684a");
  // В режиме изменения плитку держат и ведут на место другой плитки своего
  // поля: она встает туда, карточка не открывается
  const order = () =>
    page.locator(".expense-grid .tile-button[data-id]").evaluateAll((all) => all.map((element) => element.getAttribute("aria-label")));
  const before = await order();
  const from = before.indexOf("Кафе и рестораны");
  const to = from === 0 ? 2 : 0;
  const expected = [...before];
  expected.splice(from, 1);
  expected.splice(to, 0, "Кафе и рестораны");
  const place = middle(await page.getByRole("button", { name: before[to]!, exact: true }).boundingBox());
  const moving = middle(await page.getByRole("button", { name: "Кафе и рестораны", exact: true }).boundingBox());
  await touch.swipe(moving, place, 400);
  await expect.poll(order).toEqual(expected);
  await expect(page.locator(".item-editor")).toHaveCount(0);
  await expect(page.locator(".home-editing")).toBeVisible();
  // Соседи сдвигаются, только если задержать палец над местом: прошли
  // мимо — стоят; задержали — плитка уже там, пока палец лежит
  const row = await order();
  const last = row[5]!;
  const target = middle(await page.getByRole("button", { name: row[2]!, exact: true }).boundingBox());
  const start = middle(await page.getByRole("button", { name: last, exact: true }).boundingBox());
  await touch.down(start);
  await page.waitForTimeout(400);
  await touch.move({ x: start.x + 12, y: start.y });
  await touch.move(target);
  expect(await order()).toEqual(row);
  const shifted = [...row];
  shifted.splice(5, 1);
  shifted.splice(2, 0, last);
  await expect.poll(order, { timeout: 2000 }).toEqual(shifted);
  await touch.up();
  await expect.poll(order).toEqual(shifted);
  await page.getByRole("button", { name: "Готово" }).click();
  await expect(page.locator(".home-editing")).toHaveCount(0);

  // Листание счетов — ровно на страницу
  const pages = page.locator(".account-pages");
  const band = await pages.boundingBox();
  await touch.swipe({ x: band!.x + band!.width - 30, y: band!.y + 50 }, { x: band!.x + 30, y: band!.y + 52 });
  await expect.poll(() => pages.evaluate((element) => element.scrollLeft / element.clientWidth)).toBe(1);
  // Точки страниц стоят в полосе над расходами и нажимаются сквозь нее
  await page.getByRole("button", { name: "Счета, страница 1" }).click();
  await expect.poll(() => pages.evaluate((element) => element.scrollLeft)).toBe(0);
  expect(errors).toEqual([]);
});

test("демо: папки главной — вкладка и строка открывают папку, перенос через свернутую, запоминается", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const tab = (name: string) => page.getByRole("button", { name, exact: true });
  const line = (kind: string) => page.locator(`.fold-line[data-fold="${kind}"]`);
  await expect(page.locator(".fold-line")).toHaveCount(0);
  // Вкладка открывает папку целиком, остальные — строкой с числом и суммой
  await tab("Доходы").click();
  await expect(tab("Доходы")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("section.income-band")).toHaveClass(/is-open/);
  await expect(line("income")).toHaveCount(0);
  // Переезд закончился: копии прежних плиток убраны
  await expect(page.locator(".fold-ghost")).toHaveCount(0);
  await expect(line("account")).toContainText("6 счетов");
  await expect(line("account")).toContainText("баланс");
  await expect(line("expense")).toContainText(/\d+ категори/);
  await expect(page.getByRole("button", { name: "Добавить доход" })).toBeVisible();
  await expect(tab("Дебетовая карта")).toBeHidden();

  // Перенос: доход подержали и задержали над строкой счетов — счета
  // открылись, доходы свернулись, доход ложится на счет
  const touch = await touches(page);
  const salary = middle(await tab("Зарплата").boundingBox());
  await touch.down(salary);
  await page.waitForTimeout(350);
  await touch.move({ x: salary.x, y: salary.y + 20 });
  await touch.move(middle(await line("account").boundingBox()));
  await expect(page.locator("section.account-band")).toHaveClass(/is-open/);
  await expect(line("income")).toBeVisible();
  const card = middle(await tab("Дебетовая карта").boundingBox());
  await touch.move({ x: card.x, y: card.y - 10 });
  await touch.move(card);
  await touch.up();
  await expect(page.getByText("Новый доход")).toBeVisible();
  await page.getByRole("button", { name: "Отмена" }).click();

  // Вкладка открытой папки — снова все папки в ряд
  await tab("Счета").click();
  await expect(page.locator(".fold-line")).toHaveCount(0);
  await expect(tab("Зарплата")).toBeVisible();
  await expect(tab("Дебетовая карта")).toBeVisible();
  // Строка свернутой папки открывает ее; открытая папка запоминается
  await tab("Расходы").click();
  await line("income").click();
  await expect(page.locator("section.income-band")).toHaveClass(/is-open/);
  await page.reload();
  await expect(page.locator("section.income-band")).toHaveClass(/is-open/);
  await expect(line("expense")).toBeVisible();
  expect(errors).toEqual([]);
});

test("демо: папки главной переезжают плавно и при «уменьшить движение», новое нажатие — с того же места", async ({ page }) => {
  const errors = watchErrors(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  await expect(page.locator("section.expense-band")).toBeVisible();
  // Место папки расходов: до нажатия, сразу после, посреди пути и после
  // второго нажатия; время анимаций ставим сами
  const tops = await page.evaluate(async () => {
    const band = document.querySelector("section.expense-band")!;
    const top = () => band.getBoundingClientRect().top;
    const press = (kind: string) => document.querySelector<HTMLElement>(`section.${kind}-band .band-tab-button`)!.click();
    const at = (ms: number) => {
      for (const animation of document.getAnimations()) {
        if (animation instanceof CSSAnimation || animation instanceof CSSTransition) continue;
        animation.pause();
        animation.currentTime = ms;
      }
    };
    const tick = () => new Promise((done) => setTimeout(done));
    const before = top();
    press("income");
    await tick();
    at(0);
    const start = top();
    at(100);
    const middle = top();
    press("expense");
    await tick();
    at(0);
    const again = top();
    for (const animation of document.getAnimations()) animation.play();
    return { before, start, middle, again };
  });
  expect(Math.abs(tops.start - tops.before)).toBeLessThan(1);
  expect(tops.middle).toBeGreaterThan(tops.before + 20);
  expect(Math.abs(tops.again - tops.middle)).toBeLessThan(1);
  await expect(page.locator(".fold-ghost")).toHaveCount(0);
  await expect(page.locator("section.expense-band")).toHaveClass(/is-open/);
  await expect(page.locator(".band[style*=height]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("демо: счет с остатком удаляется только с переносом, баланс тот же, «Отменить» возвращает", async ({ page }) => {
  const errors = watchErrors(page);
  // Без качания плиток: кнопки режима изменения стоят на месте
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const sums = page.locator(".home-screen .period-plate-sums");
  const before = (await sums.textContent()) ?? "";
  const touch = await touches(page);
  await touch.hold(middle(await page.getByRole("button", { name: "Наличные", exact: true }).boundingBox()), 1200);
  await expect(page.locator(".home-editing")).toBeVisible();

  // Кредитка с долгом: окно «Куда перенести долг», закрывается без изменений
  await page.getByRole("button", { name: "Удалить Кредитная карта" }).click();
  const debt = page.getByRole("dialog", { name: "Куда перенести долг" });
  await expect(debt).toContainText(/На счете «Кредитная карта» −\d/);
  await expect(debt.getByRole("heading", { name: "Списать доходом" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(debt).toHaveCount(0);

  // Наличные: остаток переводом на карту, счет пропадает, баланс тот же
  await page.getByRole("button", { name: "Удалить Наличные" }).click();
  const sheet = page.getByRole("dialog", { name: "Куда перенести остаток" });
  await expect(sheet.getByRole("heading", { name: "Списать в расход" })).toBeVisible();
  await sheet.getByRole("button", { name: /^Дебетовая карта/ }).click();
  await expect(page.getByRole("status")).toContainText("Остаток перенесен");
  await expect(page.getByRole("button", { name: "Наличные", exact: true })).toHaveCount(0);
  // Плашка видна снова после «Готово»; «Отменить» висит 5 с
  await page.getByRole("button", { name: "Готово" }).click();
  await expect(sums).toHaveText(before);
  await page.getByRole("button", { name: "Отменить" }).click();
  // Возврат виден по плитке: плашки-подтверждения нет
  await expect(page.getByRole("button", { name: "Наличные", exact: true })).toHaveCount(1);
  await expect(sums).toHaveText(before);
  expect(errors).toEqual([]);
});

test("демо: счет в долларах — серым сумма в рублях по курсу, баланс пересчитан", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const balance = page.locator(".home-screen .period-plate-sums > *").first();
  const before = (await balance.textContent()) ?? "";
  await page.getByRole("button", { name: "Добавить счет" }).first().click();
  await page.getByPlaceholder("Введите название").fill("Доллары");
  await page.getByRole("button", { name: /Валюта/ }).click();
  await page.getByRole("radio", { name: /Доллар США/ }).click();
  await page.locator(".item-editor-amount").fill("56,94");
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  // Демо-курс 82,5 ₽ за доллар: 56,94 $ — 4 698 ₽ серым под суммой, центы видны
  const tile = page.locator(".finance-tile", { hasText: "Доллары" });
  await expect(tile.locator(".tile-value")).toHaveText(/56,94\s\$/);
  await expect(tile.locator(".tile-budget")).toHaveText(/4\s698\s₽/);
  await expect(balance).not.toHaveText(before);
  // Строка «Без пересчета» больше не нужна
  await expect(page.getByText(/Без пересчета/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("демо: лента — свайп влево, корзина и «Отменить»", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Лента" }).click();
  // Лента рисует только дни у экрана (virtual.ts): после удаления снизу
  // подтягивается следующий день, поэтому считаем строки первых двух дней
  const rows = page.locator(".feed-days > .feed-day-slot:nth-child(-n+2) .feed-operation");
  const count = await rows.count();
  const touch = await touches(page);
  // Вторая строка — кафе без повтора
  const row = await rows.nth(1).boundingBox();
  await touch.swipe({ x: row!.x + row!.width - 40, y: row!.y + 30 }, { x: row!.x + row!.width - 160, y: row!.y + 32 });
  await page.getByRole("button", { name: "Удалить операцию" }).click();
  await expect(page.getByRole("status")).toContainText("Операция удалена");
  // Сообщение — белый островок со значком слева
  await expect(page.locator(".toast .toast-icon svg")).toBeVisible();
  await expect(rows).toHaveCount(count - 1);
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(rows).toHaveCount(count);
  // Операция с повтором — сначала вопрос
  const first = await rows.first().boundingBox();
  await touch.swipe({ x: first!.x + first!.width - 40, y: first!.y + 30 }, { x: first!.x + first!.width - 160, y: first!.y + 32 });
  await page.getByRole("button", { name: "Удалить операцию" }).click();
  await expect(page.getByRole("button", { name: "Удалить только повтор" })).toBeVisible();
  await page.getByRole("button", { name: "Отмена" }).click();
  await expect(rows).toHaveCount(count);
  // Дотянули почти до края — удаление сразу, ряд схлопывается
  const second = await rows.nth(1).boundingBox();
  await touch.swipe({ x: second!.x + second!.width - 20, y: second!.y + 30 }, { x: second!.x + 20, y: second!.y + 32 });
  await expect(page.getByRole("status")).toContainText("Операция удалена");
  await expect(rows).toHaveCount(count - 1);
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(rows).toHaveCount(count);
  expect(errors).toEqual([]);
});

test("демо: «Настройки» → «Метки» — переименовать, свайп удаляет, «Отменить» возвращает", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  // Метка на операцию — из окна операции
  await nav.getByRole("button", { name: "Лента" }).click();
  await page.locator(".feed-days > .feed-day-slot:first-child .feed-operation").nth(1).click();
  await page.getByRole("button", { name: "Добавить метку" }).click();
  const find = page.getByPlaceholder("Найти или создать метку");
  await find.fill("Отпуск");
  await find.press("Enter");
  await page.getByRole("button", { name: "Готово" }).click();
  await page.locator(".op-add").click();

  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.getByRole("button", { name: /^Метки/ }).click();
  const rows = page.locator(".tg-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Отпуск");
  await expect(rows.first()).toContainText("1");
  // Новая метка — подгруппа статьи операции
  const caption = page.locator(".st-cap");
  await expect(caption).toHaveCount(1);
  await expect(caption).not.toHaveText("Общие");
  const owner = (await caption.textContent()) ?? "";

  // Статистика: статья раскрывается по меткам
  await page.getByRole("button", { name: "Назад" }).click();
  await nav.getByRole("button", { name: "Статистика" }).click();
  const seg = page.getByRole("radiogroup", { name: "Что показать" });
  if (!(await page.getByRole("button", { name: `${owner}: по меткам` }).count()))
    await seg.getByRole("radio").nth(1).click();
  await page.getByRole("button", { name: `${owner}: по меткам` }).click();
  await expect(page.locator(".stats-tags")).toContainText("Отпуск");
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.getByRole("button", { name: /^Метки/ }).click();

  // Переименовать и сделать общей: операция та же, имя новое
  await rows.first().click();
  await page.getByRole("textbox").last().fill("Поездка");
  // Список статей — свое окно снизу: текущая отмечена, поиск по названию
  const field = page.locator(".pick-field");
  await expect(field).toHaveText(owner);
  await field.click();
  const list = page.getByRole("dialog", { name: "Статья" });
  await expect(list.locator('[aria-pressed="true"]')).toHaveText(owner);
  await list.getByRole("textbox").fill("продук");
  await expect(list.locator(".op-pick-list button")).toHaveText(["Продукты"]);
  // Escape закрывает список, а окно метки с новым именем остается
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox").last()).toHaveValue("Поездка");
  await field.click();
  await list.getByRole("button", { name: "Общая, у всех статей" }).click();
  await expect(field).toHaveText("Общая, у всех статей");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(rows.first()).toContainText("Поездка");
  await expect(caption).toHaveText("Общие");

  // Свайп влево — удалить: метка снята, операция осталась
  const box = await rows.first().boundingBox();
  const touch = await touches(page);
  await touch.swipe({ x: box!.x + box!.width - 40, y: box!.y + 25 }, { x: box!.x + box!.width - 160, y: box!.y + 27 });
  await page.getByRole("button", { name: "Удалить метку «Поездка»" }).click();
  await expect(page.getByRole("status")).toContainText("Метка снята с 1 операции");
  await expect(rows).toHaveCount(0);
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Поездка");

  // Из окна метки — тоже удаление
  await rows.first().click();
  await expect(page.getByText("Снимется с 1 операции, сама операция останется")).toBeVisible();
  await page.getByRole("button", { name: /^Удалить метку/ }).click();
  await expect(rows).toHaveCount(0);
  await page.getByRole("button", { name: "Назад" }).click();
  await nav.getByRole("button", { name: "Лента" }).click();
  await expect(page.locator(".feed-days > .feed-day-slot:first-child .feed-operation")).not.toHaveCount(0);
  expect(errors).toEqual([]);
});

test("демо: после операции лента помнит поиск, отбор и место", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await nav.getByRole("button", { name: "Лента" }).click();
  const search = page.getByRole("textbox", { name: "Поиск и фильтр" });
  const panel = page.getByRole("dialog", { name: "Поиск и фильтр" });
  const scroll = () => page.evaluate(() => document.getElementById("root")!.scrollTop);

  // Год, «карта», расходы от 100 ₽ — и вниз по ленте
  await page.locator(".period-plate-title").click();
  await page.getByRole("radio", { name: /^Год/ }).click();
  await search.fill("карта");
  await panel.getByRole("radio", { name: "Расходы" }).click();
  await panel.getByRole("textbox", { name: "Сумма от" }).fill("100");
  await panel.getByRole("button", { name: /^Показать/ }).click();
  const title = await page.locator(".period-plate-title").textContent();
  await page.evaluate(() => document.getElementById("root")!.scrollTo(0, 4000));
  await expect.poll(scroll).toBe(4000);

  const seen = page.locator(".feed-swipe .feed-operation");
  const openVisible = async () => {
    const index = await seen.evaluateAll((rows) => rows.findIndex((row) => row.getBoundingClientRect().top > 250));
    await seen.nth(index).click();
    await expect(page.getByText("Изменить расход")).toBeVisible();
  };
  const same = async () => {
    await expect(search).toHaveValue("карта");
    await expect(page.locator(".period-plate-title")).toHaveText(title!);
    await expect.poll(async () => Math.abs((await scroll()) - 4000)).toBeLessThan(3);
  };
  await openVisible();
  await page.getByRole("button", { name: "Отмена" }).click();
  await same();
  await search.click();
  await expect(panel.getByRole("radio", { name: "Расходы" })).toBeChecked();
  await expect(panel.getByRole("textbox", { name: "Сумма от" })).toHaveValue("100");
  await panel.getByRole("button", { name: /^Показать/ }).click();

  // Сохранили — тоже на прежнем месте
  await openVisible();
  await page.locator(".op-add").click();
  await expect(page.getByText("Изменить расход")).toBeHidden();
  await same();

  // Новый вход в ленту — с чистого листа
  await nav.getByRole("button", { name: "Лента" }).click();
  await expect(search).toHaveValue("");
  await expect.poll(scroll).toBe(0);

  // Операцию прошлого месяца перенесли на сегодня — период остается выбранным
  await page.locator(".period-plate-title").click();
  await page.getByRole("radio", { name: /^Месяц/ }).click();
  await page.locator(".period-plate-row button").first().click();
  const october = await page.locator(".period-plate-title").textContent();
  expect(october).toContain("Октябрь");
  await seen.first().click();
  await page.locator(".op-dates button").nth(1).click();
  await page.locator(".op-add").click();
  await expect(page.locator(".op-add")).toBeHidden();
  await expect(page.locator(".period-plate-title")).toHaveText(october!);
  expect(errors).toEqual([]);
});

test("демо: заметки нет в строке ленты, но поиск ее находит", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Лента" }).click();
  const rows = page.locator(".feed-swipe .feed-operation");
  await rows.first().click();
  await page.getByRole("button", { name: "Заметка" }).click();
  await page.locator(".op-note textarea").fill("синяя папка на верхней полке");
  await page.getByRole("button", { name: "Готово" }).click();
  await page.locator(".op-add").click();
  await page.getByRole("textbox", { name: "Поиск и фильтр" }).fill("синяя папка");
  await page.getByRole("button", { name: /^Показать/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).not.toContainText("папка");
});

test("демо: правка меняет вид операции — расход → доход → перевод → расход", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await nav.getByRole("button", { name: "Лента" }).click();
  // Расход: строка со знаком минус
  await page.locator(".feed-operation", { hasText: "−" }).first().click();
  await expect(page.getByText("Изменить расход")).toBeVisible();
  const party = (role: string) => page.locator(".op-party").nth(role === "source" ? 0 : 1);

  // Откуда — источник дохода: куда само становится счетом, с которого уходили
  await party("source").click();
  await page.locator(".op-pick-list section", { hasText: "Источник дохода" }).locator("button").first().click();
  await expect(page.getByText("Изменить доход")).toBeVisible();

  // Откуда — счет: перевод между счетами
  await party("source").click();
  await page.locator(".op-pick-list section", { hasText: "Со счета" }).locator("button").nth(1).click();
  await expect(page.getByText("Изменить перевод")).toBeVisible();

  // Куда — расход: снова расход. У перевода сверху счета, расходы ниже
  await party("target").click();
  await page.locator(".op-pick-list section").last().locator("button").first().click();
  await expect(page.getByText("Изменить расход")).toBeVisible();
  await page.locator(".op-add").click();
  // Магазин помощник знает: статья другая — спрашивает, куда дальше
  await page.getByRole("button", { name: /^Только эту/ }).click();
  await expect(page.getByText("Изменить расход")).toBeHidden();
  expect(errors).toEqual([]);
});

test("демо: доход на счет — «Отмена» ничего не меняет, запись с повтором — на плашке, в ленте и в «Запланировано»", async ({ page, browserName }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const plate = page.locator(".period-plate-sums");
  const before = (await plate.textContent()) ?? "";
  const salary = middle(await page.getByRole("button", { name: "Зарплата", exact: true }).boundingBox());
  const card = middle(await page.getByRole("button", { name: "Дебетовая карта", exact: true }).boundingBox());
  // В Chromium проводим пальцем через CDP. В WebKit этого протокола
  // нет, тот же перенос проверяем доступным в Playwright указателем.
  const touch = browserName === "chromium" ? await touches(page) : null;
  const transfer = async () => {
    if (touch) return touch.swipe(salary, card, 320);
    await page.mouse.move(salary.x, salary.y);
    await page.mouse.down();
    await page.waitForTimeout(320);
    await page.mouse.move(card.x, card.y, { steps: 12 });
    await page.mouse.up();
  };
  const typeAmount = async () => {
    for (const key of ["1", "2", "3", "4"]) await page.locator(".op-keys").getByRole("button", { name: key, exact: true }).click();
    await expect(page.getByRole("status", { name: "Сумма операции" })).toContainText(/1\s?234/);
  };

  // Отмена: окно закрывается, итоги прежние
  await transfer();
  await expect(page.getByText("Новый доход")).toBeVisible();
  await typeAmount();
  await page.locator(".op-cancel").click();
  await expect(page.getByText("Новый доход")).toHaveCount(0);
  await expect(plate).toHaveText(before);

  // Снова, теперь с повтором каждый месяц
  await transfer();
  await typeAmount();
  await page.getByRole("button", { name: "Повтор", exact: true }).click();
  await page.getByRole("radiogroup", { name: "Повтор" }).getByRole("radio", { name: "Месяц" }).click();
  await expect(page.getByText(/^Следующие: /)).toBeVisible();
  await page.locator(".op-repeat").getByRole("button", { name: "Готово" }).click();
  await expect(page.getByRole("button", { name: /^Повтор: / })).toBeVisible();
  await page.locator(".op-add").click();
  await expect(page.getByText("Новый доход")).toHaveCount(0);
  await expect(plate).not.toHaveText(before);

  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await nav.getByRole("button", { name: "Лента" }).click();
  await expect(page.locator(".feed-operation", { hasText: "Зарплата" }).filter({ hasText: /1\s?234/ }).first()).toBeVisible();
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Операции и напоминания/ }).first().click();
  await expect(page.locator(".settings-screen").getByText(/1\s?234/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

// Настройки → «Операции и напоминания»
const openPlans = async (page: Page) => {
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Операции и напоминания/ }).first().click();
  return page.locator(".settings-screen");
};

test("демо: «Добавить операцию» в «Запланировано» — первая запись в день повтора, сегодня ничего не списано", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const plate = page.locator(".period-plate-sums");
  const before = (await plate.textContent()) ?? "";
  const screen = await openPlans(page);
  await expect(screen.getByText(/−3\s?799/)).toBeVisible();

  await page.getByRole("button", { name: "Добавить операцию" }).click();
  await page.locator(".as-add-list button", { hasText: "Расход" }).click();
  await page.locator(".period-sheet button", { hasText: "Связь" }).first().click();
  await expect(page.locator(".op-bar h1")).toHaveText("Новый повтор");
  await expect(page.getByRole("radio", { name: "Записать операцию" })).toHaveAttribute("aria-checked", "true");
  // Каждый месяц 1-го: первая операция — 1 декабря, не сегодня
  await page.getByRole("button", { name: /^Повтор: / }).click();
  await expect(page.getByRole("radiogroup", { name: "Повтор" }).getByRole("radio", { name: "Месяц" })).toHaveAttribute("aria-checked", "true");
  await page.locator(".rp-line").first().click();
  await page.getByRole("group", { name: "Число" }).getByRole("button", { name: "1", exact: true }).click();
  await page.locator(".rp-win .period-sheet-primary").click();
  await page.locator(".op-repeat .period-sheet-primary").click();
  await expect(page.locator(".op-plan-line")).toContainText("Запишется 1 декабря в 09:00");
  for (const key of ["1", "2", "0", "0"]) await page.locator(".op-keys").getByRole("button", { name: key, exact: true }).click();
  await page.locator(".op-add").click();

  await expect(page.getByText("Запланировано. Запишется 1 декабря в 09:00")).toBeVisible();
  const row = screen.locator(".st-rec", { hasText: "Связь" });
  await expect(row).toContainText("1 декабря");
  await expect(screen.getByText(/−4\s?999/)).toBeVisible();
  // Кнопка не закрывает последнюю строку списка
  await page.evaluate(() => document.getElementById("root")!.scrollTo(0, 99999));
  const hint = await screen.locator(".st-hint").last().boundingBox();
  const button = await page.locator(".st-float").boundingBox();
  expect(hint!.y + hint!.height).toBeLessThanOrEqual(button!.y);
  // Итоги месяца прежние: запланированное не считается
  await page.getByRole("button", { name: "Назад" }).first().click();
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Главная" }).click();
  await expect(plate).toHaveText(before);
  expect(errors).toEqual([]);
});

test("демо: правка запланированного меняет будущее и не создает операцию; тумблер показывает дни в ленте с прочерками", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const plate = page.locator(".period-plate-sums");
  const before = (await plate.textContent()) ?? "";
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  // Тумблер выключен — в ленте запланированного нет
  await nav.getByRole("button", { name: "Лента" }).click();
  await expect(page.locator(".feed-operation").first()).toBeVisible();
  await expect(page.getByText(/^Запланировано · /)).toHaveCount(0);

  const screen = await openPlans(page);
  await screen.locator(".st-rec", { hasText: "Спорт" }).click();
  await expect(page.locator(".op-bar h1")).toHaveText("Изменить повтор");
  // Стало напоминанием — строка ушла в соседний список
  await page.getByRole("radio", { name: "Напомнить мне" }).click();
  await expect(page.locator(".op-plan-line")).toContainText("Напомним 22 декабря");
  await page.locator(".op-add").click();
  await expect(page.getByText(/^Сохранено\. Напомним 22 декабря/)).toBeVisible();
  await page.getByRole("radio", { name: "Напоминания" }).click();
  await expect(screen.locator(".st-rec", { hasText: "Спорт" })).toContainText("22 декабря");
  await page.getByRole("radio", { name: "Операции" }).click();
  await expect(screen.locator(".st-rec", { hasText: "Спорт" })).toHaveCount(0);

  await page.getByRole("switch", { name: /Показывать в ленте/ }).click();
  await page.getByRole("button", { name: "Назад" }).first().click();
  await nav.getByRole("button", { name: "Лента" }).click();
  const day = page.locator(".feed-day-slot", { hasText: "Запланировано · 30 ноября" });
  await expect(day).toBeVisible();
  await expect(day.getByText("—", { exact: true })).toHaveCount(4);
  // Дата верхнего блока целиком под шапкой, шаг между блоками один
  const gaps = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll(".feed-day")].slice(0, 3).map((node) => node.getBoundingClientRect());
    const header = document.querySelector(".feed-header")!.getBoundingClientRect();
    const pill = document.querySelector(".feed-day h2")!.getBoundingClientRect();
    return { pill: pill.top - header.bottom, steps: boxes.slice(1).map((box, index) => Math.round(box.top - boxes[index]!.bottom)) };
  });
  expect(gaps.pill).toBeGreaterThanOrEqual(0);
  expect(new Set(gaps.steps).size).toBe(1);
  await nav.getByRole("button", { name: "Главная" }).click();
  await expect(plate).toHaveText(before);
  expect(errors).toEqual([]);
});

test("демо: напоминание на сегодня — «Записать», «Пропустить»; платеж по кредиту делится на проценты и долг", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  const screen = await openPlans(page);
  await page.getByRole("radio", { name: "Напоминания" }).click();
  // День платежа по кредиту — сегодня
  await screen.locator(".st-rec", { hasText: "Платеж по кредиту" }).click();
  await page.getByRole("button", { name: /День платежа/ }).click();
  await page.getByRole("radio", { name: "25", exact: true }).click();
  await page.getByRole("button", { name: "Сохранить" }).click();
  // И разовое напоминание без суммы
  await page.getByRole("button", { name: "Добавить напоминание" }).click();
  await page.locator(".as-add-list button", { hasText: "Расход" }).click();
  await page.locator(".period-sheet button", { hasText: "Связь" }).first().click();
  await page.getByRole("button", { name: /^Повтор: / }).click();
  await page.getByRole("radio", { name: "Нет" }).click();
  await page.locator(".op-repeat .period-sheet-primary").click();
  await page.locator(".op-add").click();
  await expect(screen.locator(".st-rec", { hasText: "Связь" })).toContainText("Без суммы");

  await page.getByRole("button", { name: "Назад" }).first().click();
  await nav.getByRole("button", { name: "Лента" }).click();
  const cards = page.locator(".feed-remind");
  await expect(cards).toHaveCount(2);
  await cards.filter({ hasText: "Связь" }).getByRole("button", { name: "Пропустить" }).click();
  await expect(page.getByText("Пропущено")).toBeVisible();
  await expect(cards).toHaveCount(1);

  // Точные проценты из банка — долг пересчитался сам
  await cards.getByRole("button", { name: "Записать" }).click();
  const dialog = page.getByRole("dialog", { name: "Платеж по кредиту" });
  const sums = dialog.locator(".pay-sum input");
  await sums.nth(1).fill("4200");
  await expect(sums.nth(2)).toHaveValue(/^7\s?800$/);
  await dialog.getByRole("button", { name: "Записать" }).click();
  await expect(cards).toHaveCount(0);
  await expect(page.locator(".feed-operation", { hasText: "Проценты по кредиту" }).first()).toContainText(/4\s?200/);
  await expect(page.locator(".feed-operation", { hasText: "Перевод между счетами" }).first()).toContainText(/7\s?800/);
  expect(errors).toEqual([]);
});

test("демо: «Имя и логин» — в профиле с паролем для логина, у участника — в «Доступ»", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator(".st-profile").click();

  // Подсказки — в строках, без плашки по нажатию; администратора удаляет только сервер
  await expect(page.locator("button.st-row", { hasText: "Код из приложения" })).toContainText("reset-2fa");
  await expect(page.getByText("Удалить аккаунт", { exact: true })).toHaveCount(0);
  await expect(page.locator(".st-hint")).toContainText("удаляется командой на сервере");

  // Свой профиль: новый логин просит пароль, неверный формат — подсказка, «Сохранить» выключена
  await page.locator("button.st-row", { hasText: "Имя и логин" }).click();
  const own = page.getByRole("dialog", { name: "Имя и логин" });
  await expect(own.getByLabel("Текущий пароль — чтобы сменить логин")).toHaveCount(0);
  await own.getByLabel("Логин", { exact: true }).fill("r");
  await expect(own.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await own.getByLabel("Логин", { exact: true }).fill("roman.b");
  await expect(own.getByLabel("Текущий пароль — чтобы сменить логин")).toBeVisible();
  await expect(own).toContainText("Сеансы не завершаются");
  await own.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("В демо имя и логин не меняются")).toBeVisible();

  // Участник: занятый логин — ошибка; новые имя и логин — в списке и сообщение
  await page.locator("button.st-row", { hasText: "Доступ" }).click();
  await page.locator("button.st-member", { hasText: "maria" }).click();
  await page.locator("button.st-row", { hasText: "Имя и логин" }).click();
  const member = page.getByRole("dialog", { name: "Имя и логин" });
  await expect(member).toContainText("сообщите ему новый");
  await member.getByLabel("Логин", { exact: true }).fill("dmitry");
  await expect(member).toContainText("Такой логин уже есть");
  await expect(member.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await member.getByLabel("Имя", { exact: true }).fill("Маша");
  await member.getByLabel("Логин", { exact: true }).fill("Masha");
  await member.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Новый логин masha — сообщите участнику")).toBeVisible();
  await expect(page.locator("button.st-member", { hasText: "masha" })).toContainText("Маша");
  expect(errors).toEqual([]);
});

test("демо: «Помощь» — показ на экране по шагам, экран под ним не нажимается, «Готово» — обратно в «Помощь»", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощь/ }).first().click();

  // Запись операции: три шага на главной
  await page.locator(".help-screen button.st-row", { hasText: "Записать доход, расход, перевод" }).click();
  const bubble = page.locator(".tour-bubble");
  await expect(page.getByRole("dialog", { name: "Записать доход" })).toBeVisible();
  await expect(bubble).toContainText("1 из 3");
  await expect(page.locator(".tour-hole")).toBeVisible();
  // Нажатие мимо подсказки не доходит до экрана
  await page.mouse.click(200, 400);
  await expect(page.locator(".op-keys")).toHaveCount(0);
  await bubble.getByRole("button", { name: "Далее" }).click();
  await expect(page.getByRole("dialog", { name: "Записать расход" })).toBeVisible();
  await bubble.getByRole("button", { name: "Далее" }).click();
  await expect(page.getByRole("dialog", { name: "Перевод между счетами" })).toContainText("3 из 3");
  await bubble.getByRole("button", { name: "Готово" }).click();
  await expect(page.locator(".tour")).toHaveCount(0);
  await expect(page.locator(".help-screen")).toBeVisible();

  // Папки главной: подсвечена вкладка «Доходы», папки — все в ряд
  await page.locator(".help-screen button.st-row", { hasText: "Папки главной" }).click();
  await expect(page.getByRole("dialog", { name: "Папки" })).toBeVisible();
  await expect(page.locator(".fold-line")).toHaveCount(0);
  await bubble.getByRole("button", { name: "Готово" }).click();
  await expect(page.locator(".help-screen")).toBeVisible();

  // Лента: смахнуть строку, «Закрыть» — тоже обратно; Escape закрывает
  await page.locator(".help-screen button.st-row", { hasText: "Удалить операцию" }).click();
  await expect(page.getByRole("dialog", { name: "Удалить операцию" })).toBeVisible();
  await expect(page.locator(".feed-screen, .feed-header").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tour")).toHaveCount(0);
  await expect(page.locator(".help-screen")).toBeVisible();

  // Повторы — шаги в окне и «Открыть»
  await page.locator(".help-screen button.st-row", { hasText: "Повторы и напоминания" }).click();
  await expect(page.locator(".help-steps li")).toHaveCount(2);
  await page.getByRole("button", { name: "Открыть", exact: true }).click();
  await expect(page.getByRole("button", { name: "Добавить операцию" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("демо: при первом входе показ на главной и в ленте — один раз", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => {
    sessionStorage.setItem("evercoin-demo", "1");
    // Новое устройство: ничего не показано (без записи тесты показ не видят)
    if (!sessionStorage.getItem("tips-init")) {
      localStorage.setItem("evercoin-tips", "[]");
      sessionStorage.setItem("tips-init", "1");
    }
  });
  await page.goto("/");
  const bubble = page.locator(".tour-bubble");
  await expect(page.getByRole("dialog", { name: "Записать доход" })).toBeVisible({ timeout: 10_000 });
  await expect(bubble).toContainText("1 из 6");
  await bubble.getByRole("button", { name: "Закрыть" }).click();
  await expect(page.locator(".tour")).toHaveCount(0);

  // Лента — свой показ, тоже один раз
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await nav.getByRole("button", { name: "Лента" }).click();
  await expect(page.getByRole("dialog", { name: "Поиск и фильтр" })).toBeVisible();
  await bubble.getByRole("button", { name: "Далее" }).click();
  await bubble.getByRole("button", { name: "Готово" }).click();
  await expect(page.locator(".tour")).toHaveCount(0);

  // После перезапуска показа нет
  await page.reload();
  await expect(nav.getByRole("button", { name: "Главная" })).toBeVisible();
  await page.waitForTimeout(4500);
  await expect(page.locator(".tour")).toHaveCount(0);
  await nav.getByRole("button", { name: "Лента" }).click();
  await page.waitForTimeout(800);
  await expect(page.locator(".tour")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("демо: поле помощника растет вверх с текстом, последнее сообщение остается над ним, Enter отправляет", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  await page.locator(".bottom-nav-assistant").click();
  const cancel = page.locator(".as-rec-cancel");
  if (await cancel.isVisible()) await cancel.click();
  const box = page.locator(".as-field");
  const area = box.locator("textarea");
  const low = (await box.boundingBox())!;
  await area.fill("Купил продукты, заправил машину и заехал в аптеку. ".repeat(5));
  const high = (await box.boundingBox())!;
  expect(high.height).toBeGreaterThan(low.height + 60);
  expect(Math.round(high.y + high.height)).toBe(Math.round(low.y + low.height));
  await expect.poll(async () => {
    const last = (await page.locator(".as-bot").last().boundingBox())!;
    return last.y + last.height <= (await box.boundingBox())!.y;
  }).toBe(true);
  await area.fill("кофе 320");
  await area.press("Enter");
  await expect(page.locator(".as-me").last()).toContainText("кофе 320");
  expect(Math.round((await box.boundingBox())!.height)).toBe(Math.round(low.height));
  expect(errors).toEqual([]);
});

test("демо: помощник записывает расход по фразе, «Изменить» открывает операцию", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  // К помощнику — из «Помощи», чтобы не начать запись голоса
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощь/ }).first().click();
  await page.getByRole("button", { name: "Открыть помощника" }).click();
  // SMS банка и что записал помощник — одна карточка
  await expect(page.locator(".as-bot", { hasText: "Записал расход из SMS" }).locator(".as-sms")).toContainText("PRODUKTY U DOMA");
  const field = page.getByRole("textbox", { name: "Сообщение помощнику" });
  // В демо-переписке уже есть записанные операции: ждем новую карточку
  const edits = page.getByRole("button", { name: "Изменить", exact: true });
  const count = await edits.count();
  await field.fill("Аптека 870 с карты");
  await field.press("Enter");
  await expect(edits).toHaveCount(count + 1);
  await edits.nth(count).click();
  // Окно операции с записанной суммой: правка, а не новая операция
  await expect(page.getByRole("heading", { name: "Изменить расход" })).toBeVisible();
  await expect(page.getByRole("status", { name: "Сумма операции" })).toContainText("870");
  await page.locator(".op-cancel").click();

  // «Отмена» на вопрос закрывает его: ничего не записано и не удалено
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощь/ }).first().click();
  await page.getByRole("button", { name: "Открыть помощника" }).click();
  await field.fill("Потратил 400");
  await field.press("Enter");
  await expect(page.getByText("Уточняю").last()).toBeVisible();
  await field.fill("Отмена");
  await field.press("Enter");
  const last = page.locator(".as-card").last();
  await expect(last).toContainText("Отменено");
  await expect(last).toContainText("Ничего не изменилось");
  await expect(edits).toHaveCount(count + 1);

  // Доли: итог один раз, сумма под полосой, ничего не вылезает из карточки
  await field.fill("На что ушло больше всего?");
  await field.press("Enter");
  const rank = page.locator(".as-card").last().locator(".as-rank");
  await expect(rank.locator(".as-rank-row").first()).toBeVisible();
  await expect(page.locator(".as-card").last().locator(".as-card-title")).toHaveCount(0);
  const spill = await rank.evaluate((node) => {
    const right = node.getBoundingClientRect().right;
    return [...node.querySelectorAll("b, span, small")].filter((child) => child.getBoundingClientRect().right > right + 0.6).length;
  });
  expect(spill).toBe(0);
  expect(errors).toEqual([]);
});

test("демо: перевод между валютами — суммы рядом и не наезжают, «Зачислено» по курсу, можно исправить", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await page.getByRole("button", { name: "Добавить счет" }).first().click();
  await page.getByPlaceholder("Введите название").fill("Доллары");
  await page.getByRole("button", { name: /Валюта/ }).click();
  await page.getByRole("radio", { name: /Доллар США/ }).click();
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator(".st-scroll").getByRole("button", { name: /^Помощник/ }).click();
  await page.getByRole("radio", { name: /^Добавить/ }).click();
  await page.getByRole("button", { name: "Назад" }).click();
  await nav.getByRole("button", { name: "Добавить операцию" }).click();
  await page.getByRole("button", { name: /^Перевод/ }).click();
  await page.getByRole("button", { name: /^Доллары/ }).last().click();

  const press = async (keys: string) => {
    for (const key of keys) await page.getByRole("button", { name: key, exact: true }).click();
  };
  const spent = page.getByRole("status", { name: "Списано" });
  const got = page.getByRole("status", { name: "Зачислено" });
  await press("8250");
  await expect(spent).toContainText("8 250 ₽");
  await expect(got).toContainText("100 $");
  await expect(page.getByText("Курс 82,5 ₽ за 1 $")).toBeVisible();
  for (const size of [{ width: 360, height: 740 }, { width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }]) {
    await page.setViewportSize(size);
    // Высоту экрана приложение пересчитывает чуть позже смены размера окна
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
            return Math.min(
              rect(".op-fx-pair").top - rect(".op-parties").bottom,
              rect(".op-dates").top - rect(".op-fx > small").bottom,
              innerHeight - rect(".op-actions").bottom,
            );
          }),
        { message: `${size.width}×${size.height}` },
      )
      .toBeGreaterThanOrEqual(0);
  }
  // Банк зачислил другую сумму: первая цифра заменяет сумму по курсу
  await got.click();
  await press("99");
  await expect(got).toContainText("99 $");
  await spent.click();
  await press("0");
  await expect(spent).toContainText("82 500 ₽");
  await expect(got).toContainText("99 $");
  expect(errors).toEqual([]);
});

test("демо: поиск по переписке, отбор SMS и период; запись со второго нажатия", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  // «Запись с первого нажатия» выключена: первое нажатие — только чат
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощник/ }).first().click();
  const toggle = page.getByRole("switch", { name: /Запись с первого нажатия/ });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(toggle).toContainText("запись — со второго");
  // «Спрашивать подтверждение»: переключатель на каждое действие помощника
  const confirm = page.getByRole("group", { name: "Спрашивать подтверждение" });
  await expect(confirm.getByRole("switch")).toHaveCount(12);
  await expect(confirm.getByRole("switch", { name: /^Удаление операций/ })).toHaveAttribute("aria-checked", "true");
  await expect(confirm.getByRole("switch", { name: /^Удаление операций/ })).toBeDisabled();
  const record = confirm.getByRole("switch", { name: /^Запись операции/ });
  await expect(record).toHaveAttribute("aria-checked", "false");
  await record.click();
  await expect(record).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Назад" }).click();
  const mic = nav.getByRole("button", { name: "Помощник: начать запись" });
  await mic.click();
  const field = page.getByRole("textbox", { name: "Сообщение помощнику" });
  await expect(field).toBeVisible();
  await expect(page.locator(".as-rec")).toHaveCount(0);
  await mic.click();
  await expect(page.locator(".as-rec")).toBeVisible();
  await page.locator(".as-rec-cancel").click();
  await expect(field).toBeVisible();

  // Поле ввода висит без подложки: под ним видна переписка
  const dock = await page.locator(".as-dock").evaluate((node) => getComputedStyle(node).backgroundImage + getComputedStyle(node).backgroundColor);
  expect(dock).toBe("nonergba(0, 0, 0, 0)");

  // Поиск: SMS вместе с ответом, поля ввода нет
  const find = page.getByRole("searchbox", { name: "Поиск по переписке" });
  await find.fill("produkty u doma");
  await expect(page.locator(".as-sms")).toHaveCount(1);
  await expect(page.getByText("Записал расход из SMS")).toBeVisible();
  await expect(page.locator(".as-me")).toHaveCount(0);
  await expect(page.locator(".as-dock")).toHaveCount(0);
  // Вид сообщений: только SMS банка и ответы по ним
  await page.getByRole("button", { name: "Очистить поиск" }).click();
  await page.getByRole("radio", { name: "SMS" }).click();
  await page.getByRole("button", { name: "Показать", exact: true }).click();
  await expect(page.locator(".as-sms")).toHaveCount(2);
  await expect(page.locator(".as-me")).toHaveCount(0);
  await page.getByRole("button", { name: "Убрать отбор «SMS»" }).click();
  await expect(page.locator(".as-me").first()).toBeVisible();
  // Свой период: в январе 2020 переписки нет
  await page.getByRole("button", { name: "Период переписки" }).click();
  await page.getByRole("textbox", { name: "Начало периода" }).fill("01.01.2020");
  await page.getByRole("textbox", { name: "Конец периода" }).fill("31.01.2020");
  await page.locator(".period-sheet-primary").click();
  await expect(page.getByText("Ничего не нашлось")).toBeVisible();
  await page.getByRole("button", { name: /^Убрать период/ }).click();
  await expect(field).toBeVisible();
  await expect(page.locator(".as-sms")).toHaveCount(2);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test("демо: код-пароль закрывает приложение при открытии и при возврате", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  const digits = async (code: string) => {
    for (const digit of code) await page.getByRole("button", { name: digit, exact: true }).click();
  };
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator(".st-row", { hasText: "Код-пароль" }).click();
  await page.getByRole("button", { name: "Задать код-пароль" }).click();
  await digits("2468");
  await expect(page.getByText("Повторите код")).toBeVisible();
  await digits("2468");
  await expect(page.getByText("Код-пароль включен")).toBeVisible();

  // При открытии — экран блокировки, неверный код не пускает
  await page.reload();
  await expect(page.getByRole("region", { name: "Код-пароль" })).toBeVisible();
  await expect(nav).toHaveCount(0);
  await digits("1111");
  await expect(page.getByRole("alert")).toContainText("Неверный код");
  await digits("2468");
  await expect(nav).toBeVisible();

  // «3 минуты без кода» выключены — блокировка сразу после ухода из приложения
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator(".st-row", { hasText: "Код-пароль" }).click();
  await page.getByRole("switch", { name: /3 минуты без кода/ }).click();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("region", { name: "Код-пароль" })).toBeVisible();

  // «Забыли код?» в демо сбрасывает код, данные остаются
  await page.getByRole("button", { name: /Забыли код/ }).click();
  await expect(page.getByText("Код-пароль не задан")).toBeVisible();
  expect(errors).toEqual([]);
});

// Дальше — только на стенде с сервером (EVERCOIN_E2E_URL): vite preview API не отдает
const stand = Boolean(process.env.EVERCOIN_E2E_URL);

test("без входа — экран входа, «Посмотреть демо» открывает демо", async ({ page }) => {
  test.skip(!stand, "нужен стенд с сервером");
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Вход в Evercoin" })).toBeVisible();
  await page.getByRole("button", { name: "Посмотреть демо" }).click();
  await expect(page.getByRole("navigation", { name: "Основное меню" })).toBeVisible();
  await page.getByRole("navigation").getByRole("button", { name: "Настройки" }).click();
  await page.getByRole("button", { name: "Выйти из демо" }).click();
  await expect(page.getByRole("heading", { name: "Вход в Evercoin" })).toBeVisible();
  expect(errors).toEqual([]);
});

const login = process.env.EVERCOIN_E2E_LOGIN;
const password = process.env.EVERCOIN_E2E_PASSWORD;

async function signIn(page: Page) {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/");
  await page.getByLabel("Логин").fill(login!);
  await page.getByLabel("Пароль").fill(password!);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByRole("navigation", { name: "Основное меню" })).toBeVisible();
}

test("вход участника: учет с сервера, лента, выход", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  await signIn(page);

  // Строки, которые завел deploy/smoke.mjs: счет «Карта» и расход «Продукты»
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await expect(nav).toBeVisible();
  await expect(page.getByText("Карта").first()).toBeVisible();
  await nav.getByRole("button", { name: "Лента" }).click();
  await expect(page.getByText("Продукты").first()).toBeVisible();

  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.getByRole("button", { name: new RegExp(login!) }).first().click();
  await page.getByRole("button", { name: "Выйти из аккаунта" }).click();
  await expect(page.getByRole("heading", { name: "Вход в Evercoin" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("операция из окна «Добавить» записывается на сервер и остается после перезагрузки", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  await signIn(page);
  const nav = page.getByRole("navigation", { name: "Основное меню" });

  // Настройки → Помощник → в центре меню «Добавить»
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator(".st-scroll").getByRole("button", { name: /^Помощник/ }).click();
  await page.getByRole("radio", { name: /^Добавить/ }).click();
  await page.getByRole("button", { name: "Назад" }).click();

  await nav.getByRole("button", { name: "Добавить операцию" }).click();
  await page.getByRole("button", { name: /^Расход/ }).click();
  await page.getByRole("button", { name: /^Продукты/ }).click();
  for (const digit of ["7", "7", "7"]) await page.getByRole("button", { name: digit, exact: true }).click();
  await page.locator(".op-add").click();
  await expect(page.getByRole("status").filter({ hasText: "Операция записана" })).toBeVisible();

  // После перезагрузки: сессия та же, операция и настройка — с сервера
  await page.reload();
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("button", { name: "Добавить операцию" })).toBeVisible();
  const [book] = await (await page.request.get("/api/v1/books")).json();
  const list = await (await page.request.get(`/api/v1/books/${book.id}/operations?kind=expense`)).json();
  expect(list.operations).toContainEqual(expect.objectContaining({ amount: 77_700, origin: "manual" }));
  expect(errors).toEqual([]);
});

// Демо с архивом: счет с остатком и пустой, в чате — карточки с полосой и архивом
async function demoWithArchive(page: Page) {
  const key = "evercoin-screenshot-mockup-v9";
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/?open=assistant");
  await page.getByPlaceholder("Напишите сообщение").fill("Сколько на карте?");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect.poll(() => page.evaluate((name) => localStorage.getItem(name)?.includes("Сколько на карте?") ?? false, key)).toBe(true);
  await page.evaluate((name) => {
    const state = JSON.parse(localStorage.getItem(name)!);
    const account = (id: string, title: string) => ({ id, name: title, icon: "card", kind: "account", budget: 0, opening: 0, included: true, goal: false, archived: true });
    state.items.push(account("old-left", "Старая карта"), account("old-empty", "Копилка на отпуск"));
    const move = (id: string, sourceId: string, targetId: string, amount: number, date: string) => ({ id, sourceId, targetId, amount, date, note: "", tags: [], repeat: null });
    state.entries.push(
      move("ar1", "card", "old-left", 200_000, "2026-11-03"),
      move("ar2", "old-left", "food", 80_000, "2026-11-12"),
      move("ar3", "card", "old-empty", 50_000, "2026-08-02"),
      move("ar4", "old-empty", "card", 50_000, "2026-08-02"),
    );
    const date = state.chat.at(-1).date;
    const bot = (id: string, card: object) => ({ id, who: "bot", date, time: "14:00", card });
    state.chat.push(
      bot("left", {
        total: { label: "Осталось по планам · ноябрь", value: "21 300 ₽" },
        note: "6 дней с сегодня · по 3 550 ₽ в день",
        rows: [{ item: "cafe", name: "Кафе и рестораны", sub: "9 800 из 8 000 ₽", sum: "−1 800 ₽", tone: "minus", bar: 0.5, over: true }],
      }),
      bot("arch", { title: "В архиве · 2 счета", rows: [{ item: "old-left", name: "Старая карта", sum: "1 200 ₽" }], open: { to: "archive", kind: "account" } }),
    );
    localStorage.setItem(name, JSON.stringify(state));
  }, key);
  await page.goto("/?open=assistant");
}

test("карточка помощника: сумма справа вверху, полоса во всю ширину строки; «Открыть архив» и обратно", async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await demoWithArchive(page);
  const card = page.locator(".as-card", { hasText: "Осталось по планам" });
  const box = async (selector: string) => (await card.locator(selector).first().boundingBox())!;
  const [total, label, sum] = [await box(".as-total"), await box(".as-total span"), await box(".as-total b")];
  // Подпись в две строки, сумма — в правом верхнем углу
  expect(label.height).toBeGreaterThan(sum.height * 1.3);
  expect(Math.abs(sum.x + sum.width - (total.x + total.width))).toBeLessThan(1);
  expect(sum.y - total.y).toBeLessThan(6);
  expect(label.x + label.width).toBeLessThanOrEqual(sum.x);
  const [row, bar, value] = [await box(".as-op"), await box(".as-row-bar"), await box(".as-op-sum")];
  expect(Math.abs(bar.width - row.width)).toBeLessThan(1);
  expect(bar.y).toBeGreaterThan(value.y + value.height - 1);

  await page.getByRole("button", { name: "Открыть архив" }).click();
  await expect(page.getByRole("heading", { name: "Архив", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Назад" }).click();
  await expect(card).toBeVisible();
  expect(errors).toEqual([]);
});

test("архив: вход с главной, остаток обнуляется, операции в ленте, счет возвращается", async ({ page }) => {
  const errors = watchErrors(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await demoWithArchive(page);
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await nav.getByRole("button", { name: "Главная" }).click();
  await expect(page.locator(".ar-home")).toHaveCount(0);
  await page.locator(".account-band .band-tab-button").click();
  await page.getByRole("button", { name: /^В архиве 2 счета/ }).click();

  await expect(page.getByRole("radio", { name: "Счета 2" })).toBeChecked();
  await expect(page.getByText("Входят в баланс: +1 200 ₽")).toBeVisible();
  const left = page.getByRole("button", { name: /^Старая карта/ });
  await expect(left).toContainText("2 операции · последняя 12 ноября");

  // Обнулить: перенос на свой счет, счет остается в архиве
  await left.click();
  const sheet = page.getByRole("dialog", { name: "Счет в архиве" });
  await expect(sheet).toContainText("3 – 12 ноября 2026");
  await sheet.getByRole("button", { name: /^Обнулить остаток/ }).click();
  const where = page.getByRole("dialog", { name: "Куда перенести остаток" });
  await expect(where).toContainText("счет останется в архиве");
  await where.getByRole("button", { name: /^Дебетовая карта/ }).click();
  await expect(page.getByRole("status")).toContainText("Остаток перенесен, счет в архиве пустой");
  await expect(page.getByText("Входят в баланс")).toHaveCount(0);
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(page.getByText("Входят в баланс: +1 200 ₽")).toBeVisible();

  // Операции счета в ленте; удалили — сразу видно новый остаток в архиве
  await left.click();
  await sheet.getByRole("button", { name: /^Показать операции/ }).click();
  const rows = page.locator(".feed-swipe");
  await expect(rows).toHaveCount(2);
  await rows.first().locator(".feed-swipe-delete").dispatchEvent("click");
  await expect(page.getByRole("status")).toContainText("Удалено. На счете «Старая карта» в архиве теперь 2 000 ₽");
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(rows).toHaveCount(2);

  // Из настроек — тот же экран; счет снова среди плиток
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.getByRole("button", { name: /^Архив/ }).click();
  await page.getByRole("button", { name: /^Копилка на отпуск/ }).click();
  await sheet.getByRole("button", { name: /^Вернуть на главную/ }).click();
  await expect(page.getByRole("radio", { name: "Счета 1" })).toBeChecked();
  await page.getByRole("button", { name: "Назад" }).click();
  await nav.getByRole("button", { name: "Главная" }).click();
  await expect(page.getByRole("button", { name: "Копилка на отпуск", exact: true })).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("уведомление по SMS открывает чат, «Не записывать» в вопросе одно", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/?open=assistant");
  // Демо сохраняет переписку после первого сообщения
  await page.getByPlaceholder("Напишите сообщение").fill("Сколько на карте?");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("evercoin-screenshot-mockup-v9")?.includes("Сколько на карте?") ?? false)).toBe(true);
  // Вопрос по SMS, как его присылает сервер: отказ — уже среди вариантов
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    const date = state.chat.at(-1).date;
    state.chat.push(
      { id: "sms-77", who: "sms", date, time: "14:00", text: "MIR-0001 14:00 Покупка 88р VESNA" },
      {
        id: "sms-77-asked",
        who: "bot",
        date,
        time: "14:00",
        text: "VESNA вижу впервые. К какой статье отнести 88 ₽?",
        card: { status: "ask", options: [{ label: "Другая статья…" }, { label: "Не записывать" }] },
        action: { id: "00000000-0000-4000-8000-000000000077", kind: "ask" },
      },
    );
    localStorage.setItem(key, JSON.stringify(state));
  }, "evercoin-screenshot-mockup-v9");

  // Приложение было закрыто: уведомление открывает его по адресу
  await page.goto("/?open=assistant");
  const card = page.locator(".as-card", { hasText: "VESNA" });
  await expect(card).toBeInViewport();
  await expect(card.getByRole("button", { name: "Не записывать" })).toHaveCount(1);
  // Адрес очищен: обновление страницы в чат не уводит
  expect(new URL(page.url()).search).toBe("");
  await page.reload();
  await expect(page.locator(".home-screen")).toBeVisible();

  // Приложение было открыто: сообщение от service worker
  await page.evaluate(() =>
    navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "open", open: "assistant" } })),
  );
  await expect(card).toBeInViewport();
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Главная" }).click();

  // Сообщение не дошло до спящего приложения: осталась запись в кэше
  await page.evaluate(async () => {
    const cache = await caches.open("open-from");
    await cache.put("/open-from", new Response(JSON.stringify({ open: "assistant", at: Date.now() })));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(card).toBeInViewport();
  expect(errors).toEqual([]);
});

test("PWA: манифест, значки и service worker", async ({ page, request }) => {
  test.skip(!stand, "нужен стенд с сервером");
  const manifest = await request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBe(true);
  expect(manifest.headers()["content-type"]).toContain("application/manifest+json");
  const json = await manifest.json();
  expect(json).toMatchObject({ short_name: "Evercoin", display: "standalone", start_url: "/", scope: "/" });
  for (const icon of json.icons as { src: string }[]) expect((await request.get(icon.src)).ok(), icon.src).toBe(true);
  const sw = await request.get("/sw.js");
  expect(sw.headers()["cache-control"]).toBe("no-cache");
  expect(await sw.text()).toMatch(/const PRECACHE = \[[^\]]*"\/"[,\]]/);

  await page.goto("/");
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
});

// Копия книги уже в IndexedDB: базу не создаем раньше приложения
const bookSaved = (page: Page) =>
  page.evaluate(async () => {
    const list = await indexedDB.databases();
    if (!list.some((db) => db.name === "evercoin")) return false;
    return new Promise<boolean>((resolve) => {
      const open = indexedDB.open("evercoin");
      open.onerror = () => resolve(false);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains("offline")) return resolve(false);
        const read = db.transaction("offline").objectStore("offline").get("book");
        read.onsuccess = () => resolve(Boolean(read.result));
        read.onerror = () => resolve(false);
      };
    });
  });

test("без сети — копия учета только для просмотра, со связью — как обычно", async ({ page, context }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  await signIn(page);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  await expect.poll(() => bookSaved(page)).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".offline-bar")).toContainText("Нет связи — только просмотр");
  await expect(page.getByRole("navigation", { name: "Основное меню" })).toBeVisible();
  await expect(page.getByText("Карта").first()).toBeVisible();
  // Плашка не дает странице прокручиваться вбок
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".offline-bar")).toHaveCount(0);
});

test("уведомления: строка этого устройства; установка подсказывает путь", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  // Окно установки браузера здесь не нужно: проверяем подсказку, когда его нет
  await page.addInitScript(() =>
    window.addEventListener("beforeinstallprompt", (event) => event.stopImmediatePropagation(), true),
  );
  await signIn(page);
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator(".st-scroll").getByRole("button", { name: /^Уведомления/ }).click();
  // Headless Chromium запрещает уведомления: строка есть в любом состоянии
  await expect(page.locator(".st-row", { hasText: "Это устройство" })).toBeVisible();
  await expect(page.locator(".st-row", { hasText: "SMS банка" })).toBeVisible();
  // Время итогов выбирается тут же, на странице уведомлений
  await page.getByRole("button", { name: /^Итоги По времени/ }).click();
  const wheels = page.getByRole("dialog", { name: "Время итогов" });
  await expect(wheels).toContainText("Итоги дня, недели и месяца придут в");
  await wheels.getByRole("button", { name: "Готово" }).click();
  await expect(wheels).toHaveCount(0);
  await page.getByRole("button", { name: "Назад" }).click();

  await page.getByRole("button", { name: /^Приложение/ }).click();
  const sheet = page.getByRole("dialog", { name: "Установить приложение" });
  await sheet.getByRole("button", { name: "Установить" }).click();
  await expect(sheet).toContainText("Браузер не предложил установку");
  expect(errors).toEqual([]);
});

test("удаление аккаунта: окно с паролем, неверный пароль ничего не удаляет", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  await signIn(page);
  await page.getByRole("navigation").getByRole("button", { name: "Настройки" }).click();
  await page.getByText(`Логин ${login}`).click();
  await page.getByText("Удалить аккаунт", { exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Удалить аккаунт?" });
  await expect(sheet).toBeVisible();
  const remove = sheet.getByRole("button", { name: "Удалить" });
  await expect(remove).toBeDisabled();
  await sheet.getByLabel("Пароль для подтверждения").fill("wrong password 2026");
  await remove.click();
  await expect(page.getByText("Текущий пароль неверный")).toBeVisible();
  await sheet.getByRole("button", { name: "Отмена" }).click();
  await expect(sheet).toBeHidden();
  // Ответ 400 на неверный пароль браузер пишет в консоль — это ожидаемо
  expect(errors.filter((error) => !/status of 400/.test(error))).toEqual([]);
});

test("помощник без ключа: карточка с действиями, в настройках — подключение DeepSeek, ChatGPT, Claude и Gemini", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  await signIn(page);
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощник/ }).first().click();
  // В центре меню — помощник (другой тест мог выбрать «Добавить»)
  await page.getByRole("radio", { name: /^Помощник/ }).click();
  // deploy/smoke.mjs открыл участнику ключи администратора, но ключей у администратора нет
  await expect(page.getByText("Открыты, но администратор еще не подключил ИИ")).toBeVisible();
  await page.getByRole("button", { name: "Подключить ключ" }).click();
  await expect(page.getByRole("heading", { name: "Подключить ИИ" })).toBeVisible();
  await expect(page.getByRole("radio", { name: /DeepSeek/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: /ChatGPT/ })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Claude/ })).toBeVisible();
  await page.getByRole("radio", { name: /Gemini/ }).click();
  await expect(page.getByText(/aistudio\.google\.com/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Проверить ключ" })).toBeDisabled();
  // Назад: «Подключить ИИ» → «Помощник» → настройки, там снова видно меню
  await page.getByRole("button", { name: "Назад" }).click();
  await page.getByRole("button", { name: "Назад" }).click();

  await nav.getByRole("button", { name: /Помощник/ }).click();
  await expect(page.getByText("Помощнику нужен ИИ")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Сообщение помощнику" })).toBeDisabled();
  await page.getByRole("button", { name: "Подключить", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Подключить ИИ" })).toBeVisible();
  // Ответ 409 «нет ключа» браузер пишет в консоль — это ожидаемо
  expect(errors.filter((error) => !/status of 409/.test(error))).toEqual([]);
});

test("смена модели без повторной вставки ключа: список от сервера, выбор сохраняется", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  // Ключа Claude на стенде нет: статус, список моделей и сохранение подменяем
  const key = { provider: "anthropic", name: "Claude", model: "claude-haiku-5-5", tail: "1234", checkedAt: "2026-12-02T10:00:00.000Z" };
  await page.route(/\/api\/v1\/ai$/, async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({
      response,
      json: { ...json, keys: [key], source: "own", active: { provider: "anthropic", name: "Claude", model: key.model } },
    });
  });
  const patched: unknown[] = [];
  await page.route("**/api/v1/ai/keys/anthropic**", async (route) => {
    if (route.request().method() === "PATCH") {
      patched.push(route.request().postDataJSON());
      return route.fulfill({ json: { ...key, model: "claude-opus-5-5" } });
    }
    return route.fulfill({ json: { models: ["claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"], model: key.model } });
  });
  await signIn(page);
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощник/ }).first().click();
  await page.getByRole("radio", { name: /Claude/ }).click();
  await expect(page.getByText("Ключ …1234", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Модель/ }).click();
  await expect(page.getByText("Ключ вставлять заново не нужно", { exact: false })).toBeVisible();
  await expect(page.getByRole("radio", { name: "claude-haiku-5-5", exact: true })).toBeChecked();
  await page.getByRole("radio", { name: "claude-opus-5-5", exact: true }).click();
  await expect.poll(() => patched).toEqual([{ model: "claude-opus-5-5" }]);
  expect(patched).toEqual([{ model: "claude-opus-5-5" }]);
  expect(errors).toEqual([]);
  // После сохранения экран перечитывает статус — подмену снимаем, не дожидаясь его
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("импорт из SMS: ключ, памятка, код скрыт, покупка ждет разбора без ключа ИИ, дубль, переписка, отзыв", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  await signIn(page);
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  const openImport = async () => {
    await nav.getByRole("button", { name: "Настройки" }).click();
    await page.locator("button.st-row", { hasText: /^Помощник/ }).first().click();
    await page.getByRole("button", { name: /^Импорт из SMS/ }).click();
    await expect(page.getByRole("heading", { name: "Импорт из SMS" })).toBeVisible();
  };
  await openImport();
  const create = page.getByRole("button", { name: /^(Создать ключ|Новый ключ вместо этого)/ });
  await create.click();
  // Ключ — значение заголовка X-Evercoin-Key, без «Bearer»
  const header = page.locator("button.st-row", { hasText: "X-Evercoin-Key" });
  const key = /(evk_[\w-]+)/.exec(await header.innerText())?.[1] ?? "";
  expect(key).toMatch(/^evk_[\w-]{32}$/);
  await expect(page.getByText("Ключ целиком показан один раз", { exact: false })).toBeVisible();
  // Строки «Для телефона» копируются нажатием
  await expect(page.getByRole("button", { name: /^Копировать: Адрес https?:\/\// })).toBeVisible();
  // Памятки — отдельные страницы: шаги блоками, жирное, код и блоки кода
  await page.getByRole("button", { name: /^iOS: автоматизация SMS/ }).click();
  await expect(page.getByRole("heading", { name: "iOS: автоматизация SMS" })).toBeVisible();
  await expect(page.locator(".st-guide > li")).toHaveCount(8);
  await expect(page.locator(".md-code").getByText("Получить текст из [Сообщение]", { exact: true })).toBeVisible();
  await expect(page.locator(".md-code", { hasText: "/api/v1/import/sms" })).toBeVisible();
  await expect(page.locator(".md code", { hasText: "X-Evercoin-Key" }).first()).toBeVisible();
  await expect(page.locator(".md strong", { hasText: "«Сбер 900»" }).first()).toBeVisible();
  await expect(page.getByText("Если что-то не работает")).toBeVisible();
  await page.getByRole("button", { name: "Назад" }).click();
  await page.getByRole("button", { name: /^Android: автоматизация SMS/ }).click();
  await expect(page.locator(".st-guide > li")).toHaveCount(4);
  await page.getByRole("button", { name: "Назад" }).click();
  await expect(page.getByRole("heading", { name: "Импорт из SMS" })).toBeVisible();

  // «Команды» шлют без cookie: только ключ в заголовке
  const send = async (text: string) => {
    const res = await page.request.post("/api/v1/import/sms", {
      headers: { "x-evercoin-key": key },
      data: { text, sender: "900" },
    });
    return (await res.json()) as { status: string };
  };
  // Код — в переписку с закрытыми цифрами, без помощника
  expect(await send("Код 4821 для входа. Никому не сообщайте его")).toMatchObject({ status: "skipped" });
  const purchase = `Покупка 250р KOFEMANIYA, карта *1234, ${Date.now()}`;
  expect((await send(purchase)).status).toBe("unparsed");
  expect(await send(purchase)).toEqual({ status: "duplicate" });

  // SMS — в переписке аккаунта сразу, даже если приложение закрыто
  const history = await page.request.get("/api/v1/me/chat?kind=sms");
  const chat = JSON.stringify(await history.json());
  expect(chat).toContain(purchase);
  expect(chat).toContain("Код •••• для входа");
  expect(chat).not.toContain("4821");
  // Другое устройство: на нем переписки нет — она приходит с сервера.
  // Видно и без ключа ИИ: SMS, под ней — почему не записана
  await page.evaluate(() => {
    for (const name of Object.keys(localStorage)) if (name.startsWith("evercoin-chat-")) localStorage.removeItem(name);
  });
  await page.reload();
  await expect(nav).toBeVisible();
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощь/ }).first().click();
  await page.getByRole("button", { name: "Открыть помощника" }).click();
  await expect(page.locator(".as-sms", { hasText: purchase })).toBeVisible();
  await expect(page.getByText("Ждет разбора: нет ключа ИИ").first()).toBeVisible();
  await expect(page.locator(".as-sms", { hasText: "Код •••• для входа" }).first()).toBeVisible();
  // Поиск на сервере: SMS вместе с ответом по ней
  await page.getByRole("searchbox", { name: "Поиск по переписке" }).fill("kofemaniya");
  await expect(page.locator(".as-sms")).toHaveCount(1);
  await expect(page.locator(".as-sms")).toContainText(purchase);
  await expect(page.getByText("Ждет разбора: нет ключа ИИ")).toHaveCount(1);
  await page.getByRole("button", { name: "Очистить поиск" }).click();
  // SMS, пришедшая при открытом чате, появляется сама
  const late = `Покупка 90р BULOCHNAYA, карта *1234, ${Date.now()}`;
  expect((await send(late)).status).toBe("unparsed");
  await expect(page.locator(".as-sms", { hasText: late })).toBeVisible({ timeout: 20_000 });

  // В настройках SMS не перечисляются — их могут быть сотни, они в переписке
  await openImport();
  await expect(page.getByRole("button", { name: "Отозвать ключ" })).toBeVisible();
  await expect(page.getByRole("button", { name: purchase })).toHaveCount(0);
  await expect(page.getByText("Ждут разбора")).toHaveCount(0);
  await page.getByRole("button", { name: "Отозвать ключ" }).click();
  await expect(page.getByRole("button", { name: "Отозвать ключ" })).toHaveCount(0);
  const revoked = await page.request.post("/api/v1/import/sms", { headers: { authorization: `Bearer ${key}` }, data: { text: purchase } });
  expect(revoked.status()).toBe(401);
  expect(errors).toEqual([]);
});

// Картинка 1500 × 2000 с «чеком»: рисует сама страница, файлов в репозитории нет
async function receipt(page: Page): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const url = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1500;
    canvas.height = 2000;
    const brush = canvas.getContext("2d")!;
    brush.fillStyle = "#fbfaf4";
    brush.fillRect(0, 0, 1500, 2000);
    brush.fillStyle = "#222";
    brush.font = "120px monospace";
    brush.fillText("ИТОГО 870,00", 200, 900);
    return canvas.toDataURL("image/png");
  });
  return { name: "чек.png", mimeType: "image/png", buffer: Buffer.from(url.split(",")[1]!, "base64") };
}

test("демо: фото к сообщению — видно до отправки, крестик убирает, в чате открывается крупно", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  await page.locator(".bottom-nav-assistant").click();
  const cancel = page.locator(".as-rec-cancel");
  if (await cancel.isVisible()) await cancel.click();
  const picker = page.locator(".as-field input[type=file]");
  const send = page.getByRole("button", { name: "Отправить" });
  await expect(send).toBeDisabled();

  await picker.setInputFiles({ name: "x.jpg", mimeType: "image/jpeg", buffer: Buffer.from("не картинка") });
  await expect(page.getByText("Не получилось открыть файл")).toBeVisible();
  await picker.setInputFiles(await receipt(page));
  await expect(page.locator(".as-pick img")).toBeVisible();
  await expect(page.getByPlaceholder("Подпись — не обязательно")).toBeVisible();
  await page.getByRole("button", { name: "Убрать фото" }).click();
  await expect(page.locator(".as-pick")).toHaveCount(0);
  await expect(send).toBeDisabled();

  await picker.setInputFiles(await receipt(page));
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.getByText("В демо я не читаю фото")).toBeInViewport();
  await expect(page.locator(".as-pick")).toHaveCount(0);
  await page.getByRole("button", { name: "Открыть фото" }).click();
  const view = page.getByRole("dialog", { name: "Фото" });
  await expect(view.getByRole("img")).toBeVisible();
  const width = async () => (await view.getByRole("img").boundingBox())!.width;
  const before = await width();
  await view.getByRole("img").click();
  await expect.poll(width).toBeGreaterThan(before * 1.7);
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  // Через 30 дней полного фото нет: видно маленькое и подпись
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    for (const message of state.chat) if (message.file) message.file.gone = true;
    localStorage.setItem(key, JSON.stringify(state));
  }, "evercoin-screenshot-mockup-v9");
  await page.reload();
  await page.locator(".bottom-nav-assistant").click();
  if (await cancel.isVisible()) await cancel.click();
  await page.getByRole("button", { name: "Открыть фото" }).click();
  await expect(view.getByText("Полное фото уже удалено")).toBeVisible();
  await expect(view.getByRole("img")).toBeVisible();
  if (process.env.EVERCOIN_E2E_SHOT) await page.screenshot({ path: process.env.EVERCOIN_E2E_SHOT });
  expect(errors).toEqual([]);
});

test("фото чека: сохранение на сервере, «Записать» и «Не записывать», фото видно на другом устройстве", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  await page.route(/\/api\/v1\/ai$/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), source: "admin", active: { provider: "deepseek", name: "DeepSeek", model: "deepseek-flash" } },
    });
  });
  const asked: { text: string; file?: string }[] = [];
  await page.route("**/api/v1/books/*/assistant", (route) => {
    asked.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        kind: "confirm",
        title: "Расход с чека",
        text: "Записать расход?",
        actionId: "00000000-0000-4000-8000-000000000009",
        card: { status: "wait", title: "Расход с чека", rows: [{ name: "Кафе", sub: "Карта · 25 ноября", sum: "−870 ₽", tone: "minus" }], button: "Записать", skip: true },
      },
    });
  });
  await page.route("**/api/v1/ai/actions/*/cancel", (route) => route.fulfill({ json: { kind: "text", text: "Хорошо, ничего не меняю.", card: { status: "cancelled" } } }));
  await signIn(page);
  // К помощнику — из «Помощи», чтобы не начать запись голоса
  const open = async () => {
    await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Настройки" }).click();
    await page.locator("button.st-row", { hasText: /^Помощь/ }).first().click();
    await page.getByRole("button", { name: "Открыть помощника" }).click();
  };
  await open();

  await page.locator(".as-field input[type=file]").setInputFiles(await receipt(page));
  // Отправка сразу, без окон. Связь оборвалась: фото остается над полем
  await page.route("**/api/v1/me/chat/files", (route) => route.abort(), { times: 1 });
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.getByText("Нет связи").first()).toBeVisible();
  expect(asked).toEqual([]);
  await expect(page.locator(".as-pick img")).toBeVisible();
  await expect(page.getByRole("button", { name: "Отправить", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Отправить", exact: true }).click();

  // Карточка помощника из параллельного теста — не эта
  const card = page.locator(".as-card", { hasText: "Расход с чека" }).last();
  await expect(card.getByRole("button", { name: "Записать", exact: true })).toBeVisible();
  expect(asked).toHaveLength(1);
  expect(asked[0]!.text).toBe("");
  const id = asked[0]!.file!;
  const full = await page.request.get(`/api/v1/me/chat/files/${id}`);
  expect(full.headers()["content-type"]).toBe("image/jpeg");
  await card.getByRole("button", { name: "Не записывать" }).click();
  await expect(card.getByRole("button", { name: "Записать", exact: true })).toHaveCount(0);

  // «Другое устройство»: миниатюра и полное фото — с сервера
  await expect.poll(async () => JSON.stringify(await (await page.request.get("/api/v1/me/chat")).json())).toContain(id);
  await page.evaluate(() => {
    for (const name of Object.keys(localStorage)) if (name.startsWith("evercoin-chat-")) localStorage.removeItem(name);
  });
  await page.reload();
  await open();
  const photo = page.locator(`.as-photo img[src*="${id}"]`);
  await expect.poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(420);
  await photo.click();
  const big = page.getByRole("dialog", { name: "Фото" }).getByRole("img");
  await expect.poll(() => big.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(1200);
  expect(errors.filter((text) => !/Failed to load resource|ERR_FAILED/.test(text))).toEqual([]);
});

const statement = () => ({
  name: "Выписка за ноябрь.pdf",
  mimeType: "application/pdf",
  buffer: readFileSync(new URL("../../api/test/fixtures/statement.pdf", import.meta.url)),
});

test("демо: PDF к сообщению — имя и размер над полем и в чате, слишком большой не берется", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  await page.locator(".bottom-nav-assistant").click();
  const cancel = page.locator(".as-rec-cancel");
  if (await cancel.isVisible()) await cancel.click();
  const picker = page.locator(".as-field input[type=file]");
  await picker.setInputFiles({ name: "big.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
  await expect(page.getByText("Файл больше 10 МБ")).toBeVisible();
  await picker.setInputFiles({ ...statement(), name: `${"Очень длинное имя выписки ".repeat(6)}.pdf` });
  await expect(page.locator(".as-pick").getByText(/^PDF · \d+ КБ$/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Убрать файл" }).click();
  await expect(page.locator(".as-pick")).toHaveCount(0);
  await picker.setInputFiles(statement());
  await page.getByRole("button", { name: "Отправить" }).click();
  await expect(page.getByText("Читаю файл…")).toBeVisible();
  await expect(page.getByText("В демо я не читаю файлы")).toBeInViewport();
  await expect(page.locator(".as-me .as-file")).toContainText("Выписка за ноябрь.pdf");
  expect(errors).toEqual([]);
});

test("выписка PDF: обрыв связи не теряет разбор, счет и расход — выбором в карточке", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  await page.route(/\/api\/v1\/ai$/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), source: "admin", active: { provider: "deepseek", name: "DeepSeek", model: "deepseek-flash" } },
    });
  });
  const asked: { text: string; file?: string }[] = [];
  const options = (...names: string[]) => [{ options: names.map((label) => ({ label, value: label })) }];
  await page.route("**/api/v1/books/*/assistant", (route) => {
    asked.push(route.request().postDataJSON());
    // Первый раз телефон потерял связь, пока файл читался
    if (asked.length === 1) return route.abort();
    return route.fulfill({
      json: {
        kind: "confirm",
        title: "9 операций из файла",
        text: "В файле 12 операций. 9 новых, 3 уже записаны — их пропущу.",
        actionId: "00000000-0000-4000-8000-000000000010",
        card: {
          status: "wait",
          title: "9 операций из файла",
          cond: ["3–28 ноября"],
          rows: [
            { name: "Зарплата", sub: "1 операция", sum: "+85 000 ₽", tone: "plus" },
            { name: "Продукты", sub: "4 операции", sum: "−6 140,50 ₽", tone: "minus" },
            { name: "Без статьи", sub: "4 операции", sum: "−1 130 ₽", tone: "minus" },
          ],
          choose: [
            { key: "account", text: "Из какого счета этот файл?", groups: options("Карта", "Наличные") },
            { key: "expense", text: "На какой расход записать: METRO, APTEKA?", groups: options("Транспорт", "Здоровье", "Кафе и рестораны", "Не записывать") },
          ],
          button: "Записать 9",
          skip: true,
        },
      },
    });
  });
  let choices: unknown;
  await page.route("**/api/v1/ai/actions/*/confirm", (route) => {
    choices = route.request().postDataJSON();
    return route.fulfill({
      json: { kind: "done", text: "", title: "Готово", undo: true, card: { status: "recorded", title: "Записал 9 операций", rows: [{ name: "Продукты", sub: "4 операции", sum: "−6 140,50 ₽", tone: "minus" }], feed: 9 } },
    });
  });
  await signIn(page);
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощь/ }).first().click();
  await page.getByRole("button", { name: "Открыть помощника" }).click();

  await page.locator(".as-field input[type=file]").setInputFiles(statement());
  await page.getByRole("button", { name: "Отправить" }).click();

  const card = page.locator(".as-card", { hasText: "9 операций из файла" }).last();
  const record = card.getByRole("button", { name: "Записать 9", exact: true });
  await expect(record).toBeVisible();
  // Повтор — о том же файле
  expect(asked.map((ask) => ask.file)).toEqual([asked[0]!.file, asked[0]!.file]);
  await expect(record).toBeDisabled();
  await card.getByText("Карта", { exact: true }).click();
  await expect(record).toBeDisabled();
  await card.getByText("Транспорт", { exact: true }).click();
  if (process.env.EVERCOIN_E2E_SHOT) await page.screenshot({ path: process.env.EVERCOIN_E2E_SHOT });
  await record.click();
  await expect(page.locator(".as-card", { hasText: "Записал 9 операций" }).last()).toBeVisible();
  expect(choices).toEqual({ choices: { account: "Карта", expense: "Транспорт" } });

  const line = page.locator(`a.as-file[href$="${asked[0]!.file}"]`);
  await expect(line).toContainText(/PDF · \d+ КБ/);
  const [download] = await Promise.all([page.waitForEvent("download"), line.click()]);
  expect(download.suggestedFilename()).toBe("Выписка за ноябрь.pdf");
  expect(errors.filter((text) => !/Failed to load resource|ERR_FAILED/.test(text))).toEqual([]);
});

test("помощник-агент: «Подтвердить», «Отменить», файл, список и «Что умеет помощник»", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  // Тесты импорта и фото работают параллельно в том же аккаунте: с сервера
  // берем только сообщения, которые отправила эта страница
  const own = new Set<string>();
  await page.route(/\/api\/v1\/me\/chat(?:\/changes)?(?:\?|$)/, async (route) => {
    if (route.request().method() !== "GET") {
      for (const row of (route.request().postDataJSON() as { messages: { id: string }[] }).messages) own.add(row.id);
      return route.fallback();
    }
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const history = (await response.json()) as { messages: { id: string }[] };
    await route.fulfill({ response, json: { ...history, messages: history.messages.filter((row) => own.has(row.id)) } });
  });
  // Ключа ИИ на стенде нет: статус и ответы агента подменяем, остальное — настоящий сервер
  await page.route(/\/api\/v1\/ai$/, async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({
      response,
      json: { ...json, source: "admin", active: { provider: "deepseek", name: "DeepSeek", model: "deepseek-flash" } },
    });
  });
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const answers = [
    {
      kind: "confirm",
      title: "Удалить 1 операцию",
      card: {
        status: "wait",
        title: "Удалить 1 операцию",
        sum: "−3 500 ₽",
        tone: "minus",
        cond: ["метка «тест»"],
        rows: [{ name: "Продукты", sub: "Карта · 28 нояб.", sum: "−3 500 ₽", tone: "minus" }],
        choose: [{ key: "review:1", text: "Удалить 1 операцию", groups: [{ options: [{ label: "Я проверил изменения", value: "yes" }] }] }],
        button: "Удалить 1",
        danger: true,
      },
      actionId: id(1),
    },
    { kind: "file", title: "Выгрузка: 2 операции", actionId: id(2) },
    {
      kind: "list",
      title: "Расходы больше 3000",
      rows: [{ id: id(3), date: "2026-11-28", title: "Продукты", sub: "Карта · рынок", amount: "−3 500 ₽", tone: "minus" }],
    },
  ];
  await page.route("**/api/v1/books/*/assistant", (route) => route.fulfill({ json: answers.shift() }));
  const acted: string[] = [];
  await page.route("**/api/v1/ai/actions/*/*", async (route) => {
    const what = route.request().url().split("/").pop()!;
    acted.push(what);
    await route.fulfill({
      json:
        what === "confirm"
          ? {
              kind: "done",
              title: "1 операция",
              actionId: id(1),
              undo: true,
              card: { status: "deleted", title: "1 операция", sum: "−3 500 ₽", tone: "minus" },
            }
          : { kind: "text", text: "Отменил: все как было.", card: { status: "undone" } },
    });
  });
  await signIn(page);
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  // «Спрашивать подтверждение» хранится в аккаунте
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощник/ }).first().click();
  const editMany = page.getByRole("group", { name: "Спрашивать подтверждение" }).getByRole("switch", { name: /^Изменение нескольких операций/ });
  await expect(editMany).toHaveAttribute("aria-checked", "true");
  await expect(editMany).toBeDisabled();
  await expect(editMany).toContainText("Всегда с подтверждением");
  await page.getByRole("button", { name: "Назад" }).click();
  // К помощнику — из «Помощи», чтобы не начать запись голоса
  await page.locator("button.st-row", { hasText: /^Помощь/ }).first().click();
  await page.getByRole("button", { name: "Открыть помощника" }).click();
  const field = page.getByRole("textbox", { name: "Сообщение помощнику" });
  await expect(field).toBeEnabled();

  // «Что умеет помощник»: пример подставляется в поле
  await page.getByRole("button", { name: "Что умеет помощник" }).click();
  const sheet = page.getByRole("dialog", { name: "Что умеет помощник" });
  await expect(sheet.getByText("Пачкой — после «Подтвердить»")).toBeVisible();
  await sheet.getByRole("button", { name: "«Удали все операции с меткой тест»" }).click();
  await expect(field).toHaveValue("Удали все операции с меткой тест");
  await page.getByRole("button", { name: "Отправить" }).click();

  // Карточка с блоками: «Ждет подтверждения», как понял, строка, красная
  // кнопка с числом. После нажатия та же карточка меняет статус на месте
  const card = page.locator(".as-card").last();
  await expect(card.getByText("Ждет подтверждения")).toBeVisible();
  await expect(card.getByText("метка «тест»")).toBeVisible();
  await expect(card.getByText("Продукты")).toBeVisible();
  const bubbles = await page.locator(".as-bot").count();
  await expect(card.getByRole("button", { name: "Удалить 1" })).toBeDisabled();
  await card.getByRole("button", { name: "Я проверил изменения" }).click();
  await card.getByRole("button", { name: "Удалить 1" }).click();
  await expect(card.getByText("Удалено")).toBeVisible();
  await expect(card.getByText("1 операция")).toBeVisible();
  await expect(page.getByRole("button", { name: "Удалить 1" })).toHaveCount(0);
  await expect(card.getByText(/^до \d/)).toBeVisible();
  await card.getByRole("button", { name: "Отменить" }).click();
  await expect(card.getByText("Отменено")).toBeVisible();
  await expect(page.getByRole("button", { name: "Отменить" })).toHaveCount(0);
  expect(await page.locator(".as-bot").count()).toBe(bubbles);
  expect(acted).toEqual(["confirm", "undo"]);

  // Выгрузка — ссылка на файл, найденные операции — списком
  await field.fill("выгрузи расходы");
  await field.press("Enter");
  await expect(page.getByRole("link", { name: "Скачать файл" })).toHaveAttribute("href", `/api/v1/ai/actions/${id(2)}/file`);
  await field.fill("покажи расходы больше 3000");
  await field.press("Enter");
  await expect(page.getByRole("button", { name: /Продукты.*−3 500 ₽/ })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // Переписка — в аккаунте: на «другом устройстве» те же сообщения,
  // нажатые кнопки остаются нажатыми
  await expect
    .poll(async () => JSON.stringify(await (await page.request.get("/api/v1/me/chat")).json()))
    .toContain("Расходы больше 3000");
  await page.evaluate(() => {
    for (const name of Object.keys(localStorage)) if (name.startsWith("evercoin-chat-")) localStorage.removeItem(name);
  });
  await page.reload();
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощь/ }).first().click();
  await page.getByRole("button", { name: "Открыть помощника" }).click();
  await expect(page.locator(".as-me", { hasText: "Удали все операции с меткой тест" })).toBeVisible();
  await expect(page.locator(".as-card", { hasText: "1 операция" }).getByText("Отменено")).toBeVisible();
  await expect(page.getByRole("button", { name: "Удалить 1" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Продукты.*−3 500 ₽/ })).toBeVisible();
  expect(errors).toEqual([]);
  // После перезагрузки помощник перечитывает статус ИИ — подмену снимаем,
  // не дожидаясь его: иначе ответ закрывается вместе со страницей
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("счет в долларах и перевод с «Зачислено»: сервер хранит обе суммы", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  await signIn(page);
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  // Свое имя на каждый запуск: стенд мог остаться от прошлого
  const name = `Доллары ${Date.now() % 100_000}`;

  await page.getByRole("button", { name: "Добавить счет" }).first().click();
  await page.getByPlaceholder("Введите название").fill(name);
  await page.getByRole("button", { name: /Валюта/ }).click();
  await page.getByRole("radio", { name: /Доллар США/ }).click();
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();

  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator(".st-scroll").getByRole("button", { name: /^Помощник/ }).click();
  await page.getByRole("radio", { name: /^Добавить/ }).click();
  await page.getByRole("button", { name: "Назад" }).click();
  await nav.getByRole("button", { name: "Добавить операцию" }).click();
  await page.getByRole("button", { name: /^Перевод/ }).click();
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).last().click();
  // Источник — счет в рублях
  await page.getByRole("button", { name: /^Откуда/ }).click();
  await page.getByRole("button", { name: /^Карта/ }).last().click();

  for (const digit of ["9", "0", "0", "0"]) await page.getByRole("button", { name: digit, exact: true }).click();
  // «Зачислено» по курсу дня, если worker его загрузил; свое — заменяет
  await page.getByRole("status", { name: "Зачислено" }).click();
  for (const digit of ["1", "0", "0"]) await page.getByRole("button", { name: digit, exact: true }).click();
  await expect(page.getByText("Курс 90 ₽ за 1 $")).toBeVisible();
  await page.locator(".op-add").click();
  await expect(page.getByRole("status").filter({ hasText: "Операция записана" })).toBeVisible();
  await nav.getByRole("button", { name: "Главная" }).click();
  // Плитка счета — в долларах; серая сумма в рублях — когда worker загрузил курсы
  await expect(page.locator(".finance-tile", { hasText: name }).locator(".tile-value")).toContainText("100 $");
  const rates = await page.request.get("/api/v1/rates");
  expect(rates.status()).toBe(200);
  expect(Array.isArray((await rates.json()).rates)).toBe(true);

  await page.reload();
  await expect(nav).toBeVisible();
  const [book] = await (await page.request.get("/api/v1/books")).json();
  const list = await (await page.request.get(`/api/v1/books/${book.id}/operations?kind=transfer`)).json();
  expect(list.operations).toContainEqual(expect.objectContaining({ amount: 900_000, targetAmount: 10_000 }));
  expect(errors).toEqual([]);
});

test("депозитный счет со ставкой: сервер хранит тип и ставку, статья «Проценты» одна", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  await signIn(page);
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  // Свое имя на каждый запуск: стенд мог остаться от прошлого
  const name = `Вклад ${Date.now() % 100_000}`;

  await page.getByRole("button", { name: "Добавить счет" }).first().click();
  await page.getByPlaceholder("Введите название").fill(name);
  await page.getByRole("button", { name: /Тип счета/ }).click();
  await page.getByRole("radio", { name: /Депозитный счет/ }).click();
  await page.getByLabel("Ставка", { exact: true }).fill("14,5");
  await expect(page.getByRole("button", { name: /День выплаты/ })).toBeVisible();
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();

  // Счет и статья уходят на сервер по очереди, перезагрузка оборвала бы
  // вторую запись: сначала ждем обе. Статья одна на все вклады, сколько бы
  // раз тест ни запускали
  type Row = { name: string; system: string | null };
  const [book] = await (await page.request.get("/api/v1/books")).json();
  const serverItems = async (): Promise<Row[]> =>
    (await page.request.get(`/api/v1/books/${book.id}/items`)).json();
  await expect
    .poll(async () => {
      const rows = await serverItems();
      return [rows.some((row) => row.name === name), rows.filter((row) => row.system === "interest").length];
    })
    .toEqual([true, 1]);

  await page.reload();
  await expect(nav).toBeVisible();
  expect((await serverItems()).find((row) => row.name === name)).toMatchObject({
    accountType: "deposit",
    interest: { rate: 1450, payoutId: null, last: null },
  });
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

// Английский: переключение в настройках, все экраны без бокового скролла
test("демо по-английски: язык в настройках, экраны на 360–430 px", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto("/");
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Настройки" }).click();
  await page.getByRole("button", { name: /^Язык/ }).click();
  await page.getByRole("radio", { name: /English/ }).click();

  const nav = page.getByRole("navigation", { name: "Main menu" });
  await expect(nav).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  for (const width of widths) {
    await page.setViewportSize({ width, height: 760 });
    for (const tab of ["Home", "Feed", "Statistics", "Settings"]) {
      await nav.getByRole("button", { name: tab }).click();
      await expect(nav.getByRole("button", { name: tab })).toHaveAttribute("aria-current", "page");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${tab} ${width}`).toBeLessThanOrEqual(0);
    }
  }
  // Демоданные и тексты — на английском, язык остается после перезагрузки
  await nav.getByRole("button", { name: "Home" }).click();
  await expect(page.getByText("Groceries").first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Main menu" })).toBeVisible();
  const russian = await page.evaluate(() => (document.body.innerText.match(/[А-Яа-я]+/g) || []).join(" "));
  expect(russian).toBe("");
  expect(errors).toEqual([]);
});

test("браузер на английском: вход по-английски", async ({ browser }) => {
  test.skip(!stand, "нужен стенд с сервером");
  const context = await browser.newContext({ locale: "en-US" });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "View demo" })).toBeVisible();
  await context.close();
});

test("участник переключает язык: он хранится на сервере, ответы сервера — на нем", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  await signIn(page);
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Настройки" }).click();
  await page.getByRole("button", { name: /^Язык/ }).click();
  await page.getByRole("radio", { name: /English/ }).click();
  const nav = page.getByRole("navigation", { name: "Main menu" });
  await expect(nav).toBeVisible();
  // Сохранилось на сервере: после перезагрузки снова английский
  await expect
    .poll(async () => (await page.request.get("/api/v1/me/settings")).json().then((body) => body.language))
    .toBe("en");
  await page.reload();
  await expect(nav).toBeVisible();
  const templates = await (await page.request.get("/api/v1/templates")).json();
  expect(templates[0].name).toBe("Basic");
  // Обратно на русский — остальные тесты ждут его
  await nav.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: /^Language/ }).click();
  await page.getByRole("radio", { name: /Русский/ }).click();
  await expect(page.getByRole("navigation", { name: "Основное меню" })).toBeVisible();
  await expect
    .poll(async () => (await page.request.get("/api/v1/me/settings")).json().then((body) => body.language))
    .toBe("ru");
  expect(errors).toEqual([]);
});

// Память помощника: один список в карточке, в настройках и в переписке
test("демо: раздел «Для помощника» — добавить, перенести, забыть", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  const openCard = async (name: string) => {
    await nav.getByRole("button", { name: "Настройки" }).click();
    await page.locator("button.st-row", { hasText: "Изменить главный экран" }).click();
    await page.locator(`.tile-button[aria-label="${name}"]`).click({ force: true });
    await expect(page.getByRole("heading", { name: "Изменить расход" })).toBeVisible();
  };
  const openMemory = async () => {
    await nav.getByRole("button", { name: "Настройки" }).click();
    await page.locator("button.st-row", { hasText: /^Помощник/ }).first().click();
  };

  await openCard("Кафе и рестораны");
  await expect(page.locator(".mm-chips")).toContainText("Кофе и точка");
  // Магазин другой статьи — предложение перенести, второй записи нет
  await page.locator(".mm-add").click();
  await page.locator(".tg-sheet input").fill("рынок");
  await expect(page.locator(".tg-sheet")).toContainText("Сейчас записывается в «Продукты»");
  await page.locator(".tg-sheet .op-add").click();
  await expect(page.locator(".mm-chips")).toContainText("Рынок");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Изменить расход" })).toHaveCount(0);
  await page.getByRole("button", { name: "Готово", exact: true }).click();

  // В общем списке — та же запись, уже в новой статье
  await openMemory();
  await page.locator(".st-row", { hasText: "Что запомнил" }).click();
  const find = page.locator(".tg-search input");
  await find.fill("рынок");
  await expect(page.locator(".mm-row, .st-row").filter({ hasText: "Рынок" })).toHaveCount(1);
  await expect(page.locator(".mm-row, .st-row").filter({ hasText: "Рынок" })).toContainText("Кафе и рестораны");
  await page.locator(".mm-row, .st-row").filter({ hasText: "Рынок" }).click();
  await page.getByText("Забыть магазин").click();
  await expect(page.locator(".mm-row, .st-row").filter({ hasText: "Рынок" })).toHaveCount(0);

  // Раздел выключен — в карточке его нет, запомненное на месте
  await page.locator(".screen-topbar .icon-button").first().click();
  await page.locator(".st-row", { hasText: "Раздел в карточках" }).click();
  await expect(page.locator(".st-row", { hasText: "Что запомнил" })).toBeVisible();
  await page.locator(".screen-topbar .icon-button").first().click();
  await openCard("Кафе и рестораны");
  await expect(page.locator(".mm-chips")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("демо: помощник запоминает магазин из ответа и переучивается после правки", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: /^Помощь/ }).first().click();
  await page.getByRole("button", { name: "Открыть помощника" }).click();
  const field = page.getByRole("textbox", { name: "Сообщение помощнику" });
  const last = page.locator(".as-chat .as-bot").last();

  await field.fill("Лукоморье 2300 с карты");
  await field.press("Enter");
  await expect(last).toContainText("Лукоморье вижу впервые");
  // Статьи нет среди кнопок — полный список с поиском
  await last.getByRole("button", { name: "Другая статья" }).click();
  await expect(page.getByRole("heading", { name: "Статья для Лукоморье" })).toBeVisible();
  await page.locator(".op-pick-list button", { hasText: "Обслуживание авто" }).click();
  await expect(last).toContainText("Запомнил: Лукоморье");

  // Второй раз не спрашивает
  await field.fill("лукоморье 500 с карты");
  await field.press("Enter");
  await expect(last).toContainText("500");
  await expect(last).toContainText("Обслуживание авто");
  await last.getByRole("button", { name: "Изменить", exact: true }).click();
  await page.locator(".op-party").nth(1).click();
  await page.locator(".op-pick-list button", { hasText: "Продукты" }).click();
  await page.locator(".op-add").last().click();
  await expect(page.getByRole("heading", { name: "Куда дальше записывать Лукоморье?" })).toBeVisible();
  await page.getByRole("button", { name: /Всегда в «Продукты»/ }).click();

  await field.fill("Лукоморье 700 с карты");
  await field.press("Enter");
  await expect(last).toContainText("700");
  await expect(last).toContainText("Продукты");
  expect(errors).toEqual([]);
});

test("демо: план один для всех месяцев, год делится на двенадцать", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  const plan = (name: string) => page.locator(`.tile-button[aria-label="${name}"] .tile-budget`);
  const show = async (step: RegExp) => {
    await page.locator(".period-plate-title").click();
    await page.locator(".period-steps button", { hasText: step }).click();
    await expect(page.locator(".period-sheet")).toHaveCount(0);
  };
  const open = async (name: string) => {
    await nav.getByRole("button", { name: "Настройки" }).click();
    await page.locator("button.st-row", { hasText: "Изменить главный экран" }).click();
    await page.locator(`.tile-button[aria-label="${name}"]`).click({ force: true });
  };
  const save = async () => {
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(page.locator(".item-editor")).toHaveCount(0);
    await page.getByRole("button", { name: "Готово", exact: true }).click();
  };
  const field = page.locator(".item-editor-amount");
  const card = page.locator(".item-editor");

  // Год: сумма на год, в каждом месяце — двенадцатая часть
  await show(/2026 год/);
  await expect(plan("Путешествия")).toHaveText("72 000 ₽");
  await open("Путешествия");
  await expect(card).toContainText("План на год");
  await expect(field).toHaveValue("72 000");
  await field.fill("100000");
  await expect(card).toContainText("Для всех месяцев. В месяц — 8 333 ₽");
  await save();
  await expect(plan("Путешествия")).toHaveText("100 000 ₽");
  await show(/Ноябрь 2026/);
  await expect(plan("Путешествия")).toHaveText("8 333 ₽");

  // План поменяли в октябре — он такой же в сентябре, ноябре и в году
  await page.getByRole("button", { name: "Предыдущий месяц" }).click();
  await open("Продукты");
  await expect(card).toContainText("План на месяц");
  await field.fill("30000");
  await expect(card).toContainText("Для всех месяцев. За год — 360 000 ₽");
  await save();
  await expect(plan("Продукты")).toHaveText("30 000 ₽");
  await page.getByRole("button", { name: "Предыдущий месяц" }).click();
  await expect(plan("Продукты")).toHaveText("30 000 ₽");
  for (let step = 0; step < 2; step++) await page.getByRole("button", { name: "Следующий месяц" }).click();
  await expect(plan("Продукты")).toHaveText("30 000 ₽");
  await show(/2026 год/);
  await expect(plan("Продукты")).toHaveText("360 000 ₽");
  await page.getByRole("button", { name: "Предыдущий год" }).click();
  await expect(plan("Продукты")).toHaveText("360 000 ₽");
  await page.getByRole("button", { name: "Следующий год" }).click();

  // Новая статья: план и на прошлые месяцы, год — двенадцать таких
  await show(/^Месяц/);
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.locator("button.st-row", { hasText: "Изменить главный экран" }).click();
  await page.getByRole("button", { name: "Добавить расход" }).click();
  await card.getByRole("textbox", { name: "Название" }).fill("Кошка");
  await expect(card).toContainText("Один для всех месяцев, прошлых и будущих");
  await field.fill("2000");
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: "Готово", exact: true }).click();
  await expect(plan("Кошка")).toHaveText("2 000 ₽");
  await page.getByRole("button", { name: "Предыдущий месяц" }).click();
  await expect(plan("Кошка")).toHaveText("2 000 ₽");
  await show(/2026 год/);
  await expect(plan("Кошка")).toHaveText("24 000 ₽");
  expect(errors).toEqual([]);
});

test("демо: «Сегодня» в окне «Листать по» возвращает в текущий период", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Основное меню" });
  const title = page.locator(".period-plate-title");
  const sheet = page.locator(".period-sheet");
  const today = sheet.locator(".period-today");
  const back = async (text: string) => {
    await title.click();
    await expect(today).toContainText(text);
    await today.click();
    await expect(sheet).toHaveCount(0);
  };

  // Текущий месяц — строки нет
  await title.click();
  await expect(sheet.getByRole("radio")).toHaveCount(5);
  await expect(today).toHaveCount(0);
  await page.keyboard.press("Escape");

  for (let step = 0; step < 3; step++) await page.getByRole("button", { name: "Предыдущий месяц" }).click();
  await expect(title).toHaveText("Август 2026");
  await back("Ноябрь 2026");
  await expect(title).toHaveText("Ноябрь 2026");

  // Тот же шаг: год остается годом, в ленте так же
  await title.click();
  await sheet.getByRole("radio", { name: /^Год/ }).click();
  await nav.getByRole("button", { name: "Лента" }).click();
  await page.getByRole("button", { name: "Предыдущий год" }).click();
  await back("2026 год");
  await expect(title).toHaveText("2026 год");
  await nav.getByRole("button", { name: "Главная" }).click();

  // Свой период с сегодняшним днем внутри: шаги ведут на сегодня, не в 2019-й
  await title.click();
  await sheet.getByRole("radio", { name: /^Свой период/ }).click();
  await sheet.getByLabel("Начало периода").fill("01.01.2019");
  await sheet.getByLabel("Конец периода").fill("31.12.2026");
  await sheet.locator(".period-sheet-primary").click();
  await title.click();
  await expect(today).toContainText("Ноябрь 2026");
  await expect(sheet.getByRole("radio", { name: /^Месяц/ })).toContainText("Ноябрь 2026");
  await today.click();
  await expect(title).toHaveText("Ноябрь 2026");
  expect(errors).toEqual([]);
});

// Условия счетов: кредит с графиком, лимит карты, долги по именам, вложения
function accountPage(page: Page) {
  const button = (name: string | RegExp, exact = false) => page.getByRole("button", { name, exact });
  return {
    button,
    add: async (name: string, type: RegExp, view?: RegExp) => {
      await button("Добавить счет").first().evaluate((node: HTMLElement) => node.click());
      await page.getByPlaceholder("Введите название").fill(name);
      await button(/Тип счета/).click();
      await page.getByRole("radio", { name: type }).click();
      if (!view) return;
      await button(/^Вид/).click();
      await page.getByRole("radio", { name: view }).click();
    },
    // Плитки сложены в папку: нажатие без прокрутки
    open: (name: string) => button(name, true).evaluate((node: HTMLElement) => node.click()),
    keys: async (digits: string) => {
      for (const digit of digits) await button(digit, true).click();
    },
  };
}

test("демо: кредит на 36 месяцев — платеж и график считаются сами, досрочный платеж показывает выгоду", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const { button, add, open } = accountPage(page);
  await add("Кредит на ремонт", /Кредиты и займы/, /Кредит в банке/);
  await page.getByLabel(/^Сумма/).fill("500000");
  await page.getByLabel("Ставка", { exact: true }).fill("18");
  await button(/^Срок/).click();
  await page.getByLabel("Сколько").fill("36");
  await button("Готово").click();
  // Аннуитет: 500 000 ₽ под 18% на 36 месяцев — 18 076,20 ₽ в месяц
  await expect(page.getByText(/18\s076/).first()).toBeVisible();
  await button("Добавить", true).click();
  await expect(button("Кредит на ремонт", true)).toBeAttached();
  await open("Кредит на ремонт");
  await expect(page.getByText(/^500\s000\s₽$/).first()).toBeVisible();
  await expect(page.getByText("36 из 36")).toBeVisible();
  await button("Досрочно").click();
  await page.getByLabel(/Сумма сверх/).fill("50000");
  await button("Записать").click();
  await expect(page.getByText(/^450\s000\s₽$/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("демо: под суммой на главной — только лимит кредитки; на экране карты видно, сколько доступно", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const tile = (name: string) => page.locator(".finance-tile", { hasText: name });
  await expect(tile("Кредитная карта")).toContainText(/100\s000/);
  await accountPage(page).open("Кредитная карта");
  await expect(page.getByText("Доступно", { exact: true })).toBeVisible();
  await expect(page.getByText(/^81\s600\s₽$/)).toBeVisible();
  await page.getByRole("button", { name: "Погасить" }).click();
  await expect(page.locator(".op-sheet, .operation-screen, [role=dialog]").first()).toContainText(/Кредитная карта/);
  expect(errors).toEqual([]);
});

test("демо: долги — один счет, имена внутри; дали, взяли, вернули", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const { button, add, open, keys } = accountPage(page);
  await add("Долги", /Кредиты и займы/, /^Долги/);
  await button("Добавить", true).click();
  await open("Долги");
  await button("Дать в долг").click();
  await button(/Выберите имя/).click();
  await page.getByLabel("Имя", { exact: true }).fill("Антон");
  await button(/Добавить «Антон»/).click();
  await keys("5000");
  await button("Добавить", true).click();
  await expect(button(/Антон/)).toContainText(/5\s000\s₽/);
  await button("Взять в долг").click();
  await button(/Выберите имя/).click();
  await page.getByRole("radio", { name: "Организация" }).click();
  await page.getByLabel("Имя", { exact: true }).fill("Автосервис");
  await button(/Добавить «Автосервис»/).click();
  await keys("3000");
  await button("Добавить", true).click();
  await expect(button(/Автосервис/)).toContainText(/3\s000\s₽/);
  // Вернули все — имя уходит в «Закрытые»
  await button(/Антон/).click();
  await button("Вернул", true).click();
  await button("Добавить", true).click();
  await button(/Закрытые/).click();
  await expect(page.getByText("Антон").last()).toBeVisible();
  expect(errors).toEqual([]);
});

test("демо: вложения — новая стоимость пишет доход «Вложения», а не пополнение", async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => sessionStorage.setItem("evercoin-demo", "1"));
  await page.goto("/");
  const { button, add, open } = accountPage(page);
  await add("Инвестиции", /Финансовые вложения/);
  await page.getByLabel(/Сколько вложили/).fill("240000");
  await page.getByLabel(/Сколько стоят/).fill("261900");
  await button("Добавить", true).click();
  await open("Инвестиции");
  await expect(page.getByText(/^261\s900\s₽$/).first()).toBeVisible();
  await expect(page.getByText(/\+21\s900\s₽/).first()).toBeVisible();
  await button("Обновить стоимость").click();
  await page.getByRole("dialog").getByRole("textbox").first().fill("268400");
  await button("Записать", true).click();
  await expect(page.getByText(/^268\s400\s₽$/).first()).toBeVisible();
  await expect(page.getByText(/\+28\s400\s₽/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("долги на сервере: вид счета и имя в операции остаются после перезагрузки", async ({ page }) => {
  test.skip(!stand || !login || !password, "нужны стенд и EVERCOIN_E2E_LOGIN/PASSWORD");
  const errors = watchErrors(page);
  await signIn(page);
  const { button, add, open, keys } = accountPage(page);
  const name = `Долги ${Date.now() % 100_000}`;
  await add(name, /Кредиты и займы/, /^Долги/);
  await button("Добавить", true).click();
  await open(name);
  await button("Дать в долг").click();
  await button(/Выберите имя/).click();
  await page.getByLabel("Имя", { exact: true }).fill("Антон");
  await button(/Добавить «Антон»/).click();
  await keys("700");
  await button("Добавить", true).click();
  await expect(button(/Антон/)).toContainText(/700\s₽/);
  const [book] = await (await page.request.get("/api/v1/books")).json();
  const rows = async () => (await (await page.request.get(`/api/v1/books/${book.id}/operations?kind=transfer&limit=1000`)).json()).operations as { who?: string; amount: number; targetId: string }[];
  const items = (await (await page.request.get(`/api/v1/books/${book.id}/items`)).json()) as { id: string; name: string; terms?: { view?: string } }[];
  const own = items.find((item) => item.name === name)!;
  expect(own.terms).toMatchObject({ view: "debts" });
  await expect.poll(async () => (await rows()).filter((row) => row.targetId === own.id)).toMatchObject([{ who: "Антон", amount: 70_000 }]);
  await page.reload();
  await open(name);
  await expect(button(/Антон/)).toContainText(/700\s₽/);
  expect(errors).toEqual([]);
});
