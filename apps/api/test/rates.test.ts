// Курсы валют: загрузка из источника и зеркала, докачка прошлых дней,
// выдача вебу и итоги в основной валюте по курсу дня.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchDay, syncRates } from "../src/modules/rates/service.js";
import { adminSession, call, memberSession, setup, type Call, type TestEnv } from "./helpers.js";

// Курс рубля по дням; 12-07 у источника нет, 12-08 — только у зеркала
const RUB: Record<string, number> = { "2026-12-05": 79, "2026-12-06": 80, "2026-12-08": 85, "2026-12-09": 88, "2026-12-10": 90, "2026-12-11": 91 };
const requests: string[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input);
  requests.push(url);
  const mirror = url.includes("currency-api.pages.dev");
  const tag = mirror ? url.slice(8, url.indexOf(".currency-api")) : url.match(/currency-api@([^/]+)/)![1]!;
  const date = tag === "latest" ? "2026-12-11" : tag;
  if (date === "2026-12-08" && !mirror) return json({ error: "boom" }, 500);
  if (!RUB[date]) return json({ error: "not found" }, 404);
  return json({ date, usd: { rub: RUB[date], eur: 0.9, gbp: 0.8, cny: 7.2, jpy: 150 } });
}) as typeof fetch;

let env: TestEnv;
let maria: string;
let book = "";
const ids: Record<string, string> = {};

beforeAll(async () => {
  env = await setup({ fetch: fakeFetch });
  const admin = await adminSession(env);
  maria = (await memberSession(env, admin.cookie, "maria")).cookie;
});
afterAll(() => env.close());

const m = (req: Omit<Call, "cookie">) => call(env.app, { ...req, cookie: maria });
const url = (path: string) => `/api/v1/books/${book}${path}`;
async function create(path: string, key: string, body: Record<string, unknown>) {
  const res = await m({ url: url(path), body });
  expect(res.statusCode, res.body).toBe(201);
  if (key) ids[key] = res.json().id;
}

describe("курсы валют", () => {
  it("источник: доллар — 1, только валюты приложения; нет у источника — зеркало; нет нигде — null", async () => {
    expect(await fetchDay(env.ctx, "2026-12-05")).toEqual({
      date: "2026-12-05",
      values: { USD: 1, RUB: 79, EUR: 0.9, GBP: 0.8, CNY: 7.2 },
    });
    expect((await fetchDay(env.ctx, "2026-12-08"))?.values.RUB).toBe(85);
    expect(requests.some((line) => line.startsWith("https://2026-12-08.currency-api.pages.dev/"))).toBe(true);
    expect(await fetchDay(env.ctx, "2026-12-07")).toBeNull();
  });

  it("докачка: свежий день и прошлые с первой операции, повторный запуск ничего не качает", async () => {
    book = (await m({ method: "GET", url: "/api/v1/books" })).json()[0].id;
    await create("/items", "card", { kind: "account", name: "Карта", icon: "card", opening: 1_000_000 });
    await create("/items", "usd", { kind: "account", name: "Доллары", icon: "money", currency: "USD", opening: 10_000 });
    await create("/items", "cafe", { kind: "expense", name: "Кафе", icon: "cafe" });
    await create("/operations", "", { sourceId: ids.card, targetId: ids.cafe, amount: 50_000, date: "2026-12-05" });
    await create("/operations", "", { sourceId: ids.usd, targetId: ids.cafe, amount: 1_000, date: "2026-12-06" });

    const now = new Date("2026-12-11T10:00:00Z");
    // 11-е (свежий), 10, 9, 8 (зеркало), 6, 5; 7-го нет
    expect(await syncRates(env.ctx, now)).toBe(6);
    requests.length = 0;
    // 7-го по-прежнему нет: спрашиваем только его и свежий день
    expect(await syncRates(env.ctx, now)).toBe(1);
    expect(requests.filter((line) => line.includes("@2026-12-0")).map((line) => line.match(/@([\d-]+)/)![1])).toEqual(["2026-12-07"]);
  });

  it("источник и зеркало не отвечают: запись в журнал вместо ошибки, прежние курсы на месте", async () => {
    const before = (await m({ method: "GET", url: "/api/v1/rates" })).json();
    const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    const warnings: string[] = [];
    const ctx = { ...env.ctx, fetch: down, warn: (message: string) => void warnings.push(message) };
    expect(await syncRates(ctx, new Date("2026-12-11T10:00:00Z"))).toBe(0);
    expect(warnings).toEqual(["курсы валют: источник и зеркало не ответили"]);
    expect((await m({ method: "GET", url: "/api/v1/rates" })).json()).toEqual(before);
  });

  it("выдача: по дням от старых к новым, since — с этого дня, без входа — 401", async () => {
    const all = await m({ method: "GET", url: "/api/v1/rates" });
    expect(all.statusCode).toBe(200);
    expect(all.json().rates.map((row: { date: string }) => row.date)).toEqual([
      "2026-12-05",
      "2026-12-06",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
    ]);
    const since = (await m({ method: "GET", url: "/api/v1/rates?since=2026-12-10" })).json();
    expect(since.rates).toEqual([
      { date: "2026-12-10", values: { USD: 1, RUB: 90, EUR: 0.9, GBP: 0.8, CNY: 7.2 } },
      { date: "2026-12-11", values: { USD: 1, RUB: 91, EUR: 0.9, GBP: 0.8, CNY: 7.2 } },
    ]);
    expect((await call(env.app, { method: "GET", url: "/api/v1/rates" })).statusCode).toBe(401);
  });

  it("итоги в основной валюте: расход — по курсу дня операции, остаток — на конец периода", async () => {
    const res = await m({ method: "GET", url: url("/summary?from=2026-12-01&to=2026-12-10&currency=RUB") });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    // 500 ₽ + 10 $ по 80 ₽ (курс 6 декабря) = 1 300 ₽
    expect(body.totals).toEqual([{ currency: "RUB", balance: 950_000 + 810_000, income: 0, expense: 130_000, net: -130_000 }]);
    expect(body.categories).toEqual([{ itemId: ids.cafe, kind: "expense", currency: "RUB", amount: 130_000, count: 2 }]);
    // 90 $ по 90 ₽ (курс 10 декабря)
    expect(body.accounts.find((row: { itemId: string }) => row.itemId === ids.usd)).toEqual({
      itemId: ids.usd,
      currency: "USD",
      balance: 9_000,
      mainBalance: 810_000,
    });
    // В долларах: 500 ₽ по 79 ₽ за доллар (5 декабря) + 10 $
    const usd = (await m({ method: "GET", url: url("/summary?from=2026-12-01&to=2026-12-10&currency=USD") })).json();
    expect(usd.totals[0]).toMatchObject({ currency: "USD", expense: 633 + 1_000 });
    // Без валюты — как раньше, по валютам счетов
    const raw = (await m({ method: "GET", url: url("/summary?from=2026-12-01&to=2026-12-10") })).json();
    expect(raw.totals.map((row: { currency: string; expense: number }) => [row.currency, row.expense]).sort()).toEqual([
      ["RUB", 50_000],
      ["USD", 1_000],
    ]);
  });
});
