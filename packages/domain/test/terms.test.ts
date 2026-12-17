// Условия счетов: кредиты, займы, кредитка, вклад, вложения, долги. Графики,
// которые повторят Swift и Kotlin, — еще и в shared/fixtures/domain.json (terms)
import { describe, expect, it } from "vitest";
import * as domain from "../src/index.js";

const loan = (sum: number) => ({ id: "l", opening: -sum });
const rule = (extra: Partial<domain.PayRule> = {}): domain.PayRule => ({ rate: 1800, day: 25, since: "2026-11-25", until: "2029-11-25", ...extra });
const terms = (extra: Partial<domain.Terms> = {}): domain.Terms => ({ view: "bank-loan", sum: 50_000_000, start: "2026-11-25", method: "annuity", ...extra });
const PAY = domain.monthlyPayment("annuity", 50_000_000, 1800, 36);

describe("кредит", () => {
  it("аннуитетный: платеж, последний платеж и переплата", () => {
    const rows = domain.payRows(loan(50_000_000), [], rule({ payment: PAY }), terms(), "debt");
    expect(PAY).toBe(1_807_620);
    expect(rows).toHaveLength(36);
    expect(rows.at(-1)).toMatchObject({ date: "2029-11-25", pay: 1_785_848, left: 0 });
    expect(domain.totalOf(rows, "interest")).toBe(15_052_548);
  });
  it("дифференцированный: платеж уменьшается", () => {
    const payment = domain.monthlyPayment("diff", 50_000_000, 1800, 36);
    const rows = domain.payRows(loan(50_000_000), [], rule({ payment }), terms({ method: "diff" }), "debt");
    expect([rows[0]!.pay, rows.at(-1)!.pay, domain.totalOf(rows, "interest")]).toEqual([2_128_615, 1_410_118, 13_862_122]);
  });
  it("все в конце срока: один платеж", () => {
    const rows = domain.payRows(loan(50_000_000), [], rule(), terms({ method: "end" }), "debt");
    expect(rows).toHaveLength(1);
    // 1096 дней: 2028 год високосный
    expect(Math.abs(rows[0]!.interest - 27_000_000)).toBeLessThan(10);
  });
  it("проценты каждый месяц, долг в конце", () => {
    const rows = domain.payRows(loan(50_000_000), [], rule(), terms({ method: "interest" }), "debt");
    expect(rows[0]).toMatchObject({ principal: 0, left: 50_000_000 });
    expect(rows.at(-1)).toMatchObject({ principal: 50_000_000, left: 0 });
  });
  it("досрочно: меньше срок или меньше платеж", () => {
    const first = domain.payRows(loan(50_000_000), [], rule({ payment: PAY }), terms(), "debt").slice(0, 8);
    const paid = first.map((row) => ({ sourceId: "c", targetId: "l", amount: row.principal, date: row.date }));
    const { shorter, lighter } = domain.prepay(
      loan(50_000_000), paid, rule({ payment: PAY, last: first.at(-1)!.date }), terms(), "debt", 5_000_000, first.at(-1)!.date,
    );
    expect([shorter.until, shorter.saved]).toEqual(["2029-07-25", 2_412_681]);
    expect([lighter.payment, lighter.saved]).toEqual([1_586_203, 1_154_271]);
  });
  it("кредит уже идет: считаем с последнего прошедшего платежа", () => {
    const old = { ...terms(), start: "2026-03-25" };
    const running = rule({ payment: PAY, since: "2026-03-25", until: "2029-03-25" });
    expect(domain.startOf(running, old, "2026-11-25")).toEqual({ since: "2026-03-25", last: "2026-10-25" });
    expect(domain.startOf(running, old, "2026-11-26").last).toBe("2026-11-25");
    expect(domain.startOf(rule(), terms(), "2026-11-25")).toEqual({ since: "2026-11-25" });
    expect(domain.startOf(rule(), undefined, "2026-12-01")).toEqual({ since: "2026-12-01" });
  });
  it("день платежа не тот, что день выдачи: первый платеж в следующем месяце", () => {
    const dates = domain.dueDates(rule({ day: 27, until: domain.termEnd("2026-11-25", { count: 3, unit: "month" }, 27) }), terms(), "2026-11-25", "2030-01-01");
    expect(dates).toEqual(["2026-12-27", "2027-01-27", "2027-02-27"]);
  });
  it("проценты начисляются в другое число", () => {
    const own = domain.payOn(loan(50_000_000), [], rule({ payment: PAY }), terms({ accrualDay: 20 }), "debt", "2026-11-25", "2026-12-25");
    const usual = domain.interestFor(loan(50_000_000), [], 1800, "debt", "2026-11-25", "2026-12-20");
    expect(own.interest).toBe(usual);
  });
  it("без графика и без условий — только проценты, как раньше", () => {
    expect(domain.payOn(loan(1_000_000), [], rule({ payment: 500_000 }), undefined, "debt", "2026-11-25", "2026-12-25").principal).toBe(0);
  });
  it("рассрочка без ставки делится поровну", () => {
    const payment = domain.monthlyPayment("annuity", 6_000_000, 0, 12);
    const rows = domain.payRows(loan(6_000_000), [], rule({ rate: 0, payment, until: "2027-11-25" }), terms({ view: "org-loan", sum: 6_000_000 }), "debt");
    expect(rows.map((row) => row.pay)).toEqual(Array(12).fill(500_000));
  });
  it("ставка в день: 0,8 % на 30 дней", () => {
    const micro = domain.payRows(loan(1_000_000), [], rule({ rate: 29_200, until: "2026-12-25" }), terms({ view: "org-loan", method: "end", rateUnit: "day" }), "debt");
    expect(micro).toEqual([{ date: "2026-12-25", interest: 240_000, principal: 1_000_000, pay: 1_240_000, left: 0 }]);
  });
  it("выдали: проценты на плюс", () => {
    const given = domain.payRows({ id: "l", opening: 30_000_000 }, [], rule({ rate: 2000, until: "2027-11-25" }), terms({ view: "org-lent", method: "interest" }), domain.sideOf("loan", { view: "org-lent" }));
    expect(given).toHaveLength(12);
    expect(given.at(-1)).toMatchObject({ principal: 30_000_000, left: 0 });
  });
});

describe("по месяцам и на минимальный остаток", () => {
  const account = { id: "d", opening: 30_000_000 };
  it("за любой месяц — 1/12 ставки, и в конце короткого месяца", () => {
    const of = (from: string, to: string) => domain.interestFor(account, [], 1200, "asset", from, to, { basis: "month", day: 31 });
    expect([of("2026-11-30", "2026-12-31"), of("2027-01-31", "2027-02-28"), of("2026-11-30", "2027-02-28")]).toEqual([300_000, 300_000, 900_000]);
  });
  it("минимальный: сняли и вернули — считается меньший остаток", () => {
    const moves = [
      { sourceId: "d", targetId: "c", amount: 10_000_000, date: "2026-12-10" },
      { sourceId: "c", targetId: "d", amount: 10_000_000, date: "2026-12-12" },
    ];
    expect(domain.interestFor(account, moves, 1200, "asset", "2026-11-25", "2026-12-25", { base: "min" })).toBe(
      domain.interestFor({ id: "d", opening: 20_000_000 }, [], 1200, "asset", "2026-11-25", "2026-12-25"),
    );
  });
});

describe("вклад", () => {
  const deposit = { id: "d", opening: 30_000_000 };
  const own = rule({ rate: 1400, until: "2027-05-25" });
  it("с капитализацией, на другой счет и в конце", () => {
    const sum = (extra: domain.Terms, grows: boolean) => domain.totalOf(domain.payRows(deposit, [], own, { start: "2026-11-25", ...extra }, "asset", { grows }), "interest");
    expect([sum({}, true), sum({}, false), sum({ every: "end" }, false)]).toEqual([2_143_907, 2_082_738, 2_082_740]);
  });
  it("раз в квартал и каждый день", () => {
    expect(domain.dueDates(own, { start: "2026-11-25", every: "quarter" }, "2026-11-25", "2028-01-01")).toEqual(["2027-02-25", "2027-05-25"]);
    expect(domain.dueDates(own, { every: "day" }, "2027-05-23", "2028-01-01")).toEqual(["2027-05-24", "2027-05-25"]);
  });
});

describe("кредитная карта", () => {
  const card = { id: "k", opening: 0 };
  const own: domain.Terms = { view: "credit-card", limit: 10_000_000, grace: 55 };
  const moves = [
    { sourceId: "k", targetId: "food", amount: 1_840_000, date: "2026-11-20" },
    { sourceId: "k", targetId: "food", amount: 500_000, date: "2026-12-03" },
  ];
  it("без процентов до 25 декабря, внести долг прошлого месяца", () => {
    expect(domain.graceEnd(own, "2026-11-25")).toBe("2026-12-25");
    expect(domain.cardDue(card, moves.slice(0, 1), own, "2026-12-25", "2026-11-25")).toBe(1_840_000);
    expect(domain.cardDue(card, moves, own, "2026-12-25", "2026-12-10")).toBe(1_840_000);
    const paid = [...moves, { sourceId: "c", targetId: "k", amount: 1_000_000, date: "2026-12-05" }];
    expect(domain.cardDue(card, paid, own, "2026-12-25", "2026-12-10")).toBe(840_000);
  });
  it("доступно и минимальный платеж", () => {
    expect(domain.cardFree(10_000_000, -1_840_000)).toBe(8_160_000);
    expect(domain.minPayment(1_840_000, 500)).toBe(92_000);
  });
});

it("вложено: переводы считаются, рост и комиссия — нет", () => {
  const moves = [
    { sourceId: "c", targetId: "i", amount: 2_000_000, date: "2026-11-25" },
    { sourceId: "growth", targetId: "i", amount: 650_000, date: "2026-11-25" },
    { sourceId: "i", targetId: "c", amount: 500_000, date: "2026-11-26" },
    { sourceId: "i", targetId: "fee", amount: 10_000, date: "2026-11-26" },
  ];
  expect(domain.investedIn({ id: "i", opening: 0 }, moves, 22_000_000, (id) => id === "c")).toBe(23_500_000);
});

it("долги по именам: дали, вернули, купили в долг", () => {
  const list = domain.debtors("d", [
    { sourceId: "c", targetId: "d", amount: 500_000, date: "2026-11-25", who: "Антон" },
    { sourceId: "d", targetId: "c", amount: 200_000, date: "2026-11-26", who: "антон " },
    { sourceId: "d", targetId: "service", amount: 300_000, date: "2026-11-02", who: "Автосервис", whoKind: "org" },
    { sourceId: "c", targetId: "d", amount: 100, date: "2026-11-02" },
  ]);
  expect(list.map(({ name, org, sum }) => [name, org, sum])).toEqual([["Антон", false, 300_000], ["Автосервис", true, -300_000]]);
});
