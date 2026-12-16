// Архив: порядок строк, остаток в балансе, подписи «Был в деле»
import { describe, expect, it } from "vitest";
import { archiveInBalance, archiveRows, archivedAfter, usedSpan } from "./Archive";
import { createInitialState, type Entry, type FinanceItem } from "./data";

const account = (id: string, name: string, extra: Partial<FinanceItem> = {}): FinanceItem => ({
  id, name, icon: "card", kind: "account", budget: 0, opening: 0, included: true, goal: false, archived: true, ...extra,
});
const move = (id: string, sourceId: string, targetId: string, amount: number, date: string): Entry => ({
  id, sourceId, targetId, amount, date, note: "", tags: [], repeat: null,
});

function book() {
  const state = createInitialState();
  state.items.push(account("left", "С остатком"), account("outside", "Не в балансе", { included: false }), account("empty", "Пустой"), account("never", "Без операций"));
  state.entries.push(
    move("1", "card", "left", 120_000, "2026-11-12"),
    move("2", "card", "outside", 50_000, "2026-11-03"),
    move("3", "card", "empty", 70_000, "2026-09-01"),
    move("4", "empty", "food", 70_000, "2026-09-04"),
    // День еще не наступил — не в счет
    move("5", "empty", "food", 70_000, "2026-12-30"),
  );
  return state;
}

describe("архив", () => {
  it("последняя операция позже — выше; остаток и число операций — до сегодня", () => {
    const rows = archiveRows(book(), "account");
    expect(rows.map((row) => [row.item.id, row.rest, row.used?.count ?? 0])).toEqual([
      ["left", 120_000, 1],
      ["outside", 50_000, 1],
      ["empty", 0, 2],
      ["never", 0, 0],
    ]);
    expect(rows[2]!.used).toMatchObject({ first: "2026-09-01", last: "2026-09-04" });
    expect(archiveInBalance(book(), rows)).toBe(120_000);
    expect(archiveRows(book(), "expense")).toEqual([]);
  });

  it("удалили операцию архивного счета — новый остаток без разрывов; у живого счета — ничего", () => {
    const state = book();
    const entry = state.entries.find((row) => row.id === "4")!;
    expect(archivedAfter(state, entry)).toEqual({ name: "Пустой", sum: "700 ₽" });
    expect(archivedAfter(state, move("6", "card", "food", 100, "2026-11-01"))).toBeNull();
  });

  it("был в деле: день, дни одного месяца, месяцы", () => {
    expect(usedSpan({ first: "2026-11-12", last: "2026-11-12" })).toBe("12 ноября 2026");
    expect(usedSpan({ first: "2026-11-03", last: "2026-11-12" })).toBe("3 – 12 ноября 2026");
    expect(usedSpan({ first: "2022-03-03", last: "2026-03-12" })).toBe("март 2022 – март 2026");
  });
});
