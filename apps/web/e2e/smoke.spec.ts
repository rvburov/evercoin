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
    }

    // Страница не прокручивается вбок
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
}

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

test("помощник без ключа: карточка с действиями, в настройках — подключение DeepSeek и ChatGPT", async ({ page }) => {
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
  await expect(page.getByRole("button", { name: "Проверить ключ" })).toBeDisabled();
  // Назад: «Подключить ИИ» → «Помощник» → настройки, там снова видно меню
  await page.getByRole("button", { name: "Назад" }).click();
  await page.getByRole("button", { name: "Назад" }).click();

  await nav.getByRole("button", { name: /Помощник/ }).click();
  await expect(page.getByText("Помощнику нужен ИИ")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Сообщение помощнику" })).toBeDisabled();
  await page.getByRole("button", { name: "Подключить свой ключ" }).click();
  await expect(page.getByRole("heading", { name: "Подключить ИИ" })).toBeVisible();
  // Ответ 409 «нет ключа» браузер пишет в консоль — это ожидаемо
  expect(errors.filter((error) => !/status of 409/.test(error))).toEqual([]);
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
  // Без «Зачислено» не сохраняется
  await page.locator(".op-add").click();
  await expect(page.getByRole("alert")).toContainText("сколько зачислено");
  for (const digit of ["1", "0", "0"]) await page.getByRole("button", { name: digit, exact: true }).click();
  await expect(page.getByText("Курс 90 ₽ за 1 $")).toBeVisible();
  await page.locator(".op-add").click();
  await expect(page.getByRole("status").filter({ hasText: "Операция записана" })).toBeVisible();
  await nav.getByRole("button", { name: "Главная" }).click();
  await expect(page.locator(".period-plate-more")).toContainText("$");

  await page.reload();
  await expect(nav).toBeVisible();
  const [book] = await (await page.request.get("/api/v1/books")).json();
  const list = await (await page.request.get(`/api/v1/books/${book.id}/operations?kind=transfer`)).json();
  expect(list.operations).toContainEqual(expect.objectContaining({ amount: 900_000, targetAmount: 10_000 }));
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
