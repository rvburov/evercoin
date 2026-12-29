// Помощник: ключи ИИ, разбор фраз, ответы по данным, расход, лимиты и голос.
// Сервисы ИИ подменены: ответ модели задает тест
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiKeys, aiUsage, budgets, chatFiles, items, operations, repeatRules } from "../src/db/schema.js";
import { localNow, shiftMonth } from "@evercoin/domain";
import { parseIntent, toCents } from "../src/modules/ai/assistant.js";
import { cleanupFiles, freeSpace } from "../src/modules/me/files.js";
import { splitKnown } from "../src/modules/ai/known.js";
import { clip } from "../src/modules/ai/assistant.js";
import { hideNumbers, pdfLines } from "../src/modules/ai/pdf.js";
import { amountSeen, chunks } from "../src/modules/ai/statement.js";
import { toClaude } from "../src/modules/ai/claude.js";
import { costMicro, deepseekPeak } from "../src/modules/ai/prices.js";
import { adminSession, call, memberSession, setup, type Call, type TestEnv } from "./helpers.js";

const GOOD = "sk-good-key-1234";
const BAD = "sk-bad-key-0000";
interface Sent {
  url: string;
  auth: string;
  beta: string;
  body: unknown;
}
const sent: Sent[] = [];
// Ответ модели: текст или вызовы инструментов [имя, аргументы]. Функция —
// ответ, перед которым тест что-то меняет, пока запрос еще идет
type ToolReply = { tools: [string, Record<string, unknown>][] };
type Reply = string | ToolReply | (() => Promise<string | ToolReply>);
const replies: Reply[] = [];
const nextReply = async () => {
  const next = replies.shift() ?? "{}";
  return typeof next === "function" ? next() : next;
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const CLAUDE = "https://api.anthropic.com/v1";
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai";

// Ответ Claude: рассуждение с подписью, текст или вызовы инструментов
function claudeReply(next: string | ToolReply, model: string) {
  const thinking = { type: "thinking", thinking: "", signature: `sig-${sent.length}` };
  const content =
    typeof next === "string"
      ? [thinking, { type: "text", text: next }]
      : [thinking, ...next.tools.map(([name, input], index) => ({ type: "tool_use", id: `toolu_${sent.length}_${index}`, name, input }))];
  return json(200, {
    id: `msg_${sent.length}`,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: typeof next === "string" ? "end_turn" : "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 300, cache_read_input_tokens: 600, cache_creation_input_tokens: 100, output_tokens: 50 },
  });
}

const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const headers = new Headers(init?.headers);
  // Claude получает ключ в x-api-key, остальные — Bearer
  const auth = headers.get("authorization") ?? (headers.has("x-api-key") ? `Bearer ${headers.get("x-api-key")}` : "");
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
  sent.push({ url, auth, beta: headers.get("anthropic-beta") ?? "", body });
  // Google на неверный ключ отвечает 400
  if (auth !== `Bearer ${GOOD}`) return json(url.startsWith(GEMINI) ? 400 : 401, { error: { message: "bad key" } });
  if (url.startsWith(`${CLAUDE}/models`))
    return json(200, {
      data: [
        { type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-10-01T00:00:00Z" },
        { type: "model", id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5", created_at: "2026-10-01T00:00:00Z" },
      ],
      has_more: false,
      first_id: "claude-opus-5-5",
      last_id: "claude-haiku-5-5",
    });
  if (url.startsWith(`${CLAUDE}/messages`)) return claudeReply(await nextReply(), (body as { model: string }).model);
  if (url === `${GEMINI}/models`)
    return json(200, {
      object: "list",
      data: ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-embedding-2", "gemma-4-27b-it", "gemini-3.8-live", "veo-4"].map((id) => ({
        id: `models/${id}`,
        object: "model",
      })),
    });
  if (url === "https://api.deepseek.com/models")
    return json(200, { object: "list", data: [{ id: "deepseek-v4-pro" }, { id: "deepseek-flash" }] });
  if (url === "https://api.openai.com/v1/models")
    return json(200, { data: [{ id: "gpt-6-luna" }, { id: "text-embedding-3-small" }, { id: "gpt-4o-mini-transcribe" }] });
  if (url.endsWith("/chat/completions")) {
    const next = await nextReply();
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
    return json(200, {
      choices: [{ message }],
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 100,
        prompt_cache_hit_tokens: 200,
        // У Gemini рассуждения видны только в общем числе
        ...(url.startsWith(GEMINI) ? { total_tokens: 1150 } : {}),
      },
    });
  }
  if (url === "https://api.openai.com/v1/audio/transcriptions") return json(200, { text: " Кофе 250 с карты ", usage: { type: "duration", seconds: 4 } });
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

it("длинный текст модели обрывается по слову и с «…», короткий не меняется", () => {
  expect(clip(" Привет! ", 600)).toBe("Привет!");
  const long = clip(Array.from({ length: 80 }, (_, index) => `Счет ${index}`).join(", "), 100);
  expect(long.length).toBeLessThanOrEqual(100);
  expect(long).toMatch(/ \d+…$/);
});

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
    // Модель получает инструменты агента, но не те, что меняют доступ, пароль и ключи
    expect(request.body).toMatchObject({ model: "deepseek-flash", tool_choice: "auto" });
    const tools = (request.body as { tools: { function: { name: string } }[] }).tools.map((tool) => tool.function.name);
    expect(tools).toEqual(expect.arrayContaining(["find_operations", "totals", "delete_operations", "merge_tags", "export_operations"]));
    expect(tools.join(" ")).not.toMatch(/password|invite|access|key|account_delete|login/);

    const [usage] = await env.ctx.db.select().from(aiUsage);
    expect(usage).toMatchObject({ userId: admin.user.id, keyOwnerId: admin.user.id, inputTokens: 1000, cachedTokens: 200, outputTokens: 100 });
    expect(usage!.costMicro).toBeGreaterThan(0);
  });

  it("чего не хватает — спрашивает по одному; чужая метка — как пропуск", async () => {
    replies.push('{"action":"operation","kind":"expense","amount":null,"source":"a1","target":"e1"}');
    expect((await say(admin.cookie, "продукты со сбера")).json()).toEqual({ kind: "ask", text: "Сколько потратили?", card: { status: "ask" } });
    replies.push('{"action":"operation","kind":"expense","amount":5000,"source":"a1","target":"e99"}');
    // Варианты ответа — статьи из книги, чаще используемые первыми
    expect((await say(admin.cookie, "5000 со сбера")).json()).toEqual({
      kind: "ask",
      // Черновик: выбранный вариант запишет операцию без ИИ
      actionId: expect.any(String),
      text: "На какой расход записать 5 000 ₽?",
      card: { status: "ask", options: [{ label: "Продукты", item: ids.food }, { label: "Кафе", item: ids.cafe }] },
    });
    replies.push('{"action":"operation","kind":"expense","amount":350.5,"source":"i1","target":"e2"}');
    expect((await say(admin.cookie, "кафе 350,50")).json()).toEqual({
      kind: "ask",
      // Черновик: выбранный вариант запишет операцию без ИИ
      actionId: expect.any(String),
      text: "С какого счета списать 350,50 ₽?",
      card: { status: "ask", options: [{ label: "Сбер", item: ids.card }, { label: "Наличные", item: ids.cash }] },
    });
    replies.push("не json вовсе");
    expect((await say(admin.cookie, "абракадабра")).json().kind).toBe("text");
  });

  it("ответы о деньгах считает сервер: расход с планом и баланс", async () => {
    const month = today.slice(0, 7);
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
    replies.push(`{"action":"query","metric":"expense","item":"e1","from":"${month}-01","to":"${month}-${end}"}`);
    const spent = (await say(admin.cookie, "сколько ушло на продукты?")).json();
    // Шаблон «Итог по статье»: сумма крупно, число операций, план полосой,
    // «Показать в ленте» и «Открыть статистику»
    expect(spent).toMatchObject({
      kind: "answer",
      card: {
        total: { label: expect.stringMatching(/^Продукты · /), value: "5 000 ₽" },
        note: "1 операция · план 30 000 ₽",
        bar: { item: ids.food, month },
        feed: 1,
        stats: { from: `${month}-01`, to: `${month}-${end}`, kind: "expense" },
      },
    });
    expect(spent.facts).toBeUndefined();
    expect((await as(admin.cookie)({ method: "GET", url: `/api/v1/ai/actions/${spent.actionId}/operations` })).json().ids).toHaveLength(1);
    replies.push(`{"action":"query","metric":"balance","item":"a1","from":"${today}","to":"${today}"}`);
    expect((await say(admin.cookie, "сколько на сбере?")).json()).toEqual({
      kind: "answer",
      title: "Сбер: 5 000 ₽",
      card: {
        total: { label: "Сбер · остаток", value: "5 000 ₽" },
        rows: [{ item: ids.card, name: "Сбер", sub: "Текущий счет", sum: "5 000 ₽" }],
      },
    });
    // Итог месяца — четыре суммы, как на плашке
    replies.push(`{"action":"query","metric":"total","from":"${month}-01","to":"${month}-${end}"}`);
    const period = (await say(admin.cookie, "сколько потратил в этом месяце?")).json();
    expect(period.card.plate.map((cell: { label: string }) => cell.label)).toEqual(["Баланс", "Доход", "Расход", "Итог"]);
    expect(period.card.plate[2]).toEqual({ label: "Расход", value: "−5 000 ₽", tone: "minus" });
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
      expect((await say(admin.cookie, "groceries")).json()).toEqual({ kind: "ask", text: "How much did you spend?", card: { status: "ask" } });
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
  it("без собственного распознавания сервер не тратит ключ ChatGPT на голос", async () => {
    const audio = Buffer.alloc(2000, 1);
    const send = () =>
      env.app.inject({
        method: "POST",
        url: "/api/v1/ai/transcribe",
        payload: audio,
        headers: {
          "content-type": "audio/mp4",
          "x-evercoin-seconds": "1",
          cookie: `evercoin_session=${admin.cookie}`,
          origin: "https://evercoin.test",
        },
      });
    expect((await send()).json().error).toBe("ai.no_voice");
    await as(admin.cookie)({ method: "PUT", url: "/api/v1/ai/keys/openai", body: { key: GOOD, model: "gpt-6-luna" } });
    const res = await send();
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error).toBe("ai.no_voice");
    expect(await env.ctx.db.select().from(aiUsage).where(eq(aiUsage.kind, "voice"))).toHaveLength(0);
    const del = await as(admin.cookie)({ method: "DELETE", url: "/api/v1/ai/keys/openai" });
    expect(del.statusCode).toBe(204);
  });
});

describe("агент", () => {
  const confirm = (id: string, choices?: Record<string, string>) =>
    as(admin.cookie)({ url: `/api/v1/ai/actions/${id}/confirm`, ...(choices ? { body: { choices } } : {}) });
  const reviewed = { "review:1": "yes" };
  const undo = (id: string) => as(admin.cookie)({ url: `/api/v1/ai/actions/${id}/undo` });
  const liveOps = async () =>
    (await as(admin.cookie)({ method: "GET", url: `/api/v1/books/${book}/operations` })).json().operations as {
      id: string;
      targetId: string;
      amount: number;
      note: string;
      tagIds: string[];
    }[];
  // Последний запрос к модели: что вернули ей инструменты
  const toolResults = () => {
    const body = sent.filter((entry) => entry.url.endsWith("/chat/completions")).pop()!.body as {
      messages: { role: string; content: string }[];
    };
    return body.messages.filter((message) => message.role === "tool").map((message) => JSON.parse(message.content));
  };

  it("поиск и подсчет — на сервере, ответ карточкой со значениями из инструментов", async () => {
    replies.push(
      { tools: [["totals", { filter: { kind: "expense" }, group: "item" }], ["find_operations", { filter: { items: ["e1"] } }]] },
      '{"action":"answer","title":"Расходы","facts":[["Продукты","5 000 ₽"]],"text":"Больше всего — продукты"}',
    );
    sent.length = 0;
    const reply = (await say(admin.cookie, "на что я трачу больше всего?")).json();
    // Два разных поиска и ответ словами — свободный ответ с «Как посчитал»
    expect(reply).toEqual({ kind: "answer", text: "Больше всего — продукты", card: { basis: ["по статьям", "операции: Продукты"] } });
    const [totals, found] = plain(toolResults());
    expect(totals.groups[0]).toMatchObject({ name: "Продукты", sum: "5 000 ₽", count: 1, average: "5 000 ₽" });
    expect(found).toMatchObject({ count: 1, total: ["−5 000 ₽"], operations: [{ ref: "o1", amount: "−5 000 ₽", from: "Сбер", to: "Продукты" }] });
    // Список найденных операций — шаблон: заголовок и «Как понял» пишет
    // сервер, строки — из базы, как в ленте, а не из текста модели
    replies.push({ tools: [["find_operations", { filter: { kind: "expense" } }]] }, '{"action":"list","title":"Мои траты","ops":["o1","o9"]}');
    const list = (await say(admin.cookie, "покажи расходы")).json();
    expect(list).toMatchObject({
      kind: "list",
      title: "1 расход",
      card: {
        title: "1 расход",
        sum: "−5 000 ₽",
        tone: "minus",
        cond: ["расходы"],
        rows: [{ item: ids.food, name: "Продукты", sum: "−5 000 ₽", tone: "minus" }],
        feed: 1,
      },
    });
    expect(list.card.rows[0].sub).toMatch(/^Сбер · /);
    expect((await as(admin.cookie)({ method: "GET", url: `/api/v1/ai/actions/${list.actionId}/operations` })).json().ids).toHaveLength(1);
  });

  it("переводы — «Перевод между счетами», мелко «откуда → куда»", async () => {
    const res = await as(admin.cookie)({
      url: `/api/v1/books/${book}/operations`,
      body: { sourceId: ids.card, targetId: ids.cash, amount: 120_000, date: today, note: "" },
    });
    expect(res.statusCode, res.body).toBe(201);
    replies.push({ tools: [["find_operations", { filter: { kind: "transfer", items: ["a1"] } }]] }, '{"action":"show","view":"list","text":""}');
    const list = (await say(admin.cookie, "переводы")).json();
    expect(list.card).toMatchObject({
      title: "1 перевод",
      sum: "1 200 ₽",
      cond: ["переводы", "Сбер"],
      rows: [{ item: ids.card, name: "Перевод между счетами", sum: "1 200 ₽" }],
    });
    expect(list.card.rows[0].sub).toMatch(/^Сбер → Наличные · /);
    await as(admin.cookie)({ method: "DELETE", url: `/api/v1/books/${book}/operations/${res.json().id}` });
  });

  it("шаблоны: итог за период, остатки, планы, повторы, сравнение; свободный ответ — с «Как посчитал»", async () => {
    const month = today.slice(0, 7);
    const prev = shiftMonth(month, -1);
    const endOf = (value: string) => `${value}-${new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)), 0)).getUTCDate()}`;
    const ask = async (tools: [string, Record<string, unknown>][], final: string) => {
      replies.push({ tools }, final);
      return (await say(admin.cookie, "вопрос")).json();
    };
    const period = await ask([["totals", { filter: { from: `${month}-01`, to: endOf(month) }, group: "none" }]], '{"action":"show","view":"period","text":""}');
    expect(period.card.plate).toHaveLength(4);
    expect(period.card.stats).toEqual({ from: `${month}-01`, to: endOf(month) });

    const balances = await ask([["balances", {}]], '{"action":"show","view":"balances","text":"Почти все на Сбере."}');
    expect(balances).toMatchObject({ kind: "answer", text: "Почти все на Сбере.", card: { total: { label: "Баланс · сегодня" } } });
    expect(balances.card.rows.map((row: { name: string }) => row.name)).toEqual(["Сбер"]);
    expect(balances.card.rest).toBe("С нулем еще 1 счет");

    const plans = await ask([["plans", {}]], '{"action":"show","view":"plans","text":""}');
    expect(plans.card).toMatchObject({
      title: expect.stringMatching(/^Планы · /),
      note: "Потрачено 5 000 из 30 000 ₽ · 1 статья",
      rows: [{ item: ids.food, name: "Продукты", sub: "5 000 из 30 000 ₽", sum: "17%", bar: 0.167 }],
    });

    const repeats = await ask([["list_repeats", {}]], '{"action":"show","view":"repeats","text":""}');
    expect(repeats.card.title).toBe("Ничего не запланировано");

    // Два итога — сравнение: строки с полосой и разница
    const compare = await ask(
      [
        ["totals", { filter: { kind: "expense", items: ["e1"], from: `${prev}-01`, to: endOf(prev) }, group: "none" }],
        ["totals", { filter: { kind: "expense", items: ["e1"], from: `${month}-01`, to: endOf(month) }, group: "none" }],
      ],
      '{"action":"show","view":"compare","text":""}',
    );
    expect(compare.card.title).toMatch(/^Продукты · .+ и .+/);
    expect(compare.card.rows.map((row: { sum: string; bar: number }) => [row.sum, row.bar])).toEqual([
      ["0 ₽", 0],
      ["5 000 ₽", 1],
    ]);
    expect(compare.card.diff).toEqual([{ label: "Разница", now: "+5 000 ₽" }]);

    // Вопрос не по шаблону — фразы модели и на чем они основаны
    const free = await ask([["balances", {}], ["plans", {}]], '{"action":"answer","text":"Должно хватить: на счетах больше, чем осталось по планам."}');
    expect(free).toEqual({
      kind: "answer",
      text: "Должно хватить: на счетах больше, чем осталось по планам.",
      card: { basis: ["остатки на сегодня", expect.stringMatching(/^планы: /)] },
    });
  });

  it("отчет: карточку собирает сервер, модель видит те же числа; вместо show — фраза, карточка все равно есть", async () => {
    replies.push({ tools: [["report", { what: "account", item: "a1" }]] }, '{"action":"show","view":"account","text":"Денег хватает."}');
    const card = (await say(admin.cookie, "что по карте")).json();
    expect(card).toMatchObject({ kind: "answer", text: "Денег хватает.", card: { total: { label: "Сбер · сегодня" } } });
    expect(card.actionId).toBeTruthy();
    expect(toolResults()[0].title).toMatch(/^Сбер · сегодня: /);

    replies.push({ tools: [["report", { what: "items", kind: "expense" }]] }, '{"action":"reply","text":"Вот ваши расходы."}');
    expect((await say(admin.cookie, "какие у меня расходы")).json().card).toMatchObject({ title: "Расходы · 2 статьи", open: { to: "home", kind: "expense" } });

    replies.push({ tools: [["report", { what: "account", item: "e1" }]] }, '{"action":"reply","text":"Не понял."}');
    expect((await say(admin.cookie, "что по продуктам")).json()).toEqual({ kind: "text", text: "Не понял." });
    expect(toolResults()[0].error).toContain("нужен счет");
  });

  it("новый счет: тип, остаток и ставка — по одному с кнопками; карточка со всеми параметрами; имя проверяет сервер", async () => {
    const create = async (args: Record<string, unknown>) => {
      replies.push({ tools: [["create_item", { kind: "account", ...args }]] }, '{"action":"reply","text":""}');
      return (await say(admin.cookie, "заведи счет")).json();
    };
    const type = await create({ name: "Кредитка Озон" });
    expect(type).toEqual({
      kind: "ask",
      text: "Какой это счет?",
      card: {
        status: "ask",
        options: [
          { label: "Наличные", icon: "wallet" },
          { label: "Текущий счет", icon: "card" },
          { label: "Депозитный счет", icon: "piggy" },
          { label: "Финансовые вложения", icon: "chart" },
          { label: "Кредиты и займы", icon: "bank" },
        ],
      },
    });
    expect(toolResults()[0]).toMatchObject({ asked_user: "Какой это счет?" });
    const view = await create({ name: "Кредитка Озон", account_type: "loan" });
    expect(view.text).toBe("Что это?");
    expect(view.card.options.map((option: { label: string }) => option.label)).toEqual([
      "Кредит в банке", "Кредитная карта", "Займ у организации", "Займ у человека", "Займ организации", "Займ человеку", "Долги",
    ]);
    // Кредитке вместо ставки нужен лимит
    expect(await create({ name: "Кредитка Озон", account_type: "loan", view: "credit-card", balance: 5800 })).toMatchObject({ text: "Какой лимит у карты?", card: { options: [{ label: "Без лимита" }, { label: "Другое…" }] } });
    const limited = await create({ name: "Кредитка Озон", account_type: "loan", view: "credit-card", balance: 5800, limit: 100_000 });
    expect(limited.card.rows).toMatchObject([{ name: "Кредитка Озон", sub: "Кредитная карта · лимит 100 000 ₽", sum: "−5 800 ₽" }]);
    expect((await undo(limited.actionId)).json().card).toEqual({ status: "undone" });
    expect(await create({ name: "Кредитка Озон", account_type: "loan", view: "bank-loan" })).toMatchObject({
      kind: "ask",
      text: "Какой долг по кредиту?",
      card: { options: [{ label: "Долга нет" }, { label: "Другое…" }] },
    });
    expect(await create({ name: "Кредитка Озон", account_type: "loan", view: "bank-loan", balance: 5800 })).toMatchObject({ text: "Какая ставка?" });
    const day = Number(today.slice(8, 10));
    const done = await create({ name: "Кредитка Озон", account_type: "loan", view: "bank-loan", balance: 5800, rate: 29.9 });
    expect(done.card).toMatchObject({
      status: "done",
      title: "Новый счет «Кредитка Озон»",
      rows: [{ name: "Кредитка Озон", sub: `Кредит · 29,9% · ${day}-го`, sum: "−5 800 ₽", tone: "minus" }],
      diff: [
        { label: "Тип", now: "Кредиты и займы" },
        { label: "Вид", now: "Кредит в банке" },
        { label: "Валюта", now: expect.stringMatching(/рубль/) },
        { label: "Долг", now: "5 800 ₽" },
        { label: "Ставка", now: `29,9% · начисление ${day}-го` },
        { label: "В общем балансе", now: "да" },
      ],
    });
    expect(done.card.item).toBe(done.card.rows[0].item);
    const items = (await as(admin.cookie)({ method: "GET", url: `/api/v1/books/${book}/items` })).json() as {
      id: string;
      accountType: string;
      opening: number;
      interest: { rate: number; day: number } | null;
    }[];
    expect(items.find((item) => item.id === done.card.item)).toMatchObject({ accountType: "loan", opening: -580_000, interest: { rate: 2990, day } });
    // Такой счет уже есть — ошибка модели, второй не появится
    replies.push({ tools: [["create_item", { kind: "account", name: "кредитка озон", account_type: "loan", view: "bank-loan", balance: 0, rate: 0 }]] }, '{"action":"reply","text":"Такой счет уже есть"}');
    await say(admin.cookie, "заведи кредитку озон");
    expect(toolResults()[0].error).toContain("уже есть");
    expect((await undo(done.actionId)).json().card).toEqual({ status: "undone" });

    // Повтор подряд — «Уточняю» с исправленным именем, ничего не создано
    expect(await create({ name: "Кредитка Сбера Кредитка Сбера Кредитка Сбера", account_type: "current", balance: 0 })).toEqual({
      kind: "ask",
      text: "В названии повтор: «Кредитка Сбера Кредитка Сбера Кредитка Сбера». Назвать «Кредитка Сбера»?",
      card: { status: "ask", options: [{ label: "Кредитка Сбера" }, { label: "Другое…" }] },
    });
    replies.push({ tools: [["change_item", { item: "a1", name: "Сбер  Сбер" }]] }, '{"action":"reply","text":""}');
    expect((await say(admin.cookie, "переименуй сбер")).json().text).toBe("В названии повтор: «Сбер Сбер». Назвать «Сбер»?");
    // Переименование счета: его строка и «было → стало»
    replies.push({ tools: [["change_item", { item: "a2", name: "Кошелек" }]] }, '{"action":"reply","text":""}');
    const renamed = (await say(admin.cookie, "переименуй наличные в кошелек")).json();
    expect(renamed.card).toMatchObject({
      status: "wait",
      rows: [{ item: ids.cash, name: "Кошелек", sub: "Текущий счет" }],
      diff: [{ label: "Название", was: "Наличные", now: "Кошелек" }],
    });
    expect((await confirm(renamed.actionId, reviewed)).json().kind).toBe("done");
    await undo(renamed.actionId);
  });

  it("экран: имя счета с повтором, длиннее 40 знаков или как у другого счета — ошибка; прежние имена правкам не мешают", async () => {
    const post = (name: string) => as(admin.cookie)({ url: `/api/v1/books/${book}/items`, body: { kind: "account", name, icon: "card" } });
    expect((await post("сбер")).json().error).toBe("ledger.name_taken");
    expect((await post("Вклад Вклад")).json()).toMatchObject({ error: "ledger.name_repeat" });
    expect((await post("Очень длинное название счета, которое не влезет")).json().error).toBe("ledger.name_long");
    const patch = (body: Record<string, unknown>) => as(admin.cookie)({ method: "PATCH", url: `/api/v1/books/${book}/items/${ids.card}`, body });
    expect((await patch({ name: "Наличные" })).json().error).toBe("ledger.name_taken");
    // Тот же «Сбер» с другим полем — можно
    expect((await patch({ name: "Сбер", included: true })).statusCode).toBe(200);
    // Расход может называться как счет
    const expense = await as(admin.cookie)({ url: `/api/v1/books/${book}/items`, body: { kind: "expense", name: "Сбер", icon: "cart" } });
    expect(expense.statusCode).toBe(201);
    await as(admin.cookie)({ method: "DELETE", url: `/api/v1/books/${book}/items/${expense.json().id}` });
  });

  it("удаление — только после «Подтвердить», «Отменить» возвращает", async () => {
    replies.push({ tools: [["delete_operations", { filter: { items: ["e1"] } }]] });
    const card = (await say(admin.cookie, "удали все расходы на продукты")).json();
    expect(card).toMatchObject({
      kind: "confirm",
      title: "Удалить операцию",
      facts: [
        ["Действие", "Удалить операции"],
        ["Затронет", "1 операцию"],
        ["Сумма", "−5 000 ₽"],
      ],
    });
    // Карточка с блоками: статус, итог, как понял, строка операции, кнопка
    expect(plain(card.card)).toEqual({
      status: "wait",
      title: "Удалить операцию",
      sum: "−5 000 ₽",
      tone: "minus",
      cond: ["Продукты"],
      rows: [{ op: expect.any(String), item: ids.food, name: "Продукты", sub: "Сбер · " + plain(card.card).rows[0].sub.split(" · ")[1], sum: "−5 000 ₽", tone: "minus" }],
      button: "Удалить",
      danger: true,
      choose: [expect.objectContaining({ key: "review:1", text: expect.stringContaining("Сбер → Продукты") })],
    });
    expect((await confirm(card.actionId)).json().error).toBe("ai.choose");
    // Пока не подтвердили — ничего не удалено
    expect((await liveOps()).some((op) => op.targetId === ids.food)).toBe(true);
    // Чужое действие не подтвердить
    expect((await as(maria.cookie)({ url: `/api/v1/ai/actions/${card.actionId}/confirm` })).statusCode).toBe(404);
    const done = plain((await confirm(card.actionId, reviewed)).json());
    expect(done).toMatchObject({
      kind: "done",
      title: "1 операция",
      actionId: card.actionId,
      undo: true,
      card: { status: "deleted", title: "1 операция", sum: "−5 000 ₽", tone: "minus" },
    });
    expect((await liveOps()).some((op) => op.targetId === ids.food)).toBe(false);
    // Второе нажатие ничего не делает
    expect((await confirm(card.actionId)).json().kind).toBe("text");
    expect((await undo(card.actionId)).json()).toMatchObject({ kind: "text", text: "Отменил: все как было.", card: { status: "undone" } });
    expect((await liveOps()).some((op) => op.targetId === ids.food && op.note === "Пятерочка")).toBe(true);
    expect((await undo(card.actionId)).json().text).toBe("Это уже не отменить.");

    // «Отмена» — ничего не меняет
    replies.push({ tools: [["delete_operations", { filter: { items: ["e1"] } }]] });
    const again = (await say(admin.cookie, "удали продукты")).json();
    expect((await as(admin.cookie)({ url: `/api/v1/ai/actions/${again.actionId}/cancel` })).json()).toEqual({
      kind: "text",
      text: "Хорошо, ничего не меняю.",
      card: { status: "cancelled" },
    });
    expect((await confirm(again.actionId)).json().kind).toBe("text");
    // Без условия «удалить все» инструмент не выполняет: «Не сделаю» с подсказками
    replies.push(
      { tools: [["delete_operations", { filter: {} }]] },
      '{"action":"refuse","text":"Все сразу удалить нельзя. Какие удалить?","options":["За октябрь","С меткой…"]}',
    );
    expect((await say(admin.cookie, "удали все")).json()).toEqual({
      kind: "text",
      text: "Все сразу удалить нельзя. Какие удалить?",
      card: { status: "refused", options: [{ label: "За октябрь" }, { label: "С меткой…" }] },
    });
    expect(toolResults()[0].error).toMatch(/условие/);
  });

  it("новая статья и операция в нее за один раз; «Отменить» убирает обе", async () => {
    replies.push(
      { tools: [["create_item", { kind: "expense", name: "Спорт", plan: 3000, icon: "dumbbell" }]] },
      { tools: [["create_operation", { kind: "expense", amount: 1500, source: "a1", target: "e3", tags: ["зал"] }]] },
      '{"action":"reply","text":"Завел «Спорт» и записал абонемент"}',
    );
    const reply = plain((await say(admin.cookie, "заведи категорию спорт с планом 3000 и запиши абонемент 1500")).json());
    expect(reply).toMatchObject({
      kind: "done",
      title: "Готово",
      text: "Завел «Спорт» и записал абонемент",
      undo: true,
      facts: [
        ["Новый расход", "Спорт"],
        ["План в месяц", "3 000 ₽"],
        ["Записал расход", "−1 500 ₽"],
      ],
    });
    const items = (await as(admin.cookie)({ method: "GET", url: `/api/v1/books/${book}/items` })).json() as {
      id: string;
      name: string;
      budget: number;
      icon: string;
    }[];
    const sport = items.find((item) => item.name === "Спорт")!;
    expect(sport).toMatchObject({ budget: 300_000, icon: "dumbbell" });
    const op = (await liveOps()).find((row) => row.targetId === sport.id)!;
    expect(op.amount).toBe(150_000);
    expect(op.tagIds).toHaveLength(1);

    expect((await undo(reply.actionId)).json().text).toBe("Отменил: все как было.");
    expect((await liveOps()).some((row) => row.targetId === sport.id)).toBe(false);
    const after = (await as(admin.cookie)({ method: "GET", url: `/api/v1/books/${book}/items` })).json() as { name: string }[];
    expect(after.some((item) => item.name === "Спорт")).toBe(false);
    const tagList = (await as(admin.cookie)({ method: "GET", url: `/api/v1/books/${book}/tags` })).json();
    expect(JSON.stringify(tagList)).not.toContain("зал");
  });

  it("метки пачкой — после подтверждения; переименование и слияние меток", async () => {
    // Две операции на кафе
    for (const amount of [300, 450]) {
      replies.push(`{"action":"operation","kind":"expense","amount":${amount},"source":"a1","target":"e2"}`);
      expect((await say(admin.cookie, `кафе ${amount}`)).json().kind).toBe("record");
    }
    replies.push({ tools: [["change_operations", { filter: { items: ["e2"] }, set: { add_tags: ["кофе"] } }]] });
    const card = (await say(admin.cookie, "пометь все кафе меткой кофе")).json();
    expect(card).toMatchObject({ kind: "confirm", facts: [["Действие", "Изменить операции"], ["Затронет", "2 операции"], ["Метки", "+кофе"]] });
    expect((await confirm(card.actionId, reviewed)).json()).toMatchObject({ kind: "done", title: "Изменил 2 операции" });
    const cafe = (await liveOps()).filter((op) => op.targetId === ids.cafe);
    expect(cafe.every((op) => op.tagIds.length === 1)).toBe(true);

    // Переименование уже существующей метки требует выбора
    replies.push({ tools: [["rename_tag", { tag: "t1", name: "кофейня" }]] }, '{"action":"reply","text":"Переименовал"}');
    const renamed = (await say(admin.cookie, "переименуй метку кофе в кофейня")).json();
    expect(renamed.kind).toBe("confirm");
    expect(renamed.card.choose[0].text).toContain("кофе → кофейня");
    expect((await confirm(renamed.actionId, reviewed)).json().kind).toBe("done");
    // Новая метка и слияние в нее
    replies.push({ tools: [["merge_tags", { tags: ["t1"], into: "напитки" }]] });
    const merge = (await say(admin.cookie, "объедини кофейня в напитки")).json();
    expect(merge).toMatchObject({ kind: "confirm", facts: [["Действие", "Объединить метки «кофейня» в «напитки»"], ["Затронет", "2 операции"]] });
    expect(merge.card.choose[0].text).toContain("новая общая метка");
    expect((await confirm(merge.actionId, reviewed)).json().kind).toBe("done");
    const tagNames = () =>
      as(admin.cookie)({ method: "GET", url: `/api/v1/books/${book}/tags` }).then((res) =>
        (res.json() as { name: string }[]).map((tag) => tag.name),
      );
    expect(await tagNames()).toEqual(["напитки"]);
    await undo(merge.actionId);
    expect((await tagNames()).sort()).toEqual(["кофейня"]);
    await undo(renamed.actionId);
    expect(await tagNames()).toEqual(["кофе"]);
    // Правка пачкой отменяется: метка снята
    await undo(card.actionId);
    expect((await liveOps()).filter((op) => op.targetId === ids.cafe).every((op) => op.tagIds.length === 0)).toBe(true);
  });

  it("выгрузка по условию — файл только с отобранными операциями", async () => {
    replies.push({ tools: [["export_operations", { filter: { items: ["e2"] } }]] }, '{"action":"reply","text":"Файл готов"}');
    const reply = (await say(admin.cookie, "выгрузи кафе в файл")).json();
    expect(reply).toMatchObject({ kind: "file", title: "Выгрузка: 2 операции", text: "Файл готов" });
    const file = await as(admin.cookie)({ method: "GET", url: `/api/v1/ai/actions/${reply.actionId}/file` });
    expect(file.headers["content-type"]).toContain("text/csv");
    const lines = file.body.trim().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines.slice(1).every((line) => line.includes("Кафе"))).toBe(true);
    expect((await as(maria.cookie)({ method: "GET", url: `/api/v1/ai/actions/${reply.actionId}/file` })).statusCode).toBe(404);
  });

  it("переименование с планом и настройками требует проверки, «Отменить» возвращает прежние", async () => {
    replies.push(
      { tools: [["change_item", { item: "e2", plan: 4000, name: "Кафе и кофе" }], ["change_settings", { period: "week" }]] },
      '{"action":"reply","text":"Сделал"}',
    );
    const reply = plain((await say(admin.cookie, "план на кафе 4000, назови кафе и кофе, период — неделя")).json());
    expect(reply.kind).toBe("confirm");
    expect(reply.card.choose[0].text).toContain("Кафе → Кафе и кофе");
    expect((await confirm(reply.actionId, reviewed)).json()).toMatchObject({ kind: "done", settings: true });
    const settings = () => as(admin.cookie)({ method: "GET", url: "/api/v1/me/settings" }).then((res) => res.json());
    expect((await settings()).period).toBe("week");
    const undone = (await undo(reply.actionId)).json();
    expect(undone).toMatchObject({ kind: "text", settings: true });
    expect((await settings()).period).toBe("month");
    const items = (await as(admin.cookie)({ method: "GET", url: `/api/v1/books/${book}/items` })).json() as {
      id: string;
      name: string;
      budget: number;
    }[];
    expect(items.find((item) => item.id === ids.cafe)).toMatchObject({ name: "Кафе", budget: 0 });
  });

  it("одна операция через инструмент — карточка «Записал …» с «Изменить» и «Отменить»", async () => {
    replies.push(
      { tools: [["create_operation", { kind: "expense", amount: 250, source: "a1", target: "e2", tags: ["утро"] }]] },
      '{"action":"reply","text":"Записал"}',
    );
    const reply = (await say(admin.cookie, "кофе 250 с меткой утро")).json();
    expect(reply).toMatchObject({ kind: "record", title: "Записал расход", undo: true });
    expect(reply.facts.slice(0, 3)).toEqual([["Сумма", "−250 ₽", "minus"], ["Расход", "Кафе"], ["Со счета", "Сбер"]]);
    expect((await liveOps()).some((op) => op.id === reply.operationId)).toBe(true);
    await undo(reply.actionId);
    expect((await liveOps()).some((op) => op.id === reply.operationId)).toBe(false);
  });

  it("«Спрашивать подтверждение» из настроек: запись — после «Подтвердить», удаление нельзя отключить", async () => {
    const settings = (confirm: Record<string, boolean>) =>
      as(admin.cookie)({ method: "PATCH", url: "/api/v1/me/settings", body: { confirm } });
    expect((await settings({ record: true, deleteOps: false })).json().confirm).toMatchObject({ record: true, deleteOps: true, editMany: true });
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 410, source: "a1", target: "e2", note: "обед" }]] });
    const before = (await liveOps()).length;
    const card = (await say(admin.cookie, "обед 410")).json();
    expect(card).toMatchObject({ kind: "confirm", title: "Записать расход", card: { status: "wait", button: "Записать" } });
    expect(card.facts).toEqual([
      ["Действие", "Записать расход"],
      ["Сумма", "410 ₽"],
      ["Откуда", "Сбер"],
      ["Куда", "Кафе"],
      ["Дата", expect.stringMatching(/^\d{1,2} [а-я]+$/)],
      ["Заметка", "обед"],
    ]);
    // Пока не подтвердили — операции нет
    expect((await liveOps()).length).toBe(before);
    replies.push('{"action":"operation","kind":"expense","amount":400,"source":"a1","target":"e2","note":"обед"}');
    const legacy = (await say(admin.cookie, "обед 400")).json();
    expect(legacy).toMatchObject({ kind: "confirm", title: "Записать расход" });
    expect((await liveOps()).length).toBe(before);
    const done = plain((await confirm(card.actionId)).json());
    expect(done).toMatchObject({ kind: "done", title: "Записал расход", undo: true, card: { status: "recorded", op: done.operationId } });
    expect((await liveOps()).find((op) => op.id === done.operationId)).toMatchObject({ amount: 41_000, note: "обед" });
    // Даже при старой настройке false и ответе модели «Удалил» ждем человека
    replies.push({ tools: [["delete_operations", { filter: { text: "обед" } }]] }, '{"action":"reply","text":"Удалил"}');
    const removed = (await say(admin.cookie, "удали обед")).json();
    expect(removed.kind).toBe("confirm");
    expect(removed.text).toBeUndefined();
    expect((await liveOps()).some((op) => op.id === done.operationId)).toBe(true);
    expect((await confirm(removed.actionId, reviewed)).json().kind).toBe("done");
    expect((await liveOps()).some((op) => op.id === done.operationId)).toBe(false);
    await undo(removed.actionId);
    expect((await liveOps()).some((op) => op.id === done.operationId)).toBe(true);
    // «Отменить» записанного после подтверждения убирает операцию
    expect((await undo(done.actionId)).json().text).toBe("Отменил: все как было.");
    expect((await liveOps()).length).toBe(before);
    await settings({ record: false, deleteOps: true });
  });

  it("«Отменить» сохраняет более новую правку операции", async () => {
    replies.push('{"action":"operation","kind":"expense","amount":340,"source":"a1","target":"e2"}');
    const created = (await say(admin.cookie, "кофе 340")).json();
    const url = `/api/v1/books/${book}/operations/${created.operationId}`;
    const edited = await as(admin.cookie)({ method: "PATCH", url, body: { amount: 35_000 } });
    expect(edited.statusCode).toBe(200);
    expect((await undo(created.actionId)).json().text).toContain("1 не вернулось");
    expect((await as(admin.cookie)({ method: "GET", url })).json().amount).toBe(35_000);
    await as(admin.cookie)({ method: "DELETE", url });
  });

  it("шаблон — после «Подтвердить»: пустые уходят, недостающие добавляются; «Отменить» возвращает", async () => {
    const names = async () =>
      ((await as(admin.cookie)({ method: "GET", url: `/api/v1/books/${book}/items` })).json() as { name: string }[])
        .map((item) => item.name)
        .sort();
    const before = await names();
    replies.push({ tools: [["apply_template", { template: "student" }]] });
    const card = (await say(admin.cookie, "примени шаблон студент")).json();
    expect(card).toMatchObject({
      kind: "confirm",
      facts: [
        ["Действие", "Применить шаблон «Студент»"],
        ["Добавит", expect.stringContaining("Стипендия")],
        ["Уберет пустые", "Зарплата"],
      ],
    });
    expect(card.facts[1][1]).not.toContain("Наличные");
    expect(await names()).toEqual(before);
    const done = (await confirm(card.actionId, reviewed)).json();
    expect(done).toMatchObject({ kind: "done", title: "Применил шаблон «Студент»", undo: true });
    expect(await names()).toContain("Стипендия");
    await undo(card.actionId);
    expect(await names()).toEqual(before);
  });

  it("средние траты: карточка «Предлагаю» с «Поставить N»; план один на все месяцы, «Отменить» возвращает", async () => {
    const next = shiftMonth(today.slice(0, 7), 1);
    replies.push({ tools: [["suggest_plans", { month: next }]] }, '{"action":"reply","text":"Можно так"}');
    const card = plain((await say(admin.cookie, "что можно спланировать на следующий месяц?")).json());
    expect(card).toMatchObject({ kind: "confirm", text: "Можно так", card: { status: "idea", button: expect.stringMatching(/^Поставить \d+$/) } });
    expect(card.card.cond[0]).toMatch(/^средние траты за .+–.+$/);
    // Продукты: 5 000 ₽ за три месяца — по 1 700 ₽ (с округлением до 100 ₽)
    expect(card.card.rows).toEqual(expect.arrayContaining([{ item: ids.food, name: "Продукты", was: "30 000 ₽", now: "1 700 ₽" }]));
    // Средние посчитал сервер, модели — для одной фразы
    expect(toolResults()[0]).toMatchObject({ needs_confirmation: true, month: next });
    const planFor = async (itemId: string) =>
      (await env.ctx.db.select().from(budgets).where(eq(budgets.itemId, itemId))).map((row) => row.amount);
    expect(await planFor(ids.food)).toEqual([3_000_000]);
    const done = plain((await confirm(card.actionId)).json());
    expect(done).toMatchObject({ kind: "done", undo: true, card: { status: "edited", title: card.card.title } });
    expect(await planFor(ids.food)).toEqual([170_000]);
    await undo(card.actionId);
    expect(await planFor(ids.food)).toEqual([3_000_000]);
  });

  it("несколько действий — одна карточка шагами, одно «Подтвердить» и одно «Отменить»; «Показать в ленте»", async () => {
    const cafeOps = (await liveOps()).filter((op) => op.targetId === ids.cafe);
    expect(cafeOps.length).toBeGreaterThan(0);
    replies.push(
      { tools: [["change_operations", { filter: { items: ["e2"] }, set: { target: "e1" } }], ["delete_item", { item: "e2" }]] },
      '{"action":"reply","text":""}',
    );
    const card = plain((await say(admin.cookie, "перенеси кафе в продукты, а кафе удали")).json());
    expect(card.card).toMatchObject({
      status: "wait",
      title: `2 шага · ${cafeOps.length} ${cafeOps.length === 2 ? "операции" : "операций"}`,
      steps: [
        { title: expect.stringMatching(/^Перенести \d+ операц/), move: [ids.cafe, ids.food] },
        { title: "Удалить статью «Кафе»" },
      ],
      button: "Выполнить",
    });
    expect(card.card.danger).toBe(true);
    expect(card.card.choose[0].text).toContain("Кафе → Продукты");
    expect(card.card.choose[1].text).toContain("Пустая статья будет удалена");
    expect((await confirm(card.actionId, reviewed)).json().error).toBe("ai.choose");
    expect((await liveOps()).filter((op) => op.targetId === ids.cafe)).toHaveLength(cafeOps.length);
    // «Показать в ленте»: операции, которые изменит карточка
    const feed = (await as(admin.cookie)({ method: "GET", url: `/api/v1/ai/actions/${card.actionId}/operations` })).json();
    expect(feed.ids.sort()).toEqual(cafeOps.map((op) => op.id).sort());
    expect((await as(maria.cookie)({ method: "GET", url: `/api/v1/ai/actions/${card.actionId}/operations` })).statusCode).toBe(404);
    const done = plain((await confirm(card.actionId, { ...reviewed, "review:2": "yes" })).json());
    expect(done).toMatchObject({ kind: "done", undo: true, card: { status: "done", title: card.card.title } });
    expect((await liveOps()).filter((op) => cafeOps.some((cafe) => cafe.id === op.id)).every((op) => op.targetId === ids.food)).toBe(true);
    const items = async () => (await as(admin.cookie)({ method: "GET", url: `/api/v1/books/${book}/items` })).json() as { id: string }[];
    expect((await items()).some((item) => item.id === ids.cafe)).toBe(false);
    // Одно «Отменить» — оба шага
    expect((await undo(card.actionId)).json()).toMatchObject({ text: "Отменил: все как было.", card: { status: "undone" } });
    expect((await items()).some((item) => item.id === ids.cafe)).toBe(true);
    expect((await liveOps()).filter((op) => op.targetId === ids.cafe)).toHaveLength(cafeOps.length);
  });

  it("счет с остатком: карточка спрашивает, куда остаток; перевод и архив — одним «Подтвердить», «Отменить» возвращает", async () => {
    replies.push(
      { tools: [["delete_item", { item: "a1" }], ["change_item", { item: "a1", archived: true }]] },
      '{"action":"reply","text":""}',
    );
    const card = plain((await say(admin.cookie, "удали сбер")).json());
    const key = `rest:${ids.card}`;
    expect(card).toMatchObject({ kind: "confirm", title: "Удалить счет «Сбер»" });
    expect(card.card).toMatchObject({
      status: "wait",
      rows: [{ item: ids.card, name: "Сбер", sub: expect.stringMatching(/^остаток /), tag: "choose" }],
      choose: [
        {
          key,
          text: expect.stringMatching(/^Сбер: остаток .+ — куда перенести\?$/),
          groups: [{ title: "На свой счет", options: [{ label: "Наличные", item: ids.cash, value: ids.cash }] }, { title: "Списать в расход" }],
        },
        { key: "review:1", text: expect.stringContaining("Уйдет в архив") },
      ],
      button: "Удалить",
      danger: true,
    });
    // В архив с остатком не убрать: модель получает подсказку
    expect(toolResults()[1].error).toMatch(/только пустой счет/);
    // Без выбора — не выполняется; чужое — не выбрать
    expect((await confirm(card.actionId)).json().error).toBe("ai.choose");
    const confirmWith = (choices: Record<string, string>) =>
      as(admin.cookie)({ url: `/api/v1/ai/actions/${card.actionId}/confirm`, body: { choices } });
    expect((await confirmWith({ [key]: ids.card, ...reviewed })).json().error).toBe("ai.choose");
    const done = plain((await confirmWith({ [key]: ids.cash, ...reviewed })).json());
    expect(done).toMatchObject({ kind: "done", undo: true, card: { status: "deleted", title: "Счет «Сбер» — в архиве" } });
    const moved = (await liveOps()).find((op) => op.note === "Закрытие счета «Сбер»");
    expect(moved).toMatchObject({ targetId: ids.cash });
    const archived = async () =>
      ((await as(admin.cookie)({ method: "GET", url: `/api/v1/books/${book}/items` })).json() as { id: string; archived: boolean }[]).find(
        (item) => item.id === ids.card,
      )?.archived;
    expect(await archived()).toBe(true);
    await undo(card.actionId);
    expect(await archived()).toBe(false);
    expect((await liveOps()).some((op) => op.note === "Закрытие счета «Сбер»")).toBe(false);
  });

  it("ответ по группам — список с долями вместо строк «ключ: значение»", async () => {
    replies.push(
      { tools: [["totals", { filter: { kind: "expense" }, group: "item" }]] },
      '{"action":"answer","title":"Расходы","facts":[["Продукты","1 ₽"]],"text":"Больше всего — продукты"}',
    );
    const reply = plain((await say(admin.cookie, "на что ушло больше всего?")).json());
    expect(reply).toMatchObject({ kind: "answer", text: "Больше всего — продукты", card: { rank: { label: "Расходы" } } });
    // Строки модели не нужны: числа — из подсчета сервера
    expect(reply.facts).toBeUndefined();
    const rows = reply.card.rank.rows as { item: string; name: string; share: number; count: number }[];
    expect(rows.map((row) => row.item)).toEqual([ids.food, ids.cafe]);
    expect(rows[0]!.share + rows[1]!.share).toBeCloseTo(1, 3);
    expect(rows[0]!.share).toBeGreaterThan(rows[1]!.share);
  });

  it("метки по числу операций: «до 10» — сами метки и сколько операций, а не рейтинг по суммам", async () => {
    const add = (amount: number, tags: string[]) =>
      as(admin.cookie)({ url: `/api/v1/books/${book}/assistant`, body: { text: `запиши ${amount} ${tags.join()}` } });
    for (const [amount, tags] of [[10, ["частая"]], [20, ["частая"]], [30, ["частая", "редкая"]]] as const) {
      replies.push({ tools: [["create_operation", { kind: "expense", amount, source: "a1", target: "e1", tags }]] }, '{"action":"reply","text":""}');
      expect((await add(amount, [...tags])).statusCode).toBe(200);
    }
    replies.push({ tools: [["totals", { group: "tag", max_count: 2 }]] }, '{"action":"show","view":"groups","text":"В основном разовые покупки."}');
    const rare = (await say(admin.cookie, "метки у которых до 2 операций")).json();
    expect(rare).toMatchObject({ kind: "answer", text: "В основном разовые покупки.", card: { cond: ["до 2 операций", "за все время"] } });
    expect(rare.title).toMatch(/^\d+ мет(ка|ки|ок)$/);
    expect(rare.card.rank).toBeUndefined();
    const names = rare.card.rows.map((row: { name: string }) => row.name);
    expect(names).toContain("редкая");
    expect(names).not.toContain("частая");
    expect(rare.card.rows.find((row: { name: string }) => row.name === "редкая")).toEqual({ glyph: "tag", name: "редкая", sub: "30 ₽", sum: "1 операция" });
    replies.push({ tools: [["totals", { group: "tag", min_count: 3, filter: { kind: "expense" } }]] }, '{"action":"show","view":"groups","text":""}');
    const often = (await say(admin.cookie, "частые метки")).json();
    expect(often.card.rows).toContainEqual({ glyph: "tag", name: "частая", sub: "60 ₽", sum: "3 операции" });
    expect(often.card.cond).toContain("от 3 операций");
    // Статьи без операций — тоже список
    replies.push({ tools: [["totals", { group: "item", max_count: 0 }]] }, '{"action":"show","view":"groups","text":""}');
    expect((await say(admin.cookie, "статьи без операций")).json().card.cond).toEqual(["без операций", "за все время"]);
  });

  it("одно и то же удаление дважды — один шаг в карточке; варианты без архива и второго «Другое…»", async () => {
    replies.push({ tools: [["create_operation", { kind: "income", amount: 6000, source: "i1", target: "a1", note: "повтор удаления" }]] }, '{"action":"reply","text":""}');
    await say(admin.cookie, "запиши 6000");
    const filter = { text: "повтор удаления" };
    replies.push({ tools: [["delete_operations", { filter }], ["delete_operations", { filter }]] }, { tools: [["delete_operations", { filter }]] }, '{"action":"reply","text":""}');
    const reply = (await say(admin.cookie, "удали ее")).json();
    expect(reply.card).toMatchObject({ status: "wait", title: "Удалить операцию", button: "Удалить" });
    expect(reply.card.steps).toBeUndefined();
    await as(admin.cookie)({ url: `/api/v1/ai/actions/${reply.actionId}/cancel` });

    const old = (await as(admin.cookie)({ url: `/api/v1/books/${book}/items`, body: { kind: "income", name: "Старый источник", icon: "money" } })).json().id;
    expect((await as(admin.cookie)({ method: "PATCH", url: `/api/v1/books/${book}/items/${old}`, body: { archived: true } })).statusCode).toBe(200);
    replies.push('{"action":"ask","text":"Какой это доход?","options":["Старый источник","зарплата","Другой источник…","Премия за год…"]}');
    expect((await say(admin.cookie, "пришло 6000")).json().card.options).toEqual([{ label: "Зарплата", item: ids.salary }, { label: "Премия за год…" }, { label: "Другое…" }]);
  });

  it("ошибка в аргументах — модели, а не человеку; шагов не больше шести", async () => {
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 100, source: "a1", target: "e99" }]] }, '{"action":"ask","text":"На какой расход?"}');
    expect((await say(admin.cookie, "100 на что-то")).json()).toEqual({ kind: "ask", text: "На какой расход?", card: { status: "ask" } });
    expect(toolResults()[0].error).toContain("e99");
    for (let round = 0; round < 6; round++) replies.push({ tools: [["balances", {}]] });
    expect((await say(admin.cookie, "думай вечно")).json()).toEqual({ kind: "text", text: "Не успел разобраться: спросите проще или по частям." });
    replies.length = 0;
  });

  it("слияние по имени показывает обе статьи, совпадения и повторы. Старая карточка не действует", async () => {
    const post = as(admin.cookie);
    const url = `/api/v1/books/${book}`;
    const source = (await post({ url: url + "/tags", body: { name: "Утренний заказ", itemId: ids.cafe } })).json();
    const destination = (await post({ url: url + "/tags", body: { name: "Выходной", itemId: ids.food } })).json();
    const create = async (tagIds: string[]) => post({ url: url + "/operations", body: {
      sourceId: ids.card, targetId: ids.cafe, amount: 120, date: today, tagIds,
    } });
    expect((await create([source.id, destination.id])).statusCode).toBe(201);
    expect((await create([source.id])).statusCode).toBe(201);
    await post({ method: "PATCH", url: "/api/v1/me/settings", body: { confirm: { tagMerge: false } } });
    const merge = async () => {
      replies.push({ tools: [["merge_tags", { tags: [`@${source.id}`], into: "выходной" }]] }, '{"action":"reply","text":"Готово"}');
      return (await say(admin.cookie, "объедини")).json();
    };
    const proposal = await merge();
    expect(proposal).toMatchObject({ kind: "confirm", card: { danger: true, status: "wait" } });
    const warning = proposal.card.choose[0].text;
    expect(warning).toContain("«Утренний заказ» (Расход «Кафе»)");
    expect(warning).toContain("Останется «Выходной» (Расход «Продукты») · 2 операции");
    expect(warning).toContain("Повторов — 0");
    expect(warning).toContain("изменится группа");
    expect((await confirm(proposal.actionId, { "review:1": "no" })).json().error).toBe("ai.choose");
    expect((await create([source.id])).statusCode).toBe(201);
    expect((await confirm(proposal.actionId, reviewed)).json().card.status).toBe("cancelled");
    const n = async () => (await liveOps()).filter((op) => op.tagIds.includes(source.id)).length;
    expect(await n()).toBe(3);
    const fresh = await merge();
    expect((await confirm(fresh.actionId, reviewed)).json().kind).toBe("done");
    expect(await n()).toBe(0);
    await undo(fresh.actionId);
    expect(await n()).toBe(3);
    replies.push({ tools: [["delete_tag", { tag: `@${source.id}` }]] }, '{"action":"reply","text":"Готово"}');
    const del = (await say(admin.cookie, "удали метку")).json();
    expect(del.card.choose[0].text).toContain("без замены");
    expect((await confirm(del.actionId)).json().error).toBe("ai.choose");
    await post({ url: `/api/v1/ai/actions/${del.actionId}/cancel` });
    expect((await confirm(del.actionId, reviewed)).json().kind).toBe("text");
    expect(await n()).toBe(3);
  });

  it("ошибка последнего шага отменяет предыдущие изменения", async () => {
    const url = `/api/v1/books/${book}/tags`;
    const create = async (name: string) => (await as(admin.cookie)({ url, body: { name } })).json().id;
    const one = await create("Первый заказ");
    const two = await create("Второй заказ");
    replies.push({ tools: [
      ["rename_tag", { tag: `@${one}`, name: "Общее имя" }],
      ["rename_tag", { tag: `@${two}`, name: "Общее имя" }],
    ] }, '{"action":"reply","text":""}');
    const proposal = (await say(admin.cookie, "переименуй обе")).json();
    const done = (await confirm(proposal.actionId, { ...reviewed, "review:2": "yes" })).json();
    expect(done.card.status).toBe("cancelled");
    // Видно, какой шаг и почему: подсказка модели после двоеточия не нужна
    expect(done.text).toBe("Шаг 2 не выполнен: такая метка уже есть. Изменения из карточки отменены.");
    const tags = (await as(admin.cookie)({ method: "GET", url })).json();
    expect(tags).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: one, name: "Первый заказ" }), expect.objectContaining({ id: two, name: "Второй заказ" }),
    ]));
  });

  it("отмена помощника сохраняет более новую правку расписания", async () => {
    const created = await as(admin.cookie)({
      url: `/api/v1/books/${book}/operations`,
      body: { sourceId: ids.card, targetId: ids.food, amount: 75, date: "2027-04-02" },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id;
    replies.push(
      { tools: [["set_repeat", { op: `@${id}`, unit: "month", every: 1 }]] },
      '{"action":"reply","text":"Поставил повтор"}',
    );
    const action = (await say(admin.cookie, "поставь повтор каждый месяц")).json();
    if (action.kind === "confirm") expect((await confirm(action.actionId)).json().kind).toBe("done");
    const path = `/api/v1/books/${book}/operations/${id}`;
    const operation = (await as(admin.cookie)({ method: "GET", url: path })).json();
    expect(operation.repeat).toMatchObject({ every: 1, unit: "month" });
    replies.push({ tools: [["set_repeat", { op: `@${id}`, stop: true }]] }, '{"action":"reply","text":"Остановил"}');
    const stop = (await say(admin.cookie, "останови повтор")).json();
    expect(stop.card).toMatchObject({ status: "wait", danger: true, button: "Остановить" });
    expect((await confirm(stop.actionId)).json().error).toBe("ai.choose");
    await as(admin.cookie)({ url: `/api/v1/ai/actions/${stop.actionId}/cancel` });
    const edited = await as(admin.cookie)({
      method: "PATCH", url: `/api/v1/books/${book}/repeats/${operation.repeatRuleId}`, body: { every: 2 },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect((await undo(action.actionId)).statusCode).toBe(200);
    expect((await as(admin.cookie)({ method: "GET", url: path })).json().repeat).toMatchObject({ every: 2, unit: "month" });
  });
});

describe("Claude и Gemini", () => {
  const settings = (aiProvider: string) => as(admin.cookie)({ method: "PATCH", url: "/api/v1/me/settings", body: { aiProvider } });
  const lastUsage = async () => (await env.ctx.db.select().from(aiUsage).orderBy(aiUsage.id)).pop()!;

  it("Claude: ключ, модели и смена модели без повторной вставки ключа", async () => {
    const check = await as(admin.cookie)({ url: "/api/v1/ai/check", body: { provider: "anthropic", key: GOOD } });
    expect(check.json()).toEqual({ models: ["claude-haiku-5-5", "claude-opus-5-5"], suggested: "claude-opus-5-5" });
    const bad = await as(admin.cookie)({ url: "/api/v1/ai/check", body: { provider: "anthropic", key: BAD } });
    expect(bad.json().error).toBe("ai.key_rejected");
    const saved = await as(admin.cookie)({ method: "PUT", url: "/api/v1/ai/keys/anthropic", body: { key: GOOD, model: "claude-haiku-5-5" } });
    expect(saved.json()).toMatchObject({ provider: "anthropic", name: "Claude", model: "claude-haiku-5-5", tail: "1234" });
    sent.length = 0;
    const models = await as(admin.cookie)({ method: "GET", url: "/api/v1/ai/keys/anthropic/models" });
    expect(models.json()).toEqual({ models: ["claude-haiku-5-5", "claude-opus-5-5"], model: "claude-haiku-5-5" });
    // Ключ сервер берет у себя: человек его больше не вставляет
    expect(sent[0]?.auth).toBe(`Bearer ${GOOD}`);
    const wrong = await as(admin.cookie)({ method: "PATCH", url: "/api/v1/ai/keys/anthropic", body: { model: "gpt-9" } });
    expect(wrong.json().error).toBe("ai.model_unknown");
    const changed = await as(admin.cookie)({ method: "PATCH", url: "/api/v1/ai/keys/anthropic", body: { model: "claude-opus-5-5" } });
    expect(changed.json()).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", tail: "1234" });
    const none = await as(maria.cookie)({ method: "GET", url: "/api/v1/ai/keys/anthropic/models" });
    expect(none.statusCode).toBe(404);
  });

  it("Claude: инструменты, ответ с рассуждением возвращается без изменений, расход с кэшем", async () => {
    expect((await settings("anthropic")).statusCode).toBe(200);
    replies.push({ tools: [["balances", {}], ["totals", { filter: { kind: "expense" }, group: "item" }]] }, '{"action":"reply","text":"Готово"}');
    sent.length = 0;
    expect((await say(admin.cookie, "сколько у меня денег?", [{ role: "assistant", text: "Привет!" }])).json()).toEqual({
      kind: "text",
      text: "Готово",
    });
    const calls = sent.filter((entry) => entry.url.startsWith(`${CLAUDE}/messages`));
    expect(calls).toHaveLength(2);
    type Body = {
      system: string;
      tools: { name: string; input_schema: { type: string } }[];
      messages: { role: string; content: string | { type: string; tool_use_id?: string; signature?: string }[] }[];
    };
    const [first, second] = calls.map((entry) => entry.body as Body);
    expect(first).toMatchObject({ model: "claude-opus-5-5", cache_control: { type: "ephemeral" }, fallbacks: "default" });
    expect(calls[0]!.beta).toContain("server-side-fallback-2026-07-01");
    expect(first!.system).toContain("a1: Сбер");
    expect(first!.tools.find((tool) => tool.name === "totals")?.input_schema.type).toBe("object");
    // Приветствие помощника в начале пропущено: переписка начинается с человека
    expect(first!.messages).toEqual([{ role: "user", content: "сколько у меня денег?" }]);
    const [, answer, results] = second!.messages;
    expect(answer!.role).toBe("assistant");
    expect(answer!.content[0]).toEqual({ type: "thinking", thinking: "", signature: "sig-1" });
    // Результаты обоих вызовов — одним сообщением
    expect(results!.role).toBe("user");
    expect((results!.content as { tool_use_id: string }[]).map((block) => block.tool_use_id)).toEqual(["toolu_1_0", "toolu_1_1"]);
    const usage = await lastUsage();
    expect(usage).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", inputTokens: 1000, cachedTokens: 600, outputTokens: 50 });
    // 300 × 4 + 100 × 4 × 1,25 + 600 × 0,2 + 50 × 20
    expect(usage.costMicro).toBe(2820);
  });

  it("Gemini: имена без models/, лишние модели скрыты, неверный ключ — 400; рассуждения в расходе", async () => {
    const check = await as(admin.cookie)({ url: "/api/v1/ai/check", body: { provider: "google", key: GOOD } });
    expect(check.json()).toEqual({ models: ["gemini-3.5-flash-lite", "gemini-3.8-flash"], suggested: "gemini-3.8-flash" });
    const bad = await as(admin.cookie)({ url: "/api/v1/ai/check", body: { provider: "google", key: BAD } });
    expect(bad.json().error).toBe("ai.key_rejected");
    await as(admin.cookie)({ method: "PUT", url: "/api/v1/ai/keys/google", body: { key: GOOD, model: "gemini-3.8-flash" } });
    expect((await settings("google")).statusCode).toBe(200);
    replies.push('{"action":"reply","text":"ок"}');
    sent.length = 0;
    expect((await say(admin.cookie, "привет")).json()).toEqual({ kind: "text", text: "ок" });
    expect(sent[0]?.url).toBe(`${GEMINI}/chat/completions`);
    expect(sent[0]?.body).toMatchObject({ model: "gemini-3.8-flash", max_tokens: 8192, tool_choice: "auto" });
    expect(await lastUsage()).toMatchObject({ provider: "google", inputTokens: 1000, cachedTokens: 200, outputTokens: 150 });
    expect((await settings("deepseek")).statusCode).toBe(200);
  });
});

describe("фото в чате", () => {
  const jpeg = (size: number, fill = 7) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, fill)]).toString("base64");
  const upload = (cookie: string, body: Record<string, unknown> = {}) =>
    as(cookie)({ url: "/api/v1/me/chat/files", body: { id: randomUUID(), kind: "photo", name: "IMG_1.jpg", w: 900, h: 1600, data: jpeg(5000), thumb: jpeg(500), ...body } });
  const withPhoto = async (cookie: string, file: string, text = "", extra: Record<string, unknown> = {}) => {
    const res = await as(cookie)({ url: `/api/v1/books/${book}/assistant`, body: { text, file, history: [], ...extra } });
    return { statusCode: res.statusCode, body: res.body, json: () => plain(res.json()) };
  };
  const count = async () => (await env.ctx.db.select().from(operations)).length;

  it("файл хранится отдельно, видит его только хозяин; повтор не заводит второй; не JPEG — 400", async () => {
    const id = randomUUID();
    expect((await upload(admin.cookie, { id })).json()).toEqual({ id, size: 5004 });
    expect((await upload(admin.cookie, { id })).json()).toEqual({ id, size: 5004 });
    const get = (cookie: string, path: string) => as(cookie)({ method: "GET", url: `/api/v1/me/chat/files/${path}` });
    const full = await get(admin.cookie, id);
    expect(full.headers["content-type"]).toBe("image/jpeg");
    expect(full.headers["cache-control"]).toContain("private");
    expect(full.rawPayload.length).toBe(5004);
    expect((await get(admin.cookie, `${id}/thumb`)).rawPayload.length).toBe(504);
    expect((await get(maria.cookie, id)).statusCode).toBe(404);
    expect((await upload(maria.cookie, { id })).statusCode).toBe(404);
    expect((await call(env.app, { method: "GET", url: `/api/v1/me/chat/files/${id}` })).statusCode).toBe(401);
    const html = Buffer.from("<script>alert(1)</script>".repeat(20)).toString("base64");
    expect((await upload(admin.cookie, { data: html })).json().error).toBe("files.unreadable");
    expect((await upload(admin.cookie, { data: jpeg(3_000_000) })).statusCode).toBeGreaterThanOrEqual(400);
    // Чужое фото помощнику не отдать
    const theirs = (await upload(maria.cookie)).json().id;
    expect((await withPhoto(admin.cookie, theirs)).statusCode).toBe(404);
    expect((await as(admin.cookie)({ url: `/api/v1/books/${book}/assistant`, body: { text: "", history: [] } })).statusCode).toBe(400);
  });

  it("файл живет 30 дней или пока хватает места: миниатюра остается, сообщение узнает об удалении", async () => {
    const person = maria;
    const userId = (await env.ctx.db.select().from(chatFiles).where(eq(chatFiles.id, (await upload(person.cookie)).json().id)))[0]!.userId;
    await env.ctx.db.delete(chatFiles).where(eq(chatFiles.userId, userId));
    const ids: string[] = [];
    for (const days of [31, 29, 2]) {
      const id = (await upload(person.cookie)).json().id as string;
      ids.push(id);
      await env.ctx.db.update(chatFiles).set({ createdAt: new Date(Date.now() - days * 86_400_000) }).where(eq(chatFiles.id, id));
    }
    const messages = ids.map((id, n) => ({ id: `file-${n}`, who: "me", at: new Date().toISOString(), body: { text: "обед", file: { id, kind: "photo", name: "", size: 5004 } } }));
    const { rev } = (await as(person.cookie)({ method: "PUT", url: "/api/v1/me/chat", body: { messages } })).json();
    const get = async (path: string) => (await as(person.cookie)({ method: "GET", url: `/api/v1/me/chat/files/${path}` })).statusCode;
    const changed = async (since: number) => (await as(person.cookie)({ method: "GET", url: `/api/v1/me/chat/changes?since=${since}` })).json();

    expect(await cleanupFiles(env.ctx)).toBe(1);
    expect(await cleanupFiles(env.ctx)).toBe(0);
    expect(await Promise.all(ids.map((id) => get(id)))).toEqual([410, 200, 200]);
    expect(await get(`${ids[0]}/thumb`)).toBe(200);
    const after = await changed(rev);
    expect(after.messages).toHaveLength(1);
    expect(after.messages[0]).toMatchObject({ id: "file-0", body: { text: "обед", file: { id: ids[0], gone: true } } });
    expect((await withPhoto(person.cookie, ids[0]!)).statusCode).not.toBe(200);

    // Место: два файла по 5004 и новый на 5004 при пределе 12 000 — уходит один, самый старый
    await freeSpace(env.ctx, userId, 1000, 12_000);
    expect(await get(ids[1]!)).toBe(200);
    await freeSpace(env.ctx, userId, 5004, 12_000);
    expect(await Promise.all(ids.map((id) => get(id)))).toEqual([410, 410, 200]);
    expect((await changed(after.rev)).messages.map((row: { id: string }) => row.id)).toEqual(["file-1"]);
  });

  it("чек: модель видит картинку, запись — только после «Записать»", async () => {
    const id = (await upload(admin.cookie)).json().id;
    const before = await count();
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 873.4, source: "a1", target: "e2", date: today, place: "КОФЕЙНЯ" }]] }, '{"action":"reply","text":"Записал чек"}');
    sent.length = 0;
    const reply = (await withPhoto(admin.cookie, id)).json();
    expect(reply).toMatchObject({ kind: "confirm", title: "Расход с чека", text: "Записать расход?", card: { status: "wait", skip: true, button: "Записать" } });
    expect(await count()).toBe(before);
    const body = sent[0]!.body as { messages: { role: string; content: { type: string; image_url?: { url: string } }[] }[]; tools: { function: { name: string } }[] };
    const mine = body.messages.at(-1)!;
    expect(mine.content.map((part) => part.type)).toEqual(["text", "image_url"]);
    expect(mine.content[1]!.image_url!.url.startsWith("data:image/jpeg;base64,/9j/")).toBe(true);
    // Надпись на картинке не может удалить или изменить: таких инструментов нет
    expect(body.tools.map((tool) => tool.function.name).sort()).toEqual(["balances", "create_operation", "find_operations", "plans", "totals"]);
    const done = plain((await as(admin.cookie)({ url: `/api/v1/ai/actions/${reply.actionId}/confirm` })).json());
    expect(done).toMatchObject({ kind: "done", card: { status: "recorded" }, undo: true });
    expect(await count()).toBe(before + 1);
    // Тот же чек еще раз: помощник говорит о похожей
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 873.4, source: "a1", target: "e2", date: today }]] }, '{"action":"reply","text":""}');
    expect((await withPhoto(admin.cookie, id, "обед")).json().text).toMatch(/^Похожая операция уже есть: Кафе, \d+ [а-я]+\. Записать еще раз\?$/);
    expect(await count()).toBe(before + 1);
  });

  it("незнакомая карта на чеке: вопрос, после ответа — все равно «Записать?»", async () => {
    const id = (await upload(admin.cookie)).json().id;
    const before = await count();
    replies.push({ tools: [["create_operation", { kind: "expense", amount: 411, target: "e2", card: "MIR-0002", date: today }]] });
    const asked = (await withPhoto(admin.cookie, id)).json();
    expect(asked).toMatchObject({ kind: "ask", text: "Карту MIR-0002 вижу впервые. Какой это счет?" });
    expect(asked.card.options.at(-1).label).toBe("Не записывать");
    const next = plain((await as(admin.cookie)({ url: `/api/v1/ai/actions/${asked.actionId}/answer`, body: { itemId: ids.cash } })).json());
    expect(next).toMatchObject({ kind: "confirm", title: "Расход с чека", card: { skip: true } });
    expect(await count()).toBe(before);
    expect(plain((await as(admin.cookie)({ url: `/api/v1/ai/actions/${next.actionId}/cancel` })).json()).card.status).toBe("cancelled");
    expect(await count()).toBe(before);
  });

  it("модель без зрения — понятная ошибка; Claude получает картинку в своем формате", async () => {
    const id = (await upload(admin.cookie)).json().id;
    await as(admin.cookie)({ method: "PATCH", url: "/api/v1/ai/keys/deepseek", body: { model: "deepseek-v4-pro" } });
    sent.length = 0;
    expect((await withPhoto(admin.cookie, id)).json().error).toBe("ai.no_photo");
    expect(sent.length).toBe(0);
    await as(admin.cookie)({ method: "PATCH", url: "/api/v1/ai/keys/deepseek", body: { model: "deepseek-flash" } });
    const wire = toClaude([{ role: "user", content: "чек", images: ["QUJD"] }]);
    expect(wire.messages).toEqual([
      { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } }, { type: "text", text: "чек" }] },
    ]);
  });
});

describe("выписка PDF", () => {
  const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.pdf`, import.meta.url));
  const upload = async (data: Buffer, name = "Выписка за ноябрь.pdf") => {
    const res = await as(admin.cookie)({ url: "/api/v1/me/chat/files", body: { id: randomUUID(), kind: "pdf", name, data: data.toString("base64") } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().id as string;
  };
  const read = async (file: string, text = "") => {
    const res = await as(admin.cookie)({ url: `/api/v1/books/${book}/assistant`, body: { text, file, history: [] } });
    return { statusCode: res.statusCode, json: () => plain(res.json()) };
  };
  const press = async (id: string, what: string, body?: Record<string, unknown>) =>
    plain((await as(admin.cookie)({ url: `/api/v1/ai/actions/${id}/${what}`, ...(body ? { body } : {}) })).json());
  const live = async () => env.ctx.db.select().from(operations).where(and(eq(operations.bookId, book), isNull(operations.deletedAt)));
  const rows = [
    ["2026-11-03", "out", 1840.5, "e1", "LENTA"], ["2026-11-04", "out", 65, null, "METRO"], ["2026-11-05", "in", 85000, "i1", "ООО Ромашка"],
    ["2026-11-07", "out", 290, "e2", "KOFEYNYA"], ["2026-11-07", "out", 290, "e2", "KOFEYNYA"], ["2026-11-11", "out", 612.3, null, "APTEKA"],
    ["2026-11-14", "out", 2310, "e1", "LENTA"], ["2026-11-18", "out", 10000, "a2", "Накопительный счет"], ["2026-11-21", "out", 65, null, "METRO"],
    ["2026-11-25", "out", 870, "e2", "KOFEYNYA"], ["2026-11-27", "out", 1111, "e1", "STRANNOE"], ["2026-11-28", "out", 990, "e1", "LENTA"],
    // Такой суммы в файле нет: модель выдумала
    ["2026-11-29", "out", 777, "e1", "PRIDUMANO"],
  ];

  it("текст — построчно, номера счетов и карт скрыты; снимок, мусор и чужой тип — понятные ошибки", async () => {
    const lines = await pdfLines(fixture("statement"));
    expect(lines).toContain("Счет *4321, карта *0001");
    expect(plain(lines.find((line) => line.includes("APTEKA")))).toBe("11.11.2026 | APTEKA 36 | −612,30");
    expect(hideNumbers("2200 00** **** 1234; +7 900 123-45-67; 1 234 567,00; 25.11.2026 12 000,00")).toBe("*1234; *4567; 1 234 567,00; 25.11.2026 12 000,00");
    expect((await read(await upload(fixture("scan")))).json().error).toBe("files.scan");
    expect((await read(await upload(Buffer.from("%PDF-1.7 мусор")))).json().error).toBe("files.unreadable");
    const fake = await as(admin.cookie)({ url: "/api/v1/me/chat/files", body: { id: randomUUID(), kind: "pdf", name: "x.pdf", data: Buffer.from("<html>").toString("base64") } });
    expect(fake.json().error).toBe("files.unreadable");
    const id = await upload(fixture("statement"), "Выписка \"ноябрь\".pdf");
    const got = await as(admin.cookie)({ method: "GET", url: `/api/v1/me/chat/files/${id}` });
    expect(got.headers["content-type"]).toBe("application/pdf");
    expect(got.headers["content-disposition"]).toMatch(/^attachment; filename\*=UTF-8''%D0%92[\w%.-]+$/);
    expect((await as(admin.cookie)({ method: "GET", url: `/api/v1/me/chat/files/${id}/thumb` })).statusCode).toBe(404);
  });

  it("сумма из ответа модели должна быть в тексте; куски — по целым операциям", () => {
    expect(amountSeen(124050, "25.11.2026 | −1 240,50")).toBe(true);
    expect(amountSeen(124050, "1,240.50")).toBe(true);
    expect(amountSeen(124000, "Итого 1240 руб")).toBe(true);
    expect(amountSeen(124000, "1 240,50")).toBe(false);
    expect(amountSeen(24050, "1.240,50 | 11240,50")).toBe(false);
    const long = Array.from({ length: 100 }, (_, n) => (n % 2 ? `LENTA номер ${n}` : `0${(n % 9) + 1}.11.2026 | ${n},00`));
    const parts = chunks(long);
    expect(parts.at(-1)!.to).toBe(100);
    for (const part of parts) expect(long[part.from]).toMatch(/^0\d\.11/);
  });

  it("одна запись закрывает одну строку: вторая такая же покупка — новая", () => {
    const row = (date: string, amount: number, out = true) => ({ date, amount, out });
    const op = (date: string, amount: number, kind: "income" | "expense" | "transfer" = "expense") => ({ id: date, date, amount, kind, targetAmount: null });
    const file = [row("2026-11-07", 290), row("2026-11-07", 290), row("2026-11-10", 500), row("2026-11-12", 700, false)];
    const { fresh, old, closed } = splitKnown(file, [op("2026-11-07", 290), op("2026-11-08", 500, "transfer"), op("2026-11-12", 700)]);
    expect(old).toEqual([file[0], file[2]]);
    expect(fresh).toEqual([file[1], file[3]]);
    expect(closed).toEqual(["2026-11-07", "2026-11-08"]);
  });

  it("выписка: одна карточка, записанное пропущено, счет и незнакомые магазины — выбором, одно «Отменить»", async () => {
    // Две операции уже записаны: кофе в тот же день и аптека днем позже
    const made = async (amount: number, date: string) =>
      expect((await as(admin.cookie)({ url: `/api/v1/books/${book}/operations`, body: { sourceId: ids.card, targetId: ids.cafe, amount, date } })).statusCode).toBe(201);
    await made(29_000, "2026-11-07");
    await made(61_230, "2026-11-12");
    const before = (await live()).length;
    const file = await upload(fixture("statement"));
    replies.push(JSON.stringify({ operations: rows }));
    sent.length = 0;
    // Связь оборвалась и телефон спросил еще раз: разбор один
    const [first, second] = await Promise.all([read(file), read(file)]);
    const reply = first.json();
    expect(second.json()).toEqual(reply);
    expect(sent).toHaveLength(1);
    const asked = JSON.stringify(sent[0]!.body);
    expect(asked).not.toContain("40817810000000004321");
    expect((sent[0]!.body as { tools?: unknown }).tools).toBeUndefined();

    expect(reply).toMatchObject({
      kind: "confirm",
      title: "10 операций из файла",
      text: "В файле 12 операций. 10 новых, 2 уже записаны — их пропущу. Еще 1 строку не разобрал — проверьте в файле.",
      card: { status: "wait", skip: true, button: "Записать 10" },
    });
    expect(reply.card.rows[0]).toMatchObject({ name: "Зарплата", sub: "1 операция", sum: "+85 000 ₽", tone: "plus" });
    expect(reply.card.choose.map((ask: { key: string; text: string }) => [ask.key, ask.text])).toEqual([
      ["account", "Из какого счета этот файл?"],
      ["expense", "На какой расход записать: METRO?"],
    ]);
    expect((await live()).length).toBe(before);

    // Без выбора и с чужим выбором — нельзя
    expect((await press(reply.actionId, "confirm")).error).toBe("ai.choose");
    expect((await press(reply.actionId, "confirm", { choices: { account: ids.food, expense: ids.food } })).error).toBe("ai.choose");
    const done = await press(reply.actionId, "confirm", { choices: { account: ids.card, expense: ids.food } });
    expect(done).toMatchObject({ kind: "done", undo: true, card: { status: "recorded", title: "Записал 10 операций", feed: 10 } });
    const after = await live();
    expect(after.length).toBe(before + 10);
    expect(after.find((op) => op.amount === 1_000_000 && op.date === "2026-11-18")).toMatchObject({ kind: "transfer", sourceId: ids.card, targetId: ids.cash });
    expect(after.find((op) => op.amount === 8_500_000 && op.date === "2026-11-05")).toMatchObject({ kind: "income", targetId: ids.card, origin: "assistant" });
    expect(after.filter((op) => op.amount === 6_500 && op.targetId === ids.food)).toHaveLength(2);
    expect((await as(admin.cookie)({ method: "GET", url: `/api/v1/ai/actions/${reply.actionId}/operations` })).json().ids).toHaveLength(10);

    // Тот же файл еще раз: все уже записано
    replies.push(JSON.stringify({ operations: rows.slice(0, 12) }));
    expect((await read(await upload(fixture("statement")))).json()).toMatchObject({ kind: "text", text: "В файле 12 операций, все уже записаны." });

    expect((await press(reply.actionId, "undo")).card.status).toBe("undone");
    expect((await live()).length).toBe(before);
    // METRO запомнен, счет файла неясен по двум номерам — его спросит снова
    replies.push(JSON.stringify({ operations: [rows[1]] }));
    const next = (await read(await upload(fixture("statement")))).json();
    expect(next.card.choose.map((ask: { key: string }) => ask.key)).toEqual(["account"]);
    expect(next.card.rows[0]).toMatchObject({ name: "Продукты", sum: "−65 ₽" });
  });

  it("оборванный ответ — тот же кусок двумя частями; операций нет — так и говорит", async () => {
    const file = await upload(fixture("statement"));
    replies.push('{"operations":[["2026-11-03","out",18', JSON.stringify({ operations: [rows[2]] }), JSON.stringify({ operations: [rows[9]] }));
    expect((await read(file)).json()).toMatchObject({ kind: "confirm", title: "2 операции из файла" });
    replies.push('{"operations":[]}');
    expect((await read(await upload(fixture("statement")))).json()).toMatchObject({ kind: "text", text: "Не нашел в файле операций. Я читаю выписки и чеки: дата, магазин и сумма." });
  });

  it("несколько операций на одном фото — одна карточка «Записать N»", async () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 1)]).toString("base64");
    const id = randomUUID();
    await as(admin.cookie)({ url: "/api/v1/me/chat/files", body: { id, kind: "photo", w: 100, h: 100, data: jpeg, thumb: jpeg } });
    const op = (amount: number) => ["create_operation", { kind: "expense", amount, source: "a1", target: "e1", date: today }] as [string, Record<string, unknown>];
    replies.push({ tools: [op(333.1), op(444.2)] }, '{"action":"reply","text":""}');
    const reply = (await read(id)).json();
    expect(reply).toMatchObject({ kind: "confirm", card: { title: "Записать 2 операции", button: "Записать 2", skip: true } });
    expect(reply.card.rows).toHaveLength(2);
    expect((await press(reply.actionId, "confirm")).card).toMatchObject({ status: "recorded", title: "Записал 2 операции", feed: 2 });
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

  it("цены Claude и Gemini: запись в кэш дороже, длинный запрос Haiku 5.5, рост Gemini с 2027 года", () => {
    expect(costMicro("anthropic", "claude-opus-5-5", { input: 1_000_000, cached: 0, written: 1_000_000, output: 0 })).toBe(5_000_000);
    expect(costMicro("anthropic", "claude-haiku-5-5", { input: 100_000, cached: 0, output: 0 })).toBe(10_000);
    expect(costMicro("anthropic", "claude-haiku-5-5", { input: 100_001, cached: 0, output: 0 })).toBe(50_001);
    const flash = { input: 1_000_000, cached: 0, output: 0 };
    expect(costMicro("google", "gemini-3.8-flash", flash, new Date("2026-12-31T12:00:00Z"))).toBe(750_000);
    expect(costMicro("google", "gemini-3.8-flash", flash, new Date("2027-01-01T00:00:00Z"))).toBe(1_500_000);
    expect(costMicro("google", "gemini-3.5-flash-lite", flash, new Date("2027-01-01T00:00:00Z"))).toBe(300_000);
  });

  it("суммы и JSON из ответа модели", () => {
    expect(toCents("5 000,50")).toBe(500_050);
    expect(toCents(-5)).toBeNull();
    expect(toCents("abc")).toBeNull();
    expect(parseIntent('Вот: {"action":"reply","text":"ок"}')).toEqual({ action: "reply", text: "ок" });
    expect(parseIntent('{"action":"delete_all"}')).toBeNull();
  });
});


describe("обязательная проверка: связанные шаги", () => {
  const confirm = (id: string, choices: Record<string, string>) =>
    as(admin.cookie)({ url: `/api/v1/ai/actions/${id}/confirm`, body: { choices } });
  const undo = (id: string) => as(admin.cookie)({ url: `/api/v1/ai/actions/${id}/undo` });
  const post = (req: Omit<Call, "cookie">) => as(admin.cookie)(req);
  const url = () => `/api/v1/books/${book}`;
  const operation = async (body: Record<string, unknown>) => {
    const res = await post({ url: `${url()}/operations`, body: { date: today, ...body } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { id: string; repeatRuleId: string | null };
  };
  const account = async (name: string) => {
    const res = await post({ url: `${url()}/items`, body: { kind: "account", name, icon: "card" } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  };
  // Все отметки и первый вариант остальных вопросов карточки
  const choicesOf = (card: { choose?: { key: string; groups: { options: { value?: string }[] }[] }[] }, pick: Record<string, string> = {}) =>
    Object.fromEntries((card.choose ?? []).map((ask) => [
      ask.key,
      ask.key.startsWith("review:") ? "yes" : pick[ask.key] ?? ask.groups.flatMap((group) => group.options).find((option) => option.value)!.value!,
    ]));

  it("метка, заведенная сразу в том же запросе, не делает карточку устаревшей; «Отменить» убирает обе правки", async () => {
    await post({ method: "PATCH", url: "/api/v1/me/settings", body: { confirm: { tagEdit: false } } });
    const op = await operation({ sourceId: ids.card, targetId: ids.cafe, amount: 333, note: "выпечкаперенос" });
    replies.push(
      { tools: [["create_tag", { name: "Выпечка" }]] },
      { tools: [["change_operations", { filter: { text: "выпечкаперенос" }, set: { add_tags: ["Выпечка"] } }]] },
      '{"action":"reply","text":""}',
    );
    const card = (await say(admin.cookie, "заведи метку выпечка и поставь ее")).json();
    expect(card.kind).toBe("confirm");
    const done = (await confirm(card.actionId, { "review:1": "yes" })).json();
    expect(done.kind, JSON.stringify(done)).toBe("done");
    const tagged = async () => (await post({ method: "GET", url: `${url()}/operations/${op.id}` })).json().tagIds as string[];
    expect(await tagged()).toHaveLength(1);
    expect((await undo(done.actionId)).json().text).toBe("Отменил: все как было.");
    expect(await tagged()).toHaveLength(0);
    const names = (await post({ method: "GET", url: `${url()}/tags` })).json().map((tag: { name: string }) => tag.name);
    expect(names).not.toContain("Выпечка");
  });

  it("чужое изменение после показанного опасного шага не прячется за следующим инструментом", async () => {
    await operation({ sourceId: ids.card, targetId: ids.cafe, amount: 120, note: "чужоеизменение" });
    replies.push(
      { tools: [["change_operations", { filter: { text: "чужоеизменение" }, set: { note: "обед" } }]] },
      async () => {
        // Пока модель думает, книгу меняет другой запрос
        await operation({ sourceId: ids.card, targetId: ids.food, amount: 50, note: "другое устройство" });
        return { tools: [["delete_operations", { filter: { text: "другое устройство" } }]] };
      },
      '{"action":"reply","text":""}',
    );
    const card = (await say(admin.cookie, "переименуй и удали")).json();
    expect(card.kind).toBe("confirm");
    const done = (await confirm(card.actionId, choicesOf(card.card))).json();
    expect(done.card.status).toBe("cancelled");
    expect(done.text).toMatch(/^Данные изменились/);
  });

  it("перенос всех операций со счета и удаление счета — одна карточка без вопроса об остатке", async () => {
    const id = await account("Счет для переноса");
    await operation({ sourceId: ids.salary, targetId: id, amount: 1000, note: "весьперенос" });
    replies.push(
      { tools: [["change_operations", { filter: { text: "весьперенос" }, set: { target: `@${ids.cash}` } }]] },
      { tools: [["delete_item", { item: `@${id}` }]] },
      '{"action":"reply","text":""}',
    );
    const card = (await say(admin.cookie, "перенеси операции на наличные и удали счет")).json();
    expect(card.kind).toBe("confirm");
    expect(card.card.choose.map((ask: { key: string }) => ask.key)).toEqual(["review:1", "review:2"]);
    expect(card.card.choose[1].text).toContain("Пустая статья будет удалена");
    const done = (await confirm(card.actionId, choicesOf(card.card))).json();
    expect(done.kind, JSON.stringify(done)).toBe("done");
    const [row] = await env.ctx.db.select().from(items).where(eq(items.id, id));
    expect(row?.deletedAt).not.toBeNull();
  });

  it("часть операций перенесена — карточка спрашивает об оставшемся остатке, счет уходит в архив", async () => {
    const id = await account("Счет с остатком");
    await operation({ sourceId: ids.salary, targetId: id, amount: 100_000, note: "частьперенос" });
    await operation({ sourceId: ids.salary, targetId: id, amount: 40_000, note: "частьостается" });
    replies.push(
      { tools: [["change_operations", { filter: { text: "частьперенос" }, set: { target: `@${ids.cash}` } }]] },
      { tools: [["delete_item", { item: `@${id}` }]] },
      '{"action":"reply","text":""}',
    );
    const card = (await say(admin.cookie, "перенеси одну операцию и удали счет")).json();
    const rest = card.card.choose.find((ask: { key: string }) => ask.key.startsWith("rest:"));
    expect(rest.text).toBe("Счет с остатком: остаток 400 ₽ — куда перенести?");
    const done = (await confirm(card.actionId, choicesOf(card.card, { [rest.key]: ids.cash }))).json();
    expect(done.kind, JSON.stringify(done)).toBe("done");
    const [row] = await env.ctx.db.select().from(items).where(eq(items.id, id));
    expect(row).toMatchObject({ archived: true, deletedAt: null });
  });

  it("перенос операций с повтором: карточка честно пишет, что повтор не меняется", async () => {
    await operation({ sourceId: ids.card, targetId: ids.cafe, amount: 900, note: "повторперенос", repeat: { unit: "month", every: 1 } });
    replies.push(
      { tools: [["change_operations", { filter: { text: "повторперенос" }, set: { target: `@${ids.food}` } }]] },
      '{"action":"reply","text":""}',
    );
    const card = (await say(admin.cookie, "перенеси в продукты")).json();
    expect(card.card.choose[0].text).toContain("Повторов — 1. Они не изменятся: следующие операции пойдут по-старому.");
    await post({ url: `/api/v1/ai/actions/${card.actionId}/cancel` });
  });

  it("слияние меток ставит итоговую метку на повторы; «Отменить» возвращает прежнюю", async () => {
    const tag = async (name: string) => (await post({ url: `${url()}/tags`, body: { name } })).json().id as string;
    const source = await tag("Завтрак");
    const into = await tag("Еда утром");
    const op = await operation({ sourceId: ids.card, targetId: ids.food, amount: 200, tagIds: [source], repeat: { unit: "week", every: 1 } });
    const ruleTags = async () => (await env.ctx.db.select({ tagIds: repeatRules.tagIds }).from(repeatRules)
      .where(eq(repeatRules.id, op.repeatRuleId!)))[0]?.tagIds;
    expect(await ruleTags()).toEqual([source]);
    replies.push({ tools: [["merge_tags", { tags: [`@${source}`], into: "Еда утром" }]] }, '{"action":"reply","text":""}');
    const card = (await say(admin.cookie, "объедини завтрак в еду утром")).json();
    expect(card.card.choose[0].text).toContain("На повторах исходные метки заменятся на «Еда утром»");
    const done = (await confirm(card.actionId, { "review:1": "yes" })).json();
    expect(done.kind, JSON.stringify(done)).toBe("done");
    expect(await ruleTags()).toEqual([into]);
    expect((await undo(done.actionId)).json().text).toBe("Отменил: все как было.");
    expect(await ruleTags()).toEqual([source]);
  });

  it("лимит карты делает счет кредитной картой — только после отметки", async () => {
    const id = await account("Карта с лимитом");
    replies.push({ tools: [["change_item", { item: `@${id}`, limit: 50000 }]] }, '{"action":"reply","text":""}');
    const card = (await say(admin.cookie, "у карты лимит 50 000")).json();
    expect(card.kind).toBe("confirm");
    expect(card.card.choose[0].text).toContain("Счет станет кредитной картой.");
    expect((await confirm(card.actionId, {})).json().error).toBe("ai.choose");
    expect((await confirm(card.actionId, { "review:1": "yes" })).json().kind).toBe("done");
    const [row] = await env.ctx.db.select().from(items).where(eq(items.id, id));
    expect(row).toMatchObject({ accountType: "loan", terms: { view: "credit-card", limit: 5_000_000 } });
  });
});
