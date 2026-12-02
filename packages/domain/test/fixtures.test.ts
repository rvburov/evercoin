// Все примеры shared/fixtures/domain.json: те же ответы ждут от Swift и Kotlin
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as domain from "../src/index.js";
import type { LedgerEntry, LedgerItem } from "../src/index.js";

interface Case {
  args: unknown[];
  expected: unknown;
}
const fixtures = JSON.parse(readFileSync(new URL("../../../shared/fixtures/domain.json", import.meta.url), "utf8")) as {
  ledger: { items: LedgerItem[]; entries: LedgerEntry[] };
} & Record<"dates" | "repeat" | "period" | "money" | "balance", Record<string, Case[]>>;

const { items, entries } = fixtures.ledger;
const upTo = (date: string | null) => entries.filter((entry) => !date || entry.date <= date);
// Аргументы примеров баланса — короче, чем у функций: книга общая
const balance: Record<string, (...args: never[]) => unknown> = {
  accountBalance: (id: string, date: string | null) => domain.accountBalance(items.find((item) => item.id === id)!, upTo(date)),
  itemTotal: (id: string, date: string | null) => domain.itemTotal(id, upTo(date)),
  totals: (currency: string, range: [string, string]) => domain.totals(items, domain.entriesBetween(entries, range), currency),
  totalBalance: (currency: string, date: string | null) => domain.totalBalance(items, entries, currency, date ?? undefined),
};

for (const section of ["dates", "repeat", "period", "money", "balance"] as const)
  describe(section, () => {
    for (const [name, cases] of Object.entries(fixtures[section])) {
      const fn = (section === "balance" ? balance[name] : (domain as unknown as Record<string, unknown>)[name]) as (...args: unknown[]) => unknown;
      it(name, () => {
        expect(typeof fn, name).toBe("function");
        for (const { args, expected } of cases) expect(fn(...args), `${name}(${JSON.stringify(args)})`).toEqual(expected);
      });
    }
  });
