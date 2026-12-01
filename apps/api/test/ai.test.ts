// Помощник: ключи ИИ, разбор фраз, ответы по данным, расход, лимиты и голос.
// Сервисы ИИ подменены: ответ модели задает тест
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiKeys, aiUsage, operations } from "../src/db/schema.js";
import { localNow } from "../src/domain/dates.js";
import { parseIntent, toCents } from "../src/modules/ai/assistant.js";
import { costMicro, deepseekPeak } from "../src/modules/ai/prices.js";
import { adminSession, call, memberSession, setup, type Call, type TestEnv } from "./helpers.js";

const GOOD = "sk-good-key-1234";
const BAD = "sk-bad-key-0000";
interface Sent {
  url: string;
  auth: string;
  body: unknown;
}
const sent: Sent[] = [];
const replies: string[] = [];

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const auth = new Headers(init?.headers).get("authorization") ?? "";
  sent.push({ url, auth, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
  if (auth !== `Bearer ${GOOD}`) return json(401, { error: { message: "bad key" } });
  if (url === "https://api.deepseek.com/models")
    return json(200, { object: "list", data: [{ id: "deepseek-v4-pro" }, { id: "deepseek-flash" }] });
  if (url === "https://api.openai.com/v1/models")
    return json(200, { data: [{ id: "gpt-6-luna" }, { id: "text-embedding-3-small" }, { id: "gpt-4o-mini-transcribe" }] });
  if (url.endsWith("/chat/completions"))
    return json(200, {
      choices: [{ message: { role: "assistant", content: replies.shift() ?? "{}" } }],
      usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_cache_hit_tokens: 200 },
    });
  if (url === "https://api.openai.com/v1/audio/transcriptions") return json(200, { text: " Кофе 250 с карты " });
  return json(404, {});
}) as typeof fetch;

let env: TestEnv;
let admin: Awaited<ReturnType<typeof adminSession>>;
let maria: Awaited<ReturnType<typeof memberSession>>;
let book = "";
const ids: Record<string, string> = {};
const today = localNow("Europe/Moscow").date;

beforeAll(async () => {
  env = await setup({ fetch: fakeFetch });
  admin = await adminSession(env);
  maria = await memberSession(env, admin.cookie, "maria");
  book = (await call(env.app, { method: "GET", url: "/api/v1/books", cookie: admin.cookie })).json()[0].id;
  const add = async (key: string, body: Record<string, unknown>) => {
    const res = await call(env.app, { url: `/api/v1/books/${book}/items`, body, cookie: admin.cookie });
    expect(res.statusCode, res.body).toBe(201);
    ids[key] = res.json().id;
  };
  await add("salary", { kind: "income", name: "Зарплата", icon: "money" });
  await add("card", { kind: "account", name: "Сбер", icon: "card", opening: 1_000_000 });
  await add("cash", { kind: "account", name: "Наличные", icon: "wallet" });
  await add("food", { kind: "expense", name: "Продукты", icon: "cart", budget: 3_000_000 });
  await add("cafe", { kind: "expense", name: "Кафе", icon: "cafe" });
});
afterAll(() => env.close());

const as = (cookie: string) => (req: Omit<Call, "cookie">) => call(env.app, { ...req, cookie });
// Суммы разделены неразрывными пробелами — в проверках обычные
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value).replace(/[\u00a0\u202f]/g, " "));
const say = async (cookie: string, text: string, history: { role: "user" | "assistant"; text: string }[] = []) => {
  const res = await as(cookie)({ url: `/api/v1/books/${book}/assistant`, body: { text, history } });
  return { statusCode: res.statusCode, body: res.body, json: () => plain(res.json()) };
};

describe("ключи ИИ", () => {
  it("проверка ключа: модели сервиса без лишних; чужой ключ — 400", async () => {
    const ok = await as(admin.cookie)({ url: "/api/v1/ai/check", body: { provider: "openai", key: GOOD } });
    expect(ok.json()).toEqual({ models: ["gpt-6-luna"], suggested: "gpt-6-luna" });
    const bad = await as(admin.cookie)({ url: "/api/v1/ai/check", body: { provider: "deepseek", key: BAD } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("ai.key_rejected");
  });

  it("без ключа помощник отвечает 409, после подключения — работает на своем ключе", async () => {
    expect((await say(admin.cookie, "кофе 300")).json().error).toBe("ai.no_key");
    const wrongModel = await as(admin.cookie)({ method: "PUT", url: "/api/v1/ai/keys/deepseek", body: { key: GOOD, model: "gpt-9" } });
    expect(wrongModel.json().error).toBe("ai.model_unknown");
    const saved = await as(admin.cookie)({ method: "PUT", url: "/api/v1/ai/keys/deepseek", body: { key: GOOD, model: "deepseek-flash" } });
    expect(saved.json()).toMatchObject({ provider: "deepseek", name: "DeepSeek", model: "deepseek-flash", tail: "1234" });
    // В базе ключ зашифрован
    const [row] = await env.ctx.db.select().from(aiKeys);
    expect(row?.keyEnc).not.toContain(GOOD);
    const status = (await as(admin.cookie)({ method: "GET", url: "/api/v1/ai" })).json();
    expect(status).toMatchObject({ source: "own", active: { provider: "deepseek", model: "deepseek-flash" }, voice: false, admin: null });
  });
});

describe("разбор фраз", () => {
  it("операция записывается сразу; ИИ видит названия, а не UUID", async () => {
    replies.push(
      '```json\n{"action":"operation","kind":"expense","amount":"5 000","source":"a1","target":"e1","date":null,"note":"Пятерочка"}\n```',
    );
    sent.length = 0;
    const res = await say(admin.cookie, "Потратил 5000 на продукты в Пятерочке, карта Сбер");
    expect(res.statusCode, res.body).toBe(200);
    const reply = res.json();
    expect(reply).toMatchObject({
      kind: "record",
      title: "Записал расход",
      facts: [
        ["Сумма", "−5 000 ₽", "minus"],
        ["Расход", "Продукты"],
        ["Со счета", "Сбер"],
        ["Дата", "Сегодня"],
        ["Заметка", "Пятерочка"],
      ],
    });
    const [op] = await env.ctx.db.select().from(operations).where(eq(operations.id, reply.operationId));
    expect(op).toMatchObject({ amount: 500_000, origin: "assistant", note: "Пятерочка", date: today, kind: "expense" });

    const request = sent.find((entry) => entry.url.endsWith("/chat/completions"))!;
    const prompt = JSON.stringify(request.body);
    expect(prompt).toContain("a1: Сбер");
    expect(prompt).toContain("e1: Продукты");
    expect(prompt).not.toContain(ids.card!);
    expect(request.body).toMatchObject({ model: "deepseek-flash", response_format: { type: "json_object" } });

    const [usage] = await env.ctx.db.select().from(aiUsage);
    expect(usage).toMatchObject({ userId: admin.user.id, keyOwnerId: admin.user.id, inputTokens: 1000, cachedTokens: 200, outputTokens: 100 });
    expect(usage!.costMicro).toBeGreaterThan(0);
  });

  it("чего не хватает — спрашивает по одному; чужая метка — как пропуск", async () => {
    replies.push('{"action":"operation","kind":"expense","amount":null,"source":"a1","target":"e1"}');
    expect((await say(admin.cookie, "продукты со сбера")).json()).toEqual({ kind: "ask", text: "Сколько потратили?" });
    replies.push('{"action":"operation","kind":"expense","amount":5000,"source":"a1","target":"e99"}');
    expect((await say(admin.cookie, "5000 со сбера")).json()).toEqual({ kind: "ask", text: "На какой расход записать 5 000 ₽?" });
    replies.push('{"action":"operation","kind":"expense","amount":350.5,"source":"i1","target":"e2"}');
    expect((await say(admin.cookie, "кафе 350,50")).json()).toEqual({ kind: "ask", text: "С какого счета списать 350,50 ₽?" });
    replies.push("не json вовсе");
    expect((await say(admin.cookie, "абракадабра")).json().kind).toBe("text");
  });

  it("ответы о деньгах считает сервер: расход с планом и баланс", async () => {
    const month = today.slice(0, 7);
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
    replies.push(`{"action":"query","metric":"expense","item":"e1","from":"${month}-01","to":"${month}-${end}"}`);
    const spent = (await say(admin.cookie, "сколько ушло на продукты?")).json();
    expect(spent.kind).toBe("answer");
    expect(spent.facts).toEqual([
      ["Потрачено", "5 000 ₽"],
      ["План", "30 000 ₽"],
      ["Осталось", "25 000 ₽", "plus"],
      ["Операций", "1"],
    ]);
    replies.push(`{"action":"query","metric":"balance","item":"a1","from":"${today}","to":"${today}"}`);
    expect((await say(admin.cookie, "сколько на сбере?")).json()).toEqual({ kind: "answer", title: "Сбер", facts: [["Остаток", "5 000 ₽"]] });
    replies.push('{"action":"reply","text":"Привет! Я записываю расходы и отвечаю о деньгах."}');
    expect((await say(admin.cookie, "привет")).json()).toEqual({ kind: "text", text: "Привет! Я записываю расходы и отвечаю о деньгах." });
  });

  it("по-английски: ответы, вопросы и подсказка модели на языке из настроек", async () => {
    const settings = (language: string) =>
      as(admin.cookie)({ method: "PATCH", url: "/api/v1/me/settings", body: { language } });
    expect((await settings("en")).statusCode).toBe(200);
    try {
      replies.push('{"action":"operation","kind":"expense","amount":120,"source":"a1","target":"e2","note":"latte"}');
      sent.length = 0;
      const reply = (await say(admin.cookie, "Coffee 120 from Sber")).json();
      expect(reply).toMatchObject({
        kind: "record",
        title: "Recorded expense",
        facts: [
          ["Amount", "−₽120", "minus"],
          ["Expense", "Кафе"],
          ["From account", "Сбер"],
          ["Date", "Today"],
          ["Note", "latte"],
        ],
      });
      expect(JSON.stringify(sent.find((entry) => entry.url.endsWith("/chat/completions"))!.body)).toContain("по-английски");
      replies.push('{"action":"operation","kind":"expense","amount":null,"source":"a1","target":"e1"}');
      expect((await say(admin.cookie, "groceries")).json()).toEqual({ kind: "ask", text: "How much did you spend?" });
      await as(admin.cookie)({ method: "DELETE", url: `/api/v1/books/${book}/operations/${reply.operationId}` });
    } finally {
      await settings("ru");
    }
  });
});

describe("ключи администратора для участников", () => {
  it("закрыты по умолчанию; открытые — с лимитом в месяц", async () => {
    const mariaBook = (await as(maria.cookie)({ method: "GET", url: "/api/v1/books" })).json()[0].id;
    const ask = () => as(maria.cookie)({ url: `/api/v1/books/${mariaBook}/assistant`, body: { text: "привет" } });
    expect((await ask()).json().error).toBe("ai.no_key");
    expect((await as(maria.cookie)({ method: "GET", url: "/api/v1/admin/ai" })).statusCode).toBe(403);

    const open = await as(admin.cookie)({ method: "PUT", url: `/api/v1/admin/ai/users/${maria.user.id}`, body: { open: true, limitMicro: 100 } });
    expect(open.statusCode).toBe(204);
    replies.push('{"action":"reply","text":"Здравствуйте"}');
    expect((await ask()).json().text).toBe("Здравствуйте");
    const status = (await as(maria.cookie)({ method: "GET", url: "/api/v1/ai" })).json();
    expect(status).toMatchObject({ source: "admin", admin: { open: true, available: true, limitMicro: 100 } });
    expect(status.admin.spent.requests).toBe(1);

    // Запрос стоил больше 100 микродолларов: лимит исчерпан
    const limited = await ask();
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toBe("ai.limit");

    const team = (await as(admin.cookie)({ method: "GET", url: "/api/v1/admin/ai" })).json();
    const row = team.people.find((person: { userId: number }) => person.userId === maria.user.id);
    expect(row).toMatchObject({ open: true, limitMicro: 100, month: { requests: 1 } });

    // Без лимита — снова работает; закрыли — 409
    await as(admin.cookie)({ method: "PUT", url: `/api/v1/admin/ai/users/${maria.user.id}`, body: { open: true, limitMicro: 0 } });
    replies.push('{"action":"reply","text":"Снова тут"}');
    expect((await ask()).json().text).toBe("Снова тут");
    await as(admin.cookie)({ method: "PUT", url: `/api/v1/admin/ai/users/${maria.user.id}`, body: { open: false, limitMicro: 0 } });
    expect((await ask()).json().error).toBe("ai.no_key");
  });
});

describe("голос", () => {
  it("нужен ключ ChatGPT: без него 409, с ним — текст и расход по секундам", async () => {
    const audio = Buffer.alloc(2000, 1);
    const send = () =>
      env.app.inject({
        method: "POST",
        url: "/api/v1/ai/transcribe",
        payload: audio,
        headers: {
          "content-type": "audio/mp4",
          "x-evercoin-seconds": "4",
          cookie: `evercoin_session=${admin.cookie}`,
          origin: "https://evercoin.test",
        },
      });
    expect((await send()).json().error).toBe("ai.no_voice");
    await as(admin.cookie)({ method: "PUT", url: "/api/v1/ai/keys/openai", body: { key: GOOD, model: "gpt-6-luna" } });
    const res = await send();
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ text: "Кофе 250 с карты" });
    const voice = (await env.ctx.db.select().from(aiUsage).where(eq(aiUsage.kind, "voice")))[0];
    expect(voice).toMatchObject({ seconds: 4, costMicro: 200, provider: "openai" });
    const del = await as(admin.cookie)({ method: "DELETE", url: "/api/v1/ai/keys/openai" });
    expect(del.statusCode).toBe(204);
  });
});

describe("мелочи", () => {
  it("цены: DeepSeek вне часов пик вдвое дешевле, неизвестная модель — дорогая", () => {
    const tokens = { input: 1_000_000, cached: 0, output: 0 };
    expect(deepseekPeak(new Date("2026-12-01T07:00:00Z"))).toBe(true);
    expect(deepseekPeak(new Date("2026-12-05T07:00:00Z"))).toBe(false);
    expect(costMicro("deepseek", "deepseek-flash", tokens, new Date("2026-12-01T07:00:00Z"))).toBe(300_000);
    expect(costMicro("deepseek", "deepseek-flash", tokens, new Date("2026-12-01T12:00:00Z"))).toBe(150_000);
    expect(costMicro("openai", "gpt-6-luna-2026-10-01", { input: 0, cached: 0, output: 1_000_000 })).toBe(500_000);
    expect(costMicro("openai", "gpt-unknown", tokens)).toBe(2_000_000);
  });

  it("суммы и JSON из ответа модели", () => {
    expect(toCents("5 000,50")).toBe(500_050);
    expect(toCents(-5)).toBeNull();
    expect(toCents("abc")).toBeNull();
    expect(parseIntent('Вот: {"action":"reply","text":"ок"}')).toEqual({ action: "reply", text: "ок" });
    expect(parseIntent('{"action":"delete_all"}')).toBeNull();
  });
});
