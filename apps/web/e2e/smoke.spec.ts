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
