// Импорт банковских SMS: ключ импорта, все SMS в переписке аккаунта, код
// с закрытыми цифрами, защита от дублей, ожидание без ключа ИИ, разбор помощником.
// Сервис ИИ подменен
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { notifications, operations, smsMessages } from "../src/db/schema.js";
import { skipReason } from "../src/modules/import/sms.js";
import { adminSession, call, setup, type TestEnv } from "./helpers.js";

const GOOD = "sk-good-key-1234";
type ToolReply = { tools: [string, Record<string, unknown>][] };
const replies: (string | ToolReply)[] = [];
const sent: { url: string; body: { tools?: { function: { name: string } }[]; messages: { role: string; content: string }[] } }[] = [];

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (new Headers(init?.headers).get("authorization") !== `Bearer ${GOOD}`) return json(401, {});
  if (url === "https://api.deepseek.com/models") return json(200, { data: [{ id: "deepseek-flash" }] });
  if (url.endsWith("/chat/completions")) {
    sent.push({ url, body: JSON.parse(String(init?.body)) });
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
  }
  return json(404, {});
}) as typeof fetch;

let env: TestEnv;
let admin: Awaited<ReturnType<typeof adminSession>>;
let book = "";

beforeAll(async () => {
  env = await setup({ fetch: fakeFetch });
  admin = await adminSession(env);
  book = (await call(env.app, { method: "GET", url: "/api/v1/books", cookie: admin.cookie })).json()[0].id;
  for (const body of [
    { kind: "account", name: "Сбер", icon: "card" },
    { kind: "expense", name: "Кафе", icon: "cafe" },
  ]) {
    const res = await call(env.app, { url: `/api/v1/books/${book}/items`, body, cookie: admin.cookie });
    expect(res.statusCode, res.body).toBe(201);
  }
});
afterAll(() => env.close());

const as = (method: "GET" | "POST" | "DELETE", url: string) => call(env.app, { method, url, cookie: admin.cookie });
// «Команды» шлют без cookie и без Origin — ключ в заголовке
const sms = (key: string, body: Record<string, unknown>, header = "authorization") =>
  env.app.inject({
    method: "POST",
    url: "/api/v1/import/sms",
    headers: { [header]: header === "authorization" ? `Bearer ${key}` : key },
    payload: body,
  });
const PURCHASE = "Сбер: Покупка 250р KOFEMANIYA. Карта *1234. Баланс 15 000р";
let key = "";
// SMS в переписке аккаунта: сама SMS и ответы по ней
type ChatOut = { id: string; who: string; body: Record<string, unknown> };
const smsChat = async (id?: number) =>
  ((await as("GET", "/api/v1/me/chat?kind=sms")).json().messages as ChatOut[]).filter(
    (message) => id === undefined || message.id === `sms-${id}` || message.id.startsWith(`sms-${id}-`),
  );

describe("импорт SMS", () => {
  it("ключ импорта: создается и показывается один раз, без ключа — 401", async () => {
    expect((await as("GET", "/api/v1/import/sms/key")).json()).toEqual({ key: null });
    const created = (await as("POST", "/api/v1/import/sms/key")).json();
    expect(created.key).toMatch(/^evk_[\w-]{32}$/);
    key = created.key;
    const info = (await as("GET", "/api/v1/import/sms/key")).json();
    expect(info.key).toMatchObject({ tail: key.slice(-4), usedAt: null });
    expect(JSON.stringify(info)).not.toContain(key);
    expect((await sms("evk_wrong", { text: PURCHASE })).statusCode).toBe(401);
    expect((await env.app.inject({ method: "POST", url: "/api/v1/import/sms", payload: { text: PURCHASE } })).statusCode).toBe(401);
  });

  it("код — с закрытыми цифрами, отказ и SMS без суммы — без помощника; все в переписке", async () => {
    for (const text of [
      "Код 482910 для оплаты покупки. Никому не сообщайте его",
      "Отказ: покупка 5000р в OZON, недостаточно средств",
      "Спасибо, что вы с нами",
    ])
      expect((await sms(key, { text })).json(), text).toMatchObject({ status: "skipped" });
    // Покупки, возвраты и зачисления разбирает помощник
    for (const text of [PURCHASE, "Списание 1200р, оплата ЖКХ", "Возврат покупки 990р, магазин OZON", "Пополнение счета на 10 000р"])
      expect(skipReason(text), text).toBeNull();
    const rows = (await env.ctx.db.select().from(smsMessages)).sort((a, b) => a.id - b.id);
    expect(rows.map((row) => [row.status, row.reason])).toEqual([
      ["skipped", "code"],
      ["skipped", "decline"],
      ["skipped", "no_amount"],
    ]);
    // Код не хранится нигде, даже в хеше от дублей
    expect(rows[0]!.text).toBe("Код •••••• для оплаты покупки. Никому не сообщайте его");
    expect(JSON.stringify(rows)).not.toContain("482910");
    const feed = (await as("GET", "/api/v1/import/sms?since=2000-01-01T00:00:00Z")).json();
    expect(feed.messages.map((message: { reason: string }) => message.reason)).toEqual(["code", "decline", "no_amount"]);
    // Разобрать снова такую SMS нельзя: помощник ее не получит
    expect((await as("POST", `/api/v1/import/sms/${rows[0]!.id}/parse`)).json()).toMatchObject({ status: "skipped", reason: "code" });
    expect(sent).toHaveLength(0);
    // В переписке каждая SMS и под ней — почему не записана
    const chat = await smsChat();
    expect(chat.map((message) => message.id)).toEqual(rows.flatMap((row) => [`sms-${row.id}`, `sms-${row.id}-skipped`]));
    expect(chat[0]).toMatchObject({ who: "sms", body: { sender: "", text: rows[0]!.text } });
    expect(chat[1]).toMatchObject({ who: "bot", body: { sms: { status: "skipped", reason: "code" } } });
    expect(JSON.stringify(chat)).not.toContain("482910");
  });

  it("без ключа ИИ SMS ждет разбора, повтор той же SMS — дубль", async () => {
    const first = await sms(key, { text: PURCHASE, sender: "900", date: "2026-12-02T09:15:00+03:00" });
    expect(first.json()).toMatchObject({ status: "unparsed" });
    // Тот же ключ в своем заголовке, та же SMS — новой строки нет
    const again = await sms(key, { text: PURCHASE, sender: "900", date: "2026-12-02T09:15:00+03:00" }, "x-evercoin-key");
    expect(again.json()).toEqual({ status: "duplicate" });
    const list = (await as("GET", "/api/v1/import/sms?status=unparsed")).json();
    expect(list.messages).toHaveLength(1);
    expect(list.messages[0]).toMatchObject({ sender: "900", text: PURCHASE, status: "unparsed", reason: "no_key", reply: null });
    expect(await smsChat(list.messages[0].id)).toMatchObject([
      { id: `sms-${list.messages[0].id}`, who: "sms", body: { sender: "900", text: PURCHASE } },
      { id: `sms-${list.messages[0].id}-unparsed`, body: { sms: { status: "unparsed", reason: "no_key" } } },
    ]);
    expect((await as("GET", "/api/v1/import/sms/key")).json().key.usedAt).not.toBeNull();
    // Уведомление: SMS ждет разбора
    const note = await env.ctx.db.select().from(notifications).where(eq(notifications.key, `sms:${list.messages[0].id}:unparsed`));
    expect(note).toMatchObject([{ kind: "sms", title: "SMS · 900", body: "SMS ждет разбора в переписке помощника" }]);
  });

  it("с ключом ИИ — расход записан; помощнику только поиск, итоги, остатки и новая операция", async () => {
    await call(env.app, { method: "PUT", url: "/api/v1/ai/keys/deepseek", body: { key: GOOD, model: "deepseek-flash" }, cookie: admin.cookie });
    const [waiting] = (await as("GET", "/api/v1/import/sms?status=unparsed")).json().messages;
    const before = new Date().toISOString();
    replies.push(
      // Удалять из SMS нельзя: такого инструмента у помощника нет
      { tools: [["delete_operations", { filter: {} }], ["find_operations", { filter: { text: "KOFEMANIYA" } }]] },
      { tools: [
        ["create_operation", { kind: "expense", amount: 250, source: "a1", target: "e1", date: "2026-12-02", note: "KOFEMANIYA" }],
        ["create_operation", { kind: "expense", amount: 250, source: "a1", target: "e1", date: "2026-12-02", note: "KOFEMANIYA" }],
      ] },
      '{"action":"reply","text":"Готово"}',
    );
    sent.length = 0;
    const parsed = (await as("POST", `/api/v1/import/sms/${waiting.id}/parse`)).json();
    expect(parsed).toMatchObject({ status: "recorded", reason: null, reply: { kind: "record", title: "Записал расход из SMS" } });
    const tools = sent[0]!.body.tools!.map((tool) => tool.function.name).sort();
    expect(tools).toEqual(["balances", "create_operation", "find_operations", "totals"]);
    // Текст SMS — в задании помощнику как данные, в кавычках
    expect(sent[0]!.body.messages.at(-1)!.content).toContain(`"""\n${PURCHASE}\n"""`);
    const results = sent[1]!.body.messages.filter((message) => message.role === "tool").map((message) => JSON.parse(message.content));
    expect(results[0].error).toContain("delete_operations");
    const [op] = await env.ctx.db.select().from(operations).where(eq(operations.id, parsed.operationId));
    expect(op).toMatchObject({ amount: 25_000, note: "KOFEMANIYA", date: "2026-12-02", kind: "expense" });
    expect(await env.ctx.db.select().from(operations).where(eq(operations.note, "KOFEMANIYA"))).toHaveLength(1);
    // Для переписки: что поменялось после since
    const feed = (await as("GET", `/api/v1/import/sms?since=${encodeURIComponent(before)}`)).json();
    expect(feed.messages.map((message: { id: number }) => message.id)).toEqual([waiting.id]);
    // Одна SMS — один ответ: «ждет разбора» стал «Записал расход из SMS»
    expect((await smsChat(waiting.id)).map((message) => message.id)).toEqual([
      `sms-${waiting.id}`,
      `sms-${waiting.id}-unparsed`,
    ]);
    expect((await smsChat(waiting.id)).at(-1)!.body).toMatchObject({ sms: { status: "recorded", operationId: parsed.operationId, reply: { title: "Записал расход из SMS" } } });
  });

  it("запись просят подтверждать — SMS ждет «Подтвердить» в переписке", async () => {
    await call(env.app, { method: "PATCH", url: "/api/v1/me/settings", body: { confirm: { record: true } }, cookie: admin.cookie });
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 300, source: "a1", target: "e1", note: "SHOKOLADNITSA" }]] });
    // Модель поторопилась: запись еще ждет, вместо ее фразы — вопрос
    replies.push('{"action":"reply","text":"Записал покупку в Шоколаднице — ждет подтверждения"}');
    const res = (await sms(key, { text: "Покупка 300р SHOKOLADNITSA, карта *1234" })).json();
    expect(res).toMatchObject({ status: "asked" });
    const [row] = await env.ctx.db.select().from(smsMessages).where(eq(smsMessages.id, res.id));
    expect(row).toMatchObject({ reason: "confirm", reply: { kind: "confirm", title: "Расход из SMS", text: "Записать расход?" } });
    const [, reply] = await smsChat(res.id);
    expect(reply).toMatchObject({ id: `sms-${res.id}-asked`, body: { sms: { status: "asked", reason: "confirm" } } });
    const actionId = (row!.reply as { actionId: string }).actionId;
    const done = (await as("POST", `/api/v1/ai/actions/${actionId}/confirm`)).json();
    expect(done).toMatchObject({ kind: "done", title: "Записал расход", undo: true });
    const [op] = await env.ctx.db.select().from(operations).where(eq(operations.id, done.operationId));
    expect(op).toMatchObject({ amount: 30_000, note: "SHOKOLADNITSA" });
    // Подтвердили — SMS записана, в «ждут разбора» ее нет
    const [after] = await env.ctx.db.select().from(smsMessages).where(eq(smsMessages.id, res.id));
    expect(after).toMatchObject({ status: "recorded", reason: null, operationId: done.operationId });
    // Второго ответа нет: после «Записать» изменился тот же
    const answers = (await smsChat(res.id)).slice(1);
    expect(answers).toMatchObject([{ id: `sms-${res.id}-asked`, body: { sms: { status: "recorded", operationId: done.operationId } } }]);
    await call(env.app, { method: "PATCH", url: "/api/v1/me/settings", body: { confirm: { record: false } }, cookie: admin.cookie });
  });

  it("возврат — помощнику можно завести «Возвраты»; не операция — его ответ в переписке", async () => {
    replies.push('{"action":"ask","text":"На какую карту пришел возврат?"}');
    sent.length = 0;
    const refund = (await sms(key, { text: "Возврат покупки 990р, магазин OZON" })).json();
    expect(refund).toMatchObject({ status: "asked" });
    const tools = sent[0]!.body.tools!.map((tool) => tool.function.name).sort();
    expect(tools).toEqual(["balances", "create_item", "create_operation", "find_operations", "totals"]);
    expect(sent[0]!.body.messages.at(-1)!.content).toContain("«Возвраты»");
    replies.push('{"action":"reply","text":"Это остаток по карте — записывать нечего"}');
    const notice = (await sms(key, { text: "Остаток по карте *1234: 15 000р" })).json();
    expect(notice).toMatchObject({ status: "skipped" });
    const [row] = await env.ctx.db.select().from(smsMessages).where(eq(smsMessages.id, notice.id));
    expect(row).toMatchObject({ reason: "none", reply: { kind: "text", text: "Это остаток по карте — записывать нечего" } });
    expect((await smsChat(notice.id)).at(-1)!.body).toMatchObject({ sms: { status: "skipped", reason: "none", reply: { text: "Это остаток по карте — записывать нечего" } } });
    expect((await as("DELETE", `/api/v1/import/sms/${refund.id}`)).statusCode).toBe(204);
    // Удаленная SMS уходит и из переписки
    expect(await smsChat(refund.id)).toEqual([]);
    expect(await smsChat(notice.id)).toHaveLength(2);
  });

  it("не уверен — спрашивает; SMS можно удалить; отозванный ключ не принимается", async () => {
    replies.push('{"action":"ask","text":"С какой карты оплата?"}');
    const res = (await sms(key, { text: "Покупка 1 200р PYATEROCHKA, карта *9999" })).json();
    expect(res).toMatchObject({ status: "asked" });
    // Без времени SMS: та же SMS сразу же — дубль
    expect((await sms(key, { text: "Покупка 1 200р PYATEROCHKA, карта *9999" })).json()).toEqual({ status: "duplicate" });
    const [asked] = (await as("GET", "/api/v1/import/sms?status=asked")).json().messages;
    expect(asked.reply).toEqual({ kind: "ask", text: "С какой карты оплата?", card: { status: "ask", options: [{ label: "Не записывать" }] } });
    expect((await as("DELETE", `/api/v1/import/sms/${asked.id}`)).statusCode).toBe(204);
    expect((await as("GET", "/api/v1/import/sms?status=asked")).json().messages).toEqual([]);
    expect((await as("DELETE", "/api/v1/import/sms/key")).statusCode).toBe(204);
    expect((await sms(key, { text: PURCHASE })).statusCode).toBe(401);
  });
});
