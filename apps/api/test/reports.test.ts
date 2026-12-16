// Ответы помощника с готовым расчетом (ai/reports.ts): архив, счет, долги,
// сколько можно тратить, среднее, статьи, курсы, что запомнил — и остаток
// счета, который уже в архиве
import { randomUUID } from "node:crypto";
import { addDays, localNow, monthStart, shiftMonths } from "@evercoin/domain";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fxRates, users } from "../src/db/schema.js";
import { loadAgent, type Agent } from "../src/modules/ai/agent.js";
import { reportCard } from "../src/modules/ai/reports.js";
import { pickView, viewCard } from "../src/modules/ai/views.js";
import { bookFor } from "../src/modules/ledger/books.js";
import { resetRatesCache } from "../src/modules/rates/service.js";
import { adminSession, call, setup, type TestEnv } from "./helpers.js";

let env: TestEnv;
let cookie = "";
let book = "";
const ids: Record<string, string> = {};
const today = localNow("Europe/Moscow").date;
const month = monthStart(today);
// Пробелы в суммах неразрывные — для сравнения обычные
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value).replace(/[  ]/g, " ")) as T;

const api = (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: Record<string, unknown>) =>
  call(env.app, { method, url: `/api/v1/books/${book}${path}`, ...(body ? { body } : {}), cookie });
async function op(sourceId: string, targetId: string, amount: number, date: string) {
  const res = await api("POST", "/operations", { sourceId, targetId, amount, date });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}
async function agentNow(): Promise<Agent> {
  const [user] = await env.ctx.db.select().from(users).where(eq(users.login, "roman"));
  return loadAgent(env.ctx, user!, await bookFor(env.ctx, user!, book), "ru", today);
}
const report = async (what: Parameters<typeof reportCard>[1], input: Parameters<typeof reportCard>[2] = {}) =>
  plain(await reportCard(await agentNow(), what, input));

beforeAll(async () => {
  env = await setup();
  const admin = await adminSession(env);
  cookie = admin.cookie;
  book = (await call(env.app, { method: "GET", url: "/api/v1/books", cookie })).json()[0].id;
  const add = async (key: string, body: Record<string, unknown>) => {
    const res = await api("POST", "/items", body);
    expect(res.statusCode, res.body).toBe(201);
    ids[key] = res.json().id;
  };
  await add("salary", { kind: "income", name: "Зарплата", icon: "money" });
  await add("card", { kind: "account", name: "Карта", icon: "card", opening: 10_000_000 });
  await add("spare", { kind: "account", name: "Запасная", icon: "card" });
  await add("loan", {
    kind: "account", name: "Кредит", icon: "bank", opening: -25_000_000, accountType: "loan",
    interest: { rate: 1800, day: 15 },
  });
  await add("credit", { kind: "account", name: "Кредитка", icon: "card", opening: -1_840_000, accountType: "loan" });
  await add("old", { kind: "account", name: "Старая карта", icon: "card" });
  await add("empty", { kind: "account", name: "Пустая карта", icon: "card" });
  await add("food", { kind: "expense", name: "Продукты", icon: "cart", budget: 2_500_000 });
  await add("cafe", { kind: "expense", name: "Кафе", icon: "cafe", budget: 800_000 });
});
afterAll(async () => {
  resetRatesCache();
  await env.close();
});

describe("отчеты помощника", () => {
  it("архив: остаток не ноль — сверху, с суммой и последней операцией; баланс — без пустых строк", async () => {
    // Зачислили и потратили поровну, счет ушел в архив, потом трату удалили
    await op(ids.card!, ids.old!, 120_000, today);
    const spent = await op(ids.old!, ids.food!, 120_000, today);
    await op(ids.card!, ids.empty!, 5_000, addDays(today, -40));
    await op(ids.empty!, ids.card!, 5_000, addDays(today, -40));
    for (const key of ["old", "empty"]) expect((await api("DELETE", `/items/${ids[key]}`)).json().result).toBe("archived");
    expect((await api("DELETE", `/operations/${spent}`)).statusCode).toBe(204);

    const archive = await report("archive");
    expect(archive.card).toMatchObject({ title: "В архиве · 2 счета", note: "У одного остаток не ноль: 1 200 ₽", open: { to: "archive", kind: "account" } });
    expect(archive.card.rows!.map((row) => [row.name, row.sum])).toEqual([["Старая карта", "1 200 ₽"], ["Пустая карта", "0 ₽"]]);
    expect(archive.card.rows![0]!.sub).toMatch(/^последняя операция /);
    expect((await report("archive", { kind: "expense" })).card.title).toBe("В архиве пусто");

    const agent = await agentNow();
    const balances = plain((await viewCard(agent, { t: "balances", date: addDays(today, 400) }))!);
    expect(balances.card.note).toBe("День еще не наступил: считаю по операциям до сегодня");
    expect(balances.card.rows!.map((row) => row.name)).toEqual(["Карта", "Кредитка", "Кредит"]);
    expect(balances.card.rest).toBe("С нулем еще 1 счет · в архиве 1 счет, 1 200 ₽");
  });

  it("остаток архивного счета обнуляется и возвращается, счет все время в архиве", async () => {
    const path = `/items/${ids.old}`;
    const body = { targetId: ids.card, date: today, expectedRest: 120_000, operationId: randomUUID() };
    const close = await api("POST", `${path}/close`, body);
    expect(close.statusCode, close.body).toBe(200);
    expect(close.json().item.archived).toBe(true);
    expect((await api("POST", `${path}/close`, body)).statusCode).toBe(200);
    expect((await report("archive")).card.note).toBeUndefined();
    const undo = { operationId: body.operationId, rev: close.json().item.rev };
    expect((await api("POST", `${path}/undo-close`, undo)).json().item.archived).toBe(true);
    expect((await api("POST", `${path}/undo-close`, undo)).statusCode).toBe(200);
    expect((await report("archive")).card.note).toBe("У одного остаток не ноль: 1 200 ₽");
  });

  it("один счет: остаток, пришло и ушло за месяц, последние операции со стороны счета", async () => {
    await op(ids.salary!, ids.card!, 5_000_000, today);
    const agent = await agentNow();
    const item = agent.items.find((row) => row.id === ids.card)!;
    const card = plain(await reportCard(agent, "account", { item }));
    expect(card.card.total).toEqual({ label: "Карта · сегодня", value: "148 800 ₽" });
    expect(card.card.note).toBe("Текущий счет · 4 операции");
    expect(card.card.plate!.map((cell) => cell.value)[0]).toMatch(/^\+50 (0|05)/);
    expect(card.card.rows![0]).toMatchObject({ item: ids.salary, name: "Зарплата", sum: "+50 000 ₽", tone: "plus" });
    expect(card.card.rows![1]).toMatchObject({ item: ids.old, name: "Старая карта", sum: "−1 200 ₽" });
    expect(card.card.rows![1]!.sub).toMatch(/^перевод · /);
    expect(card.card.feed).toBe(4);
    expect(card.feed).toHaveLength(4);
  });

  it("долги: кредиты минусом, у ставки — день начисления", async () => {
    const { card } = await report("debts");
    expect(card.total).toEqual({ label: "Долги · сегодня", value: "−268 400 ₽", tone: "minus" });
    expect(card.note).toBe("2 кредита");
    expect(card.rows!.map((row) => row.sum)).toEqual(["−250 000 ₽", "−18 400 ₽"]);
    expect(card.rows![0]!.sub).toMatch(/^18% · 15 /);
    expect(card.rows![1]!.sub).toBe("без ставки");
  });

  it("сколько можно тратить: строки в сумме дают итог, перерасход — минусом", async () => {
    await op(ids.card!, ids.food!, 2_140_000, today);
    await op(ids.card!, ids.cafe!, 980_000, today);
    const { card } = await report("spendable");
    // 25 000 − 21 400 и 8 000 − 9 800
    expect(card.total!.value).toBe("1 800 ₽");
    expect(card.total!.label).toMatch(/^Осталось по планам · /);
    expect(card.note).toMatch(/^\d+ (день|дня|дней) с сегодня · по [\d ]+ ₽ в день$/);
    expect(card.rows).toMatchObject([
      { name: "Кафе", sub: "9 800 из 8 000 ₽", sum: "−1 800 ₽", over: true, bar: 1 },
      { name: "Продукты", sub: "21 400 из 25 000 ₽", sum: "3 600 ₽", bar: 0.856 },
    ]);
  });

  it("в среднем: только полные месяцы, пустой месяц тоже считается", async () => {
    const start = shiftMonths(month, -3);
    await op(ids.card!, ids.cafe!, 300_000, start);
    await op(ids.card!, ids.cafe!, 600_000, shiftMonths(month, -1));
    const agent = await agentNow();
    const { card } = plain(await reportCard(agent, "average", { item: agent.items.find((row) => row.id === ids.cafe)! }));
    expect(card.total).toEqual({ label: "Кафе · в среднем за месяц", value: "3 000 ₽" });
    expect(card.note).toBe("3 полных месяца · план 8 000 ₽");
    expect(card.rows!.map((row) => [row.sum, row.bar])).toEqual([["3 000 ₽", 0.5], ["0 ₽", 0], ["6 000 ₽", 1]]);
    expect(card.stats).toEqual({ from: start, to: addDays(month, -1), kind: "expense" });
  });

  it("статьи: сумма и операции за месяц, план; что запомнил — по статьям", async () => {
    const { card } = await report("items", { kind: "expense" });
    expect(card).toMatchObject({ title: "Расходы · 2 статьи", open: { to: "home", kind: "expense" } });
    expect(card.rows).toMatchObject([
      { name: "Продукты", sub: "1 операция · план 25 000 ₽", sum: "21 400 ₽" },
      { name: "Кафе", sub: "1 операция · план 8 000 ₽", sum: "9 800 ₽" },
    ]);

    expect((await report("memory")).card.title).toBe("Пока ничего не запомнил");
    const shop = (name: string, itemId: string | null, ask = false) => ({ id: randomUUID(), kind: "expense", name, names: [], itemId, ask, manual: true });
    const saved = await api("POST", "/memories", {
      save: [shop("KOFE", ids.cafe!), shop("PEKARNYA", ids.cafe!), shop("BLINY", ids.cafe!), shop("CHAI", ids.cafe!), shop("RYNOK", ids.food!), shop("MARKET", null, true)],
      forget: [],
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const memory = await report("memory", { kind: "expense" });
    expect(memory.card.title).toBe("Запомнил · 6 магазинов");
    expect(memory.card.open).toEqual({ to: "memory" });
    expect(memory.card.rows).toMatchObject([{ name: "Кафе", sum: "4" }, { name: "Продукты", sub: "RYNOK", sum: "1" }, { name: "Спрашиваю каждый раз", sub: "MARKET", glyph: "ask" }]);
    expect(memory.card.rows![0]!.sub).toMatch(/ и еще 1$/);
  });

  it("курсы: сейчас и месяц назад, с копейками", async () => {
    resetRatesCache();
    expect((await report("rates")).card.title).toBe("Курсов пока нет");
    resetRatesCache();
    await env.ctx.db.insert(fxRates).values([
      { date: shiftMonths(today, -1), values: { USD: 1, RUB: 81.4, EUR: 0.92, CNY: 7.2 } },
      { date: today, values: { USD: 1, RUB: 82.5, EUR: 0.92, CNY: 7.2 } },
    ]);
    const { card } = await report("rates");
    expect(card.title).toMatch(/^Курсы · /);
    expect(card.rows![0]).toEqual({ glyph: "fx", name: "Доллар", sub: "месяц назад 81,40 ₽", sum: "82,50 ₽" });
    expect(card.rows!.map((row) => row.name)).toEqual(["Доллар", "Евро", "Юань"]);
  });

  it("последний раз — по найденным операциям; ничего не нашлось — чем ослабить условие", async () => {
    const agent = await agentNow();
    const cafe = agent.itemAlias.get(ids.cafe!)!;
    const list = async (filter: Record<string, unknown>) => {
      const { findOps } = await import("../src/modules/ai/agent.js");
      const found = await findOps(agent, filter);
      agent.views = [{ t: "list", filter, ids: found.rows.map((row) => row.id) }];
    };
    await list({ items: [cafe] });
    const last = plain((await viewCard(agent, pickView(agent, "last")!))!);
    expect(last.card).toMatchObject({ total: { label: "Кафе · последний раз" }, note: "сегодня", feed: 3 });
    expect(last.card.rows).toHaveLength(1);

    // Прошлый месяц: кафе дороже 10 000 там нет, а без суммы и в других статьях — есть
    const from = shiftMonths(month, -1);
    await list({ items: [cafe], from, to: addDays(month, -1), min: 8000 });
    const none = plain((await viewCard(agent, pickView(agent, "list")!))!);
    expect(none.card.title).toBe("Ничего не нашлось");
    expect(none.card.options!.map((option) => option.label)).toEqual(["За все время", "Без суммы", expect.stringMatching(/^Весь /)]);
    await list({ items: [cafe], text: "такого нет" });
    expect((await viewCard(agent, pickView(agent, "list")!))!.card.options).toBeUndefined();
  });
});
