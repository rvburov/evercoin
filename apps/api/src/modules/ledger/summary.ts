// Итоги периода — их окончательно считает сервер (docs/ARCHITECTURE.md, решение 3).
// Суммы в валюте счета: доход — в валюте счета зачисления, расход — счета списания.
import { sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import type { BookAccess } from "./books.js";

const num = (value: unknown) => Number(value ?? 0);

export async function summary(ctx: Ctx, book: Pick<BookAccess, "id">, from: string, to: string) {
  return ctx.db.transaction(
    (tx) => summarize(tx, book, from, to),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

async function summarize(db: Exec, book: Pick<BookAccess, "id">, from: string, to: string) {
  const categories = await db.execute<{ item_id: string; kind: string; currency: string; amount: string; count: number }>(sql`
    select case when o.kind = 'income' then o.source_id else o.target_id end as item_id,
           o.kind, a.currency, sum(o.amount) as amount, count(*)::int as count
    from operations o
    join items a on a.id = case when o.kind = 'income' then o.target_id else o.source_id end
    where o.book_id = ${book.id} and o.deleted_at is null and o.kind in ('income', 'expense')
      and o.date between ${from} and ${to}
    group by 1, 2, 3
    order by 2, 4 desc`);
  // Остаток счета на конец периода: начальный + зачисления − списания по дату to
  const accounts = await db.execute<{ id: string; currency: string; included: boolean; archived: boolean; balance: string }>(sql`
    select i.id, i.currency, i.included, i.archived,
           i.opening
           + coalesce((select sum(coalesce(o.target_amount, o.amount)) from operations o
                       where o.target_id = i.id and o.deleted_at is null and o.date <= ${to}), 0)
           - coalesce((select sum(o.amount) from operations o
                       where o.source_id = i.id and o.deleted_at is null and o.date <= ${to}), 0) as balance
    from items i
    where i.book_id = ${book.id} and i.kind = 'account' and i.deleted_at is null
    order by i.position, i.created_at`);

  const totals = new Map<string, { currency: string; balance: number; income: number; expense: number; net: number }>();
  const total = (currency: string) => {
    let row = totals.get(currency);
    if (!row) totals.set(currency, (row = { currency, balance: 0, income: 0, expense: 0, net: 0 }));
    return row;
  };
  for (const row of accounts.rows) {
    // В общий баланс — счета с «Учитывать в общем балансе». Архивный тоже:
    // в архив уходит пустой счет, а на конец прошлого периода деньги на нем были
    if (row.included) total(row.currency).balance += num(row.balance);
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
      amount: num(row.amount),
      count: row.count,
    })),
    accounts: accounts.rows.map((row) => ({ itemId: row.id, currency: row.currency, balance: num(row.balance) })),
    totals: [...totals.values()],
  };
}
