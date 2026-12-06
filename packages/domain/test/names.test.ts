// Название статьи и счета: одна проверка у экрана и помощника
import { describe, expect, it } from "vitest";
import { cleanName, nameIssue, shortName, withoutRepeats } from "../src/names.js";

describe("названия", () => {
  it("лишние пробелы", () => {
    expect(cleanName("  Кредитка   Сбера ")).toBe("Кредитка Сбера");
  });

  it("повтор подряд — один раз", () => {
    expect(withoutRepeats("Кредитка Сбера Кредитка Сбера Кредитка Сбера")).toBe("Кредитка Сбера");
    expect(withoutRepeats("А А А")).toBe("А");
    expect(withoutRepeats("Сбер сбер")).toBe("Сбер");
    expect(withoutRepeats("Вклад Сбер Вклад")).toBeNull();
    expect(withoutRepeats("Кредитка Сбера")).toBeNull();
  });

  it("длинное — по целому слову", () => {
    expect(shortName("Очень длинное название счета для проверки обрезки по словам")).toBe("Очень длинное название счета для");
    expect(shortName("Сбер")).toBe("Сбер");
  });

  it("что не так", () => {
    expect(nameIssue(" ")).toEqual({ issue: "empty" });
    expect(nameIssue("Кредитка Сбера Кредитка Сбера")).toEqual({ issue: "repeat", fixed: "Кредитка Сбера" });
    expect(nameIssue("x".repeat(41))).toEqual({ issue: "long", fixed: "x".repeat(40) });
    expect(nameIssue("сбер", ["Сбер", "Наличные"])).toEqual({ issue: "taken" });
    expect(nameIssue("Тинькофф", ["Сбер"])).toBeNull();
  });
});
