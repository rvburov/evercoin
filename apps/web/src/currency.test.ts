// Счета в разных валютах: остаток с «Зачислено», итоги по курсу, запросы к API.
import { describe, expect, it } from "vitest";
import type { ApiBook, ApiItem, ApiOperation, ApiSettings } from "./api";
import {
  accountBalance,
  altMoney,
  defaultPreferences,
  entriesIn,
  money,
  sharePercent,
  totalBalance,
  totals,
  type Entry,
  type FinanceItem,
  type FinanceState,
} from "./data";
import { emptySnapshot, mergeChanges, planChanges, toState } from "./server";

const account = (id: string, currency: FinanceItem["currency"], opening = 0): FinanceItem => ({
  id,
  kind: "account",
  name: id,
  icon: "card",
  budget: 0,
  opening,
  included: true,
  goal: false,
  currency,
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
const entry = (id: string, sourceId: string, targetId: string, amount: number, extra: Partial<Entry> = {}): Entry => ({
  id,
  sourceId,
  targetId,
  amount,
  date: "2026-11-20",
  note: "",
  tags: [],
  repeat: null,
  ...extra,
});

function state(): FinanceState {
  return {
    version: 3,
    items: [
      category("salary", "income"),
      account("card", "RUB", 2_000_000),
      account("usd", "USD", 10_000),
      category("cafe", "expense"),
    ],
    entries: [
      entry("in", "salary", "card", 5_000_000),
      // 11 200 ₽ → 125 $
      entry("fx", "card", "usd", 1_120_000, { targetAmount: 12_500 }),
      entry("lunch", "card", "cafe", 50_000),
      entry("trip", "usd", "cafe", 2_000),
    ],
    preferences: defaultPreferences(),
    chat: [],
  };
}

// Рублей за доллар: 90 с 1 ноября, 80 с 20 ноября
const RATES = {
  dates: ["2026-11-01", "2026-11-20"],
  values: [
    { USD: 1, RUB: 90 },
    { USD: 1, RUB: 80 },
  ],
};
const plain = (text?: string) => text?.replace(/\s/g, " ");

describe("счета в разных валютах", () => {
  it("на счет приходит «Зачислено», со счета уходит «Списано»", () => {
    const s = state();
    expect(accountBalance(s.items[1]!, s.entries)).toBe(2_000_000 + 5_000_000 - 1_120_000 - 50_000);
    expect(accountBalance(s.items[2]!, s.entries)).toBe(10_000 + 12_500 - 2_000);
  });

  it("без курсов в итоги идет только основная валюта", () => {
    const s = state();
    expect(totalBalance(s)).toBe(5_830_000);
    expect(totals(s, s.entries)).toEqual({ income: 5_000_000, expense: 50_000 });
    expect(entriesIn(s, s.entries).map((e) => e.id)).toEqual(["in", "fx", "lunch"]);
    expect(altMoney(s, 2_000, "USD")).toBeUndefined();
  });

  it("другие валюты — по курсу: операции на их день, баланс на конец периода", () => {
    const s = { ...state(), rates: RATES };
    // 205 $ по 80 ₽
    expect(totalBalance(s)).toBe(5_830_000 + 1_640_000);
    // 10 ноября операций еще нет: 20 000 ₽ и 100 $ по 90 ₽
    expect(totalBalance(s, "2026-11-10")).toBe(2_000_000 + 900_000);
    expect(totals(s, s.entries)).toEqual({ income: 5_000_000, expense: 50_000 + 160_000 });
    expect(entriesIn(s, s.entries).map((e) => e.id)).toEqual(["in", "fx", "lunch", "trip"]);
    // Серым под суммой в другой валюте — в основной на день операции
    expect(plain(altMoney(s, 2_000, "USD", "2026-11-20"))).toBe("1 600 ₽");
    expect(plain(altMoney(s, 2_000, "USD", "2026-11-05"))).toBe("1 800 ₽");
    expect(plain(altMoney(s, -2_000, "USD"))).toBe("−1 600 ₽");
    expect(altMoney(s, 2_000, "RUB")).toBeUndefined();
    expect(altMoney(s, 2_000, "EUR")).toBeUndefined();
  });

  it("основная валюта — доллар: рубли пересчитаны по курсу", () => {
    const s = { ...state(), rates: RATES };
    s.preferences.currency = "USD";
    expect(totalBalance(s)).toBe(20_500 + 72_875);
    expect(totals(s, s.entries)).toEqual({ income: 62_500, expense: 2_000 + 625 });
    expect(plain(altMoney(s, 50_000, "RUB", "2026-11-20"))).toBe("6,25 $");
  });

  it("знак валюты в суммах", () => {
    expect(money(12_500, "USD").replace(/ /g, " ")).toBe("125 $");
    expect(money(-150, "EUR").replace(/ /g, " ")).toBe("-1,50 €");
    expect(money(100)).toMatch(/₽$/);
  });

  it("доля в статистике: от 1% целые, меньше — две значащие цифры, без «<1%»", () => {
    expect(sharePercent(505_000, 560_083)).toBe("90%");
    expect(sharePercent(3_683, 560_083)).toBe("0,66%");
    expect(sharePercent(500, 560_083)).toBe("0,089%");
    expect(sharePercent(1, 2)).toBe("50%");
    expect(sharePercent(0, 100)).toBe("0%");
    expect(sharePercent(5, 0)).toBe("0%");
  });
});

describe("валюта и «Зачислено» на сервере", () => {
  const BOOK: ApiBook = { id: "b1", name: "Учет", timezone: "Europe/Moscow", role: "owner", rev: 1 };
  const { password: _p, gracePeriod: _g, biometric: _b, ...settings } = defaultPreferences();
  const apiItem = (id: string, kind: ApiItem["kind"], currency: string | null): ApiItem => ({
    id,
    kind,
    name: id,
    icon: "card",
    color: null,
    currency,
    opening: 0,
    included: true,
    archived: false,
    position: 0,
    budget: 0,
    accountType: null,
    interest: null,
    system: null,
    rev: 1,
    deleted: false,
  });
  const fx: ApiOperation = {
    id: "fx",
    kind: "transfer",
    sourceId: "card",
    targetId: "usd",
    amount: 1_120_000,
    targetAmount: 12_500,
    date: "2026-11-20",
    note: "",
    tagIds: [],
    origin: "manual",
    repeatRuleId: null,
    createdAt: "2026-11-20T10:00:00Z",
    rev: 1,
    deleted: false,
  };
  const snap = () =>
    mergeChanges(emptySnapshot(BOOK, settings as ApiSettings), {
      book: BOOK,
      rev: 1,
      items: [apiItem("card", "account", "RUB"), apiItem("usd", "account", "USD"), apiItem("cafe", "expense", null)],
      tags: [],
      operations: [fx],
      repeats: [],
    });
  const ids = () => "x";

  it("с сервера: курсы по дням", () => {
    const s = toState(
      { ...snap(), rates: [{ date: "2026-11-20", values: { USD: 1, RUB: 80 } }, { date: "2026-11-01", values: { USD: 1, RUB: 90 } }] },
      { password: false, gracePeriod: true, biometric: true },
      [],
    );
    expect(s.rates).toEqual(RATES);
    expect(totalBalance(s)).toBe(-1_120_000 + 1_000_000);
  });

  it("с сервера: валюта счета и сумма зачисления", () => {
    const s = toState(snap(), { password: false, gracePeriod: true, biometric: true }, []);
    expect(s.items.find((i) => i.id === "usd")?.currency).toBe("USD");
    expect(s.items.find((i) => i.id === "cafe")?.currency).toBeUndefined();
    expect(s.entries[0]).toMatchObject({ amount: 1_120_000, targetAmount: 12_500 });
  });

  it("новый счет в евро, перевод с «Зачислено» и его правка", () => {
    const prev = toState(snap(), { password: false, gracePeriod: true, biometric: true }, []);
    const next: FinanceState = {
      ...prev,
      items: [...prev.items, { ...account("eur", "EUR"), name: "Евро" }],
      entries: [
        entry("fx2", "card", "eur", 1_000_000, { targetAmount: 10_000 }),
        ...prev.entries.map((e) => (e.id === "fx" ? { ...e, targetAmount: 13_000 } : e)),
      ],
    };
    const steps = planChanges(snap(), prev, next, ids);
    expect(steps.find((step) => step.path === "/books/b1/items")?.body).toMatchObject({ id: "eur", currency: "EUR" });
    expect(steps.find((step) => step.path === "/books/b1/operations")?.body).toMatchObject({ id: "fx2", targetAmount: 10_000 });
    expect(steps.find((step) => step.path === "/books/b1/operations/fx")).toEqual({
      method: "PATCH",
      path: "/books/b1/operations/fx",
      body: { targetAmount: 13_000 },
    });
  });

  it("перевод стал в одной валюте — «Зачислено» снимается", () => {
    const prev = toState(snap(), { password: false, gracePeriod: true, biometric: true }, []);
    const { targetAmount: _t, ...plain } = prev.entries[0]!;
    const next: FinanceState = { ...prev, entries: [{ ...plain, targetId: "card2" }] };
    next.items = [...prev.items, account("card2", "RUB")];
    const steps = planChanges(snap(), prev, next, ids);
    expect(steps.find((step) => step.path === "/books/b1/operations/fx")?.body).toEqual({
      targetId: "card2",
      targetAmount: null,
    });
  });
});
