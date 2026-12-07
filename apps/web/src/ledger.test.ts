// Индекс остатков (ledger.ts) считает то же, что packages/domain:
// сверка на случайных книгах — счета в разных валютах, архивные и не
// в балансе, переводы между валютами, остаток до первой операции.
import { describe, expect, it } from "vitest";
import { accountBalance, totalBalance, type LedgerEntry, type LedgerItem } from "@evercoin/domain";
import { ledgerOf } from "./ledger";

function seeded(seed: number) {
  let value = seed;
  return () => {
    value = (value * 1664525 + 1013904223) % 4294967296;
    return value / 4294967296;
  };
}

function book(seed: number) {
  const random = seeded(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  const accounts: LedgerItem[] = Array.from({ length: 12 }, (_, index) => ({
    id: `a${index}`,
    kind: "account",
    opening: Math.floor(random() * 100_000) - 20_000,
    included: random() > 0.2,
    archived: random() > 0.7,
    ...(random() > 0.75 ? { currency: "USD" } : {}),
  }));
  const others: LedgerItem[] = [
    { id: "salary", kind: "income", opening: 0, included: true },
    { id: "food", kind: "expense", opening: 0, included: true },
    { id: "cafe", kind: "expense", opening: 0, included: true },
  ];
  const day = () => `2025-${String(1 + Math.floor(random() * 12)).padStart(2, "0")}-${String(1 + Math.floor(random() * 28)).padStart(2, "0")}`;
  const entries: LedgerEntry[] = Array.from({ length: 600 }, () => {
    const roll = random();
    const account = pick(accounts);
    const amount = 1 + Math.floor(random() * 50_000);
    if (roll < 0.2) return { sourceId: "salary", targetId: account.id, amount, date: day() };
    if (roll < 0.85) return { sourceId: account.id, targetId: pick(["food", "cafe"]), amount, date: day() };
    const target = pick(accounts);
    return {
      sourceId: account.id,
      targetId: target.id,
      amount,
      ...(random() > 0.5 ? { targetAmount: Math.floor(amount / 3) } : {}),
      date: day(),
    };
  });
  return { items: [...accounts, ...others], accounts, entries };
}

describe("индекс остатков", () => {
  for (const seed of [1, 7, 42]) {
    it(`совпадает с packages/domain на случайной книге ${seed}`, () => {
      const { items, accounts, entries } = book(seed);
      const ledger = ledgerOf(items, entries);
      const dates = ["2024-12-31", "2025-01-01", "2025-03-15", "2025-06-30", "2025-12-28", "2026-01-01", undefined];
      for (const date of dates) {
        const upTo = date ? entries.filter((entry) => entry.date <= date) : entries;
        for (const account of accounts) expect(ledger.balance(account.id, date)).toBe(accountBalance(account, upTo));
        for (const currency of ["RUB", "USD", "EUR"])
          expect(ledger.total(currency, date)).toBe(totalBalance(items, entries, currency, date));
      }
    });
  }

  it("строится один раз на пару массивов; новый массив операций — новый индекс", () => {
    const { items, entries } = book(3);
    expect(ledgerOf(items, entries)).toBe(ledgerOf(items, entries));
    expect(ledgerOf(items, [...entries])).not.toBe(ledgerOf(items, entries));
  });

  it("быстро на большой книге: 12 000 операций и год остатков по дням", () => {
    const { items, accounts } = book(5);
    const random = seeded(9);
    const entries: LedgerEntry[] = Array.from({ length: 12_000 }, (_, index) => ({
      sourceId: accounts[index % accounts.length]!.id,
      targetId: "food",
      amount: 1 + Math.floor(random() * 10_000),
      date: `20${String(19 + Math.floor(random() * 8)).padStart(2, "0")}-${String(1 + Math.floor(random() * 12)).padStart(2, "0")}-${String(1 + Math.floor(random() * 28)).padStart(2, "0")}`,
    }));
    const start = performance.now();
    const ledger = ledgerOf(items, entries);
    for (let day = 0; day < 365; day++) {
      const date = new Date(Date.UTC(2025, 0, 1 + day)).toISOString().slice(0, 10);
      ledger.total("RUB", date);
      for (const account of accounts) ledger.balance(account.id, date);
    }
    // Прежний расчет — около 365 × 12 счетов × 12 000 операций; здесь доли секунды
    expect(performance.now() - start).toBeLessThan(500);
  });
});
