import { expect, test } from "@playwright/test";

const widths = [360, 375, 390, 430];

for (const width of widths) {
  test(`главная и меню на ${width} px`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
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
