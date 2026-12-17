// Перевод: в en.json те же тексты, что в ru.json, и английские форматы.
import { afterEach, describe, expect, it } from "vitest";
import ru from "../../../shared/strings/ru.json";
import en from "../../../shared/strings/en.json";
import { pickLanguage, setLanguage, t } from "./i18n";
import { createInitialState, dateLabel, money, compactMoney, relabelDemo, setToday } from "./data";
import { rangeLabel } from "./period";

type Texts = { [key: string]: unknown };
// Пути к строкам; формы множественного числа — один путь без суффикса
function leaves(texts: Texts, prefix = ""): string[] {
  return Object.entries(texts).flatMap(([key, value]) =>
    typeof value === "object" && value !== null
      ? leaves(value as Texts, `${prefix}${key}.`)
      : [`${prefix}${key.replace(/_(one|few|many|other)$/, "")}`],
  );
}
const unique = (list: string[]) => [...new Set(list)].sort();

afterEach(() => setLanguage("ru"));

describe("перевод", () => {
  it("в en.json все тексты ru.json и ничего лишнего", () => {
    expect(unique(leaves(en))).toEqual(unique(leaves(ru)));
  });

  it("в английских текстах нет русских букв", () => {
    const russian = JSON.stringify(en).match(/"[^"]*[А-Яа-я][^"]*"/g);
    expect(russian).toBeNull();
  });

  it("язык — первый подходящий из языков браузера, иначе русский", () => {
    expect(pickLanguage(["de-DE", "en-GB"])).toBe("en");
    expect(pickLanguage(["ru-RU", "en"])).toBe("ru");
    expect(pickLanguage(["fr"])).toBe("ru");
  });

  it("английские суммы и даты", () => {
    setToday("2026-11-25");
    setLanguage("en");
    expect(money(120000, "USD")).toBe("$1,200");
    expect(money(-125050)).toBe("-₽1,250.50");
    expect(compactMoney(-123400000)).toBe("-₽1,234k");
    expect(dateLabel("2026-11-25")).toBe("Today, 25 November");
    expect(rangeLabel(["2026-11-23", "2026-11-29"])).toBe("23 – 29 November");
    expect(t("nav.home")).toBe("Home");
    setLanguage("ru");
    expect(money(120000, "USD")).toBe("1\u00a0200\u00a0$");
    expect(t("nav.home")).toBe("Главная");
  });

  it("демо переходит на английский, переименованное остается", () => {
    setLanguage("ru");
    const state = createInitialState();
    const renamed = { ...state, items: state.items.map((item) => (item.id === "cafe" ? { ...item, name: "Кофейни" } : item)) };
    setLanguage("en");
    const next = relabelDemo(renamed, "ru");
    const name = (id: string) => next.items.find((item) => item.id === id)!.name;
    expect(name("food")).toBe("Groceries");
    expect(name("credit-card")).toBe("Credit card");
    expect(name("cafe")).toBe("Кофейни");
    expect(next.chat.find((message) => message.id === "h1")!.text).toBe("Fuel 2900 from my card");
    expect(JSON.stringify(next)).not.toMatch(/Записал|Продукты/);
    setLanguage("ru");
  });
});
