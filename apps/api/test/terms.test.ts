// Условия счетов: кредит с графиком, рассрочка, выданный займ, платеж по карте,
// вклад с процентами в конце, напоминание о стоимости вложений, долги по именам.
// Суммы считает packages/domain, здесь — что записал сервер и что отдал
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, localNow, monthLater, monthlyPayment, payRows, type Terms } from "@evercoin/domain";
import { notifications } from "../src/db/schema.js";
import { runDueInterest } from "../src/modules/ledger/interest.js";
import { runDueRepeats } from "../src/modules/ledger/repeats.js";
import { adminSession, call, memberSession, setup, type Call, type TestEnv } from "./helpers.js";

let env: TestEnv;
let cookie: string;
let book = "";
const ids: Record<string, string> = {};
const TZ = "Europe/Moscow";

const m = (req: Omit<Call, "cookie">) => call(env.app, { ...req, cookie });
const url = (path: string) => `/api/v1/books/${book}${path}`;
const today = () => localNow(TZ).date;
const at = (date: string, time = "12:00") => new Date(`${date}T${time}:00+03:00`);
const dayOf = (date: string) => Number(date.slice(8, 10));
const item = async (id: string) => (await m({ method: "GET", url: url("/items") })).json().find((row: { id: string }) => row.id === id);
const opsOf = async (id: string) =>
  (await m({ method: "GET", url: url(`/operations?limit=1000&itemId=${id}`) })).json().operations as Record<string, never>[];
const add = async (body: Record<string, unknown>) => {
  const res = await m({ url: url("/items"), body: { kind: "account", icon: "bank", ...body } });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
};
const status = async (body: Record<string, unknown>) => (await m({ url: url("/items"), body: { kind: "account", icon: "bank", name: "Проба", ...body } })).statusCode;

beforeAll(async () => {
  env = await setup();
  const admin = await adminSession(env);
  cookie = (await memberSession(env, admin.cookie, "maria")).cookie;
  book = (await m({ method: "GET", url: "/api/v1/books" })).json()[0].id;
  ids.card = await add({ name: "Карта", accountType: "current", opening: 100_000_000 });
  ids.food = (await m({ url: url("/items"), body: { kind: "expense", name: "Продукты", icon: "cart" } })).json().id;
});
afterAll(() => env.close());

describe("условия счета", () => {
  it("проверки: вид — у кредитов, без ставки — только с расписанием, конец срока обязателен", async () => {
    const rate = { rate: 1800, day: 10 };
    expect(await status({ accountType: "deposit", terms: { view: "bank-loan" } })).toBe(400);
    expect(await status({ accountType: "loan", interest: { rate: 0, day: 10 } })).toBe(400);
    expect(await status({ accountType: "loan", interest: rate, terms: { view: "bank-loan", method: "end" } })).toBe(400);
    expect(await status({ accountType: "loan", interest: rate, terms: { view: "debts" } })).toBe(400);
    expect(await status({ accountType: "loan", terms: { view: "bank-loan", unknown: 1 } })).toBe(400);
    expect(await status({ kind: "expense", terms: { view: "debts" } })).toBe(400);
  });

  it("аннуитетный кредит: платеж со счета, проценты отдельно, все как в графике", async () => {
    const start = today();
    const payment = monthlyPayment("annuity", 50_000_000, 1800, 12);
    const until = monthLater(start, 12);
    const terms: Terms = { view: "bank-loan", sum: 50_000_000, start, term: { count: 12, unit: "month" }, method: "annuity" };
    const loan = await add({
      name: "Кредит", accountType: "loan", opening: -50_000_000, terms,
      interest: { rate: 1800, day: dayOf(start), until, payFromId: ids.card, payment },
    });
    const rows = payRows({ id: loan, opening: -50_000_000 }, [], { rate: 1800, day: dayOf(start), since: start, until, payment }, terms, "debt");
    await runDueInterest(env.ctx, at(rows[1]!.date));
    const ops = (await opsOf(loan)).filter((op) => op.kind === "transfer");
    expect(ops.map((op) => op.amount).sort()).toEqual(rows.slice(0, 2).map((row) => row.principal).sort());
    const paid = (await opsOf(ids.card!)).filter((op) => op.forId === loan && op.kind === "expense");
    expect(paid.map((op) => op.amount).sort()).toEqual(rows.slice(0, 2).map((row) => row.interest).sort());
    // До конца срока: последний платеж закрывает долг без остатка
    await runDueInterest(env.ctx, at(addDays(until, 1)));
    const left = (await opsOf(loan)).filter((op) => op.kind === "transfer").reduce((sum, op) => sum + Number(op.amount), 0);
    expect(left).toBe(50_000_000);
    expect((await item(loan)).terms).toEqual(terms);
  });

  it("кредит уже идет: прошлые платежи не записываются", async () => {
    const start = monthLater(today(), -8);
    const loan = await add({
      name: "Автокредит", accountType: "loan", opening: -40_000_000,
      terms: { view: "bank-loan", sum: 50_000_000, start, method: "annuity" },
      interest: { rate: 1800, day: dayOf(addDays(start, -1)), until: monthLater(start, 36), payFromId: ids.card, payment: 1_807_620 },
    });
    const { interest } = await item(loan);
    expect(interest.since).toBe(start);
    expect(interest.last < today() && interest.last > monthLater(today(), -2)).toBe(true);
    const before = (await opsOf(loan)).length;
    await runDueInterest(env.ctx, at(today(), "00:01"));
    expect((await opsOf(loan)).length).toBe(before);
  });

  it("рассрочка без ставки: долг поровну, статьи процентов нет", async () => {
    const start = today();
    const loan = await add({
      name: "Телефон", accountType: "loan", opening: -600_000,
      terms: { view: "org-loan", who: "Магазин", sum: 600_000, start, method: "annuity" },
      interest: { rate: 0, day: dayOf(start), until: monthLater(start, 3), payFromId: ids.card, payment: 200_000 },
    });
    await runDueInterest(env.ctx, at(monthLater(start, 3, dayOf(start))));
    expect((await opsOf(loan)).map((op) => [op.kind, op.amount])).toEqual(Array(3).fill(["transfer", 200_000]));
  });

  it("выданный займ: проценты — доход на карту, долг возвращается переводом", async () => {
    const start = today();
    const until = monthLater(start, 1);
    const lent = await add({
      name: "Займ «Ромашке»", accountType: "loan", opening: 30_000_000,
      terms: { view: "org-lent", who: "ООО «Ромашка»", sum: 30_000_000, start, method: "interest" },
      interest: { rate: 2000, day: dayOf(start), until, payFromId: ids.card },
    });
    await runDueInterest(env.ctx, at(until));
    expect((await opsOf(lent)).map((op) => [op.sourceId, op.targetId, op.amount])).toEqual([[lent, ids.card, 30_000_000]]);
    const income = (await opsOf(ids.card!)).filter((op) => op.kind === "income" && op.forId === lent);
    expect(income).toHaveLength(1);
    expect(Number(income[0]!.amount)).toBeGreaterThan(450_000);
  });

  it("день возврата без процентов: напоминание за три дня, возврат его закрывает", async () => {
    const until = addDays(today(), 3);
    const loan = await add({
      name: "Займ у Ольги", accountType: "loan", opening: -10_000_000,
      terms: { view: "person-loan", who: "Ольга", start: addDays(today(), -10), method: "end", before: 3 },
      interest: { rate: 0, day: dayOf(until), until, mode: "reminder", payFromId: ids.card },
    });
    const notes = async () => (await env.ctx.db.select().from(notifications)).filter((row) => row.key.includes(loan));
    await runDueInterest(env.ctx, at(addDays(until, -4)));
    expect(await notes()).toHaveLength(0);
    await runDueInterest(env.ctx, at(addDays(until, -3)));
    await runDueInterest(env.ctx, at(addDays(until, -3), "12:01"));
    expect((await notes()).map((row) => row.body)).toEqual([expect.stringMatching(/платеж 100\s000\s₽/)]);
    const pay = (amount: number) => m({ url: url("/operations"), body: { sourceId: ids.card, targetId: loan, amount, date: today() } });
    await pay(2_000_000);
    expect((await item(loan)).interest.last).toBeNull();
    await pay(8_000_000);
    expect((await item(loan)).interest.last).toBe(until);
  });

  it("кредитная карта: лимит хранится, в день платежа вносится долг", async () => {
    const pay = addDays(today(), 5);
    const card = await add({
      name: "Кредитка", accountType: "loan", opening: -1_840_000,
      terms: { view: "credit-card", limit: 10_000_000, grace: 55, cardRate: 2990, minShare: 500 },
      interest: { rate: 0, day: dayOf(pay), payFromId: ids.card },
    });
    await runDueInterest(env.ctx, at(pay));
    expect((await opsOf(card)).map((op) => [op.kind, op.amount])).toEqual([["transfer", 1_840_000]]);
    expect((await item(card)).terms.limit).toBe(10_000_000);
  });

  it("вклад: проценты в конце срока и напоминание заранее", async () => {
    const start = today();
    const until = monthLater(start, 3);
    const deposit = await add({
      name: "Вклад", accountType: "deposit", opening: 30_000_000,
      terms: { sum: 30_000_000, start, every: "end", before: 3 },
      interest: { rate: 1400, day: dayOf(start), until },
    });
    await runDueInterest(env.ctx, at(addDays(until, -3)));
    expect(await opsOf(deposit)).toHaveLength(0);
    const keys = (await env.ctx.db.select().from(notifications)).map((row) => row.key);
    expect(keys).toContain(`deposit:${deposit}:${until}`);
    await runDueInterest(env.ctx, at(addDays(until, 1)));
    expect(await opsOf(deposit)).toHaveLength(1);
  });

  it("вложения: напоминание обновить стоимость; статьи роста и падения — по одной", async () => {
    const day = addDays(today(), 2);
    const invest = await add({
      name: "Инвестиции", accountType: "investment", opening: 26_840_000,
      terms: { put: 24_000_000, remindDay: dayOf(day), papers: [{ id: crypto.randomUUID(), name: "Золото", icon: "gem", put: 4_000_000, now: 4_200_000 }] },
    });
    await runDueInterest(env.ctx, at(day));
    await runDueInterest(env.ctx, at(day, "12:01"));
    expect((await env.ctx.db.select().from(notifications)).filter((row) => row.key === `value:${invest}:${day}`)).toHaveLength(1);
    const tile = (system: string, kind: string) => m({ url: url("/items"), body: { kind, name: "Вложения", icon: "chart", system } });
    expect((await tile("growth", "expense")).statusCode).toBe(400);
    expect((await tile("growth", "income")).statusCode).toBe(201);
    expect((await tile("loss", "expense")).statusCode).toBe(201);
    expect((await tile("growth", "income")).statusCode).toBe(409);
  });

  it("долги: имя у операции, в поиске и в напоминании о возврате", async () => {
    const debts = await add({ name: "Долги", accountType: "loan", terms: { view: "debts" } });
    const give = await m({ url: url("/operations"), body: { sourceId: ids.card, targetId: debts, amount: 500_000, date: today(), who: " Антон " } });
    expect(give.json().operation ?? give.json()).toMatchObject({ who: "Антон", whoKind: null });
    const found = (await m({ method: "GET", url: url(`/operations?q=${encodeURIComponent("антон")}`) })).json().operations;
    expect(found).toHaveLength(1);
    const renamed = await m({ method: "PATCH", url: url(`/operations/${found[0].id}`), body: { who: "Автосервис", whoKind: "org" } });
    expect(renamed.json().operation ?? renamed.json()).toMatchObject({ who: "Автосервис", whoKind: "org" });
    const plan = await m({
      url: url("/repeats"),
      body: { sourceId: debts, targetId: ids.card, amount: 500_000, unit: "once", every: 1, date: today(), who: "Автосервис", whoKind: "org" },
    });
    expect(plan.statusCode, plan.body).toBe(201);
    await runDueRepeats(env.ctx, at(addDays(today(), 1)));
    expect((await opsOf(debts)).map((op) => op.who)).toEqual(["Автосервис", "Автосервис"]);
  });

  it("сменили тип без условий — прежние условия снимаются", async () => {
    const id = await add({ name: "Счет", accountType: "loan", terms: { view: "credit-card", limit: 100 } });
    await m({ method: "PATCH", url: url(`/items/${id}`), body: { name: "Счет два" } });
    expect((await item(id)).terms.limit).toBe(100);
    await m({ method: "PATCH", url: url(`/items/${id}`), body: { accountType: "current" } });
    expect((await item(id)).terms).toBeNull();
  });
});
