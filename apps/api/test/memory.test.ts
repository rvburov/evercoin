// Память помощника: вопрос с черновиком, ответ без ИИ, запись по памяти,
// один магазин — одна статья, «Отменить», исправление и раздел в карточках.
// Сервис ИИ подменен
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { aiActions, memories, operations, smsMessages } from "../src/db/schema.js";
import { adminSession, call, memberSession, setup, type TestEnv } from "./helpers.js";

const GOOD = "sk-good-key-1234";
type ToolReply = { tools: [string, Record<string, unknown>][] };
const replies: (string | ToolReply)[] = [];
const sent: { tools?: { function: { name: string } }[]; messages: { role: string; content: string }[] }[] = [];
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url === "https://api.deepseek.com/models") return json(200, { data: [{ id: "deepseek-flash" }] });
  if (!url.endsWith("/chat/completions")) return json(404, {});
  sent.push(JSON.parse(String(init?.body)));
  const next = replies.shift() ?? "{}";
  const message =
    typeof next === "string"
      ? { role: "assistant", content: next }
      : {
          role: "assistant",
          content: null,
          tool_calls: next.tools.map(([name, args], index) => ({
            id: `call_${sent.length}_${index}`,
            type: "function",
            function: { name, arguments: JSON.stringify(args) },
          })),
        };
  return json(200, { choices: [{ message }], usage: { prompt_tokens: 100, completion_tokens: 10 } });
}) as typeof fetch;

let env: TestEnv;
let admin: Awaited<ReturnType<typeof adminSession>>;
let book = "";
let key = "";
const ids: Record<string, string> = {};

const as = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown) =>
  call(env.app, { method, url: `/api/v1${url}`, cookie: admin.cookie, ...(body === undefined ? {} : { body }) });
const sms = async (text: string, date = "2026-12-10T10:00:00+03:00") =>
  (
    await env.app.inject({ method: "POST", url: "/api/v1/import/sms", headers: { authorization: `Bearer ${key}` }, payload: { text, date } })
  ).json();
const smsRow = async (id: number) => (await env.ctx.db.select().from(smsMessages).where(eq(smsMessages.id, id)))[0]!;
const live = () => env.ctx.db.select().from(memories).where(and(eq(memories.bookId, book), isNull(memories.deletedAt)));
const say = (text: string, extra: Record<string, unknown> = {}) => as("POST", `/books/${book}/assistant`, { text, ...extra });

beforeAll(async () => {
  env = await setup({ fetch: fakeFetch });
  admin = await adminSession(env);
  book = (await as("GET", "/books")).json()[0].id;
  for (const [name, body] of Object.entries({
    debit: { kind: "account", name: "Дебетовая", icon: "card" },
    credit: { kind: "account", name: "Кредитка", icon: "card", accountType: "loan" },
    old: { kind: "account", name: "Старая", icon: "card" },
    food: { kind: "expense", name: "Продукты", icon: "cart" },
    cafe: { kind: "expense", name: "Кафе", icon: "cafe" },
    salary: { kind: "income", name: "Зарплата", icon: "money" },
  })) {
    const res = await as("POST", `/books/${book}/items`, body);
    expect(res.statusCode, res.body).toBe(201);
    ids[name] = res.json().id;
  }
  await as("PATCH", `/books/${book}/items/${ids.old}`, { archived: true });
  expect((await as("GET", "/me/settings")).json().memoryCards).toBe(false);
  key = (await as("POST", "/import/sms/key")).json().key;
  const saved = await call(env.app, { method: "PUT", url: "/api/v1/ai/keys/deepseek", cookie: admin.cookie, body: { key: GOOD, model: "deepseek-flash" } });
  expect(saved.statusCode, saved.body).toBe(200);
});
beforeEach(() => {
  expect(replies).toHaveLength(0);
  sent.length = 0;
});
afterAll(() => env.close());

describe("память помощника", () => {
  it("подключили SMS — раздел в карточках включается; перевыпуск ключа выключенный не включает", async () => {
    expect((await as("GET", "/me/settings")).json().memoryCards).toBe(true);
    await as("PATCH", "/me/settings", { memoryCards: false });
    key = (await as("POST", "/import/sms/key")).json().key;
    expect((await as("GET", "/me/settings")).json().memoryCards).toBe(false);
  });

  it("незнакомая карта, потом магазин: два вопроса, ответы кнопками без ИИ, запись и память", async () => {
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 470, source: "a1", place: "KEBAB", note: "KEBAB", options: ["e2"] }]] });
    const { id, status } = await sms("MIR-0001 19:25 Покупка 470р KEBAB Баланс: 12 000р");
    expect(status).toBe("asked");
    // Архивных счетов в подсказке для SMS нет, обращений к ИИ — одно
    expect(sent).toHaveLength(1);
    expect(sent[0]!.messages[0]!.content).not.toContain("Старая");
    let row = await smsRow(id);
    expect(row.reply).toMatchObject({
      kind: "ask",
      text: "Карту MIR-0001 вижу впервые. Какой это счет?",
      card: { options: [{ label: "Дебетовая", item: ids.debit }, { label: "Кредитка", item: ids.credit }, { label: "Не записывать" }] },
    });
    const first = String(row.reply!.actionId);
    // Доход вместо счета и чужая статья — вопрос остается открытым
    expect((await as("POST", `/ai/actions/${first}/answer`, { itemId: ids.food })).statusCode).toBe(400);
    expect((await as("POST", `/ai/actions/${first}/answer`, { itemId: ids.old })).statusCode).toBe(400);
    const next = (await as("POST", `/ai/actions/${first}/answer`, { itemId: ids.credit })).json();
    expect(next).toMatchObject({ kind: "ask", text: "KEBAB вижу впервые. К какой статье отнести 470 ₽?" });
    expect(next.card.options[0]).toEqual({ label: "Кафе", item: ids.cafe });
    expect(next.card.learned).toHaveLength(1);
    const done = (await as("POST", `/ai/actions/${next.actionId}/answer`, { itemId: ids.cafe })).json();
    expect(done).toMatchObject({ kind: "record", undo: true, card: { status: "recorded" } });
    expect(sent).toHaveLength(1);
    row = await smsRow(id);
    expect(row).toMatchObject({ status: "recorded", operationId: done.operationId });
    const [op] = await env.ctx.db.select().from(operations).where(eq(operations.id, done.operationId));
    expect(op).toMatchObject({ sourceId: ids.credit, targetId: ids.cafe, amount: 47000, date: "2026-12-10", place: "KEBAB", card: "MIR-0001" });
    expect((await live()).map((entry) => [entry.kind, entry.name, entry.itemId]).sort()).toEqual([
      ["account", "MIR-0001", ids.credit],
      ["expense", "KEBAB", ids.cafe],
    ]);
    // Второе нажатие операцию не повторит
    expect((await as("POST", `/ai/actions/${next.actionId}/answer`, { itemId: ids.food })).json()).toMatchObject({ kind: "text", card: { status: "cancelled" } });
    expect(await env.ctx.db.select().from(operations)).toHaveLength(1);
    // Переписка: та же карточка SMS, а не вторая
    const chat = (await as("GET", "/me/chat?kind=sms")).json().messages.filter((message: { smsId: number }) => message.smsId === id);
    expect(chat).toHaveLength(2);
  });

  it("запомненное важнее догадки модели: та же карта и магазин — без вопроса", async () => {
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 300, source: "a1", target: "e1", place: "KEBAB" }]] }, '{"action":"reply","text":""}');
    const { id, status } = await sms("MIR-0001 13:10 Покупка 300р Kebab 24 Баланс: 11 700р", "2026-12-11T13:10:00+03:00");
    expect(status).toBe("recorded");
    expect(sent[0]!.messages.at(-1)!.content).toContain("Запомнено из ответов человека: KEBAB — e2: Кафе; MIR-0001 — a2: Кредитка");
    const row = await smsRow(id);
    const [op] = await env.ctx.db.select().from(operations).where(eq(operations.id, row.operationId!));
    expect(op).toMatchObject({ sourceId: ids.credit, targetId: ids.cafe });
  });

  it("догадку модели не запоминает", async () => {
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 900, target: "e1", place: "LENTA" }]] }, '{"action":"reply","text":""}');
    expect((await sms("MIR-0001 14:00 Покупка 900р LENTA-1201", "2026-12-11T14:00:00+03:00")).status).toBe("recorded");
    expect((await live()).map((entry) => entry.name)).not.toContain("LENTA");
  });

  it("одно название — в одной записи; «спрашивать каждый раз»; неверный вид — ошибка", async () => {
    const lenta = "7a1f0c9e-4b1d-4c55-9a52-0f6f1f6b0a01";
    const other = "7a1f0c9e-4b1d-4c55-9a52-0f6f1f6b0a02";
    const save = (entry: Record<string, unknown>) => as("POST", `/books/${book}/memories`, { save: [entry] });
    expect((await save({ id: lenta, kind: "expense", name: "Лента", names: ["LENTA"], itemId: ids.food, manual: true })).statusCode).toBe(200);
    const moved = (await save({ id: other, kind: "expense", name: "Лента-12", itemId: ids.cafe })).json();
    expect(moved.memories.find((entry: { id: string }) => entry.id === lenta)).toMatchObject({ deleted: true });
    expect((await save({ id: other, kind: "expense", name: "Лента", names: ["LENTA"], itemId: null, ask: true })).statusCode).toBe(200);
    expect((await save({ id: lenta, kind: "expense", name: "X5", itemId: ids.debit })).statusCode).toBe(400);
    expect((await save({ id: lenta, kind: "account", name: "*9999", itemId: null, ask: true })).statusCode).toBe(400);
    // Устройства получат изменения и удаления при синхронизации
    const changes = (await as("GET", `/books/${book}/changes?since=${moved.rev - 1}`)).json();
    expect(changes.memories.map((entry: { id: string; deleted: boolean }) => [entry.id, entry.deleted]).sort()).toEqual([[lenta, true], [other, false]]);
    // Магазин с разными покупками: спрашивает и не запоминает ответ
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 1500, target: "e1", place: "LENTA" }]] });
    const { id } = await sms("MIR-0001 15:00 Покупка 1500р LENTA-1201", "2026-12-11T15:00:00+03:00");
    const row = await smsRow(id);
    expect(row.reply).toMatchObject({ kind: "ask", text: "LENTA: к какой статье отнести 1 500 ₽?" });
    const done = (await as("POST", `/ai/actions/${row.reply!.actionId}/answer`, { itemId: ids.food })).json();
    expect(done.kind).toBe("record");
    expect(done.card.learned).toBeUndefined();
    expect((await live()).find((entry) => entry.id === other)).toMatchObject({ ask: true, itemId: null });
  });

  it("ответ словами: точное имя — без ИИ, фраза — через ИИ; SMS записана в своей карточке", async () => {
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 220, place: "PEKARNYA" }]] });
    const one = await smsRow((await sms("MIR-0001 16:00 Покупка 220р PEKARNYA", "2026-12-11T16:00:00+03:00")).id);
    sent.length = 0;
    expect((await say("кафе", { answerTo: one.reply!.actionId })).json()).toMatchObject({
      kind: "text",
      text: "Записал: Кафе, 220 ₽.",
      card: { learned: [expect.any(String)] },
    });
    expect(sent).toHaveLength(0);
    expect((await smsRow(one.id)).status).toBe("recorded");

    replies.push({ tools: [["create_operation", { kind: "expense", amount: 5000, place: "SHOP 77" }]] });
    const two = await smsRow((await sms("MIR-0001 17:00 Покупка 5000р SHOP 77", "2026-12-11T17:00:00+03:00")).id);
    sent.length = 0;
    replies.push({ tools: [["answer_question", { item: "e1" }]] });
    expect((await say("это еда на неделю", { answerTo: two.reply!.actionId })).json()).toMatchObject({ kind: "text", text: "Записал: Продукты, 5 000 ₽." });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.messages.at(-1)!.content).toContain("ответ на вопрос");
    expect((await smsRow(two.id)).status).toBe("recorded");
  });

  it("другая операция вместо ответа вопрос не закрывает, та же — закрывает", async () => {
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 730, place: "NEPONYATNO" }]] });
    const { id } = await sms("MIR-0001 18:00 Покупка 730р NEPONYATNO", "2026-12-11T18:00:00+03:00");
    const actionId = (await smsRow(id)).reply!.actionId;
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 200, source: "a1", target: "e1" }]] }, '{"action":"reply","text":""}');
    const other = (await say("кофе 200", { answerTo: actionId })).json();
    expect(other.operationId).toBeTruthy();
    expect(other.answered).toBeUndefined();
    expect((await smsRow(id)).status).toBe("asked");
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 730, source: "a1", target: "e1" }]] }, '{"action":"reply","text":""}');
    const same = (await say("это продукты, 730", { answerTo: actionId })).json();
    expect(same.answered).toBe(true);
    expect(await smsRow(id)).toMatchObject({ status: "recorded", operationId: same.operationId });
  });

  it("«Не записывать» закрывает вопрос по SMS", async () => {
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 910, place: "OSHIBKA" }]] });
    const { id } = await sms("MIR-0001 19:00 Покупка 910р OSHIBKA", "2026-12-11T19:00:00+03:00");
    const actionId = (await smsRow(id)).reply!.actionId;
    const reply = (await as("POST", `/ai/actions/${actionId}/cancel`)).json();
    expect(reply).toMatchObject({ kind: "text", text: "Не записал: так решили вы.", card: { status: "cancelled" } });
    expect(await smsRow(id)).toMatchObject({ status: "skipped", operationId: null });
    // Ответ после отказа ничего не записывает
    expect((await as("POST", `/ai/actions/${actionId}/answer`, { itemId: ids.food })).json().card.status).toBe("cancelled");
  });

  it("«Не записывать» в вопросе по SMS одно, даже если его предложила модель", async () => {
    replies.push('{"action":"ask","text":"Записать 915 ₽?","options":["Продукты","Не записывать","Отмена"]}');
    const { id } = await sms("MIR-0001 19:30 Покупка 915р POVTOR", "2026-12-11T19:30:00+03:00");
    const { card } = (await smsRow(id)).reply as { card: { options: { label: string }[] } };
    const labels = card.options.map((option) => option.label);
    expect(labels.filter((label) => /не записывать|отмена/i.test(label))).toEqual(["Не записывать"]);
    expect(labels.at(-1)).toBe("Не записывать");
  });

  it("внесли наличные: вопрос словами модели, выбор счета — перевод, дохода — доход", async () => {
    replies.push({ tools: [["create_operation", { kind: "transfer", amount: 5000, target: "a1", question: "Внесли 5 000 ₽ через банкомат. Откуда деньги?" }]] });
    const { id } = await sms("MIR-0001 11:00 Зачисление 5000р ATM 1234", "2026-12-12T11:00:00+03:00");
    const row = await smsRow(id);
    expect(row.reply).toMatchObject({ kind: "ask", text: "Внесли 5 000 ₽ через банкомат. Откуда деньги?" });
    const options = (row.reply as { card: { options: { item?: string }[] } }).card.options.map((option) => option.item);
    // Сама кредитка — получатель, ее в вариантах нет
    expect(options).toEqual(expect.arrayContaining([ids.debit, ids.salary]));
    expect(options).not.toContain(ids.credit);
    const done = (await as("POST", `/ai/actions/${row.reply!.actionId}/answer`, { itemId: ids.salary })).json();
    const [op] = await env.ctx.db.select().from(operations).where(eq(operations.id, done.operationId));
    expect(op).toMatchObject({ kind: "income", sourceId: ids.salary, targetId: ids.credit });
    // Названия отправителя нет — запоминать нечего
    expect(done.card.learned).toBeUndefined();
  });

  it("модель искала и не успела — вопрос по сумме из SMS, а не «Не успел разобраться»", async () => {
    for (let index = 0; index < 6; index++) replies.push({ tools: [["find_operations", { filter: { text: "x" } }]] });
    const { id, status } = await sms("MIR-0001 12:00 Покупка 640р NEIZVESTNO Баланс: 9 000р", "2026-12-12T12:00:00+03:00");
    expect(status).toBe("asked");
    expect((await smsRow(id)).reply).toMatchObject({ kind: "ask", text: "На какой расход записать 640 ₽?" });
    expect(sent.at(-1)!.tools!.map((tool) => tool.function.name)).toEqual(["create_operation"]);
  });

  it("сообщением: запомнить, переставить, забыть — и «Отменить»", async () => {
    replies.push({ tools: [["remember", { entries: [{ name: "KEBAB", item: "e1" }, { name: "OZON", ask: true }] }]] }, '{"action":"reply","text":""}');
    const done = (await say("kebab это продукты, а про ozon спрашивай каждый раз")).json();
    expect(done).toMatchObject({
      kind: "done",
      undo: true,
      card: {
        title: "Запомнил 2 названия",
        rows: [
          { item: ids.food, name: "KEBAB", sub: "Продукты, было: Кафе" },
          { glyph: "ask", name: "OZON", sub: "Спрошу статью каждый раз" },
        ],
      },
    });
    const kebab = async () => (await live()).find((entry) => entry.name === "KEBAB")?.itemId;
    expect(await kebab()).toBe(ids.food);
    await as("POST", `/ai/actions/${done.actionId}/undo`);
    expect(await kebab()).toBe(ids.cafe);
    expect((await live()).some((entry) => entry.name === "OZON")).toBe(false);
    replies.push({ tools: [["remember", { forget: ["кебаб"] }]] }, '{"action":"reply","text":""}');
    expect((await say("забудь kebab")).json().card.title).toBe("Забыл: KEBAB");
    expect(await kebab()).toBeUndefined();
  });

  it("без SMS: вопрос в чате, выбор статьи записывает и запоминает", async () => {
    replies.push('{"action":"operation","kind":"expense","amount":800,"source":"a1","target":null,"place":"Ромашка"}');
    const question = (await say("ромашка 800 с дебетовой")).json();
    expect(question).toMatchObject({ kind: "ask", text: "«Ромашка» вижу впервые. К какой статье отнести 800 ₽?" });
    const done = (await as("POST", `/ai/actions/${question.actionId}/answer`, { itemId: ids.food })).json();
    expect(done).toMatchObject({ kind: "record", card: { learned: [expect.any(String)] } });
    // «Отменить» убирает операцию, ответ про магазин остается
    await as("POST", `/ai/actions/${done.actionId}/undo`);
    expect((await live()).find((entry) => entry.name === "Ромашка")?.itemId).toBe(ids.food);
  });

  it("подсказка статьи — в карточке, в подсказке модели и сообщением с «Отменить»", async () => {
    expect((await as("PATCH", `/books/${book}/items/${ids.cafe}`, { hint: " обеды на работе " })).json().hint).toBe("обеды на работе");
    replies.push({ tools: [["change_item", { item: "e2", hint: "кофе и обеды" }]] }, '{"action":"reply","text":""}');
    const done = (await say("запиши к кафе: кофе и обеды")).json();
    expect(sent[0]!.messages[0]!.content).toContain("e2: Кафе (подсказка: обеды на работе)");
    expect(done.card.diff).toEqual([{ label: "Подсказка", was: "обеды на работе", now: "кофе и обеды" }]);
    await as("POST", `/ai/actions/${done.actionId}/undo`);
    const items = (await as("GET", `/books/${book}/items`)).json();
    expect(items.find((item: { id: string }) => item.id === ids.cafe).hint).toBe("обеды на работе");
  });

  it("«подтверждать запись»: ответ на вопрос ведет к карточке «Подтвердить», магазин и карта сохраняются", async () => {
    await as("PATCH", "/me/settings", { confirm: { record: true } });
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 130, place: "BULKA" }]] });
    const { id } = await sms("MIR-0001 18:00 Покупка 130р BULKA", "2026-12-12T18:00:00+03:00");
    const wait = (await as("POST", `/ai/actions/${(await smsRow(id)).reply!.actionId}/answer`, { itemId: ids.cafe })).json();
    expect(wait.kind).toBe("confirm");
    expect(await smsRow(id)).toMatchObject({ status: "asked", reason: "confirm" });
    const done = (await as("POST", `/ai/actions/${wait.actionId}/confirm`, {})).json();
    const [op] = await env.ctx.db.select().from(operations).where(eq(operations.id, done.operationId));
    expect(op).toMatchObject({ place: "BULKA", card: "MIR-0001", targetId: ids.cafe });
    expect((await smsRow(id)).status).toBe("recorded");
    await as("PATCH", "/me/settings", { confirm: { record: false } });
  });

  it("чужой вопрос и чужая книга недоступны", async () => {
    const member = await memberSession(env, admin.cookie, "petr");
    const [action] = await env.ctx.db.select().from(aiActions).where(eq(aiActions.kind, "ask")).limit(1);
    const answer = await call(env.app, { url: `/api/v1/ai/actions/${action!.id}/answer`, cookie: member.cookie, body: { itemId: ids.food } });
    expect(answer.statusCode).toBe(404);
    const save = await call(env.app, { url: `/api/v1/books/${book}/memories`, cookie: member.cookie, body: { forget: [] } });
    expect(save.statusCode).toBe(404);
  });
});
