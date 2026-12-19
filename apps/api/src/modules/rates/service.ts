// Курсы валют: worker раз в час дозагружает недостающие дни из открытого
// бесплатного Currency API (github.com/fawazahmed0/exchange-api, без ключа),
// запасной адрес — его зеркало на Cloudflare. Наружу уходит только дата.
// Курс на день — сколько единиц валюты за 1 доллар США. Итоги в основной
// валюте считают packages/domain (convert, totals, totalBalance).
import { addDays, ratesFrom, type Rates } from "@evercoin/domain";
import { asc, gte, sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { fxRates } from "../../db/schema.js";

// Валюты счетов в приложении (CURRENCIES веба)
export const RATE_CURRENCIES = ["USD", "RUB", "EUR", "GBP", "CNY"] as const;
// Раньше этого дня у источника курсов нет
export const RATES_START = "2024-03-02";
// За один запуск — не больше стольких дней: первая докачка идет частями
const BATCH = 120;

const sources = (date: string) => {
  const tag = date === "latest" ? "latest" : date;
  return [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${tag}/v1/currencies/usd.min.json`,
    `https://${tag}.currency-api.pages.dev/v1/currencies/usd.min.json`,
  ];
};

export interface DayRates {
  date: string;
  values: Record<string, number>;
}

// Курсы дня у источника; дня нет или ответ неверный — null
export async function fetchDay(ctx: Pick<Ctx, "fetch">, date: string | "latest"): Promise<DayRates | null> {
  for (const url of sources(date)) {
    try {
      const response = await ctx.fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (response.status === 404) continue;
      if (!response.ok) continue;
      const body = (await response.json()) as { date?: unknown; usd?: Record<string, unknown> };
      if (typeof body.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.date) || !body.usd) continue;
      const values: Record<string, number> = { USD: 1 };
      for (const code of RATE_CURRENCIES) {
        if (code === "USD") continue;
        const value = body.usd[code.toLowerCase()];
        if (typeof value === "number" && Number.isFinite(value) && value > 0) values[code] = value;
      }
      // Без рубля курсы бесполезны: ищем у зеркала
      if (!values.RUB) continue;
      return { date: body.date, values };
    } catch {
      // Источник недоступен — пробуем зеркало, потом следующий запуск
    }
  }
  return null;
}

async function save(db: Exec, day: DayRates) {
  await db
    .insert(fxRates)
    .values({ date: day.date, values: day.values })
    .onConflictDoUpdate({ target: fxRates.date, set: { values: day.values, fetchedAt: new Date() } });
}

// Дни, которых нет в базе: от первой операции (не раньше RATES_START) до вчера
export async function missingDays(db: Exec, today: string): Promise<string[]> {
  const result = await db.execute<{ first: string | null }>(sql`
    select least(min(date), ${today}::date)::text as first from operations where deleted_at is null`);
  const first = result.rows[0]?.first ?? today;
  const start = first < RATES_START ? RATES_START : first;
  const have = new Set(
    (await db.select({ date: fxRates.date }).from(fxRates).where(gte(fxRates.date, start))).map((row) => row.date),
  );
  const days: string[] = [];
  for (let day = start; day < today; day = addDays(day, 1)) if (!have.has(day)) days.push(day);
  return days;
}

// Свежий курс и недостающие прошлые дни. Возвращает, сколько дней записано.
// Чужой сервис не отвечает — не ошибка задания: worker исправен, итоги считаются
// по прежним курсам, следующая попытка через час
export async function syncRates(ctx: Pick<Ctx, "db" | "fetch" | "warn">, now = new Date()): Promise<number> {
  const today = now.toISOString().slice(0, 10);
  let saved = 0;
  const latest = await fetchDay(ctx, "latest");
  if (latest) {
    await save(ctx.db, latest);
    saved++;
  } else ctx.warn("курсы валют: источник и зеркало не ответили");
  // Самые новые дни — первыми: они нужнее всего
  const missing = (await missingDays(ctx.db, today)).filter((day) => day !== latest?.date).reverse().slice(0, BATCH);
  for (let index = 0; index < missing.length; index += 4) {
    const days = await Promise.all(missing.slice(index, index + 4).map((day) => fetchDay(ctx, day)));
    for (const day of days) {
      if (!day) continue;
      await save(ctx.db, day);
      saved++;
    }
  }
  if (saved) cache = null;
  return saved;
}

// Все курсы, с since — начиная с этого дня
export async function listRates(db: Exec, since?: string): Promise<DayRates[]> {
  const rows = await db
    .select({ date: fxRates.date, values: fxRates.values })
    .from(fxRates)
    .where(since ? gte(fxRates.date, since) : undefined)
    .orderBy(asc(fxRates.date));
  return rows;
}

// Курсы для расчетов сервера (помощник, уведомления): в памяти на 10 минут
let cache: { at: number; rates: Rates } | null = null;
export async function loadRates(db: Exec): Promise<Rates> {
  if (cache && Date.now() - cache.at < 600_000) return cache.rates;
  const rates = ratesFrom(await listRates(db));
  cache = { at: Date.now(), rates };
  return rates;
}
// Тестам: курсы сразу из базы
export const resetRatesCache = () => {
  cache = null;
};
