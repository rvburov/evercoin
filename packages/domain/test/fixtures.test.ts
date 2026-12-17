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
  ledger: { items: LedgerItem[]; entries: LedgerEntry[]; rates: { date: string; values: Record<string, number> }[] };
  interest: { ledger: { items: LedgerItem[]; entries: LedgerEntry[] } } & Record<"accrualDates" | "interestFor", Case[]>;
  terms: Record<"payRows" | "monthlyPayment" | "termEnd", Case[]>;
} & Record<"dates" | "repeat" | "period" | "money" | "balance" | "rates" | "memory", Record<string, Case[]>>;

const { items, entries } = fixtures.ledger;
const rates = domain.ratesFrom(fixtures.ledger.rates);
const upTo = (date: string | null) => entries.filter((entry) => !date || entry.date <= date);
// Аргументы примеров баланса — короче, чем у функций: книга общая
const balance: Record<string, (...args: never[]) => unknown> = {
  accountBalance: (id: string, date: string | null) => domain.accountBalance(items.find((item) => item.id === id)!, upTo(date)),
  itemTotal: (id: string, date: string | null) => domain.itemTotal(id, upTo(date)),
  totals: (currency: string, range: [string, string]) => domain.totals(items, domain.entriesBetween(entries, range), currency),
  totalBalance: (currency: string, date: string | null) => domain.totalBalance(items, entries, currency, date ?? undefined),
  totalsConverted: (currency: string, range: [string, string]) =>
    domain.totals(items, domain.entriesBetween(entries, range), currency, rates),
  totalBalanceConverted: (currency: string, date: string | null) =>
    domain.totalBalance(items, entries, currency, date ?? undefined, rates),
  itemTotalIn: (id: string, currency: string, date: string | null) => domain.itemTotalIn(items, id, upTo(date), currency, rates),
};
// Курсы — общие с книгой; null в ответе — курса нет
const rated: Record<string, (...args: never[]) => unknown> = {
  convert: (amount: number, from: string, to: string, date: string | null) =>
    domain.convert(amount, from, to, rates, date ?? undefined) ?? null,
};

for (const section of ["dates", "repeat", "period", "money", "balance", "rates", "memory"] as const)
  describe(section, () => {
    for (const [name, cases] of Object.entries(fixtures[section])) {
      const fn = (section === "balance" ? balance[name] : section === "rates" ? rated[name] : (domain as unknown as Record<string, unknown>)[name]) as (...args: unknown[]) => unknown;
      it(name, () => {
        expect(typeof fn, name).toBe("function");
        for (const { args, expected } of cases) expect(fn(...args), `${name}(${JSON.stringify(args)})`).toEqual(expected);
      });
    }
  });

// Проценты: своя книга — вклад, кредит и карта
describe("interest", () => {
  const { items: book, entries: moves } = fixtures.interest.ledger;
  const interest: Record<"accrualDates" | "interestFor", (...args: never[]) => unknown> = {
    accrualDates: (day: number, after: string, upTo: string, until: string | null) =>
      domain.accrualDates(day, after, upTo, until ?? undefined),
    interestFor: (id: string, rate: number, side: domain.InterestSide, from: string, to: string) =>
      domain.interestFor(book.find((item) => item.id === id)!, moves, rate, side, from, to),
  };
  for (const name of ["accrualDates", "interestFor"] as const)
    it(name, () => {
      const fn = interest[name] as (...args: unknown[]) => unknown;
      for (const { args, expected } of fixtures.interest[name])
        expect(fn(...args), `${name}(${JSON.stringify(args)})`).toEqual(expected);
    });
});

describe("terms", () => {
  const terms: Record<"payRows" | "monthlyPayment" | "termEnd", (...args: never[]) => unknown> = {
    payRows: (opening: number, rule: domain.PayRule, own: domain.Terms, side: domain.InterestSide, grows: boolean) => {
      const rows = domain.payRows({ id: "a", opening }, [], rule, own, side, { grows });
      return [rows.length, rows[0]!.pay, rows.at(-1)!.date, rows.at(-1)!.pay, domain.totalOf(rows, "interest")];
    },
    monthlyPayment: domain.monthlyPayment,
    termEnd: (start: string, term: { count: number; unit: domain.TermUnit }, day: number | null) => domain.termEnd(start, term, day ?? undefined),
  };
  for (const name of ["payRows", "monthlyPayment", "termEnd"] as const)
    it(name, () => {
      const fn = terms[name] as (...args: unknown[]) => unknown;
      for (const { args, expected } of fixtures.terms[name]) expect(fn(...args), `${name}(${JSON.stringify(args)})`).toEqual(expected);
    });
});
