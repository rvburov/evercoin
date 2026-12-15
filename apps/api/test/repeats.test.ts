// Повторы: правило из операции, «Следующие», worker создает операции в свое время
// в поясе книги, без дублей; правка шаблона, остановка, «Все повторы».
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, localNow } from "@evercoin/domain";
import { eq } from "drizzle-orm";
import { items, notifications } from "../src/db/schema.js";
import { runDueReminders, runDueRepeats } from "../src/modules/ledger/repeats.js";
import { adminSession, call, memberSession, setup, type Call, type TestEnv } from "./helpers.js";

let env: TestEnv;
let cookie: string;
let book = "";
const ids: Record<string, string> = {};
const TZ = "Europe/Moscow";

beforeAll(async () => {
  env = await setup();
  const admin = await adminSession(env);
  cookie = (await memberSession(env, admin.cookie, "maria")).cookie;
  book = (await call(env.app, { method: "GET", url: "/api/v1/books", cookie })).json()[0].id;
  for (const [key, body] of Object.entries({
    salary: { kind: "income", name: "Зарплата", icon: "money" },
    card: { kind: "account", name: "Карта", icon: "card" },
    home: { kind: "expense", name: "ЖКХ", icon: "home" },
    gym: { kind: "expense", name: "Спорт", icon: "sport" },
  })) {
    ids[key] = (await m({ url: url("/items"), body })).json().id;
  }
  ids.tag = (await m({ url: url("/tags"), body: { name: "Обязательное" } })).json().id;
});
afterAll(() => env.close());

const m = (req: Omit<Call, "cookie">) => call(env.app, { ...req, cookie });
const url = (path: string) => `/api/v1/books/${book}${path}`;
const today = () => localNow(TZ).date;
// Момент, когда в Москве наступает день date и время time (Москва — UTC+3 без перехода)
const moscow = (date: string, time: string) => new Date(`${date}T${time}:00+03:00`);
const ofRule = async (ruleId: string) =>
  (await m({ method: "GET", url: url("/operations?limit=1000") })).json().operations.filter(
    (row: { repeatRuleId: string | null }) => row.repeatRuleId === ruleId,
  );

describe("повторы", () => {
  it("операция с повтором: правило, три ближайшие даты, время из настроек", async () => {
    await m({ method: "PATCH", url: "/api/v1/me/settings", body: { repeatTime: "08:15" } });
    const res = await m({
      url: url("/operations"),
      body: {
        sourceId: ids.card,
        targetId: ids.home,
        amount: 750_000,
        date: today(),
        note: "Квартплата",
        tagIds: [ids.tag],
        repeat: { unit: "day", every: 1 },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const { repeat } = res.json();
    expect(repeat).toMatchObject({ unit: "day", every: 1, time: "08:15", kind: "expense", startDate: today() });
    expect(repeat.next).toEqual([addDays(today(), 1), addDays(today(), 2), addDays(today(), 3)]);
    expect(res.json().repeatRuleId).toBe(repeat.id);
    ids.daily = repeat.id;
    ids.base = res.json().id;
  });

  it("worker: до времени — ничего, после — операция; повторный запуск без дублей", async () => {
    const tomorrow = addDays(today(), 1);
    const rev = async () => (await m({ method: "GET", url: "/api/v1/books" })).json()[0].rev;
    const before = await rev();
    expect(await runDueRepeats(env.ctx, moscow(tomorrow, "08:14"))).toBe(0);
    // Время не пришло — книга не менялась, устройствам нечего забирать
    expect(await rev()).toBe(before);
    expect(await runDueRepeats(env.ctx, moscow(tomorrow, "08:15"))).toBe(1);
    expect(await runDueRepeats(env.ctx, moscow(tomorrow, "23:59"))).toBe(0);
    const made = await ofRule(ids.daily);
    const generated = made.filter((row: { origin: string }) => row.origin === "repeat");
    expect(generated).toHaveLength(1);
    expect(generated[0]).toMatchObject({ date: tomorrow, amount: 750_000, note: "Квартплата", tagIds: [ids.tag] });
  });

  it("пропущенные дни создаются догоняя, «Повторять до» останавливает", async () => {
    // Сервер «не работал» 3 дня
    expect(await runDueRepeats(env.ctx, moscow(addDays(today(), 4), "09:00"))).toBe(3);
    const res = await m({ method: "PATCH", url: url(`/repeats/${ids.daily}`), body: { until: addDays(today(), 5) } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().next).toEqual([addDays(today(), 1), addDays(today(), 2), addDays(today(), 3)]);
    // Даты пересчитаны от сегодня, но операции на них уже есть — дублей нет
    expect(await runDueRepeats(env.ctx, moscow(addDays(today(), 10), "09:00"))).toBe(1);
    const list = (await m({ method: "GET", url: url("/repeats") })).json();
    expect(list.find((row: { id: string }) => row.id === ids.daily)).toMatchObject({ nextDate: null, next: [] });
    expect((await ofRule(ids.daily)).filter((row: { origin: string }) => row.origin === "repeat")).toHaveLength(5);
  });

  it("правка операции, начавшей повтор, меняет шаблон; операции повтора — нет", async () => {
    const rule = await m({
      url: url("/operations"),
      body: {
        sourceId: ids.salary,
        targetId: ids.card,
        amount: 6_000_000,
        date: today(),
        repeat: { unit: "month", every: 1 },
      },
    });
    const { id: opId, repeat } = rule.json();
    expect(repeat.kind).toBe("income");
    const edited = await m({ method: "PATCH", url: url(`/operations/${opId}`), body: { amount: 6_500_000 } });
    expect(edited.json().repeat).toMatchObject({ id: repeat.id, amount: 6_500_000 });
    expect(await runDueRepeats(env.ctx, moscow(repeat.nextDate, "09:00"))).toBeGreaterThanOrEqual(1);
    const made = (await ofRule(repeat.id)).find((row: { origin: string }) => row.origin === "repeat");
    expect(made.amount).toBe(6_500_000);
    const own = await m({ method: "PATCH", url: url(`/operations/${made.id}`), body: { amount: 1 } });
    expect(own.json()).toMatchObject({ amount: 1, repeat: null });
    const still = (await m({ method: "GET", url: url(`/operations/${opId}`) })).json();
    expect(still.repeat.amount).toBe(6_500_000);

    // «Только эту» у начальной операции: шаблон прежний
    const one = await m({ method: "PATCH", url: url(`/operations/${opId}`), body: { amount: 7_000_000, scope: "one" } });
    expect(one.json()).toMatchObject({ amount: 7_000_000, repeat: { id: repeat.id, amount: 6_500_000 } });
    // «Эту и следующие» у операции повтора: шаблон новый, расписание прежнее
    const following = await m({
      method: "PATCH",
      url: url(`/operations/${made.id}`),
      body: { amount: 6_800_000, targetId: ids.card, scope: "following" },
    });
    expect(following.json().amount).toBe(6_800_000);
    const rules = (await m({ method: "GET", url: url("/repeats") })).json();
    expect(rules.find((row: { id: string }) => row.id === repeat.id)).toMatchObject({
      amount: 6_800_000,
      nextDate: repeat.next[1],
    });
    // Разовая сумма «Только эту», затем «Эту и следующие» только заметки:
    // в шаблон уходит заметка, сумма повтора прежняя
    await m({ method: "PATCH", url: url(`/operations/${made.id}`), body: { amount: 1_100, scope: "one" } });
    const noted = await m({
      method: "PATCH",
      url: url(`/operations/${made.id}`),
      body: { note: "Премия", scope: "following" },
    });
    expect(noted.json()).toMatchObject({ amount: 1_100, note: "Премия" });
    const after = (await m({ method: "GET", url: url("/repeats") })).json();
    expect(after.find((row: { id: string }) => row.id === repeat.id)).toMatchObject({ amount: 6_800_000, note: "Премия" });
    // То же у начальной операции: разошлась суммой, правка заметки сумму повтора не трогает
    await m({ method: "PATCH", url: url(`/operations/${opId}`), body: { note: "Оклад", scope: "following" } });
    const start = (await m({ method: "GET", url: url(`/operations/${opId}`) })).json();
    expect(start).toMatchObject({ amount: 7_000_000, repeat: { amount: 6_800_000, note: "Оклад" } });

    // repeat: null — повтор остановлен, прошлые операции остаются
    const stopped = await m({ method: "PATCH", url: url(`/operations/${opId}`), body: { repeat: null } });
    expect(stopped.json().repeat).toBeNull();
    expect((await ofRule(repeat.id)).length).toBeGreaterThanOrEqual(2);
    expect((await m({ method: "GET", url: url("/repeats") })).json().map((row: { id: string }) => row.id)).not.toContain(
      repeat.id,
    );
  });

  it("по неделям: дни недели; удаление повтора", async () => {
    const res = await m({
      url: url("/operations"),
      body: {
        sourceId: ids.card,
        targetId: ids.gym,
        amount: 100_000,
        date: today(),
        repeat: { unit: "week", every: 1, days: [1, 3, 5], time: "07:00" },
      },
    });
    const { repeat } = res.json();
    expect(repeat.days).toEqual([1, 3, 5]);
    expect(repeat.next).toHaveLength(3);
    for (const date of repeat.next) expect([1, 3, 5]).toContain(new Date(`${date}T12:00:00Z`).getUTCDay() || 7);
    expect((await m({ method: "DELETE", url: url(`/repeats/${repeat.id}`) })).statusCode).toBe(204);
    expect(await runDueRepeats(env.ctx, moscow(addDays(today(), 30), "09:00"))).toBe(0);
    expect((await m({ method: "DELETE", url: url(`/repeats/${repeat.id}`) })).statusCode).toBe(404);
  });

  it("неверный повтор не принимается", async () => {
    const base = { sourceId: ids.card, targetId: ids.gym, amount: 1, date: today() };
    for (const repeat of [
      { unit: "day", every: 0 },
      { unit: "week", every: 1, days: [8] },
      { unit: "hour", every: 1 },
      { unit: "day", every: 1, time: "9:00" },
    ]) {
      expect((await m({ url: url("/operations"), body: { ...base, repeat } })).statusCode).toBe(400);
    }
    const until = await m({ url: url("/operations"), body: { ...base, repeat: { unit: "day", every: 1, until: "2000-01-01" } } });
    expect(until.json().error).toBe("ledger.repeat_until");
  });

  it("повтор сохраняется после архивации статьи расходов", async () => {
    const extra = (await m({ url: url("/items"), body: { kind: "expense", name: "Временное", icon: "star" } })).json();
    const res = await m({
      url: url("/operations"),
      body: { sourceId: ids.card, targetId: extra.id, amount: 5, date: today(), repeat: { unit: "day", every: 1 } },
    });
    const ruleId = res.json().repeat.id;
    // Строка с операцией уходит в архив, но повтор по ней продолжается
    expect((await m({ method: "DELETE", url: url(`/items/${extra.id}`) })).json().result).toBe("archived");
    expect(await runDueRepeats(env.ctx, moscow(addDays(today(), 1), "09:00"))).toBeGreaterThanOrEqual(1);
    expect((await ofRule(ruleId)).length).toBe(2);
  });

  it("архивный счет из прежних данных останавливает повтор", async () => {
    const account = (await m({ url: url("/items"), body: { kind: "account", name: "Старый счет", icon: "card" } })).json();
    const res = await m({
      url: url("/operations"),
      body: { sourceId: account.id, targetId: ids.gym, amount: 5, date: today(), repeat: { unit: "day", every: 1 } },
    });
    expect(res.statusCode, res.body).toBe(201);
    const ruleId = res.json().repeat.id;
    await env.ctx.db.update(items).set({ archived: true }).where(eq(items.id, account.id));
    await runDueRepeats(env.ctx, moscow(addDays(today(), 1), "09:00"));
    expect(await ofRule(ruleId)).toHaveLength(1);
    const rules = (await m({ method: "GET", url: url("/repeats") })).json();
    expect(rules.find((rule: { id: string }) => rule.id === ruleId)).toMatchObject({ nextDate: null });
  });
});

describe("запланировано", () => {
  const plan = (body: Record<string, unknown>) => m({ url: url("/repeats"), body });
  const list = async () => (await m({ method: "GET", url: url("/repeats") })).json() as Record<string, unknown>[];
  const find = async (id: string) => (await list()).find((row) => row.id === id);
  const ops = async () => (await m({ method: "GET", url: url("/operations?limit=1000") })).json().operations as Record<string, unknown>[];
  const queued = async (key: string) =>
    (await env.ctx.db.select().from(notifications)).filter((row) => row.key.startsWith(key));
  const monthly = { unit: "month", every: 1, time: "09:00" };

  it("операция на потом: в ленте нет, в свой день записывается; первая дата — она сама", async () => {
    const date = addDays(today(), 5);
    const id = "00000000-0000-4000-8000-0000000000a1";
    const body = { id, sourceId: ids.card, targetId: ids.gym, amount: 250_000, date, note: "Абонемент", ...monthly };
    const res = await plan(body);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ id, mode: "operation", before: 0, startDate: date, nextDate: date, anchor: date });
    expect((await plan(body)).statusCode).toBe(200);
    expect(await ofRule(id)).toHaveLength(0);
    await runDueRepeats(env.ctx, moscow(date, "08:59"));
    expect(await ofRule(id)).toHaveLength(0);
    await runDueRepeats(env.ctx, moscow(date, "09:00"));
    expect(await ofRule(id)).toMatchObject([{ date, amount: 250_000, note: "Абонемент", origin: "repeat" }]);
    expect((await find(id))!.nextDate).not.toBe(date);
    await m({ method: "DELETE", url: url(`/repeats/${id}`) });
    expect(await ofRule(id)).toHaveLength(1);
  });

  it("один раз: после записи — обычная операция, в списке ее больше нет", async () => {
    const date = addDays(today(), 2);
    const { id } = (await plan({ sourceId: ids.card, targetId: ids.gym, amount: 111_100, date, unit: "once", every: 1, time: "09:00" })).json();
    await runDueRepeats(env.ctx, moscow(date, "09:01"));
    expect((await ops()).filter((op) => op.amount === 111_100)).toMatchObject([{ date, origin: "manual", repeatRuleId: null }]);
    expect(await find(id)).toBeUndefined();
    expect((await queued(`repeat:${id}`)).concat(await queued("repeat:")).some((row) => row.title === "Записано: Спорт")).toBe(true);
  });

  it("правка меняет только будущее: новых операций нет, дата и режим — новые", async () => {
    const date = addDays(today(), 4);
    const { id } = (await plan({ sourceId: ids.card, targetId: ids.home, amount: 320_000, date, ...monthly })).json();
    const before = (await ops()).length;
    const later = addDays(today(), 9);
    const res = await m({ method: "PATCH", url: url(`/repeats/${id}`), body: { date: later, mode: "reminder", before: 1, targetId: ids.gym } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ nextDate: later, anchor: later, mode: "reminder", before: 1, targetId: ids.gym });
    expect(await ops()).toHaveLength(before);
    await m({ method: "DELETE", url: url(`/repeats/${id}`) });
  });

  it("будущая операция с повтором: новая дата из «Запланировано» переносит ее в правило", async () => {
    const res = await m({
      url: url("/operations"),
      body: { sourceId: ids.card, targetId: ids.gym, amount: 300_000, date: addDays(today(), 9), repeat: monthly },
    });
    const { repeat } = res.json();
    const date = addDays(today(), 12);
    const moved = await m({ method: "PATCH", url: url(`/repeats/${repeat.id}`), body: { date } });
    expect(moved.json()).toMatchObject({ nextDate: date, startDate: date });
    expect(await ofRule(repeat.id)).toHaveLength(0);
    await m({ method: "DELETE", url: url(`/repeats/${repeat.id}`) });
  });

  it("напоминание: одно уведомление заранее, денег не меняет, «Записать» ведет к следующей дате", async () => {
    const date = addDays(today(), 1);
    const res = await plan({ sourceId: ids.card, targetId: ids.home, amount: 0, date, note: "Счетчики", mode: "reminder", before: 1, ...monthly });
    expect(res.statusCode, res.body).toBe(201);
    const { id } = res.json();
    const count = (await ops()).length;
    await runDueRepeats(env.ctx, moscow(addDays(date, 1), "12:00"));
    expect(await ops()).toHaveLength(count);
    const at = moscow(addDays(date, -1), "09:00");
    await runDueReminders(env.ctx, new Date(at.getTime() - 60_000));
    expect(await queued(`reminder:${id}`)).toHaveLength(0);
    await runDueReminders(env.ctx, at);
    await runDueReminders(env.ctx, moscow(date, "12:00"));
    const [push, ...more] = await queued(`reminder:${id}`);
    expect(more).toHaveLength(0);
    expect(push).toMatchObject({ kind: "repeat", title: "Напоминание: Счетчики" });
    expect(push!.body).toContain("Карта");
    expect((await find(id))!.nextDate).toBe(date);

    const done = (day: string) => m({ url: url(`/repeats/${id}/done`), body: { date: day } });
    const next = (await done(date)).json().nextDate;
    expect(next > date).toBe(true);
    // Второе устройство отметило ту же дату — ничего не меняется
    expect((await done(date)).json().nextDate).toBe(next);
    await m({ method: "DELETE", url: url(`/repeats/${id}`) });
  });

  it("платеж уже записан — напоминание закрывается само; чужая сумма его не трогает", async () => {
    const date = addDays(today(), 1);
    const { id } = (await plan({ sourceId: ids.card, targetId: ids.home, amount: 500_000, date, mode: "reminder", ...monthly })).json();
    const pay = (amount: number) => m({ url: url("/operations"), body: { sourceId: ids.card, targetId: ids.home, amount, date: today() } });
    await pay(200_000);
    expect((await find(id))!.nextDate).toBe(date);
    await pay(512_000);
    expect((await find(id))!.nextDate).not.toBe(date);
    await m({ method: "DELETE", url: url(`/repeats/${id}`) });
  });

  it("операция без суммы и задним числом не планируется", async () => {
    const body = { sourceId: ids.card, targetId: ids.home, date: addDays(today(), 3), ...monthly };
    expect((await plan({ ...body, amount: 0 })).statusCode).toBe(400);
    const past = await plan({ ...body, amount: 100, date: addDays(today(), -3) });
    expect(past.statusCode).toBe(400);
    expect(past.json().error).toBe("ledger.plan_past");
  });

  it("будущая операция не входит в остатки и итоги, пока не наступит ее день", async () => {
    const path = url(`/summary?month=${today().slice(0, 7)}`);
    const before = (await m({ method: "GET", url: path })).json();
    const op = await m({ url: url("/operations"), body: { sourceId: ids.card, targetId: ids.home, amount: 777_700, date: addDays(today(), 1) } });
    const after = (await m({ method: "GET", url: path })).json();
    expect({ ...after, rev: 0 }).toEqual({ ...before, rev: 0 });
    await m({ method: "DELETE", url: url(`/operations/${op.json().id}`) });
  });
});
