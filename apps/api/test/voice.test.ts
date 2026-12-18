// Голос: свое распознавание (apps/speech) вместо сервиса ИИ и вопрос о числе,
// которое две модели услышали по-разному.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { aiActions, aiUsage, operations } from "../src/db/schema.js";
import { adminSession, call, setup, type TestEnv } from "./helpers.js";

// Ключа в коде нет: сервисы ИИ здесь подменены, подойдет любой
const KEY = randomBytes(12).toString("hex");
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Что ответит сервис распознавания и модель
let speech: { status: number; body: unknown } | "down" = "down";
const replies: string[] = [];
const prompts: { role: string; content: string }[][] = [];
const heard: string[] = [];
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("http://speech:3100")) {
    if (speech === "down") throw new TypeError("fetch failed");
    if (url.endsWith("/health")) return json(200, { ready: true });
    heard.push(url);
    return json(speech.status, speech.body);
  }
  if (url.endsWith("/models")) return json(200, { data: [{ id: "deepseek-flash" }, { id: "gpt-6-luna" }] });
  if (url.endsWith("/audio/transcriptions")) return json(200, { text: "Кофе 250", usage: { type: "duration", seconds: 4 } });
  if (url.endsWith("/chat/completions")) {
    prompts.push((JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] }).messages);
    return json(200, { choices: [{ message: { role: "assistant", content: replies.shift() ?? "{}" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  }
  return json(404, {});
}) as typeof fetch;

let env: TestEnv;
let cookie = "";
let book = "";
const api = (url: string, body?: unknown, method: "GET" | "POST" | "PUT" | "DELETE" = "POST") => call(env.app, { url: `/api/v1${url}`, body, method, cookie });
const say = async (body: object) => {
  const res = await api(`/books/${book}/assistant`, body);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};
const record = (amount: number) => JSON.stringify({ action: "operation", kind: "expense", amount, source: "a1", target: "e1", date: null, note: "" });
const send = () =>
  env.app.inject({
    method: "POST",
    url: "/api/v1/ai/transcribe",
    payload: Buffer.alloc(2048, 7),
    headers: { "content-type": "audio/mp4", "x-evercoin-seconds": "3", cookie: `evercoin_session=${cookie}`, origin: "https://evercoin.test" },
  });
const plain = (value: unknown) => JSON.parse(JSON.stringify(value).replaceAll(" ", " "));

beforeAll(async () => {
  env = await setup({ fetch: fakeFetch, speech: "http://speech:3100/" });
  cookie = (await adminSession(env)).cookie;
  book = (await api("/books", undefined, "GET")).json()[0].id;
  for (const item of [{ kind: "account", name: "Карта" }, { kind: "expense", name: "Ипотека" }])
    expect((await api(`/books/${book}/items`, { ...item, icon: "card" })).statusCode).toBeLessThan(300);
  expect((await api("/ai/keys/deepseek", { key: KEY, model: "deepseek-flash" }, "PUT")).statusCode).toBe(200);
});
afterAll(() => env.close());
beforeEach(() => {
  replies.length = prompts.length = heard.length = 0;
});

describe("распознавание", () => {
  it("недоступность сервиса не разрешает отправку записи в ChatGPT", async () => {
    expect((await api("/ai", undefined, "GET")).json().voice).toBe(false);
    const res = await send();
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("ai.no_voice");
    await api("/ai/keys/openai", { key: KEY, model: "gpt-6-luna" }, "PUT");
    expect((await send()).json().error).toBe("ai.no_voice");
    expect((await api("/ai", undefined, "GET")).json().voice).toBe(false);
    await api("/ai/keys/openai", undefined, "DELETE");
    expect(env.warnings.join()).toContain("распознавание голоса не ответило");
  });

  it("работает без ключа ChatGPT и без расхода", async () => {
    const before = (await env.ctx.db.select().from(aiUsage)).length;
    speech = { status: 200, body: { text: " Кофе 250. ", second: "кофе двести пятьдесят" } };
    expect((await send()).json()).toEqual({ text: "Кофе 250.", second: "кофе двести пятьдесят" });
    expect(heard).toEqual(["http://speech:3100/transcribe?check=1"]);
    expect((await env.ctx.db.select().from(aiUsage)).length).toBe(before);
  });

  it("испорченная и слишком длинная запись", async () => {
    speech = { status: 422, body: { error: "unreadable" } };
    expect((await send()).json().error).toBe("ai.audio");
    speech = { status: 422, body: { error: "long" } };
    expect((await send()).json().error).toBe("ai.audio_long");
  });
});

describe("число услышано по-разному", () => {
  const phrase = { text: "Оплата ипотеки 4500 с карты.", second: "оплата ипотеки сорок две тысячи пятьсот с карты" };

  it("сначала вопрос, без ИИ и записи; кнопка ставит верное число во фразу", async () => {
    const question = await say(phrase);
    expect(plain(question)).toMatchObject({
      kind: "ask",
      text: "Не расслышал число: 4 500 или 42 500?",
      card: { status: "ask", options: [{ label: "4 500" }, { label: "42 500" }, { label: "Другое…" }] },
    });
    expect(prompts).toHaveLength(0);
    expect(await env.ctx.db.select().from(operations)).toHaveLength(0);

    replies.push(record(42500));
    const reply = await say({ text: question.card.options[1].label, answerTo: question.actionId });
    expect(reply).toMatchObject({ kind: "record", answered: true });
    const last = plain(prompts[0]!.at(-1)!.content) as string;
    expect(last).toContain("Оплата ипотеки 42 500 с карты.");
    expect(last).toContain("Сверяй их со списками");
    const [op] = await env.ctx.db.select().from(operations).where(eq(operations.id, reply.operationId));
    expect(op!.amount).toBe(4_250_000);
    const [action] = await env.ctx.db.select().from(aiActions).where(eq(aiActions.id, question.actionId));
    expect(action!.status).toBe("done");
  });

  it("другое число словами — тоже ответ", async () => {
    const question = await say(phrase);
    replies.push('{"action":"reply","text":"Хорошо"}');
    expect(await say({ text: "Сорок три тысячи", answerTo: question.actionId })).toMatchObject({ answered: true });
    expect(plain(prompts[0]!.at(-1)!.content)).toContain("Оплата ипотеки 43 000 с карты.");
  });

  it("ответ голосом снова услышан по-разному — вопрос повторяется, а не записывается неверное", async () => {
    const question = await say(phrase);
    const again = await say({ text: "4500", second: "сорок две тысячи пятьсот", answerTo: question.actionId });
    expect(again).toMatchObject({ kind: "ask", answered: true, text: question.text });
    expect(again.actionId).not.toBe(question.actionId);
    expect(prompts).toHaveLength(0);
  });

  it("новая фраза вместо ответа — обычный запрос, вопрос ждет", async () => {
    const question = await say(phrase);
    replies.push('{"action":"reply","text":"Хорошо"}');
    expect((await say({ text: "Покажи расходы за ноябрь", answerTo: question.actionId })).answered).toBeUndefined();
    const [action] = await env.ctx.db.select().from(aiActions).where(eq(aiActions.id, question.actionId));
    expect(action!.status).toBe("pending");
    expect((await api(`/ai/actions/${question.actionId}/cancel`)).json()).toMatchObject({ card: { status: "cancelled" } });
  });

  it("два числа — два вопроса по очереди", async () => {
    const first = await say({ text: "Кофе 210 и сок 140", second: "кофе двести и сок сто сорок один" });
    const second = await say({ text: "200", answerTo: first.actionId });
    expect(second).toMatchObject({ kind: "ask", answered: true, text: "Не расслышал число: 140 или 141?" });
    replies.push('{"action":"reply","text":"Хорошо"}');
    await say({ text: "140", answerTo: second.actionId });
    expect(prompts[0]!.at(-1)!.content).toContain("Кофе 200 и сок 140");
  });

  it("числа совпали — сразу помощнику, со вторым текстом для названий", async () => {
    replies.push('{"action":"reply","text":"Хорошо"}');
    await say({ text: "Кофе 350 с азон карты", second: "кофе триста пятьдесят с озон карты" });
    expect(prompts[0]!.at(-1)!.content).toContain("«кофе триста пятьдесят с озон карты»");
    replies.push('{"action":"reply","text":"Хорошо"}');
    await say({ text: "Кофе 350" });
    expect(prompts[1]!.at(-1)!.content).toBe("Кофе 350");
  });
});
