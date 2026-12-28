import { expect, test } from "@playwright/test";
import { bigBook, serveBook } from "./bigBook";

test.use({ serviceWorkers: "block", viewport: { width: 360, height: 800 } });

test("опасные шаги подтверждаются отдельно, выбор можно снять", async ({ page }) => {
  const data = bigBook({ operations: 10, messages: 4 });
  const action = "00000000-0000-4000-8000-000000000042";
  const texts = [
    "Шаг 1. Перенести 3 операции\nКарта → Кафе · 3\nКуда · Кафе → Обеды",
    "Шаг 2. Удалить метку «Ланч»\n«Ланч» (Расход «Кафе») · Операций — 3 · Повторов — 0\nМетка снимется без замены.",
  ];
  Object.assign(data.chat.at(-1)!.body, {
    action: { id: action, kind: "confirm" },
    card: {
      title: "2 шага", status: "wait", danger: true, button: "Выполнить",
      choose: texts.map((text, index) => ({
        text, key: `review:${index + 1}`,
        groups: [{ options: [{ label: `Подтверждаю шаг ${index + 1}`, value: "yes" }] }],
      })),
    },
  });
  await serveBook(page, data);
  const posted: unknown[] = [];
  await page.route(`**/api/v1/ai/actions/${action}/confirm`, (route) => {
    posted.push(route.request().postDataJSON());
    return route.fulfill({ json: { kind: "done", card: { status: "done", title: "Готово" } } });
  });
  await page.goto("/");
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Помощник" }).click();
  const run = page.getByRole("button", { name: "Выполнить" });
  const step = (i: number) => page.getByRole("button", { name: `Подтверждаю шаг ${i}` });
  await expect(run).toBeDisabled();
  await expect(page.locator(".as-review").last()).toContainText("без замены");
  await step(1).click();
  await expect(run).toBeDisabled();
  await step(2).click();
  await expect(run).toBeEnabled();
  await step(1).click();
  await expect(run).toBeDisabled();
  expect(posted).toEqual([]);
  await step(1).click();
  await run.click();
  await expect.poll(() => posted).toEqual([{ choices: { "review:1": "yes", "review:2": "yes" } }]);
});
