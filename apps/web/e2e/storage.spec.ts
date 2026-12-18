import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

test("хранилище: при нехватке места код-пароль не показывается как установленный", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("evercoin-demo", "1");
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("evercoin-lock-")) throw new DOMException("full", "QuotaExceededError");
      save.call(this, key, value);
    };
  });
  await page.goto("/");
  await page.getByRole("navigation").getByRole("button", { name: "Настройки" }).click();
  await page.locator(".st-row", { hasText: "Код-пароль" }).click();
  await page.getByRole("button", { name: "Задать код-пароль" }).click();
  for (const digit of "24682468") await page.getByRole("button", { name: digit, exact: true }).click();
  await expect(page.getByText(/Не удалось сохранить код-пароль/)).toBeVisible();
  await expect(page.getByText("Код-пароль включен")).toBeHidden();
});

test("хранилище: истекшая сессия удаляет локальную переписку только ее владельца", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("evercoin-signed-in", "1");
    localStorage.setItem("evercoin-chat-1", JSON.stringify([{ id: "x", text: "тест" }]));
    localStorage.setItem("evercoin-chat-rev-1", "1");
    localStorage.setItem("evercoin-chat-out-1", '["x"]');
    localStorage.setItem("evercoin-chat-2", "[]");
  });
  await page.route("**/api/v1/auth/session", (route) => route.fulfill({ json: { user: null } }));
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("evercoin-signed-in"))).toBe("");
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("evercoin-chat-"))))
    .toEqual(["evercoin-chat-2"]);
});
