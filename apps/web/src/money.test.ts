// Как движутся деньги — примеры из docs/MONEY.md: доход, перевод, расход,
// кредит в балансе минусом, рефинансирование и удаление счета с переносом.
import { describe, expect, it } from "vitest";
import {
  accountBalance,
  defaultPreferences,
  totalBalance,
  totals,
  type Entry,
  type FinanceItem,
  type FinanceState,
} from "./data";

const RUB = 100;
const account = (id: string, opening: number, extra: Partial<FinanceItem> = {}): FinanceItem => ({
  id,
  kind: "account",
  name: id,
  icon: "card",
  budget: 0,
  opening: opening * RUB,
  included: true,
  goal: false,
  ...extra,
});
const category = (id: string, kind: "income" | "expense"): FinanceItem => ({
  id,
  kind,
  name: id,
  icon: "cart",
  budget: 0,
  opening: 0,
  included: true,
  goal: false,
});
let seq = 0;
const op = (sourceId: string, targetId: string, amount: number, date: string): Entry => ({
  id: `op${++seq}`,
  sourceId,
  targetId,
  amount: amount * RUB,
  date,
  note: "",
  tags: [],
  repeat: null,
});

// Текущий счет 1 000 000 ₽ и кредит −500 000 ₽ с 1 ноября
function book(...entries: Entry[]): FinanceState {
  return {
    version: 3,
    items: [
      category("salary", "income"),
      account("current", 1_000_000, { accountType: "current" }),
      account("loan", -500_000, { accountType: "loan" }),
      account("card", 0, { accountType: "loan" }),
      category("food", "expense"),
    ],
    entries,
    preferences: defaultPreferences(),
    chat: [],
  };
}
const balanceOf = (state: FinanceState, id: string, date?: string) =>
  accountBalance(
    state.items.find((item) => item.id === id)!,
    date ? state.entries.filter((entry) => entry.date <= date) : state.entries,
  );
const novemberTotals = (state: FinanceState) =>
  totals(
    state,
    state.entries.filter((entry) => entry.date >= "2026-11-01" && entry.date <= "2026-11-30"),
  );

describe("как движутся деньги", () => {
  it("баланс — все счета вместе, кредит минусом: 1 000 000 − 500 000 = 500 000", () => {
    expect(totalBalance(book()) / RUB).toBe(500_000);
  });

  it("доход: счет растет, доход виден, баланс растет", () => {
    const state = book(op("salary", "current", 80_000, "2026-11-05"));
    expect(balanceOf(state, "current") / RUB).toBe(1_080_000);
    expect(novemberTotals(state)).toEqual({ income: 80_000 * RUB, expense: 0 });
    expect(totalBalance(state) / RUB).toBe(580_000);
  });

  it("перевод: с одного счета ушло, на другой пришло, баланс тот же", () => {
    const state = book(op("current", "loan", 100_000, "2026-11-10"));
    expect(balanceOf(state, "current") / RUB).toBe(900_000);
    expect(balanceOf(state, "loan") / RUB).toBe(-400_000);
    expect(novemberTotals(state)).toEqual({ income: 0, expense: 0 });
    expect(totalBalance(state) / RUB).toBe(500_000);
  });

  it("расход с кредитки: долг растет, расход виден, баланс меньше", () => {
    const state = book(op("card", "food", 3_000, "2026-11-12"));
    expect(balanceOf(state, "card") / RUB).toBe(-3_000);
    expect(novemberTotals(state)).toEqual({ income: 0, expense: 3_000 * RUB });
    expect(totalBalance(state) / RUB).toBe(497_000);
  });

  it("взяли кредит и рефинансировали: деньги и долг переходят переводом, баланс тот же", () => {
    const state = book(op("card", "current", 50_000, "2026-11-15"));
    expect(totalBalance(state) / RUB).toBe(500_000);
    // Новый кредит гасит старый целиком
    state.items.push(account("refi", 0, { accountType: "loan" }));
    state.entries.push(op("refi", "loan", 500_000, "2026-11-20"));
    expect(balanceOf(state, "loan")).toBe(0);
    expect(balanceOf(state, "refi") / RUB).toBe(-500_000);
    expect(totalBalance(state) / RUB).toBe(500_000);
  });

  it("за любой период: баланс на конец − баланс на начало = доход − расход", () => {
    const state = book(
      op("salary", "current", 80_000, "2026-11-05"),
      op("current", "loan", 20_000, "2026-11-15"),
      op("card", "food", 7_500, "2026-11-18"),
      op("current", "food", 12_000, "2026-11-25"),
    );
    const { income, expense } = novemberTotals(state);
    expect(totalBalance(state, "2026-11-30") - totalBalance(state, "2026-10-31")).toBe(income - expense);
  });

  it("удаленный счет пустой и остается в балансе прошлых дней", () => {
    const state = book(op("current", "loan", 100_000, "2026-11-10"));
    const before = totalBalance(state, "2026-11-09");
    // Перед удалением долг перенесли на текущий счет, счет — в архив
    state.entries.push(op("current", "loan", 400_000, "2026-11-28"));
    state.items = state.items.map((item) => (item.id === "loan" ? { ...item, archived: true } : item));
    expect(balanceOf(state, "loan")).toBe(0);
    expect(totalBalance(state) / RUB).toBe(500_000);
    expect(totalBalance(state, "2026-11-09")).toBe(before);
  });
});
