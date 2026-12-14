// Переписка в аккаунте: сообщения сервера на экране, ответы по SMS,
// склейка с устройством, порядок, поиск в демо и сообщение для сервера.
import { describe, expect, it } from "vitest";
import type { ApiChatMessage } from "./api";
import { atOf, bodyOf, foldSms, fromRow, isRefusal, mergeRows, openQuestion, rangeIso, searchLocal, sortChat, NO_SEARCH } from "./chat";
import type { ChatMessage } from "./data";

let n = 0;
const row = (id: string, who: ApiChatMessage["who"], at: string, body: Record<string, unknown>, smsId: number | null = null): ApiChatMessage => ({
  id,
  who,
  at,
  n: ++n,
  rev: n,
  smsId,
  body,
});
const sms = (id: number, status: string, extra: Record<string, unknown> = {}) =>
  row(`sms-${id}-${status}`, "bot", "2026-12-02T09:15:00.000Z", { sms: { status, reason: null, reply: null, operationId: null, ...extra } }, id);

describe("переписка в аккаунте", () => {
  it("SMS и ответ по ней: записал, вопрос, почему не записал, ждет разбора", () => {
    const bubble = fromRow(row("sms-1", "sms", "2026-12-02T09:15:00.000Z", { sender: "900", text: "Покупка 250р" }, 1));
    expect(bubble).toMatchObject({ id: "sms-1", who: "sms", sender: "900", text: "Покупка 250р", at: "2026-12-02T09:15:00.000Z" });
    expect(bubble.date).toMatch(/^2026-12-0[12]$/);
    expect(bubble.time).toMatch(/\d{1,2}:15/);
    const recorded = fromRow(
      sms(1, "recorded", {
        operationId: "op1",
        reply: { kind: "record", title: "Записал расход из SMS", facts: [["Сумма", "−250 ₽", "minus"]], actionId: "a1", undo: true },
      }),
    );
    expect(recorded).toMatchObject({ who: "bot", title: "Записал расход из SMS", entryId: "op1", action: { id: "a1", kind: "undo" } });
    expect(fromRow(sms(2, "asked", { reply: { kind: "ask", text: "С какой карты?" } })).text).toBe("С какой карты?");
    expect(fromRow(sms(3, "unparsed", { reason: "no_key" })).text).toContain("нет ключа ИИ");
    expect(fromRow(sms(4, "skipped", { reason: "code" })).text).toContain("код");
    expect(fromRow(sms(5, "skipped", { reason: "none", reply: { kind: "text", text: "Это остаток — записывать нечего" } })).text).toBe(
      "Это остаток — записывать нечего",
    );
    // Ответ, у которого на устройстве нажали «Отменить», — уже сообщение экрана
    const undone = fromRow(row("sms-1-recorded", "bot", "2026-12-02T09:15:00.000Z", { title: "Записал", action: { id: "a1", kind: "undo", state: "undone" } }, 1));
    expect(undone.action?.state).toBe("undone");
  });

  it("вопрос об операции: кнопки отвечают по черновику, запись помнит, что запомнила", () => {
    const card = { status: "ask", options: [{ label: "Кафе", item: "cafe" }, { label: "Другая статья…", pick: "expense", value: "KEBAB" }] };
    const question = fromRow(sms(7, "asked", { reply: { kind: "ask", text: "KEBAB вижу впервые.", actionId: "q1", card } }));
    expect(question).toMatchObject({ action: { id: "q1", kind: "ask" }, card });
    expect(openQuestion([question])).toBe(question);
    expect(openQuestion([{ ...question, action: { id: "q1", kind: "ask", state: "done" } }])).toBeUndefined();
    const reply = { kind: "record", title: "Записал расход из SMS", actionId: "u1", undo: true, card: { status: "recorded", learned: ["m1"] } };
    expect(fromRow(sms(7, "recorded", { operationId: "op7", reply })).card).toEqual({ status: "recorded", op: "op7", learned: ["m1"] });
  });

  it("сообщение для сервера — без id, даты и времени; старое получает момент из даты и времени", () => {
    const old: ChatMessage = { id: "m1", who: "me", date: "2026-12-01", time: "16:27", text: "Кофе 250", voice: "0:03" };
    expect(bodyOf(old)).toEqual({ text: "Кофе 250", voice: "0:03" });
    const at = new Date(atOf(old));
    expect([at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes()]).toEqual([2026, 11, 1, 16, 27]);
    expect(new Date(atOf({ ...old, time: "4:27 PM" })).getHours()).toBe(16);
    expect(atOf({ ...old, at: "2026-12-01T10:00:00.000Z" })).toBe("2026-12-01T10:00:00.000Z");
    // Большой список найденных операций укорачивается до 32 КБ
    const rows = Array.from({ length: 2000 }, (_, index) => ({ id: `r${index}`, date: "2026-12-01", title: "Продукты", sub: "Карта", amount: "−1 000 ₽" }));
    const body = bodyOf({ ...old, who: "bot", rows });
    expect(JSON.stringify(body).length).toBeLessThanOrEqual(30_000);
    expect((body.rows as unknown[]).length).toBeGreaterThan(100);
  });

  it("склейка: новое с сервера по времени, свои неотправленные не заменяются", () => {
    const mine: ChatMessage = { id: "m2", who: "me", date: "2026-12-02", time: "12:00", at: "2026-12-02T12:00:00.000Z", text: "черновик" };
    const chat: ChatMessage[] = [mine];
    const merged = mergeRows(
      chat,
      [
        row("m2", "me", "2026-12-02T12:00:00.000Z", { text: "с сервера" }),
        row("sms-7", "sms", "2026-12-02T09:00:00.000Z", { sender: "900", text: "Покупка" }, 7),
        row("sms-7-skipped", "bot", "2026-12-02T09:00:00.000Z", { sms: { status: "skipped", reason: "decline" } }, 7),
      ],
      new Set(["m2"]),
    );
    expect(merged.map((message) => message.id)).toEqual(["sms-7", "sms-7-skipped", "m2"]);
    expect(merged[2]).toBe(mine);
    expect(mergeRows(chat, [], new Set())).toBe(chat);
    // Без номера сервера — после записанных той же минуты
    const sorted = sortChat([
      { ...mine, id: "local" , n: undefined },
      { ...mine, id: "server", n: 3 },
    ]);
    expect(sorted.map((message) => message.id)).toEqual(["server", "local"]);
  });

  it("поиск в демо: без регистра и пробелов в суммах, SMS вместе с ответом, вид и период", () => {
    const chat: ChatMessage[] = [
      { id: "m1", who: "me", date: "2026-11-30", time: "10:00", text: "Сколько ушло на кафе?" },
      { id: "b1", who: "bot", date: "2026-11-30", time: "10:00", title: "Кафе, ноябрь", facts: [["Потрачено", "4 200 ₽"]] },
      { id: "sms-1", who: "sms", date: "2026-12-01", time: "12:40", sender: "PEREKRESTOK", text: "Покупка 1 860р" },
      { id: "sms-1-recorded", who: "bot", date: "2026-12-01", time: "12:40", title: "Записал расход из SMS", facts: [["Сумма", "−1 860 ₽"]] },
    ];
    const ids = (search: Partial<typeof NO_SEARCH>) => searchLocal(chat, { ...NO_SEARCH, ...search }).map((message) => message.id);
    expect(ids({ q: "КАФЕ" })).toEqual(["m1", "b1"]);
    expect(ids({ q: "4200" })).toEqual(["b1"]);
    expect(ids({ q: "perekrestok" })).toEqual(["sms-1", "sms-1-recorded"]);
    expect(ids({ q: "записал" })).toEqual(["sms-1", "sms-1-recorded"]);
    expect(ids({ kind: "sms" })).toEqual(["sms-1", "sms-1-recorded"]);
    expect(ids({ kind: "bot" })).toEqual(["b1"]);
    expect(ids({ kind: "me" })).toEqual(["m1"]);
    expect(ids({ range: ["2026-12-01", "2026-12-01"] })).toEqual(["sms-1", "sms-1-recorded"]);
    expect(ids({ q: "кафе", range: ["2026-12-01", "2026-12-31"] })).toEqual([]);
    // Демо: «sms-demo-1» и «sms-demo-2» — разные SMS
    const demo: ChatMessage[] = [
      { id: "sms-demo-1", who: "sms", date: "2026-12-01", time: "12:40", sender: "900", text: "Покупка PEREKRESTOK" },
      { id: "sms-demo-1-recorded", who: "bot", date: "2026-12-01", time: "12:40", title: "Записал" },
      { id: "sms-demo-2", who: "sms", date: "2026-12-01", time: "13:05", sender: "900", text: "Код" },
      { id: "sms-demo-2-skipped", who: "bot", date: "2026-12-01", time: "13:05", text: "Не записал" },
    ];
    expect(searchLocal(demo, { ...NO_SEARCH, q: "perekrestok" }).map((message) => message.id)).toEqual(["sms-demo-1", "sms-demo-1-recorded"]);
  });

  it("SMS и ответ — одна карточка; из двух прежних ответов виден последний, отмененный — если запись отменили", () => {
    const at = { date: "2026-12-01", time: "12:40" };
    const sms = (id: string): ChatMessage => ({ id, who: "sms", ...at, text: "Покупка" });
    const bot = (id: string, rest: Partial<ChatMessage> = {}): ChatMessage => ({ id, who: "bot", ...at, ...rest });
    const fold = (list: ChatMessage[]) => foldSms(list).map((item) => [item.sms?.id ?? "", item.msg.id]);
    expect(fold([sms("sms-1"), bot("sms-1-asked"), bot("sms-1-recorded"), bot("b1"), sms("sms-12")])).toEqual([
      ["sms-1", "sms-1-recorded"],
      ["", "b1"],
      ["", "sms-12"],
    ]);
    const undone = bot("sms-1-asked", { action: { id: "a", kind: "undo", state: "undone" } });
    expect(fold([sms("sms-1"), undone, bot("sms-1-recorded")])).toEqual([["sms-1", "sms-1-asked"]]);
    // SMS на странице раньше: ответ виден сам, один
    expect(fold([bot("sms-1-asked"), bot("sms-1-recorded")])).toEqual([["", "sms-1-recorded"]]);
  });

  it("«Отмена» закрывает только вопрос помощника", () => {
    for (const text of ["Отмена", "отмена.", "Не записывать", "не надо", "Cancel", "Don't record"]) expect(isRefusal(text), text).toBe(true);
    for (const text of ["Отмени последнюю операцию", "отмена подписки 300", "не записывай кафе", "Зарплата"]) expect(isRefusal(text), text).toBe(false);
    const at = { date: "2026-12-01", time: "12:40" };
    const ask: ChatMessage = { id: "b1", who: "bot", ...at, card: { status: "ask" } };
    const me: ChatMessage = { id: "m1", who: "me", ...at, text: "Кофе" };
    expect(openQuestion([me, ask])).toBe(ask);
    expect(openQuestion([me, ask, me, { id: "b2", who: "bot", ...at, text: "Записал" }])).toBeUndefined();
  });

  it("период поиска для сервера: с начала первого дня до начала следующего за последним", () => {
    const { from, to } = rangeIso(["2026-12-01", "2026-12-31"]);
    expect(new Date(to).getTime() - new Date(from).getTime()).toBe(31 * 86_400_000);
    expect(new Date(from).getDate()).toBe(1);
  });
});
