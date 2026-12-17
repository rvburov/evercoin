import { describe, expect, it } from "vitest";
import { totalOf } from "@evercoin/domain";
import {
  accountFrom, debtTotals, dividendsOf, extended, formOf, hasScreen, peopleOf, planOf, putOf, settle, valueYear, withLoss, withMove, withPrepaid, withValue,
  type AccountForm, type View,
} from "./accounts";
import { balanceOf, createInitialState, today, type Entry, type FinanceItem, type FinanceState } from "./data";
import { interestDue, interestEntries, interestPlan } from "./plans";

const T = "2026-11-25";
const blank = (patch: Partial<FinanceItem> = {}): FinanceItem => ({ id: "new", kind: "account", name: "Счет", icon: "bank", budget: 0, opening: 0, included: true, goal: false, currency: "RUB", accountType: "loan", ...patch });
const form = (view: View, patch: Partial<AccountForm>): AccountForm => ({ ...formOf(blank(), view, 0), ...patch });
const base = (): FinanceState => ({ ...createInitialState(), entries: [] });
// Карточка «Добавить»: счет, операция открытия и остаток, как в App.saveItem
function open(state: FinanceState, view: View, patch: Partial<AccountForm>, item = blank()): [FinanceState, FinanceItem] {
  const made = accountFrom(form(view, patch), item, { isNew: true, balance: 0, currency: "RUB", items: state.items });
  const entries: Entry[] = [...made.moves.map((move, index) => ({ ...move, id: `open-${index}` })), ...state.entries];
  const account: FinanceItem = { ...item, terms: made.terms, interest: made.interest };
  account.opening = made.balance - balanceOf({ ...state, entries }, account, T);
  return [{ ...state, entries, items: [...state.items, account] }, account];
}
const LOAN = { sum: 50_000_000, rate: 1800, count: 36, start: T };

describe("карточка счета с условиями", () => {
  it("кредит: платеж, последний платеж и переплата — от суммы, ставки и срока", () => {
    expect(today).toBe(T);
    const [state, account] = open(base(), "bank-loan", { ...LOAN, payFromId: "card", moneyId: "card" });
    expect(account.opening).toBe(0);
    expect(balanceOf(state, account)).toBe(-50_000_000);
    expect(state.entries).toMatchObject([{ sourceId: "new", targetId: "card", amount: 50_000_000, date: T }]);
    expect(account.interest).toMatchObject({ rate: 1800, day: 25, until: "2029-11-25", since: T, payFromId: "card", payment: 1_807_620 });
    expect(account.interest?.mode).toBeUndefined();
    const plan = planOf(state, account)!;
    expect(plan.rows).toHaveLength(36);
    expect(plan.rows.at(-1)).toMatchObject({ date: "2029-11-25", left: 0, pay: 1_785_848 });
    expect(totalOf(plan.rows, "interest")).toBe(15_052_548);
  });

  it("кредит уже идет: остаток по графику, без операций; прошлые платежи видны в графике", () => {
    const [state, account] = open(base(), "bank-loan", { ...LOAN, start: "2026-03-25", payFromId: "card", moneyId: "card" });
    expect(state.entries).toHaveLength(0);
    // Платеж 25 ноября — сегодня, он еще впереди
    expect(account.interest?.last).toBe("2026-10-25");
    const plan = planOf(state, account)!;
    expect(plan.passed).toBe(7);
    expect(plan.rows).toHaveLength(36);
    expect(plan.left).toBe(-balanceOf(state, account));
    expect(plan.rows[6]!.left).toBe(plan.left);
    expect(plan.rows[0]!.left + plan.rows[0]!.principal).toBe(50_000_000);
    // Свой остаток из банка важнее графика
    expect(accountFrom(form("bank-loan", { ...LOAN, start: "2026-03-25", left: 42_000_000 }), blank(), { isNew: true, balance: 0, currency: "RUB", items: [] }).balance).toBe(-42_000_000);
  });

  it("без срока — просто долг, со ставкой — проценты раз в месяц к долгу", () => {
    expect(settle(form("person-loan", { sum: 100_000 })).rule).toBeUndefined();
    const free = settle(form("person-loan", { sum: 10_000_000, rate: 1200 }));
    expect(free.method).toBe("free");
    expect(free.rows).toHaveLength(12);
    expect(free.rows.at(-1)!.left).toBeGreaterThan(11_000_000);
  });

  it("обычное для вида: микрозайм — все в конце, рассрочка — поровну, человеку — напомнить", () => {
    const micro = settle(form("org-loan", { sum: 1_000_000, rate: 80, rateUnit: "day", count: 30, unit: "day" }));
    expect([micro.method, micro.rate, micro.until]).toEqual(["end", 29200, "2026-12-25"]);
    expect(micro.rows).toMatchObject([{ interest: 240_000, principal: 1_000_000 }]);
    const parts = settle(form("org-loan", { sum: 6_000_000, count: 12 }));
    expect(parts.rows.map((row) => row.pay)).toEqual(Array(12).fill(500_000));
    const him = settle(form("person-lent", { sum: 15_000_000, until: "2027-06-01" }));
    expect([him.method, him.mode, him.before, him.side]).toEqual(["end", "reminder", 3, "asset"]);
  });

  it("рассрочка записывает покупку расходом, а выданный займ — перевод со счета", () => {
    const [state] = open(base(), "org-loan", { sum: 6_000_000, count: 12, moneyId: "tech" });
    expect(state.entries).toMatchObject([{ sourceId: "new", targetId: "tech", amount: 6_000_000 }]);
    const [lent, account] = open(base(), "person-lent", { sum: 1_000_000, who: "Сергей", moneyId: "card" });
    expect(lent.entries).toMatchObject([{ sourceId: "card", targetId: "new" }]);
    expect(balanceOf(lent, account)).toBe(1_000_000);
  });

  it("правка без изменений ничего не меняет, в том числе платеж после досрочного", () => {
    const [state, account] = open(base(), "bank-loan", { ...LOAN, payFromId: "card" });
    const balance = balanceOf(state, account);
    const again = accountFrom(formOf(account, "bank-loan", balance), account, { isNew: false, balance, currency: "RUB", items: state.items });
    expect(again).toEqual({ terms: account.terms, interest: account.interest, balance, moves: [] });
    const paid = withPrepaid(state, account, "card", 5_000_000, 1_600_000);
    const lighter = paid.items.find((item) => item.id === "new")!;
    const kept = accountFrom(formOf(lighter, "bank-loan", -45_000_000), lighter, { isNew: false, balance: -45_000_000, currency: "RUB", items: state.items });
    expect(kept.interest?.payment).toBe(1_600_000);
    expect(kept.balance).toBe(-45_000_000);
  });

  it("вклад: проценты за срок, а на другой счет — без процентов на проценты", () => {
    const save = { sum: 30_000_000, rate: 1400, count: 6, start: T };
    expect(totalOf(settle(form("deposit", save)).rows, "interest")).toBe(2_143_907);
    expect(totalOf(settle(form("deposit", { ...save, payoutId: "card" })).rows, "interest")).toBe(2_082_738);
    const end = settle(form("deposit", { ...save, every: "end" }));
    expect(end.rows).toHaveLength(1);
    expect(hasScreen(blank({ accountType: "deposit" }))).toBe(false);
  });

  it("вклад без срока и без даты открытия сохраняет прежний ход начислений", () => {
    const old = blank({ accountType: "deposit", opening: 100_000, interest: { rate: 1200, day: 25, since: "2026-01-10", last: "2026-10-25" } });
    const made = accountFrom(formOf(old, "deposit", 100_000), old, { isNew: false, balance: 100_000, currency: "RUB", items: [] });
    expect(made.interest).toEqual(old.interest);
    expect(made.balance).toBe(100_000);
  });
});

describe("прежний кредит без срока", () => {
  const old = (rest: Partial<FinanceItem> = {}) =>
    blank({ accountType: "loan", opening: -25_000_000, interest: { rate: 1800, day: 15, since: "2026-06-01", last: "2026-11-15", mode: "reminder", payFromId: "card", payment: 1_200_000 }, ...rest });
  const items = base().items;
  it("выбрали вид — платеж, счет оплаты и прошлые даты на месте", () => {
    const account = old();
    const made = accountFrom(formOf(account, "bank-loan", -25_000_000), account, { isNew: false, balance: -25_000_000, currency: "RUB", items });
    expect(made.interest).toEqual(account.interest);
    expect(made.terms).toMatchObject({ view: "bank-loan", method: "annuity" });
    expect(made.terms!.start).toBeUndefined();
    expect(made.balance).toBe(-25_000_000);
    // График — пока долг не кончится, а не на год
    const plan = planOf({ ...base(), items: [...items, { ...account, ...made }] }, { ...account, ...made })!;
    expect(plan.rows.length).toBeGreaterThan(24);
    expect(plan.rows.at(-1)!.left).toBe(0);
  });
  it("срок без дня выдачи хранится датой: завтра он тот же", () => {
    const account = old();
    const made = accountFrom({ ...formOf(account, "bank-loan", -25_000_000), count: 24 }, account, { isNew: false, balance: -25_000_000, currency: "RUB", items });
    expect(made.terms!.term).toBeUndefined();
    expect(made.interest).toMatchObject({ until: "2028-11-15", since: "2026-06-01", last: "2026-11-15" });
  });
  it("кредитка: ставка переходит в условия, весь долг сам не спишется", () => {
    const account = old();
    const made = accountFrom({ ...formOf(account, "credit-card", -25_000_000), limit: 30_000_000 }, account, { isNew: false, balance: -25_000_000, currency: "RUB", items });
    expect(made.terms).toMatchObject({ view: "credit-card", limit: 30_000_000, cardRate: 1800 });
    expect(made.interest).toMatchObject({ rate: 0, day: 15, mode: "reminder" });
  });
});

describe("экран счета", () => {
  it("платеж: проценты — расход за этот кредит, остальное — перевод", () => {
    const [state, account] = open(base(), "bank-loan", { ...LOAN, payFromId: "card" });
    const row = interestPlan(state, account)!;
    expect(row).toMatchObject({ date: "2026-12-25", mode: "operation", interest: 739_726, principal: 1_067_894 });
    const item = { ...account, id: "tile" };
    expect(interestEntries({ ...row, item })).toMatchObject([
      { sourceId: "card", targetId: "tile", amount: 739_726, forId: "new" },
      { sourceId: "card", targetId: "new", amount: 1_067_894 },
    ]);
  });

  it("выданный займ: проценты — доход на счет, долг возвращается туда же, напоминание заранее", () => {
    const [state, account] = open(base(), "person-lent", { sum: 1_000_000, until: "2026-11-27", payFromId: "card" });
    const row = interestPlan(state, account)!;
    expect(row).toMatchObject({ side: "asset", mode: "reminder", date: "2026-11-27", principal: 1_000_000 });
    expect(interestDue(row)).toBe(true);
    expect(interestEntries(row)).toMatchObject([{ sourceId: "new", targetId: "card", amount: 1_000_000 }]);
  });

  it("досрочно: срок короче при прежнем платеже или платеж меньше", () => {
    const [state, account] = open(base(), "bank-loan", { ...LOAN, payFromId: "card" });
    const next = withPrepaid(state, account, "card", 10_000_000);
    expect(planOf(next, account)!.rows.length).toBeLessThan(36);
    expect(next.entries[0]).toMatchObject({ sourceId: "card", targetId: "new", amount: 10_000_000, settled: true });
  });

  it("прошлые платежи — из операций, даже внесенные раньше дня; остаток сходится", () => {
    const [opened, account] = open(base(), "bank-loan", { ...LOAN, payFromId: "card", moneyId: "card" });
    const paid = { ...opened, entries: [
      { id: "i", sourceId: "card", targetId: "tile", amount: 700_000, date: T, note: "", tags: [], repeat: null, forId: "new" },
      { id: "p", sourceId: "card", targetId: "new", amount: 1_100_000, date: T, note: "", tags: [], repeat: null },
      ...opened.entries,
    ] };
    const done = { ...account, interest: { ...account.interest!, last: "2026-12-25" } };
    const plan = planOf(paid, done)!;
    expect(plan.rows[0]).toEqual({ date: "2026-12-25", interest: 700_000, principal: 1_100_000, pay: 1_800_000, left: 48_900_000 });
    expect(plan.passed).toBe(1);
  });

  it("стоимость вложений: разница — доход или расход «Вложения», вложенное не меняется", () => {
    const account = blank({ accountType: "investment", opening: 24_000_000, terms: { put: 24_000_000 } });
    const state = { ...base(), items: [...base().items, account] };
    const up = withValue(state, account, 26_840_000);
    const growth = up.items.find((item) => item.system === "growth")!;
    expect(growth.kind).toBe("income");
    expect(up.entries).toMatchObject([{ sourceId: growth.id, targetId: "new", amount: 2_840_000, forId: "new" }]);
    expect(up.items.find((item) => item.id === "new")!.terms?.valued).toBe(T);
    expect(putOf(up, account)).toBe(24_000_000);
    expect(dividendsOf(up, account)).toBe(0);
    const down = withValue(up, account, 20_000_000);
    expect(down.entries[0]).toMatchObject({ sourceId: "new", amount: 6_840_000 });
    const more = withMove(down, { sourceId: "card", targetId: "new", amount: 1_000_000 });
    expect(putOf(more, account)).toBe(25_000_000);
    expect(valueYear(more, account).at(-1)).toEqual({ month: "2026-11", now: 21_000_000, put: 25_000_000 });
    expect(withValue(state, account, 24_000_000).entries).toHaveLength(0);
  });

  it("новые вложения и кредитка с долгом денег с карты не берут: только остаток", () => {
    const [state, account] = open(base(), "invest", { sum: 26_190_000, put: 24_000_000, moneyId: "card" }, blank({ accountType: "investment" }));
    expect(state.entries).toEqual([]);
    expect(balanceOf(state, account)).toBe(26_190_000);
    expect(putOf(state, account)).toBe(24_000_000);
    const [card, owed] = open(base(), "credit-card", { sum: 1_840_000, limit: 10_000_000, moneyId: "card" }, blank({ accountType: "current" }));
    expect(card.entries).toEqual([]);
    expect(balanceOf(card, owed)).toBe(-1_840_000);
  });

  it("долги: остаток по каждому имени и то, что без имени", () => {
    const debts = blank({ opening: 100_000, terms: { view: "debts" } });
    let state: FinanceState = { ...base(), items: [...base().items, debts] };
    state = withMove(state, { sourceId: "card", targetId: "new", amount: 500_000, who: "Антон" });
    state = withMove(state, { sourceId: "new", targetId: "card", amount: 200_000, who: "антон" });
    state = withMove(state, { sourceId: "new", targetId: "card", amount: 300_000, who: "Автосервис", whoKind: "org" });
    const people = peopleOf(state, debts);
    expect(people.map((one) => [one.org, one.sum])).toEqual(expect.arrayContaining([[false, 300_000], [true, -300_000]]));
    expect(debtTotals(people, balanceOf(state, debts))).toEqual({ mine: 400_000, theirs: 300_000, rest: 100_000 });
    expect(balanceOf(withLoss(state, debts, "food", 100_000), debts)).toBe(0);
  });

  it("продление вклада начинается с сегодняшнего дня и нынешней суммы", () => {
    const [state, account] = open(base(), "deposit", { sum: 1_000_000, rate: 1000, count: 3, start: "2026-08-25" });
    const next = extended(state, account);
    expect(next.terms).toMatchObject({ start: T, sum: balanceOf(state, account) });
    const made = accountFrom(formOf(next, "deposit", balanceOf(state, account)), next, { isNew: false, balance: balanceOf(state, account), currency: "RUB", items: [] });
    expect(made.interest).toMatchObject({ since: T, until: "2027-02-25" });
    expect(made.interest?.last).toBeUndefined();
  });
});
