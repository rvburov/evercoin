// Платеж по расписанию одной командой на настоящей PostgreSQL: повтор запроса,
// два устройства сразу, откат при сбое, будущая операция после остановки повтора.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, localNow, monthLater } from "@evercoin/domain";
import { adminSession, call, memberSession, setup, type Call, type TestEnv } from "./helpers.js";

let env: TestEnv;
let cookie: string;
let book = "";
const ids: Record<string, string> = {};
const TZ = "Europe/Moscow";

const m = (req: Omit<Call, "cookie">) => call(env.app, { ...req, cookie });
const url = (path: string) => `/api/v1/books/${book}${path}`;
const today = () => localNow(TZ).date;
const part = (body: Record<string, unknown> = {}) => ({
  id: randomUUID(), sourceId: ids.card, targetId: ids.food, amount: 10_000, date: today(), ...body,
});
const settle = (target: { kind: string; id: string; date: string }, operations: unknown[]) =>
  m({ url: url("/settlements"), body: { target, operations } });
const ops = async () => (await m({ method: "GET", url: url("/operations?limit=1000") })).json().operations as { id: string }[];
const add = async (path: string, body: Record<string, unknown>) => {
  const res = await m({ url: url(path), body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
};
const reminder = () =>
  add("/repeats", { sourceId: ids.card, targetId: ids.food, amount: 10_000, date: today(), mode: "reminder", unit: "month", every: 1 });

beforeAll(async () => {
  env = await setup();
  const admin = await adminSession(env);
  cookie = (await memberSession(env, admin.cookie, "maria")).cookie;
  book = (await m({ method: "GET", url: "/api/v1/books" })).json()[0].id;
  ids.card = await add("/items", { kind: "account", name: "Карта", icon: "card", opening: 100_000_000 });
  ids.food = await add("/items", { kind: "expense", name: "Продукты", icon: "cart" });
});
afterAll(() => env.close());

describe("платеж одной командой", () => {
  it("тот же запрос пять раз сразу — один платеж", async () => {
    const target = { kind: "repeat", id: await reminder(), date: today() };
    const before = (await ops()).length;
    const same = part();
    const sent = await Promise.all(Array.from({ length: 5 }, () => settle(target, [same])));
    expect(sent.map((res) => res.statusCode)).toEqual([204, 204, 204, 204, 204]);
    expect(await ops()).toHaveLength(before + 1);
  });

  it("два устройства оплатили одну дату — записан один платеж, второму 409", async () => {
    const target = { kind: "repeat", id: await reminder(), date: today() };
    const before = (await ops()).length;
    const sent = await Promise.all([settle(target, [part()]), settle(target, [part()])]);
    expect(sent.map((res) => res.statusCode).sort()).toEqual([204, 409]);
    expect(await ops()).toHaveLength(before + 1);
  });

  it("сбой второй части откатывает первую и отметку даты", async () => {
    const start = monthLater(today(), -1);
    const loan = await add("/items", {
      kind: "account", name: "Кредит", icon: "bank", accountType: "loan", opening: -50_000_000,
      terms: { view: "bank-loan", sum: 50_000_000, start, method: "annuity" },
      interest: { rate: 1800, day: Number(today().slice(8)), until: monthLater(start, 12), payFromId: ids.card, payment: 4_584_000, mode: "reminder" },
    });
    const last = async () =>
      (await m({ method: "GET", url: url("/items") })).json().find((row: { id: string }) => row.id === loan).interest.last;
    const before = { count: (await ops()).length, last: await last() };
    const target = { kind: "interest", id: loan, date: today() };
    const interest = part({ forId: loan });
    expect((await settle(target, [interest, part({ targetId: randomUUID() })])).statusCode).toBeGreaterThanOrEqual(400);
    expect({ count: (await ops()).length, last: await last() }).toEqual(before);

    const both = [interest, part({ targetId: loan, amount: 4_000_000 })];
    expect((await settle(target, both)).statusCode).toBe(204);
    expect((await settle(target, both)).statusCode).toBe(204);
    expect({ count: (await ops()).length, last: await last() }).toEqual({ count: before.count + 2, last: today() });
  });
});

describe("«Записать сейчас» у будущей операции", () => {
  const date = () => addDays(today(), 10);
  const repeat = { unit: "month", every: 1 };

  it("повтор остановили — операция записывается, будущая уходит", async () => {
    const id = await add("/operations", part({ date: date(), repeat }));
    expect((await m({ method: "PATCH", url: url(`/operations/${id}`), body: { repeat: null } })).json().repeat).toBeNull();
    const now = part();
    const res = await settle({ kind: "future", id, date: date() }, [now]);
    expect(res.statusCode, res.body).toBe(204);
    const left = (await ops()).map((row) => row.id);
    expect(left).toContain(now.id);
    expect(left).not.toContain(id);
  });

  it("повтор действует — дату ведет он, отдельно операция не записывается", async () => {
    const id = await add("/operations", part({ date: date(), repeat }));
    const res = await settle({ kind: "future", id, date: date() }, [part()]);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("ledger.changed");
    expect((await ops()).map((row) => row.id)).toContain(id);
  });
});
