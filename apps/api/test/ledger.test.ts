// Учет: книги, доходы, счета и расходы, планы, метки, операции, валюты, итоги,
// синхронизация, удаление в архив, шаблоны, экспорт и настройки.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, localNow } from "@evercoin/domain";
import { operationTags, operations } from "../src/db/schema.js";
import { adminSession, call, memberSession, setup, type Call, type TestEnv } from "./helpers.js";

let env: TestEnv;
let maria: string;
let olga: string;
let book = "";
const ids: Record<string, string> = {};

beforeAll(async () => {
  env = await setup();
  const admin = await adminSession(env);
  maria = (await memberSession(env, admin.cookie, "maria")).cookie;
  olga = (await memberSession(env, admin.cookie, "olga")).cookie;
});
afterAll(() => env.close());

const as = (cookie: string) => (req: Omit<Call, "cookie">) => call(env.app, { ...req, cookie });
const m = (req: Omit<Call, "cookie">) => as(maria)(req);
const url = (path: string) => `/api/v1/books/${book}${path}`;

async function item(key: string, body: Record<string, unknown>) {
  const res = await m({ url: url("/items"), body });
  expect(res.statusCode, res.body).toBe(201);
  ids[key] = res.json().id;
  return res.json();
}

async function op(body: Record<string, unknown>) {
  const res = await m({ url: url("/operations"), body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

describe("книги", () => {
  it("своя книга создается при первом запросе, чужая недоступна", async () => {
    const first = await m({ method: "GET", url: "/api/v1/books" });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toHaveLength(1);
    book = first.json()[0].id;
    expect(first.json()[0]).toMatchObject({ name: "Мой учет", role: "owner", timezone: "Europe/Moscow" });
    const again = await m({ method: "GET", url: "/api/v1/books" });
    expect(again.json()[0].id).toBe(book);

    const foreign = await as(olga)({ method: "GET", url: url("/items") });
    expect(foreign.statusCode).toBe(404);
    const missing = await m({ method: "GET", url: `/api/v1/books/${randomUUID()}/items` });
    expect(missing.statusCode).toBe(404);
    expect((await call(env.app, { method: "GET", url: url("/items") })).statusCode).toBe(401);
  });

  it("часовой пояс проверяется", async () => {
    expect((await m({ method: "PATCH", url: url(""), body: { timezone: "Mars/Olympus" } })).json().error).toBe(
      "ledger.timezone",
    );
    const ok = await m({ method: "PATCH", url: url(""), body: { timezone: "Asia/Yekaterinburg", name: " Дом " } });
    expect(ok.json()).toMatchObject({ timezone: "Asia/Yekaterinburg", name: "Дом" });
  });
});

describe("доходы, счета, расходы и планы", () => {
  it("создание: валюта только у счета, по умолчанию из настроек", async () => {
    await item("salary", { kind: "income", name: "Зарплата", icon: "money", budget: 10_000_000 });
    const card = await item("card", { kind: "account", name: "Карта", icon: "card", opening: 500_000 });
    expect(card).toMatchObject({ currency: "RUB", opening: 500_000, included: true });
    await item("cash", { kind: "account", name: "Наличные", icon: "wallet" });
    await item("usd", { kind: "account", name: "Доллары", icon: "money", currency: "USD", included: false });
    const food = await item("food", { kind: "expense", name: "Продукты", icon: "cart", color: "s3", budget: 3_000_000 });
    expect(food).toMatchObject({ budget: 3_000_000, currency: null });
    expect(food.budgets).toHaveLength(1);
    await item("cafe", { kind: "expense", name: "Кафе", icon: "cafe" });

    const wrong = await m({ url: url("/items"), body: { kind: "expense", name: "Х", icon: "x", currency: "USD" } });
    expect(wrong.json().error).toBe("ledger.currency_kind");
    const blank = await m({ url: url("/items"), body: { kind: "expense", name: "   ", icon: "x" } });
    expect(blank.statusCode).toBe(400);
  });

  it("тот же id второй раз — уже созданное, без дубля; чужой id — 409", async () => {
    const id = randomUUID();
    const body = { id, kind: "expense", name: "Дом", icon: "home" };
    expect((await m({ url: url("/items"), body })).statusCode).toBe(201);
    const again = await m({ url: url("/items"), body });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(id);
    const olgaBook = (await as(olga)({ method: "GET", url: "/api/v1/books" })).json()[0].id;
    const foreign = await as(olga)({ url: `/api/v1/books/${olgaBook}/items`, body });
    expect(foreign.statusCode).toBe(409);
    ids.home = id;
  });

  it("первый план — и на прошлые месяцы; правка раньше него прежние месяцы не меняет", async () => {
    const res = await m({ method: "PUT", url: url(`/items/${ids.food}/budgets/2020-01`), body: { amount: 1_000_000 } });
    expect(res.statusCode).toBe(200);
    expect(res.json().budget).toBe(3_000_000);
    expect(res.json().budgets.slice(0, 2)).toEqual([
      { month: "2019-12", amount: 3_000_000 },
      { month: "2020-01", amount: 1_000_000 },
    ]);
    const future = await m({ method: "PUT", url: url(`/items/${ids.food}/budgets/2099-12`), body: { amount: 1 } });
    expect(future.json().budget).toBe(3_000_000);
    expect(future.json().budgets).toHaveLength(4);
    const bad = await m({ method: "PUT", url: url(`/items/${ids.food}/budgets/2020-13`), body: { amount: 1 } });
    expect(bad.statusCode).toBe(400);
  });

  it("план на год: одна сумма в месяц с января, свои планы месяцев года убраны, другие годы — нет", async () => {
    const put = (month: string, body: object) => m({ method: "PUT", url: url(`/items/${ids.food}/budgets/${month}`), body });
    for (const month of ["2019-12", "2021-03", "2021-12", "2022-01"]) await put(month, { amount: 5 });
    const res = await put("2021-01", { amount: 700, through: "2021-12" });
    expect(res.statusCode).toBe(200);
    const rows = (res.json().budgets as { month: string; amount: number }[]).filter((row) => row.month < "2023");
    expect(rows).toEqual([
      { month: "2019-11", amount: 3_000_000 },
      { month: "2019-12", amount: 5 },
      { month: "2020-01", amount: 1_000_000 },
      { month: "2021-01", amount: 700 },
      { month: "2022-01", amount: 5 },
    ]);
    expect((await put("2021-01", { amount: 1, through: "2021" })).statusCode).toBe(400);
  });
});

describe("операции", () => {
  it("доход на счет, расход со счета, перевод между счетами", async () => {
    const income = await op({ sourceId: ids.salary, targetId: ids.card, amount: 6_250_000, date: "2026-11-05" });
    expect(income).toMatchObject({ kind: "income", origin: "manual", repeat: null, tagIds: [] });
    const expense = await op({ sourceId: ids.card, targetId: ids.food, amount: 123_456, date: "2026-11-10", note: "Ашан" });
    expect(expense.kind).toBe("expense");
    const transfer = await op({ sourceId: ids.card, targetId: ids.cash, amount: 500_000, date: "2026-11-11" });
    expect(transfer.kind).toBe("transfer");
  });

  it("из дохода в расход и на тот же счет нельзя", async () => {
    for (const body of [
      { sourceId: ids.salary, targetId: ids.food },
      { sourceId: ids.food, targetId: ids.card },
      { sourceId: ids.card, targetId: ids.card },
      { sourceId: ids.salary, targetId: ids.salary },
    ]) {
      const res = await m({ url: url("/operations"), body: { ...body, amount: 100, date: "2026-11-12" } });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("ledger.direction");
    }
    const missing = await m({
      url: url("/operations"),
      body: { sourceId: ids.card, targetId: randomUUID(), amount: 100, date: "2026-11-12" },
    });
    expect(missing.json().error).toBe("ledger.item_missing");
  });

  it("сумма — целые копейки больше нуля, дата — настоящая", async () => {
    const base = { sourceId: ids.card, targetId: ids.food, date: "2026-11-12" };
    for (const amount of [0, -5, 10.5, Number.MAX_SAFE_INTEGER + 2, "100"]) {
      const res = await m({ url: url("/operations"), body: { ...base, amount } });
      expect(res.statusCode, String(amount)).toBe(400);
    }
    const res = await m({ url: url("/operations"), body: { ...base, amount: 1, date: "2026-02-30" } });
    expect(res.statusCode).toBe(400);
    const long = await m({ url: url("/operations"), body: { ...base, amount: 1, note: "x".repeat(201) } });
    expect(long.statusCode).toBe(400);
  });

  it("перевод между валютами — с суммой зачисления", async () => {
    const base = { sourceId: ids.card, targetId: ids.usd, amount: 1_000_000, date: "2026-11-15" };
    expect((await m({ url: url("/operations"), body: base })).json().error).toBe("ledger.target_amount");
    const ok = await op({ ...base, targetAmount: 10_500 });
    expect(ok).toMatchObject({ kind: "transfer", targetAmount: 10_500 });
    const extra = await m({
      url: url("/operations"),
      body: { sourceId: ids.card, targetId: ids.cash, amount: 100, targetAmount: 100, date: "2026-11-15" },
    });
    expect(extra.json().error).toBe("ledger.target_amount_extra");
  });

  it("повторная отправка с тем же id не создает дубль", async () => {
    const id = randomUUID();
    const body = { id, sourceId: ids.card, targetId: ids.cafe, amount: 45_000, date: "2026-11-16" };
    expect((await m({ url: url("/operations"), body })).statusCode).toBe(201);
    const again = await m({ url: url("/operations"), body });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(id);
    const list = await m({ method: "GET", url: url(`/operations?itemId=${ids.cafe}`) });
    expect(list.json().operations).toHaveLength(1);
    ids.cafeOp = id;
  });

  it("правка меняет вид: доход → перевод → расход одним запросом", async () => {
    const income = await op({ sourceId: ids.salary, targetId: ids.card, amount: 1_000, date: "2026-11-19" });
    const path = url(`/operations/${income.id}`);
    const transfer = await m({ method: "PATCH", url: path, body: { sourceId: ids.cash, targetId: ids.card } });
    expect(transfer.json()).toMatchObject({ kind: "transfer", sourceId: ids.cash });
    const expense = await m({ method: "PATCH", url: path, body: { sourceId: ids.card, targetId: ids.cafe } });
    expect(expense.json()).toMatchObject({ kind: "expense", targetId: ids.cafe });
    const bad = await m({ method: "PATCH", url: path, body: { sourceId: ids.salary } });
    expect(bad.json().error).toBe("ledger.direction");
    expect((await m({ method: "DELETE", url: path })).statusCode).toBe(204);
  });

  it("правка и удаление", async () => {
    const res = await m({ method: "PATCH", url: url(`/operations/${ids.cafeOp}`), body: { amount: 50_000, note: "Обед" } });
    expect(res.json()).toMatchObject({ amount: 50_000, note: "Обед", kind: "expense" });
    const moved = await m({ method: "PATCH", url: url(`/operations/${ids.cafeOp}`), body: { sourceId: ids.cash } });
    expect(moved.json().sourceId).toBe(ids.cash);
    const tmp = await op({ sourceId: ids.card, targetId: ids.cafe, amount: 1, date: "2026-11-17" });
    expect((await m({ method: "DELETE", url: url(`/operations/${tmp.id}`) })).statusCode).toBe(204);
    expect((await m({ method: "GET", url: url(`/operations/${tmp.id}`) })).statusCode).toBe(404);
    expect((await m({ method: "DELETE", url: url(`/operations/${tmp.id}`) })).statusCode).toBe(404);
  });
});

describe("метки", () => {
  it("имя без учета регистра не повторяется, на операции — список меток", async () => {
    const tag = await m({ url: url("/tags"), body: { name: "Отпуск" } });
    expect(tag.statusCode).toBe(201);
    ids.tag = tag.json().id;
    expect((await m({ url: url("/tags"), body: { name: " отпуск " } })).json().error).toBe("ledger.tag_taken");
    const second = (await m({ url: url("/tags"), body: { name: "Дача" } })).json();
    const tagged = await op({
      sourceId: ids.card,
      targetId: ids.cafe,
      amount: 70_000,
      date: "2026-11-18",
      tagIds: [ids.tag, second.id, ids.tag],
    });
    expect(tagged.tagIds.sort()).toEqual([ids.tag, second.id].sort());
    ids.tagged = tagged.id;
    const list = await m({ method: "GET", url: url("/tags") });
    expect(list.json().find((row: { id: string }) => row.id === ids.tag).count).toBe(1);
    const bad = await m({
      url: url("/operations"),
      body: { sourceId: ids.card, targetId: ids.cafe, amount: 1, date: "2026-11-18", tagIds: [randomUUID()] },
    });
    expect(bad.json().error).toBe("ledger.tag_missing");

    expect((await m({ method: "DELETE", url: url(`/tags/${second.id}`) })).statusCode).toBe(204);
    const after = await m({ method: "GET", url: url(`/operations/${tagged.id}`) });
    expect(after.json().tagIds).toEqual([ids.tag]);
  });

  it("метка привязывается к статье дохода или расхода и отвязывается", async () => {
    const bound = await m({ url: url("/tags"), body: { name: "Бизнес ланч", itemId: ids.cafe } });
    expect(bound.statusCode).toBe(201);
    expect(bound.json().itemId).toBe(ids.cafe);
    const toAccount = await m({ method: "PATCH", url: url(`/tags/${bound.json().id}`), body: { itemId: ids.card } });
    expect(toAccount.json().error).toBe("common.validation");
    const renamed = await m({ method: "PATCH", url: url(`/tags/${bound.json().id}`), body: { name: "Ланч" } });
    expect(renamed.json()).toMatchObject({ name: "Ланч", itemId: ids.cafe });
    const general = await m({ method: "PATCH", url: url(`/tags/${bound.json().id}`), body: { itemId: null } });
    expect(general.json()).toMatchObject({ name: "Ланч", itemId: null });
    expect((await m({ method: "DELETE", url: url(`/tags/${bound.json().id}`) })).statusCode).toBe(204);
  });

  it("«Отменить» после удаления: метка возвращается на операции и повторы", async () => {
    const tag = (await m({ url: url("/tags"), body: { name: "Командировка" } })).json();
    const once = await op({ sourceId: ids.card, targetId: ids.cafe, amount: 100, date: "2027-03-01", tagIds: [tag.id] });
    const repeated = (
      await m({
        url: url("/operations"),
        body: {
          sourceId: ids.card,
          targetId: ids.cafe,
          amount: 200,
          date: "2027-03-01",
          tagIds: [tag.id],
          repeat: { unit: "month", every: 1 },
        },
      })
    ).json();
    expect((await m({ method: "DELETE", url: url(`/tags/${tag.id}`) })).statusCode).toBe(204);
    const repeatOf = async () =>
      (await m({ method: "GET", url: url("/repeats") })).json().find((row: { id: string }) => row.id === repeated.repeat.id);
    expect((await repeatOf()).tagIds).toEqual([]);

    const body = { operationIds: [once.id, repeated.id], repeatIds: [repeated.repeat.id] };
    const back = await m({ url: url(`/tags/${tag.id}/restore`), body });
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json()).toMatchObject({ id: tag.id, name: "Командировка", deleted: false });
    expect((await m({ method: "GET", url: url(`/operations/${once.id}`) })).json().tagIds).toEqual([tag.id]);
    expect((await m({ method: "GET", url: url(`/operations/${repeated.id}`) })).json().tagIds).toEqual([tag.id]);
    expect((await repeatOf()).tagIds).toEqual([tag.id]);
    // Второй раз — ничего не задваивает
    await m({ url: url(`/tags/${tag.id}/restore`), body });
    expect((await repeatOf()).tagIds).toEqual([tag.id]);

    // Пока метки не было, имя заняли — вернуть нельзя
    await m({ method: "DELETE", url: url(`/tags/${tag.id}`) });
    await m({ url: url("/tags"), body: { name: "командировка" } });
    expect((await m({ url: url(`/tags/${tag.id}/restore`), body })).json().error).toBe("ledger.tag_taken");
    await m({ method: "DELETE", url: url(`/repeats/${repeated.repeat.id}`) });
    for (const id of [once.id, repeated.id]) await m({ method: "DELETE", url: url(`/operations/${id}`) });
  });
});

describe("лента, итоги, синхронизация", () => {
  it("лента: период, вид, поиск по заметке, названию и метке", async () => {
    const all = (await m({ method: "GET", url: url("/operations?from=2026-11-01&to=2026-11-30") })).json();
    expect(all.operations.map((row: { date: string }) => row.date)).toEqual(
      [...all.operations.map((row: { date: string }) => row.date)].sort().reverse(),
    );
    const byNote = (await m({ method: "GET", url: url(`/operations?q=${encodeURIComponent("ашан")}`) })).json();
    expect(byNote.operations).toHaveLength(1);
    const byTag = (await m({ method: "GET", url: url(`/operations?q=${encodeURIComponent("отпус")}`) })).json();
    expect(byTag.operations.map((row: { id: string }) => row.id)).toEqual([ids.tagged]);
    const byName = (await m({ method: "GET", url: url(`/operations?kind=income&q=${encodeURIComponent("зарп")}`) })).json();
    expect(byName.operations).toHaveLength(1);
    const percent = (await m({ method: "GET", url: url(`/operations?q=${encodeURIComponent("%")}`) })).json();
    expect(percent.operations).toHaveLength(0);
    const page = (await m({ method: "GET", url: url("/operations?limit=2") })).json();
    expect(page.operations).toHaveLength(2);
    expect(page.more).toBe(true);
  });

  it("итоги: доход, расход, остатки на конец, баланс только учитываемых счетов", async () => {
    const res = await m({ method: "GET", url: url("/summary?from=2026-11-01&to=2026-11-30") });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const rub = body.totals.find((row: { currency: string }) => row.currency === "RUB");
    // Доход 62 500 ₽; расход: Ашан 1 234,56 + Кафе 500 + 700 = 2 434,56 ₽
    expect(rub).toMatchObject({ income: 6_250_000, expense: 243_456, net: 6_250_000 - 243_456 });
    const card = body.accounts.find((row: { itemId: string }) => row.itemId === ids.card);
    // 5 000 + 62 500 − 1 234,56 − 5 000 (наличные) − 10 000 (доллары) − 700
    expect(card.balance).toBe(500_000 + 6_250_000 - 123_456 - 500_000 - 1_000_000 - 70_000);
    const usd = body.accounts.find((row: { itemId: string }) => row.itemId === ids.usd);
    expect(usd).toMatchObject({ currency: "USD", balance: 10_500 });
    // Долларовый счет не учитывается в балансе
    expect(body.totals.find((row: { currency: string }) => row.currency === "USD")).toBeUndefined();
    const cash = body.accounts.find((row: { itemId: string }) => row.itemId === ids.cash);
    expect(rub.balance).toBe(card.balance + cash.balance);
    const food = body.categories.find((row: { itemId: string }) => row.itemId === ids.food);
    expect(food).toMatchObject({ kind: "expense", amount: 123_456, count: 1 });

    const before = (await m({ method: "GET", url: url("/summary?from=2026-10-01&to=2026-10-31") })).json();
    expect(before.accounts.find((row: { itemId: string }) => row.itemId === ids.card).balance).toBe(500_000);
  });

  it("синхронизация: с нуля — все, дальше — только изменения, удаленное помечено", async () => {
    const full = (await m({ method: "GET", url: url("/changes") })).json();
    expect(full.items.length).toBeGreaterThanOrEqual(7);
    expect(full.operations.length).toBeGreaterThanOrEqual(6);
    expect(full.rev).toBe(full.book.rev);
    const since = full.rev;
    expect((await m({ method: "GET", url: url(`/changes?since=${since}`) })).json().operations).toHaveLength(0);

    await m({ method: "DELETE", url: url(`/operations/${ids.cafeOp}`) });
    await m({ method: "PATCH", url: url(`/items/${ids.cafe}`), body: { color: "sky" } });
    const delta = (await m({ method: "GET", url: url(`/changes?since=${since}`) })).json();
    expect(delta.operations).toEqual([expect.objectContaining({ id: ids.cafeOp, deleted: true })]);
    expect(delta.items).toEqual([expect.objectContaining({ id: ids.cafe, color: "sky" })]);
    expect(delta.rev).toBeGreaterThan(since);
    const foreign = await as(olga)({ method: "GET", url: url("/changes") });
    expect(foreign.statusCode).toBe(404);
  });
});

describe("удаление строк, шаблоны, экспорт", () => {
  it("с операциями — в архив, пустая — удаляется; валюту счета с операциями не поменять", async () => {
    const used = await m({ method: "DELETE", url: url(`/items/${ids.food}`) });
    expect(used.json()).toMatchObject({ result: "archived", item: { archived: true } });
    const empty = await m({ method: "DELETE", url: url(`/items/${ids.home}`) });
    expect(empty.json().result).toBe("deleted");
    expect((await m({ method: "PATCH", url: url(`/items/${ids.home}`), body: { name: "Х" } })).statusCode).toBe(404);
    const locked = await m({ method: "PATCH", url: url(`/items/${ids.card}`), body: { currency: "EUR" } });
    expect(locked.json().error).toBe("ledger.currency_locked");
    const restored = await m({ method: "PATCH", url: url(`/items/${ids.food}`), body: { archived: false } });
    expect(restored.json().archived).toBe(false);
  });

  it("счет удаляется только пустым: остаток сначала переводят, «Учитывать в общем балансе» остается", async () => {
    const box = await item("box", { kind: "account", name: "Копилка", icon: "piggy", opening: 300_000 });
    expect(box.included).toBe(true);
    const removing = await m({ method: "DELETE", url: url(`/items/${ids.box}`) });
    expect(removing.statusCode).toBe(409);
    expect(removing.json().error).toBe("ledger.account_not_empty");
    const archiving = await m({ method: "PATCH", url: url(`/items/${ids.box}`), body: { archived: true } });
    expect(archiving.json().error).toBe("ledger.account_not_empty");
    await op({ sourceId: ids.box, targetId: ids.cash, amount: 300_000, date: localNow("Asia/Yekaterinburg").date });
    const removed = await m({ method: "DELETE", url: url(`/items/${ids.box}`) });
    expect(removed.json()).toMatchObject({ result: "archived", item: { archived: true, included: true } });
  });

  it("закрытие переносит текущий остаток и отменяется вместе с переводом и восстановлением ставки", async () => {
    const account = await item("closing", {
      kind: "account", name: "Вклад к закрытию", icon: "piggy", opening: 12_300, accountType: "deposit",
      interest: { rate: 1200, day: 1 },
    });
    const path = `/items/${account.id}`;
    const body = { targetId: ids.cash, date: localNow("Asia/Yekaterinburg").date, expectedRest: 12_300, operationId: randomUUID() };
    const stale = await m({ url: url(`${path}/close`), body: { ...body, expectedRest: 12_000 } });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().error).toBe("ledger.account_changed");
    expect((await m({ method: "GET", url: url(`/operations/${body.operationId}`) })).statusCode).toBe(404);

    const close = await m({ url: url(`${path}/close`), body });
    expect(close.statusCode, close.body).toBe(200);
    const { item: closed, operation } = close.json();
    expect(closed).toMatchObject({ archived: true, interest: null });
    expect(operation).toMatchObject({ id: body.operationId, amount: 12_300, sourceId: account.id, targetId: ids.cash });
    expect(operation.rev).toBe(closed.rev);
    expect((await m({ url: url(`${path}/close`), body })).json().operation.id).toBe(body.operationId);

    const undoBody = { operationId: body.operationId, rev: closed.rev };
    const undo = await m({ url: url(`${path}/undo-close`), body: undoBody });
    expect(undo.statusCode, undo.body).toBe(200);
    expect(undo.json().item).toMatchObject({ id: account.id, archived: false, interest: account.interest });
    expect((await m({ method: "GET", url: url(`/operations/${body.operationId}`) })).statusCode).toBe(404);
    expect((await m({ url: url(`${path}/undo-close`), body: undoBody })).statusCode).toBe(200);
  });

  it("закрытие отклоняет будущие операции и действующие повторы без переноса остатка", async () => {
    const account = await item("scheduled", { kind: "account", name: "Счет с записями", icon: "card", opening: 1000 });
    const path = `/items/${account.id}/close`;
    const date = localNow("Asia/Yekaterinburg").date;
    const body = { targetId: ids.cash, date, expectedRest: 1000, operationId: randomUUID() };
    const future = await op({ sourceId: account.id, targetId: ids.cash, amount: 1000, date: addDays(date, 1) });
    const rejected = await m({ url: url(path), body });
    expect(rejected.statusCode, rejected.body).toBe(409);
    expect(rejected.json().error).toBe("ledger.account_future");
    expect((await m({ method: "DELETE", url: url(`/operations/${future.id}`) })).statusCode).toBe(204);

    await op({ sourceId: account.id, targetId: ids.cash, amount: 100, date, repeat: { unit: "day", every: 1 } });
    const repeating = await m({ url: url(path), body: { ...body, expectedRest: 900 } });
    expect(repeating.statusCode, repeating.body).toBe(409);
    expect(repeating.json().error).toBe("ledger.account_repeat");
    expect((await m({ method: "GET", url: url(`/operations/${body.operationId}`) })).statusCode).toBe(404);
  });

  it("шаблон: остается все с операциями, пустое заменяется", async () => {
    const templates = (await m({ method: "GET", url: "/api/v1/templates" })).json();
    expect(templates.map((row: { id: string }) => row.id)).toContain("base");
    const empty = await item("empty", { kind: "expense", name: "Пустая", icon: "star" });
    const res = await m({ url: url("/templates/base/apply") });
    expect(res.statusCode).toBe(200);
    const names = res.json().map((row: { name: string }) => row.name);
    expect(names).toContain("Продукты");
    expect(names).toContain("Зарплата");
    expect(names).not.toContain("Пустая");
    // «Продукты» уже были — второй не появился
    expect(names.filter((name: string) => name === "Продукты")).toHaveLength(1);
    expect(res.json().find((row: { id: string }) => row.id === empty.id)).toBeUndefined();
    expect((await m({ url: url("/templates/nope/apply") })).statusCode).toBe(404);
  });

  it("экспорт: CSV для Excel без исполнения формул и полный JSON", async () => {
    await op({ sourceId: ids.card, targetId: ids.cafe, amount: 9_900, date: "2026-11-20", note: "=HYPERLINK(1);2" });
    const csv = await m({ method: "GET", url: url("/export.csv") });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body.startsWith("﻿Дата;Тип;Откуда")).toBe(true);
    expect(csv.body).toContain("05.11.2026;Доход;Зарплата;Карта;62500,00;RUB");
    expect(csv.body).toContain(`"'=HYPERLINK(1);2"`);
    expect(csv.body).toContain(";Карта;Доллары;10000,00;RUB;105,00;USD;");
    const json = await m({ method: "GET", url: url("/export.json") });
    expect(json.json()).toMatchObject({ format: "evercoin-export", version: 1 });
    expect((await as(olga)({ method: "GET", url: url("/export.csv") })).statusCode).toBe(404);
  });

  it("по-английски: шаблоны и CSV на языке из настроек", async () => {
    expect((await m({ method: "PATCH", url: "/api/v1/me/settings", body: { language: "en" } })).statusCode).toBe(200);
    try {
      const templates = (await m({ method: "GET", url: "/api/v1/templates" })).json();
      expect(templates.find((row: { id: string }) => row.id === "base")).toMatchObject({ name: "Basic" });
      expect(templates[0].income[0][0]).toBe("Salary");
      const csv = (await m({ method: "GET", url: url("/export.csv") })).body;
      expect(csv.startsWith("\ufeffDate,Type,From,To,Amount")).toBe(true);
      expect(csv).toContain("2026-11-05,Income,Зарплата,Карта,62500.00,RUB");
    } finally {
      await m({ method: "PATCH", url: "/api/v1/me/settings", body: { language: "ru" } });
    }
  });
});

describe("настройки", () => {
  it("значения по умолчанию, частичная правка, проверка", async () => {
    const first = await m({ method: "GET", url: "/api/v1/me/settings" });
    expect(first.json()).toMatchObject({ currency: "RUB", repeatTime: "09:00", center: "assistant" });
    const patched = await m({
      method: "PATCH",
      url: "/api/v1/me/settings",
      body: { center: "add", alerts: { day: true }, repeatTime: "07:30" },
    });
    expect(patched.json()).toMatchObject({ center: "add", repeatTime: "07:30", alerts: { day: true, week: true } });
    for (const body of [{ repeatTime: "25:00" }, { currency: "rub" }, { startDate: "2026-02-30" }, { center: "x" }]) {
      expect((await m({ method: "PATCH", url: "/api/v1/me/settings", body })).statusCode).toBe(400);
    }
    // У другого человека свои настройки
    expect((await as(olga)({ method: "GET", url: "/api/v1/me/settings" })).json().center).toBe("assistant");
  });

  it("сегодня у книги — по ее поясу", () => {
    expect(localNow("Asia/Yekaterinburg").date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("восстановление записи", () => {
  it("начальная операция возвращается с тем же ID и единственным расписанием", async () => {
    const entry = await op({
      sourceId: ids.card, targetId: ids.cafe, amount: 100, date: "2027-04-01",
      repeat: { unit: "month", every: 1 },
    });
    const path = url(`/operations/${entry.id}`);
    const removed = await m({ method: "DELETE", url: `${path}?undo=1` });
    expect(removed.statusCode, removed.body).toBe(200);
    const body = { rev: removed.json().rev };
    const restored = await m({ url: `${path}/restore`, body });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json()).toMatchObject({ id: entry.id, repeatRuleId: entry.repeatRuleId, deleted: false });
    const repeats = await m({ method: "GET", url: url("/repeats") });
    expect(repeats.json().filter((rule: { sourceId: string; targetId: string; startDate: string }) =>
      rule.sourceId === ids.card && rule.targetId === ids.cafe && rule.startDate === "2027-04-01",
    )).toEqual([expect.objectContaining({ id: entry.repeatRuleId })]);
    const removedAgain = await m({ method: "DELETE", url: `${path}?undo=1` });
    expect(removedAgain.statusCode).toBe(200);
    expect((await m({ url: `${path}/restore`, body })).statusCode).toBe(409);
  });

  it("метка с длинной историей восстанавливается по ревизии", async () => {
    const tag = (await m({ url: url("/tags"), body: { name: "Длинная история" } })).json();
    const history = Array.from({ length: 1680 }, () => ({
      id: randomUUID(),
      bookId: book,
      kind: "expense" as const,
      sourceId: ids.card!,
      targetId: ids.cafe!,
      amount: 1,
      date: "2000-01-01",
      rev: 0,
    }));
    await env.ctx.db.insert(operations).values(history);
    await env.ctx.db.insert(operationTags).values(history.map(({ id }) => ({ operationId: id, tagId: tag.id })));
    const path = url(`/tags/${tag.id}`);
    const removed = await m({ method: "DELETE", url: `${path}?undo=1` });
    expect(removed.statusCode, removed.body).toBe(200);
    const restored = await m({ url: `${path}/restore`, body: { rev: removed.json().rev } });
    expect(restored.statusCode, restored.body).toBe(200);
    const tags = await m({ method: "GET", url: url("/tags") });
    expect(tags.json()).toContainEqual(expect.objectContaining({ id: tag.id, count: history.length }));
  });
});
