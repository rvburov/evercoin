// Память помощника: названия магазинов и карт
import { describe, expect, it } from "vitest";
import { cardIn, findMemory, learnMemory, matchMemories, saveMemory, type MemoryEntry } from "../src/memory.js";

const entry = (id: string, name: string, itemId: string, values: Partial<MemoryEntry> = {}): MemoryEntry => ({
  id,
  kind: "expense",
  name,
  names: [name],
  itemId,
  ask: false,
  manual: false,
  ...values,
});
const shops = [
  entry("m", "МАГНИТ", "food"),
  entry("mk", "Магнит Косметик", "beauty"),
  entry("l", "LENTA", "food"),
  entry("v", "VKUSNOITOCHKA", "cafe"),
];

describe("поиск в тексте", () => {
  const ids = (text: string) => matchMemories(text, "expense", shops).map((row) => row.id);
  it("номер магазина, город и латиница не мешают", () => {
    expect(ids("MIR-0001 19:25 Покупка 470р LENTA-1201 Баланс: 12 000р")).toEqual(["l"]);
    expect(ids("обед вкусно и точка 450")).toEqual(["v"]);
    expect(ids("купил в Ленте")).toEqual([]);
  });
  it("длинное название важнее короткого внутри него", () => {
    expect(ids("Покупка 300р MAGNIT KOSMETIK")).toEqual(["mk"]);
    expect(ids("Покупка 300р MAGNIT MM 12")).toEqual(["m"]);
  });
  it("карта — по названию и по четырем цифрам, если счет один", () => {
    const cards = [
      entry("a", "MIR-0001", "credit", { kind: "account" }),
      entry("b", "MIR-0002", "debit", { kind: "account" }),
      entry("c", "*4321", "debit", { kind: "account" }),
    ];
    expect(findMemory("МИР 0001", "account", cards)?.id).toBe("a");
    expect(findMemory("*0002", "account", cards)?.id).toBe("b");
    expect(findMemory("СЧЕТ4321", "account", cards)?.id).toBe("c");
    expect(findMemory("VISA0001", "account", cards)).toBeUndefined();
    // Сумма с теми же цифрами — не карта
    expect(matchMemories("Списание 4321р", "account", cards)).toEqual([]);
  });
});

describe("карта в SMS", () => {
  it("находит карту, а не сумму", () => {
    expect(cardIn("СЧЕТ4321 10:02 Перевод 5000р")).toBe("СЧЕТ4321");
    expect(cardIn("Покупка, карта *1234. 250 RUB")).toBe("*1234");
    expect(cardIn("Оплата картой 1000р в магазине")).toBeNull();
    expect(cardIn("Оплата 1200 руб 12.12.2026")).toBeNull();
  });
});

describe("запись", () => {
  it("название уходит из прежней записи: у магазина одна статья", () => {
    const { save, forget } = saveMemory(shops, entry("n", "Лента", "home"));
    expect(forget).toEqual(["l"]);
    expect(save.map((row) => row.id)).toEqual(["n"]);
  });
  it("у прежней записи остаются другие названия", () => {
    const list = [entry("x", "KEBAB", "cafe", { names: ["KEBAB", "KEBAB HOUSE"] })];
    const { save, forget } = saveMemory(list, entry("n", "Кебаб", "food", { names: [] }));
    expect(forget).toEqual([]);
    expect(save[1]).toMatchObject({ id: "x", name: "KEBAB HOUSE", names: ["KEBAB HOUSE"] });
  });
  it("ответ про известный магазин меняет его статью, про новый — добавляет", () => {
    const create = (row: MemoryEntry) => ({ ...row, id: "new" });
    expect(learnMemory(shops, { kind: "expense", name: "ЛЕНТА 12", itemId: "home" }, create)).toMatchObject({ id: "l", itemId: "home" });
    expect(learnMemory(shops, { kind: "expense", name: "KEBAB", itemId: "cafe" }, create)).toMatchObject({ id: "new", names: ["KEBAB"], itemId: "cafe" });
    expect(learnMemory(shops, { kind: "expense", name: " — ", itemId: "cafe" }, create)).toBeNull();
  });
});
