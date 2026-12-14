// Память помощника на экране: счет встреч, перенос, правка карточки и уроки
// из исправленной операции.
import { describe, expect, it } from "vitest";
import type { Entry, FinanceItem, Memory } from "./data";
import { corrections, liveMemories, searchMemories, sortMemories, staleMemories, usageOf, withEdit, withLesson, withMemory } from "./memory";

const item = (id: string, kind: FinanceItem["kind"], extra: Partial<FinanceItem> = {}): FinanceItem => ({
  id, kind, name: id, icon: "money", budget: 0, opening: 0, included: true, goal: false, ...extra,
});
const items = [item("card", "account"), item("credit", "account"), item("old", "account", { archived: true }), item("food", "expense"), item("cafe", "expense"), item("salary", "income")];
const row = (id: string, itemId: string | null, names: string[], extra: Partial<Memory> = {}): Memory => ({
  id, kind: "expense", name: names[0]!, names, itemId, ask: false, manual: false, createdAt: "2026-11-01T10:00:00Z", ...extra,
});
const memories = [
  row("lenta", "food", ["Лента", "LENTA"]),
  row("kebab", "cafe", ["KEBAB"]),
  row("ozon", null, ["OZON"], { ask: true }),
  row("mir", "card", ["MIR-0001"], { kind: "account" }),
  row("gone", "old", ["MIR-0009"], { kind: "account" }),
];
const op = (id: string, extra: Partial<Entry> = {}): Entry => ({
  id, sourceId: "card", targetId: "food", amount: 100, date: "2026-11-20", note: "", tags: [], repeat: null, ...extra,
});

describe("память помощника", () => {
  it("счет в архиве в списке не виден, но запись не пропала", () => {
    expect(liveMemories({ items, memories }).map((entry) => entry.id)).toEqual(["lenta", "kebab", "ozon", "mir"]);
    expect(liveMemories({ items: items.map((one) => ({ ...one, archived: false })), memories })).toHaveLength(5);
  });

  it("сколько раз и когда в последний — из операций, с разными написаниями", () => {
    const entries = [
      op("1", { place: "LENTA-1201", card: "MIR-0001", date: "2026-11-02" }),
      op("2", { place: "лента", date: "2026-11-21" }),
      // До памяти магазин записи помощника — в заметке; своя заметка — не магазин
      op("3", { note: "LENTA", origin: "assistant" }),
      op("4", { note: "Лента" }),
      op("5", { place: "KEBAB", targetId: "cafe" }),
    ];
    const usage = usageOf({ items, entries, memories });
    expect(usage.get("lenta")).toEqual({ count: 3, last: "2026-11-21" });
    expect(usage.get("mir")).toEqual({ count: 1, last: "2026-11-02" });
    expect(usage.has("ozon")).toBe(false);
    expect(sortMemories(memories.slice(0, 2), usage, "often").map((entry) => entry.id)).toEqual(["lenta", "kebab"]);
    expect(staleMemories(liveMemories({ items, memories }), usage, "2027-11-21").map((entry) => entry.id)).toEqual(["kebab", "ozon"]);
  });

  it("поиск — по названию и по тому, как пишет банк", () => {
    expect(searchMemories(memories, "лен").map((entry) => entry.id)).toEqual(["lenta"]);
    expect(searchMemories(memories, "кебаб").map((entry) => entry.id)).toEqual(["kebab"]);
    expect(searchMemories(memories, "0001").map((entry) => entry.id)).toEqual(["mir"]);
  });

  it("один магазин — одна статья: название уходит из прежней записи", () => {
    const next = withMemory(memories, row("new", "cafe", ["LENTA"]));
    expect(next.filter((entry) => entry.kind === "expense" && entry.itemId === "food")).toEqual([]);
    expect(next.find((entry) => entry.id === "new")?.itemId).toBe("cafe");
  });

  it("правка карточки ложится поверх нового: помощник запомнил, пока она открыта", () => {
    const after = withMemory(memories.filter((entry) => entry.id !== "kebab"), row("mine", "food", ["Рынок"], { manual: true }));
    const now = [...memories, row("fresh", "cafe", ["PEKARNYA"])];
    expect(withEdit(now, { before: memories, after }).map((entry) => entry.id)).toEqual(["lenta", "ozon", "mir", "gone", "fresh", "mine"]);
  });

  it("исправили операцию: догадку помощника — молча, ответ человека — с вопросом", () => {
    const state = { items, memories };
    const guess = op("1", { place: "PEKARNYA", origin: "assistant" });
    expect(corrections(state, guess, { sourceId: "card", targetId: "cafe" })).toEqual([{ kind: "expense", name: "PEKARNYA", itemId: "cafe" }]);
    const answered = op("2", { place: "KEBAB", targetId: "cafe", card: "MIR-0001" });
    const found = corrections(state, answered, { sourceId: "credit", targetId: "food" });
    expect(found.map(({ kind, itemId, known }) => [kind, itemId, known?.id])).toEqual([["expense", "food", "kebab"], ["account", "credit", "mir"]]);
    // Вид операции другой, статья прежняя, «спрашивать каждый раз» — не урок
    expect(corrections(state, answered, { sourceId: "card", targetId: "credit" })).toEqual([]);
    expect(corrections(state, answered, { sourceId: "card", targetId: "cafe" })).toEqual([]);
    expect(corrections(state, op("3", { place: "OZON" }), { sourceId: "card", targetId: "cafe" })).toEqual([]);
    const learned = withLesson(memories, found[0]!)!;
    expect(learned.entry).toMatchObject({ id: "kebab", itemId: "food" });
    expect(learned.list).toHaveLength(memories.length);
  });
});
