// Проценты по счетам: тип и ставка в счете, проверки, worker начисляет раз
// в месяц только вперед — вклад доходом «Проценты» на счет для процентов,
// кредит расходом «Проценты по кредиту» со счета кредита; статья процентов
// одна на книгу и не удаляется, пока у счета есть ставка.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accrualDates, addDays, interestFor, localNow, splitPayment } from "@evercoin/domain";
import { eq } from "drizzle-orm";
import { items as itemRows, notifications } from "../src/db/schema.js";
import { runDueInterest } from "../src/modules/ledger/interest.js";
import { accountRest } from "../src/modules/ledger/items.js";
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
    card: { kind: "account", name: "Карта", icon: "card", accountType: "current", opening: 5_000_000 },
    dollars: { kind: "account", name: "Доллары", icon: "card", currency: "USD" },
    food: { kind: "expense", name: "Продукты", icon: "cart" },
  })) {
    const res = await m({ url: url("/items"), body });
    expect(res.statusCode, res.body).toBe(201);
    ids[key] = res.json().id;
  }
});
afterAll(() => env.close());

const m = (req: Omit<Call, "cookie">) => call(env.app, { ...req, cookie });
const url = (path: string) => `/api/v1/books/${book}${path}`;
const today = () => localNow(TZ).date;
const moscow = (date: string, time: string) => new Date(`${date}T${time}:00+03:00`);
const dayOf = (date: string) => Number(date.slice(8, 10));
// Первый день начисления после сегодняшнего
const firstAccrual = (day: number) => accrualDates(day, today(), addDays(today(), 70))[0]!;
const items = async () => (await m({ method: "GET", url: url("/items") })).json();
const interestOps = async () =>
  (await m({ method: "GET", url: url("/operations?limit=1000") }))
    .json()
    .operations.filter((op: { origin: string }) => op.origin === "interest");

describe("проценты по счетам", () => {
  it("ставка — только у вклада, вложений и кредита; счет для процентов — свой, той же валюты, не кредит", async () => {
    const bad = async (body: Record<string, unknown>) => (await m({ url: url("/items"), body })).statusCode;
    const rate = { rate: 1200, day: 10 };
    expect(await bad({ kind: "account", name: "Кошелек", icon: "wallet", accountType: "cash", interest: rate })).toBe(400);
    expect(await bad({ kind: "account", name: "Счет", icon: "card", interest: rate })).toBe(400);
    expect(await bad({ kind: "expense", name: "Кафе", icon: "cafe", interest: rate })).toBe(400);
    expect(await bad({ kind: "expense", name: "Кафе", icon: "cafe", accountType: "cash" })).toBe(400);
    expect(await bad({ kind: "account", name: "Вклад", icon: "piggy", accountType: "deposit", interest: { ...rate, rate: 0 } })).toBe(400);
    expect(await bad({ kind: "account", name: "Вклад", icon: "piggy", accountType: "deposit", interest: { ...rate, rate: 100_000 } })).toBe(400);
    expect(await bad({ kind: "account", name: "Вклад", icon: "piggy", accountType: "deposit", interest: { ...rate, day: 32 } })).toBe(400);
    expect(
      await bad({ kind: "account", name: "Вклад", icon: "piggy", accountType: "deposit", interest: { ...rate, payoutId: ids.dollars } }),
    ).toBe(400);
    expect(
      await bad({ kind: "account", name: "Кредит", icon: "bank", accountType: "loan", interest: { ...rate, payoutId: ids.card } }),
    ).toBe(400);
    // Статья процентов — доход или расход своей стороны
    expect(await bad({ kind: "account", name: "Счет", icon: "card", system: "interest" })).toBe(400);
    expect(await bad({ kind: "income", name: "Проценты", icon: "percent", system: "loan-interest" })).toBe(400);
  });

  it("вклад: проценты на карту после завершения дня начисления, с учетом его операций", async () => {
    const day = dayOf(today());
    const res = await m({
      url: url("/items"),
      body: {
        kind: "account",
        name: "Вклад",
        icon: "piggy",
        accountType: "deposit",
        opening: 30_000_000,
        interest: { rate: 1400, day, payoutId: ids.card },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({
      accountType: "deposit",
      interest: { rate: 1400, day, payoutId: ids.card, until: null, since: today(), last: null },
      system: null,
    });
    ids.deposit = res.json().id;

    // Только вперед: сегодня день начисления, но ставку задали сегодня
    const rev = async () => (await m({ method: "GET", url: "/api/v1/books" })).json()[0].rev;
    const before = await rev();
    expect(await runDueInterest(env.ctx, moscow(today(), "23:59"))).toBe(0);
    const date = firstAccrual(day);
    expect(await runDueInterest(env.ctx, moscow(addDays(date, -1), "23:59"))).toBe(0);
    // Ничего не начислено — книга не менялась, устройствам нечего забирать
    expect(await rev()).toBe(before);

    expect(await runDueInterest(env.ctx, moscow(date, "00:01"))).toBe(0);
    const depositMovement = { sourceId: ids.card, targetId: ids.deposit, amount: 1_000_000, date };
    const transfer = await m({ url: url("/operations"), body: depositMovement });
    expect(transfer.statusCode, transfer.body).toBe(201);
    expect(await runDueInterest(env.ctx, moscow(date, "23:59"))).toBe(0);
    expect(await runDueInterest(env.ctx, moscow(addDays(date, 1), "00:01"))).toBe(1);
    expect(await runDueInterest(env.ctx, moscow(addDays(date, 1), "23:59"))).toBe(0);
    // Статью «Проценты» сервер завел сам: устройство ее не прислало
    const tile = (await items()).find((item: { system: string | null }) => item.system === "interest");
    expect(tile).toMatchObject({ kind: "income", name: "Проценты", icon: "percent" });
    const expected = interestFor({ id: ids.deposit, opening: 30_000_000 }, [depositMovement], 1400, "asset", today(), date);
    expect(expected).toBeGreaterThan(0);
    const ops = await interestOps();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      kind: "income",
      sourceId: tile.id,
      targetId: ids.card,
      amount: expected,
      date,
      origin: "interest",
    });
    const deposit = (await items()).find((item: { id: string }) => item.id === ids.deposit);
    expect(deposit.interest).toMatchObject({ since: today(), last: date });
    ids.interest = tile.id;
  });

  it("правка ставки сохраняет начало и последнее начисление; удаленная операция не возвращается", async () => {
    const [op] = await interestOps();
    // Счета у процентов не меняются, сумма — можно
    const moved = await m({ method: "PATCH", url: url(`/operations/${op.id}`), body: { targetId: ids.deposit } });
    expect(moved.json().error).toBe("ledger.interest_locked");
    const fixed = await m({ method: "PATCH", url: url(`/operations/${op.id}`), body: { amount: op.amount + 1 } });
    expect(fixed.json()).toMatchObject({ origin: "interest", amount: op.amount + 1 });
    expect((await m({ method: "DELETE", url: url(`/operations/${op.id}`) })).statusCode).toBe(204);
    const res = await m({
      method: "PATCH",
      url: url(`/items/${ids.deposit}`),
      body: { interest: { rate: 1500, day: dayOf(today()), payoutId: ids.card } },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().interest).toMatchObject({ rate: 1500, since: today(), last: op.date });
    expect(await runDueInterest(env.ctx, moscow(op.date, "23:59"))).toBe(0);
    expect(await interestOps()).toHaveLength(0);
  });

  it("кредит: расход «Проценты по кредиту» со счета кредита, статья от устройства — одна на книгу", async () => {
    // Устройство заводит статью само, как в макете
    const tile = await m({
      url: url("/items"),
      body: { kind: "expense", name: "Проценты по кредиту", icon: "percent", system: "loan-interest" },
    });
    expect(tile.statusCode, tile.body).toBe(201);
    expect(tile.json().system).toBe("loan-interest");
    const twice = await m({
      url: url("/items"),
      body: { kind: "expense", name: "Еще проценты", icon: "percent", system: "loan-interest" },
    });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error).toBe("ledger.system_taken");

    const day = dayOf(addDays(today(), 3));
    const loan = await m({
      url: url("/items"),
      body: {
        kind: "account",
        name: "Кредит",
        icon: "bank",
        accountType: "loan",
        included: false,
        opening: -20_000_000,
        interest: { rate: 1800, day },
      },
    });
    expect(loan.statusCode, loan.body).toBe(201);
    expect(loan.json()).toMatchObject({ included: false, interest: { rate: 1800, payoutId: null } });
    ids.loan = loan.json().id;
    // Платеж по кредиту с карты — долг меньше
    const pay = await m({
      url: url("/operations"),
      body: { sourceId: ids.card, targetId: ids.loan, amount: 1_200_000, date: addDays(today(), 1) },
    });
    expect(pay.statusCode, pay.body).toBe(201);

    const date = firstAccrual(day);
    expect(await runDueInterest(env.ctx, moscow(addDays(date, 1), "00:01"))).toBeGreaterThanOrEqual(1);
    const op = (await interestOps()).find((row: { sourceId: string }) => row.sourceId === ids.loan);
    const expected = interestFor(
      { id: "l", opening: -20_000_000 },
      [{ sourceId: "c", targetId: "l", amount: 1_200_000, date: addDays(today(), 1) }],
      1800,
      "debt",
      today(),
      date,
    );
    expect(op).toMatchObject({ kind: "expense", targetId: tile.json().id, amount: expected, date });
    expect((await items()).filter((item: { system: string | null }) => item.system === "loan-interest")).toHaveLength(1);
    ids.loanInterest = tile.json().id;
  });

  it("статья процентов не удаляется, пока у счета есть ставка", async () => {
    const res = await m({ method: "DELETE", url: url(`/items/${ids.loanInterest}`) });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("ledger.interest_linked");
    const archive = await m({ method: "PATCH", url: url(`/items/${ids.loanInterest}`), body: { archived: true } });
    expect(archive.statusCode).toBe(409);
    // Ставку убрали — статью можно убрать: операции у нее есть, она в архиве
    const off = await m({ method: "PATCH", url: url(`/items/${ids.loan}`), body: { interest: null } });
    expect(off.json().interest).toBeNull();
    const removed = await m({ method: "DELETE", url: url(`/items/${ids.loanInterest}`) });
    expect(removed.json()).toMatchObject({ result: "archived" });
  });

  it("ставку задали снова — только вперед, статья возвращается из архива", async () => {
    const day = dayOf(today());
    const res = await m({ method: "PATCH", url: url(`/items/${ids.loan}`), body: { interest: { rate: 2000, day } } });
    expect(res.json().interest).toMatchObject({ rate: 2000, since: today(), last: null });
    const date = firstAccrual(day);
    const before = (await interestOps()).length;
    expect(await runDueInterest(env.ctx, moscow(addDays(date, 1), "00:01"))).toBeGreaterThanOrEqual(1);
    const ops = (await interestOps()).filter((row: { sourceId: string }) => row.sourceId === ids.loan);
    expect((await interestOps()).length).toBeGreaterThan(before);
    // Лента — от новых к старым
    expect(ops[0]).toMatchObject({ date, origin: "interest" });
    const tile = (await items()).find((item: { id: string }) => item.id === ids.loanInterest);
    expect(tile).toMatchObject({ archived: false });
  });

  it("тип без процентов снимает ставку, архив — тоже", async () => {
    const start = await m({ url: url("/items"), body: {
      kind: "account", name: "Кредит к закрытию", icon: "bank", accountType: "loan", opening: -1000,
      interest: { rate: 1800, day: 1 },
    } });
    expect(start.statusCode, start.body).toBe(201);
    const account = start.json().id;
    const res = await m({ method: "PATCH", url: url(`/items/${account}`), body: { accountType: "current" } });
    expect(res.json()).toMatchObject({ accountType: "current", interest: null });
    const back = await m({
      method: "PATCH",
      url: url(`/items/${account}`),
      body: { accountType: "loan", interest: { rate: 1800, day: 1 } },
    });
    expect(back.json().interest).toMatchObject({ rate: 1800 });
    // С долгом счет не удалить: баланс изменился бы без операции
    const full = await m({ method: "DELETE", url: url(`/items/${account}`) });
    expect(full.statusCode).toBe(409);
    expect(full.json().error).toBe("ledger.account_not_empty");
    const [row] = await env.ctx.db.select().from(itemRows).where(eq(itemRows.id, account));
    const debt = -(await accountRest(env.ctx.db, row!));
    expect(debt).toBeGreaterThan(0);
    const pay = await m({ url: url("/operations"), body: { sourceId: ids.card, targetId: account, amount: debt, date: today() } });
    expect(pay.statusCode, pay.body).toBe(201);
    const removed = await m({ method: "DELETE", url: url(`/items/${account}`) });
    expect(removed.json()).toMatchObject({ result: "archived", item: { interest: null } });
  });

  it("синхронизация отдает тип, ставку и статью; шаблон оставляет нужную статью", async () => {
    const delta = (await m({ method: "GET", url: url("/changes?since=0") })).json();
    expect(delta.items.find((item: { id: string }) => item.id === ids.deposit)).toMatchObject({
      accountType: "deposit",
      interest: { rate: 1500, payoutId: ids.card },
    });
    expect(delta.items.find((item: { id: string }) => item.id === ids.interest).system).toBe("interest");

    // Новая статья без операций: шаблон бы ее убрал, но у вклада ставка
    const own = await m({ method: "DELETE", url: url(`/items/${ids.interest}`) });
    expect(own.statusCode).toBe(409);
    const applied = await m({ url: url("/templates/base/apply") });
    expect(applied.statusCode, applied.body).toBe(200);
    expect(applied.json().map((item: { id: string }) => item.id)).toContain(ids.interest);
  });
});

describe("платеж по кредиту", () => {
  const make = async (body: Record<string, unknown>) => {
    const res = await m({ url: url("/items"), body });
    expect(res.statusCode, res.body).toBe(201);
    return res.json();
  };
  const loan = (name: string, interest: Record<string, unknown>) =>
    make({ kind: "account", name, icon: "bank", accountType: "loan", included: false, opening: -30_000_000, interest: { rate: 2400, day: dayOf(addDays(today(), 3)), ...interest } });
  const last = async (id: string) => (await items()).find((item: { id: string }) => item.id === id).interest;

  it("счет оплаты — свой, не кредит и той же валюты; статья — расход", async () => {
    const bad = async (interest: Record<string, unknown>) =>
      (
        await m({
          url: url("/items"),
          body: { kind: "account", name: "Новый кредит", icon: "bank", accountType: "loan", interest: { rate: 1000, day: 5, ...interest } },
        })
      ).statusCode;
    expect(await bad({ payFromId: ids.dollars })).toBe(400);
    expect(await bad({ payFromId: ids.food })).toBe(400);
    expect(await bad({ itemId: ids.card })).toBe(400);
  });

  it("операция: в сам день проценты — в свою статью, остальное — на кредит", async () => {
    const own = await make({ kind: "expense", name: "Кредит %", icon: "percent" });
    const created = await loan("Автокредит", { payFromId: ids.card, payment: 1_200_000, itemId: own.id });
    expect(created.interest).toMatchObject({ mode: "operation", payFromId: ids.card, payment: 1_200_000, itemId: own.id });
    const date = firstAccrual(created.interest.day);
    const mine = async () =>
      (await interestOps()).filter((op: { date: string; targetId: string }) => op.date === date && [own.id, created.id].includes(op.targetId));
    await runDueInterest(env.ctx, moscow(date, "08:59"));
    expect(await mine()).toHaveLength(0);
    await runDueInterest(env.ctx, moscow(date, "09:00"));
    await runDueInterest(env.ctx, moscow(date, "09:01"));
    const interest = interestFor({ id: "l", opening: -30_000_000 }, [], 2400, "debt", today(), date);
    const parts = splitPayment(1_200_000, interest, 30_000_000);
    expect(parts.interest + parts.principal).toBe(1_200_000);
    const made = await mine();
    expect(made).toHaveLength(2);
    expect(made).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "expense", sourceId: ids.card, targetId: own.id, amount: parts.interest }),
        expect.objectContaining({ kind: "transfer", sourceId: ids.card, targetId: created.id, amount: parts.principal }),
      ]),
    );
    // Старый клиент прислал только ставку — счет оплаты на месте
    const res = await m({ method: "PATCH", url: url(`/items/${created.id}`), body: { interest: { rate: 2500, day: created.interest.day } } });
    expect(res.json().interest).toMatchObject({ rate: 2500, payFromId: ids.card, payment: 1_200_000, itemId: own.id });
  });

  it("напоминание: операций нет, одно уведомление, «Записать» отмечает дату", async () => {
    const created = await loan("Ипотека", { mode: "reminder", payFromId: ids.card, payment: 2_000_000 });
    const date = firstAccrual(created.interest.day);
    const count = (await interestOps()).filter((op: { targetId: string }) => op.targetId === created.id).length;
    await runDueInterest(env.ctx, moscow(date, "09:00"));
    await runDueInterest(env.ctx, moscow(date, "15:00"));
    expect((await interestOps()).filter((op: { targetId: string }) => op.targetId === created.id)).toHaveLength(count);
    const pushes = (await env.ctx.db.select().from(notifications)).filter((row) => row.key === `interest:${created.id}:${date}`);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.title).toBe("Напоминание: Ипотека");
    expect((await last(created.id)).last).toBeNull();
    // Дата еще далеко — отмечать рано
    expect((await m({ url: url(`/items/${created.id}/interest/done`), body: { date: addDays(date, 92) } })).statusCode).toBe(400);
  });

  it("перевод на кредит рядом с днем платежа закрывает напоминание", async () => {
    const created = await loan("Рассрочка", { mode: "reminder", payFromId: ids.card, payment: 900_000 });
    const date = firstAccrual(created.interest.day);
    // Ставку задали сегодня: в счет идет платеж после этого дня
    await env.ctx.db.update(itemRows).set({ interestSince: addDays(today(), -5) }).where(eq(itemRows.id, created.id));
    await m({ url: url("/operations"), body: { sourceId: ids.card, targetId: created.id, amount: 600_000, date: today() } });
    expect((await last(created.id)).last).toBe(date);
  });
});
