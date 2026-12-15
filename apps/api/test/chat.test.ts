// Переписка с помощником в аккаунте: сохранение с устройства, догрузка
// изменений, страницы истории, поиск, вид и период, чужая переписка
// не видна, SMS банка меняет только сервер. Настройка кнопки помощника
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chatMessages, smsMessages } from "../src/db/schema.js";
import { searchText, searchable, smsToChat } from "../src/modules/me/chat.js";
import { adminSession, call, memberSession, setup, type TestEnv } from "./helpers.js";

let env: TestEnv;
let admin: Awaited<ReturnType<typeof adminSession>>;
let member: Awaited<ReturnType<typeof memberSession>>;

beforeAll(async () => {
  env = await setup();
  admin = await adminSession(env);
  member = await memberSession(env, admin.cookie);
});
afterAll(() => env.close());

const put = (cookie: string, messages: unknown[]) => call(env.app, { method: "PUT", url: "/api/v1/me/chat", body: { messages }, cookie });
const get = (cookie: string, url: string) => call(env.app, { method: "GET", url, cookie });
type Out = { id: string; who: string; at: string; n: number; rev: number; smsId: number | null; body: Record<string, unknown> };

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();

describe("переписка в аккаунте", () => {
  it("поиск без регистра, «ё» и пробелов в суммах; служебные поля не ищутся", () => {
    expect(searchable("Ёлка −1 860 ₽")).toBe("елка −1860 ₽");
    const text = searchText({
      title: "Записал расход",
      facts: [["Сумма", "−1 860 ₽", "minus"], ["Расход", "Продукты"]],
      entryId: "0a8a1c2e-1111-2222-3333-444455556666",
      action: { id: "x1", kind: "undo" },
    });
    expect(text).toBe("записал расход сумма −1860 ₽ расход продукты");
  });

  it("сообщения устройства сохраняются и видны с другого устройства", async () => {
    const saved = await put(admin.cookie, [
      { id: "m1", who: "me", at: at(0), body: { text: "Потратил 1500 на продукты", voice: "0:04" } },
      { id: "b1", who: "bot", at: at(0), body: { title: "Записал расход", facts: [["Сумма", "−1 500 ₽", "minus"]], action: { id: "a1", kind: "undo" } } },
      { id: "m2", who: "me", at: at(5), body: { text: "Сколько ушло на кафе?" } },
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    const page = (await get(admin.cookie, "/api/v1/me/chat")).json();
    expect(page.messages.map((message: Out) => message.id)).toEqual(["m1", "b1", "m2"]);
    expect(page.messages[0]).toMatchObject({ who: "me", at: at(0), smsId: null, body: { text: "Потратил 1500 на продукты", voice: "0:04" } });
    expect(page).toMatchObject({ more: false, rev: saved.json().rev });
    // Нажатая кнопка — то же сообщение с новым rev; повтор не дает дубль
    const before = page.rev;
    await put(admin.cookie, [{ id: "b1", who: "bot", at: at(0), body: { title: "Записал расход", action: { id: "a1", kind: "undo", state: "undone" } } }]);
    const changes = (await get(admin.cookie, `/api/v1/me/chat/changes?since=${before}`)).json();
    expect(changes.messages.map((message: Out) => [message.id, message.body.action])).toEqual([["b1", { id: "a1", kind: "undo", state: "undone" }]]);
    expect(changes.rev).toBeGreaterThan(before);
    expect((await get(admin.cookie, `/api/v1/me/chat/changes?since=${changes.rev}`)).json().messages).toEqual([]);
    expect((await get(admin.cookie, "/api/v1/me/chat")).json().messages).toHaveLength(3);
  });

  it("чужая переписка не видна, без входа — 401, неверное сообщение — 400", async () => {
    expect((await get(member.cookie, "/api/v1/me/chat")).json()).toMatchObject({ messages: [], rev: 0 });
    // Тот же id у другого человека — свое сообщение, чужое не меняется
    await put(member.cookie, [{ id: "m1", who: "me", at: at(1), body: { text: "Мое" } }]);
    expect((await get(member.cookie, "/api/v1/me/chat")).json().messages.map((message: Out) => message.body.text)).toEqual(["Мое"]);
    expect((await get(admin.cookie, "/api/v1/me/chat")).json().messages[0].body.text).toBe("Потратил 1500 на продукты");
    expect((await call(env.app, { method: "GET", url: "/api/v1/me/chat" })).statusCode).toBe(401);
    for (const message of [
      { id: "bad id", who: "me", at: at(0), body: {} },
      { id: "x", who: "sms", at: at(0), body: {} },
      { id: "x", who: "me", at: "вчера", body: {} },
      { id: "x", who: "me", at: at(0), body: { text: "я".repeat(40_000) } },
    ])
      expect((await put(admin.cookie, [message])).statusCode, JSON.stringify(message).slice(0, 60)).toBe(400);
  });

  it("SMS пишет сервер: устройство не заводит и не меняет SMS, но отмечает кнопки ответа", async () => {
    const [book] = (await get(admin.cookie, "/api/v1/books")).json();
    const [row] = await env.ctx.db
      .insert(smsMessages)
      .values({ userId: admin.user.id, bookId: book.id, hash: "h1", sender: "PEREKRESTOK", text: "Покупка 1 860р PEREKRESTOK", receivedAt: new Date(at(10)), status: "recorded", reply: { kind: "record", title: "Записал расход из SMS", facts: [["Сумма", "−1 860 ₽", "minus"]], actionId: "s1", undo: true } })
      .returning();
    await smsToChat(env.ctx.db, row!, false);
    // Повтор ничего не добавляет
    await smsToChat(env.ctx.db, row!, false);
    await put(admin.cookie, [
      { id: `sms-${row!.id}`, who: "bot", at: at(10), body: { text: "подмена" } },
      { id: "sms-999", who: "bot", at: at(10), body: { text: "чужая SMS" } },
      { id: `sms-${row!.id}-recorded`, who: "bot", at: at(10), body: { title: "Записал расход из SMS", action: { id: "s1", kind: "undo", state: "undone" } } },
    ]);
    const sms = (await get(admin.cookie, "/api/v1/me/chat?kind=sms")).json().messages as Out[];
    expect(sms.map((message) => [message.id, message.who, message.smsId])).toEqual([
      [`sms-${row!.id}`, "sms", row!.id],
      [`sms-${row!.id}-recorded`, "bot", row!.id],
    ]);
    expect(sms[0]!.body).toEqual({ sender: "PEREKRESTOK", text: "Покупка 1 860р PEREKRESTOK" });
    expect(sms[1]!.body.action).toEqual({ id: "s1", kind: "undo", state: "undone" });
    expect(await env.ctx.db.select().from(chatMessages)).toHaveLength(6);
  });

  it("одна SMS — один ответ: разобрана позже — меняется тот же ответ, устройство это видит", async () => {
    const [book] = (await get(admin.cookie, "/api/v1/books")).json();
    const [row] = await env.ctx.db
      .insert(smsMessages)
      .values({ userId: admin.user.id, bookId: book.id, hash: "h-one", sender: "900", text: "Покупка 77р", receivedAt: new Date(at(11)), status: "asked", reason: "confirm", reply: { kind: "confirm", title: "Расход из SMS", actionId: "c1" } })
      .returning();
    await smsToChat(env.ctx.db, row!, false);
    const { rev } = (await get(admin.cookie, "/api/v1/me/chat")).json();
    await smsToChat(env.ctx.db, { ...row!, status: "recorded", reason: null, reply: { kind: "done", title: "Записал расход из SMS" } }, false);
    const answers = (await env.ctx.db.select().from(chatMessages)).filter((message) => message.smsId === row!.id && message.who === "bot");
    expect(answers).toMatchObject([{ id: `sms-${row!.id}-asked`, body: { sms: { status: "recorded", reply: { title: "Записал расход из SMS" } } } }]);
    const changes = (await get(admin.cookie, `/api/v1/me/chat/changes?since=${rev}`)).json().messages as Out[];
    expect(changes.map((message) => message.id)).toEqual([`sms-${row!.id}-asked`]);
    await env.ctx.db.delete(smsMessages).where(eq(smsMessages.id, row!.id));
  });

  it("поиск находит SMS вместе с ответом, вид и период отбирают, страницы идут назад", async () => {
    const ids = (url: string) => get(admin.cookie, url).then((res) => res.json().messages.map((message: Out) => message.id));
    const sms = (await ids("/api/v1/me/chat?kind=sms"))[0];
    expect(await ids(`/api/v1/me/chat?q=${encodeURIComponent("перекресток")}`)).toEqual([]);
    expect(await ids("/api/v1/me/chat?q=PEREKRESTOK")).toEqual([sms, `${sms}-recorded`]);
    // Сумма без пробела находит «1 860» и в SMS, и в ответе
    expect(await ids("/api/v1/me/chat?q=1860")).toEqual([sms, `${sms}-recorded`]);
    expect(await ids(`/api/v1/me/chat?q=${encodeURIComponent("кафе")}`)).toEqual(["m2"]);
    expect(await ids("/api/v1/me/chat?kind=me")).toEqual(["m1", "m2"]);
    expect(await ids("/api/v1/me/chat?kind=bot")).toEqual(["b1"]);
    expect(await ids(`/api/v1/me/chat?from=${encodeURIComponent(at(1))}&to=${encodeURIComponent(at(10))}`)).toEqual(["m2"]);
    // Две последние, затем раньше первой из них
    const last = (await get(admin.cookie, "/api/v1/me/chat?limit=2")).json();
    expect(last).toMatchObject({ more: true });
    expect(last.messages.map((message: Out) => message.id)).toEqual([sms, `${sms}-recorded`]);
    const first = last.messages[0] as Out;
    const older = (await get(admin.cookie, `/api/v1/me/chat?limit=2&beforeAt=${encodeURIComponent(first.at)}&beforeN=${first.n}`)).json();
    expect(older.messages.map((message: Out) => message.id)).toEqual(["b1", "m2"]);
    expect(older.more).toBe(true);
  });

  it("поиск страницами: ничего не теряется и не повторяется, знаки шаблона — обычные буквы", async () => {
    const [book] = (await get(admin.cookie, "/api/v1/books")).json();
    // Три SMS в один миг: нашлись только ответы, SMS добираются к ним
    const rows = await env.ctx.db
      .insert(smsMessages)
      .values([1, 2, 3].map((n) => ({ userId: admin.user.id, bookId: book.id, hash: `h-page-${n}`, sender: "900", text: `Оплата ${n}р`, receivedAt: new Date(at(20)), status: "recorded" as const, reply: { kind: "done", title: "Хозмаркет 100% скидка_2" } })))
      .returning();
    for (const row of rows) await smsToChat(env.ctx.db, row, false);
    const wanted = rows.flatMap((row) => [`sms-${row.id}`, `sms-${row.id}-recorded`]);
    const seen: string[] = [];
    let url = `/api/v1/me/chat?limit=1&q=${encodeURIComponent("хозмаркет")}`;
    for (let page = 0; page < 5; page++) {
      const { messages, more } = (await get(admin.cookie, url)).json() as { messages: Out[]; more: boolean };
      seen.unshift(...messages.map((message) => message.id));
      if (!more) break;
      const first = messages[0]!;
      url = `/api/v1/me/chat?limit=1&q=${encodeURIComponent("хозмаркет")}&beforeAt=${encodeURIComponent(first.at)}&beforeN=${first.n}`;
    }
    expect(new Set(seen)).toEqual(new Set(wanted));
    expect(seen).toHaveLength(wanted.length);
    const count = async (q: string) => (await get(admin.cookie, `/api/v1/me/chat?q=${encodeURIComponent(q)}`)).json().messages.length;
    expect(await count("100% скидка_2")).toBe(6);
    expect(await count("100_ скидка")).toBe(0);
    expect(await count("хоз%скидка")).toBe(0);
    for (const row of rows) await env.ctx.db.delete(smsMessages).where(eq(smsMessages.id, row.id));
  });

  it("кнопка помощника: по умолчанию запись с первого нажатия, можно выключить", async () => {
    expect((await get(admin.cookie, "/api/v1/me/settings")).json().voiceOnOpen).toBe(true);
    const res = await call(env.app, { method: "PATCH", url: "/api/v1/me/settings", body: { voiceOnOpen: false }, cookie: admin.cookie });
    expect(res.json().voiceOnOpen).toBe(false);
  });
});
