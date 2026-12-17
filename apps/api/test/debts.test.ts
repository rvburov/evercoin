// Долги, лимит кредитки и стоимость вложений у помощника: SMS от человека
// с долгом и без, ответы кнопкой и словами, остаток карты из SMS, вопрос
// о стоимости в переписке. Сервис ИИ подменен, имена и суммы выдуманы
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, localNow, shiftMonths } from "@evercoin/domain";
import { items as itemRows, notifications, operations, users } from "../src/db/schema.js";
import { loadAgent } from "../src/modules/ai/agent.js";
import { debtOf, isPerson, sameWho } from "../src/modules/ai/debts.js";
import { balanceIn } from "../src/modules/ai/draft.js";
import { reportCard } from "../src/modules/ai/reports.js";
import { bookFor } from "../src/modules/ledger/books.js";
import { runDueInterest } from "../src/modules/ledger/interest.js";
import { adminSession, call, setup, type TestEnv } from "./helpers.js";

const GOOD = "sk-good-key-1234";
type ToolReply = { tools: [string, Record<string, unknown>][] };
const replies: (string | ToolReply)[] = [];
let asked = 0;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input);
  if (url.endsWith("/models")) return json(200, { data: [{ id: "deepseek-flash" }] });
  asked += 1;
  const next = replies.shift() ?? '{"action":"reply","text":"Нечего сказать"}';
  const message =
    typeof next === "string"
      ? { role: "assistant", content: next }
      : {
          role: "assistant",
          content: null,
          tool_calls: next.tools.map(([name, args], index) => ({ id: `call_${asked}_${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } })),
        };
  return json(200, { choices: [{ message }], usage: { prompt_tokens: 100, completion_tokens: 10 } });
}) as typeof fetch;

let env: TestEnv;
let cookie = "";
let book = "";
let key = "";
const ids: Record<string, string> = {};
const today = localNow("Europe/Moscow").date;
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value).replace(/[  ]/g, " ")) as T;

const api = (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: Record<string, unknown>) => call(env.app, { method, url: `/api/v1${url}`, ...(body ? { body } : {}), cookie });
const add = async (body: Record<string, unknown>) => {
  const res = await api("POST", `/books/${book}/items`, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
};
const op = async (body: Record<string, unknown>) => {
  const res = await api("POST", `/books/${book}/operations`, { date: today, ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
};
const agentNow = async () => {
  const [user] = await env.ctx.db.select().from(users).where(eq(users.login, "roman"));
  return loadAgent(env.ctx, user!, await bookFor(env.ctx, user!, book), "ru", today);
};
const report = async (what: Parameters<typeof reportCard>[1], id?: string) => {
  const agent = await agentNow();
  const item = agent.items.find((one) => one.id === id);
  return plain((await reportCard(agent, what, item ? { item } : {})).card);
};
const sms = async (text: string) =>
  plain((await env.app.inject({ method: "POST", url: "/api/v1/import/sms", headers: { authorization: `Bearer ${key}` }, payload: { text } })).json());
const answer = async (id: string, body: Record<string, unknown>) => plain((await api("POST", `/ai/actions/${id}/answer`, body)).json());
const say = async (text: string, answerTo?: string) =>
  plain((await api("POST", `/books/${book}/assistant`, { text, ...(answerTo ? { answerTo } : {}) })).json());
const chat = async () => plain((await api("GET", "/me/chat")).json().messages) as { id: string; body: { text: string; card?: { options?: { label: string; value?: string }[] }; action?: { id: string; kind: string } } }[];
const lastOp = async () => {
  const rows = (await api("GET", `/books/${book}/operations?limit=1000`)).json().operations as { id: string; kind: string; sourceId: string; targetId: string; amount: number; who?: string }[];
  return rows;
};
const smsReply = async (id: number) => plain((await api("GET", "/import/sms?since=2000-01-01T00:00:00Z")).json().messages.find((row: { id: number }) => row.id === id));

beforeAll(async () => {
  env = await setup({ fetch: fakeFetch });
  cookie = (await adminSession(env)).cookie;
  book = (await api("GET", "/books")).json()[0].id;
  ids.card = await add({ kind: "account", name: "Карта", icon: "card", opening: 10_000_000 });
  ids.debts = await add({ kind: "account", name: "Долги", icon: "bank", accountType: "loan", terms: { view: "debts" } });
  ids.credit = await add({ kind: "account", name: "Кредитная", icon: "card", accountType: "loan", opening: -1_840_000, terms: { view: "credit-card", limit: 10_000_000, grace: 55 } });
  ids.food = await add({ kind: "expense", name: "Продукты", icon: "cart" });
  await api("PUT", "/ai/keys/deepseek", { key: GOOD, model: "deepseek-flash" });
  key = (await api("POST", "/import/sms/key")).json().key;
  // Карты помощник уже знает: иначе первый вопрос — про карту
  const memory = (name: string, itemId: string) => ({ id: randomUUID(), kind: "account", name, itemId });
  const learned = await api("POST", `/books/${book}/memories`, { save: [memory("СЧЁТ0001", ids.card), memory("MIR-0002", ids.credit)] });
  expect(learned.statusCode, learned.body).toBe(200);
  await op({ sourceId: ids.card, targetId: ids.debts, amount: 500_000, who: "Антон" });
});
afterAll(() => env.close());

describe("слова", () => {
  it("имя из SMS и остаток", () => {
    expect(sameWho("Антон К.", "Антон")).toBe(true);
    expect(sameWho("Антон К.", "антон Климов")).toBe(true);
    expect(sameWho("Антон К.", "Антон Смирнов")).toBe(false);
    expect(isPerson("Антон К.")).toBe(true);
    expect(isPerson("PRODUKTY U DOMA")).toBe(false);
    expect(balanceIn("MIR-0002 13:02 Покупка 1 860р PRODUKTY U DOMA Баланс: 79 740,50р")).toBe(7_974_050);
    expect(balanceIn("Покупка 100р. Доступно 5 000 ₽")).toBe(500_000);
    expect(balanceIn("Покупка 100р")).toBeNull();
    expect(balanceIn("Покупка 100р. Баланс: -500р")).toBeNull();
    const one = { accountId: "a", org: false, currency: "RUB", inside: true };
    expect(debtOf([{ ...one, name: "Антон", sum: 100 }], "Антон К.", "out")).toBeUndefined();
  });
});

describe("долги в SMS", () => {
  const income = (place: string, amount: number): ToolReply => ({ tools: [["create_operation", { kind: "income", amount, target: "a1", place }]] });
  it("человек должен — первым «Вернули долг»; после ответа видно, сколько осталось", async () => {
    replies.push(income("Антон К.", 2000));
    const res = await sms("СЧЁТ0001 13:02 Перевод 2000р от Антон К. Баланс: 43 300р");
    expect(res.status).toBe("asked");
    const { reply } = await smsReply(res.id);
    expect(reply.text).toBe("Пришло 2 000 ₽: Антон К. Антон – долг вам 5 000 ₽. Это возврат долга?");
    expect(reply.card.options.map((option: { label: string }) => option.label)).toEqual(["Вернули долг", "Это доход", "Другое…", "Не записывать"]);
    // Не тот вариант и чужой ответ — ошибка, вопрос ждет
    expect((await api("POST", `/ai/actions/${reply.actionId}/answer`, { choice: "gave" })).statusCode).toBe(400);
    expect((await api("POST", `/ai/actions/${reply.actionId}/answer`, {})).statusCode).toBe(400);
    const done = await answer(reply.actionId, { choice: "back" });
    expect(done).toMatchObject({ kind: "record", title: "Вернули долг · Антон", text: "Вам теперь должны 3 000 ₽.", card: { status: "recorded", title: "Вернули долг · Антон" } });
    const [made] = await env.ctx.db.select().from(operations).where(eq(operations.id, done.operationId));
    expect(made).toMatchObject({ kind: "transfer", sourceId: ids.debts, targetId: ids.card, amount: 200_000, who: "Антон" });
    expect((await smsReply(res.id)).status).toBe("recorded");
  });

  it("долга нет — «Вернули мою трату»: доход «Возвраты»", async () => {
    replies.push(income("Лиза М.", 700));
    const res = await sms("СЧЁТ0001 14:10 Перевод 700р от Лиза М. Баланс: 44 000р");
    const { reply } = await smsReply(res.id);
    expect(reply.card.options.map((option: { label: string }) => option.label)).toEqual(["Вернули мою трату", "Взял в долг", "Это доход", "Другое…", "Не записывать"]);
    const done = await answer(reply.actionId, { choice: "refund" });
    const [made] = await env.ctx.db.select().from(operations).where(eq(operations.id, done.operationId));
    const [tile] = await env.ctx.db.select().from(itemRows).where(eq(itemRows.id, made!.sourceId));
    expect([made!.kind, tile!.name]).toEqual(["income", "Возвраты"]);
  });

  it("ответ словами, без ИИ: перевод человеку — «Дал в долг»", async () => {
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 900, source: "a1", place: "Вера П." }]] });
    const res = await sms("СЧЁТ0001 15:00 Перевод 900р Вера П. Баланс: 43 100р");
    const { reply } = await smsReply(res.id);
    expect(reply.card.options.map((option: { label: string }) => option.label)).toEqual(["Дал в долг", "Это расход", "Не записывать"]);
    const before = asked;
    expect(await say("дал в долг", reply.actionId)).toMatchObject({ kind: "text", answered: true });
    expect(asked).toBe(before);
    expect((await lastOp()).filter((row) => row.who === "Вера П.")).toMatchObject([{ kind: "transfer", sourceId: ids.card, targetId: ids.debts, amount: 90_000 }]);
  });

  it("словами: «дал Марине 1 200 в долг» — счет долгов сервер находит сам; кто должен — отчет", async () => {
    replies.push({ tools: [["create_operation", { kind: "transfer", amount: 1200, source: "a1", debt: "gave", who: "Марина" }]] }, '{"action":"reply","text":""}');
    expect(await say("дал марине 1200 в долг")).toMatchObject({ kind: "record", title: "Дали в долг · Марина", text: "Вам теперь должны 1 200 ₽." });
    const owed = await report("owed");
    expect(owed.total).toEqual({ label: "Вам должны · сегодня", value: "5 100 ₽" });
    expect(owed.rows!.map((row) => [row.name, row.sum])).toEqual([["Антон", "3 000 ₽"], ["Марина", "1 200 ₽"], ["Вера П.", "900 ₽"]]);
    await op({ sourceId: ids.debts, targetId: ids.card, amount: 150_000, who: "Ольга" });
    const owe = await report("debts");
    expect(owe.rows!.map((row) => [row.name, row.sum])).toEqual([["Кредитная", "−18 400 ₽"], ["Ольга", "−1 500 ₽"]]);
    expect(owe.note).toBe("2 долга");
    expect((await report("account", ids.debts)).rows).toHaveLength(4);
  });
});

describe("лимит кредитки", () => {
  it("«Сколько доступно»: доступно крупно, занято полосой", async () => {
    const card = await report("account", ids.credit);
    expect(card.total).toEqual({ label: "Кредитная · доступно", value: "81 600 ₽" });
    expect(card.rows).toEqual([{ item: ids.credit, name: "Занято", sub: "лимит 100 000 ₽", sum: "18 400 ₽", bar: 0.184, limit: true }]);
    expect(card.rest).toMatch(/^Чтобы не платить проценты, внесите 18 400 ₽ до \d+ /);
  });

  it("остаток в SMS не сошелся — вопрос; «Поправить» меняет долг", async () => {
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 1600, source: "a3", target: "e1", place: "PRODUKTY" }]] }, '{"action":"reply","text":""}');
    const same = await sms("MIR-0002 13:02 Покупка 1 600р PRODUKTY Баланс: 80 000р");
    const first = await smsReply(same.id);
    const recorded = first.status === "asked" ? await answer(first.reply.actionId, { itemId: ids.credit }) : null;
    expect(recorded === null || recorded.kind === "record" || recorded.kind === "ask").toBe(true);
    expect((await smsReply(same.id)).status).toBe("recorded");
    expect((await chat()).filter((message) => message.id.startsWith("card-"))).toHaveLength(0);
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 1000, source: "a3", target: "e1", place: "PRODUKTY" }]] }, '{"action":"reply","text":""}');
    const other = await sms("MIR-0002 13:40 Покупка 1 000р PRODUKTY Баланс: 70 000р");
    expect((await smsReply(other.id)).status).toBe("recorded");
    const question = (await chat()).find((message) => message.id === `card-${other.id}`)!;
    expect(question.body.text).toBe("Кредитная: банк пишет, что доступно 70 000 ₽, а в приложении 79 000 ₽. Поправить долг по карте?");
    expect(question.body.card!.options).toEqual([{ label: "Поправить", value: "fix" }, { label: "Оставить как есть", value: "keep" }]);
    const fixed = await answer(question.body.action!.id, { choice: "fix" });
    expect(fixed.card.status).toBe("edited");
    expect((await report("account", ids.credit)).total!.value).toBe("70 000 ₽");
    // Второе нажатие ничего не меняет
    expect((await answer(question.body.action!.id, { choice: "fix" })).kind).not.toBe("record");
    expect((await report("account", ids.credit)).total!.value).toBe("70 000 ₽");
    await api("POST", `/ai/actions/${fixed.actionId}/undo`);
    expect((await report("account", ids.credit)).total!.value).toBe("79 000 ₽");
  });
});

describe("стоимость вложений", () => {
  const at = (date: string, time = "12:00") => new Date(`${date}T${time}:00+03:00`);
  it("в день напоминания — вопрос; «Напомнить завтра», сумма в ответ — доход «Вложения»", async () => {
    ids.invest = await add({ kind: "account", name: "Инвестиции", icon: "chart", accountType: "investment", opening: 26_190_000, terms: { put: 24_000_000, remindDay: Number(today.slice(8)) } });
    await runDueInterest(env.ctx, at(today));
    await runDueInterest(env.ctx, at(today, "15:00"));
    const questions = async () => (await chat()).filter((message) => message.id.startsWith(`value-${ids.invest}`));
    const [question] = await questions();
    expect(await questions()).toHaveLength(1);
    expect(question!.body).toMatchObject({
      text: "Пора обновить стоимость счета «Инвестиции». Сейчас записано 261 900 ₽. Сколько он стоит?",
      card: { status: "ask", options: [{ label: "Не изменилась", value: "same" }, { label: "Напомнить завтра", value: "tomorrow" }] },
    });
    expect((await env.ctx.db.select().from(notifications)).filter((row) => row.key.includes(ids.invest!))).toHaveLength(1);
    expect(await answer(question!.body.action!.id, { choice: "tomorrow" })).toMatchObject({ text: "Хорошо, спрошу завтра." });
    await runDueInterest(env.ctx, at(addDays(today, 1)));
    const again = (await questions()).find((message) => message.id.endsWith(addDays(today, 1)))!;
    const before = asked;
    const done = await say("268 400", again.body.action!.id);
    expect(asked).toBe(before);
    expect(done).toMatchObject({ answered: true, text: "Теперь 268 400 ₽, прибыль 28 400 ₽.", card: { status: "recorded", title: "Обновил стоимость", rows: [{ name: "Инвестиции", sub: "Доход «Вложения»", sum: "+6 500 ₽" }] } });
    expect((await report("account", ids.invest)).plate).toEqual([{ label: "Вложено", value: "240 000 ₽" }, { label: "Прибыль", value: "+28 400 ₽", tone: "plus" }]);
    // «Отменить» убирает и операцию, и отметку
    await api("POST", `/ai/actions/${done.actionId}/undo`);
    expect((await report("account", ids.invest)).total!.value).toBe("261 900 ₽");
  });

  it("кредит с графиком: ближайший платеж в ответе о счете", async () => {
    const start = shiftMonths(today, 0);
    const loan = await add({
      kind: "account", name: "Рассрочка", icon: "bank", accountType: "loan", opening: -1_200_000,
      terms: { view: "org-loan", who: "Магазин", start, term: { count: 12, unit: "month" }, method: "diff" },
      interest: { rate: 0, day: Math.min(Number(start.slice(8)), 28), until: addDays(start, 365), mode: "reminder", payment: 100_000 },
    });
    expect((await report("account", loan)).rest).toMatch(/^Ближайший платеж — 1 000 ₽, /);
  });
});
