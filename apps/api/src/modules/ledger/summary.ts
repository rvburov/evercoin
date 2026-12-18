// Итоги периода — их окончательно считает сервер (docs/ARCHITECTURE.md, решение 3).
// Суммы в валюте счета: доход — в валюте счета зачисления, расход — счета списания.
// С основной валютой main все пересчитано в нее по курсу (packages/domain, convert):
// доход и расход — на день операции, остаток счета — на день to.
import { convert, NO_RATES, type Rates } from "@evercoin/domain";
import { sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { loadRates } from "../rates/service.js";
import type { BookAccess } from "./books.js";

const num = (value: unknown) => Number(value ?? 0);

export async function summary(ctx: Ctx, book: Pick<BookAccess, "id">, from: string, to: string, main?: string) {
  const rates = main ? await loadRates(ctx.db) : NO_RATES;
  return ctx.db.transaction(
    (tx) => summarize(tx, book, from, to, main, rates),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

async function summarize(db: Exec, book: Pick<BookAccess, "id">, from: string, to: string, main: string | undefined, rates: Rates) {
  // Будущие операции в итоги и остатки не идут, пока не наступит их день
  // по поясу книги
  const now = sql`(select (now() at time zone b.timezone)::date from books b where b.id = ${book.id})`;
  // Как в domain.totals: округляем каждую операцию. Только одинаковые
  // суммы в один день можно пересчитать один раз и умножить на число строк.
  const days = await db.execute<{ item_id: string; kind: string; currency: string; date: string; amount: string; count: number }>(sql`
    select case when o.kind = 'income' then o.source_id else o.target_id end as item_id,
           o.kind, a.currency, o.date::text as date, o.amount, count(*)::int as count
    from operations o
    join items a on a.id = case when o.kind = 'income' then o.target_id else o.source_id end
    where o.book_id = ${book.id} and o.deleted_at is null and o.kind in ('income', 'expense')
      and o.date between ${from} and ${to} and o.date <= ${now}
    group by 1, 2, 3, 4, 5`);
  const lines = new Map<string, { item_id: string; kind: string; currency: string; amount: number; count: number }>();
  for (const row of days.rows) {
    const currency = main ?? row.currency;
    const amount = convert(num(row.amount), row.currency, currency, rates, row.date);
    // Курса нет: сумма остается в своей валюте отдельной строкой
    const own = amount === undefined;
    const key = `${row.item_id}|${row.kind}|${own ? row.currency : currency}`;
    let line = lines.get(key);
    if (!line) lines.set(key, (line = { item_id: row.item_id, kind: row.kind, currency: own ? row.currency : currency, amount: 0, count: 0 }));
    line.amount += (amount ?? num(row.amount)) * row.count;
    line.count += row.count;
  }
  const categories = {
    rows: [...lines.values()].sort((a, b) => (a.kind === b.kind ? b.amount - a.amount : a.kind < b.kind ? -1 : 1)),
  };
  // Остаток счета на конец периода: начальный + зачисления − списания по дату to
  const accounts = await db.execute<{ id: string; currency: string; included: boolean; archived: boolean; balance: string }>(sql`
    select i.id, i.currency, i.included, i.archived,
           i.opening
           + coalesce((select sum(coalesce(o.target_amount, o.amount)) from operations o
                       where o.target_id = i.id and o.deleted_at is null and o.date <= ${to} and o.date <= ${now}), 0)
           - coalesce((select sum(o.amount) from operations o
                       where o.source_id = i.id and o.deleted_at is null and o.date <= ${to} and o.date <= ${now}), 0) as balance
    from items i
    where i.book_id = ${book.id} and i.kind = 'account' and i.deleted_at is null
    order by i.position, i.created_at`);

  const totals = new Map<string, { currency: string; balance: number; income: number; expense: number; net: number }>();
  const total = (currency: string) => {
    let row = totals.get(currency);
    if (!row) totals.set(currency, (row = { currency, balance: 0, income: 0, expense: 0, net: 0 }));
    return row;
  };
  // Остаток в основной валюте — по курсу на конец периода
  const inMain = (row: { currency: string; balance: string }) =>
    main ? convert(num(row.balance), row.currency, main, rates, to) : undefined;
  for (const row of accounts.rows) {
    // В общий баланс — счета с «Учитывать в общем балансе». Архивный тоже:
    // в архив уходит пустой счет, а на конец прошлого периода деньги на нем были
    if (!row.included) continue;
    const converted = inMain(row);
    if (converted === undefined) total(row.currency).balance += num(row.balance);
    else total(main!).balance += converted;
  }
  for (const row of categories.rows) {
    const line = total(row.currency);
    if (row.kind === "income") line.income += num(row.amount);
    else line.expense += num(row.amount);
  }
  for (const line of totals.values()) line.net = line.income - line.expense;

  return {
    from,
    to,
    categories: categories.rows.map((row) => ({
      itemId: row.item_id,
      kind: row.kind as "income" | "expense",
      currency: row.currency,
      amount: row.amount,
      count: row.count,
    })),
    accounts: accounts.rows.map((row) => {
      const converted = inMain(row);
      return {
        itemId: row.id,
        currency: row.currency,
        balance: num(row.balance),
        ...(converted !== undefined ? { mainBalance: converted } : {}),
      };
    }),
    totals: [...totals.values()],
  };
}
