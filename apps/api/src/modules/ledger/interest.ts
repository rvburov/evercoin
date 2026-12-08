// Проценты по счетам. Раз в месяц, после завершения дня начисления по поясу книги, worker
// (src/worker.ts) записывает операцию: вклад и вложения — доход «Проценты» →
// этот счет или счет для процентов, кредит — счет кредита → расход «Проценты
// по кредиту», долг растет. Только вперед: с дня, когда задали ставку.
// Сумма — interestFor из packages/domain, та же, что в макете.
import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, isNull, lte, or } from "drizzle-orm";
import { accrualDates, addDays, interestFor, localNow, type LedgerEntry } from "@evercoin/domain";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { books, items, operations, type Item } from "../../db/schema.js";
import { languageOf } from "../me/settings.js";
import { noteOverspend } from "../push/queue.js";
import { bumpRev } from "./books.js";
import { hasInterest, systemOf, type ItemSystem } from "./items.js";
import { colorFor } from "./templates.js";

const NAMES: Record<ItemSystem, Record<"ru" | "en", string>> = {
  interest: { ru: "Проценты", en: "Interest" },
  "loan-interest": { ru: "Проценты по кредиту", en: "Loan interest" },
};

// После какого дня считать: прошлое начисление или день, когда задали ставку
const afterOf = (account: Item) =>
  account.interestLast !== null && account.interestLast > (account.interestSince ?? "")
    ? account.interestLast
    : (account.interestSince ?? "");

// Дни начисления, для которых уже известен остаток на конец дня
function datesOf(account: Item, timezone: string, now: Date): string[] {
  if (
    account.interestRate === null ||
    account.interestDay === null ||
    account.interestSince === null ||
    account.archived ||
    account.deletedAt !== null ||
    !hasInterest(account.accountType)
  )
    return [];
  const lastCompleteDay = addDays(localNow(timezone, now).date, -1);
  return accrualDates(account.interestDay, afterOf(account), lastCompleteDay, account.interestUntil ?? undefined);
}

// Счета со ставкой, у которых пришел день начисления
export async function runDueInterest(ctx: Ctx, now = new Date()): Promise<number> {
  const rows = await ctx.db
    .select({ account: items, timezone: books.timezone })
    .from(items)
    .innerJoin(books, eq(books.id, items.bookId))
    .where(
      and(eq(items.kind, "account"), isNotNull(items.interestRate), eq(items.archived, false), isNull(items.deletedAt)),
    );
  let created = 0;
  for (const { account, timezone } of rows)
    if (datesOf(account, timezone, now).length > 0) created += await accrue(ctx, account.id, now);
  return created;
}

// Статья процентов книги: архивная возвращается на главную, удаленную
// заводим заново на языке владельца книги
async function systemItem(tx: Exec, bookId: string, ownerId: number, system: ItemSystem, rev: number) {
  const [found] = await tx
    .select()
    .from(items)
    .where(and(eq(items.bookId, bookId), eq(items.system, system), isNull(items.deletedAt)))
    .limit(1);
  if (found) {
    if (found.archived)
      await tx
        .update(items)
        .set({ archived: false, included: true, rev, updatedAt: new Date() })
        .where(eq(items.id, found.id));
    return found.id;
  }
  const kind = system === "interest" ? ("income" as const) : ("expense" as const);
  const siblings = await tx
    .select({ position: items.position })
    .from(items)
    .where(and(eq(items.bookId, bookId), eq(items.kind, kind), isNull(items.deletedAt)));
  const id = randomUUID();
  await tx.insert(items).values({
    id,
    bookId,
    kind,
    name: NAMES[system][await languageOf(tx, ownerId)],
    icon: "percent",
    color: colorFor(kind, siblings.length),
    position: Math.max(-1, ...siblings.map((row) => row.position)) + 1,
    system,
    rev,
  });
  return id;
}

// Куда зачислять проценты вклада: счет для процентов, если он жив и той же
// валюты, иначе сам вклад
async function payoutOf(tx: Exec, account: Item): Promise<string> {
  if (account.interestPayoutId === null) return account.id;
  const [payout] = await tx
    .select()
    .from(items)
    .where(and(eq(items.id, account.interestPayoutId), isNull(items.deletedAt)))
    .limit(1);
  return payout &&
    payout.kind === "account" &&
    !payout.archived &&
    payout.accountType !== "loan" &&
    payout.currency === account.currency
    ? payout.id
    : account.id;
}

async function accrue(ctx: Ctx, accountId: string, now: Date): Promise<number> {
  return ctx.db.transaction(async (tx) => {
    const load = async () => {
      const [row] = await tx
        .select({ account: items, timezone: books.timezone, ownerId: books.ownerId })
        .from(items)
        .innerJoin(books, eq(books.id, items.bookId))
        .where(eq(items.id, accountId))
        .limit(1);
      return row;
    };
    const early = await load();
    if (!early) return 0;
    // Сначала книга, потом счет — в том же порядке, что и запросы API.
    // Счет перечитываем после блокировки: ставку могли поменять
    const rev = await bumpRev(tx, early.account.bookId);
    const row = await load();
    const rate = row?.account.interestRate ?? null;
    if (!row || rate === null) return 0;
    const { account, timezone, ownerId } = row;
    const dates = datesOf(account, timezone, now);
    const lastDate = dates.at(-1);
    if (lastDate === undefined) return 0;

    const system = systemOf(account.accountType);
    const debt = system === "loan-interest";
    const tile = await systemItem(tx, account.bookId, ownerId, system, rev);
    const payout = debt ? tile : await payoutOf(tx, account);
    const entries: LedgerEntry[] = (
      await tx
        .select({
          sourceId: operations.sourceId,
          targetId: operations.targetId,
          amount: operations.amount,
          targetAmount: operations.targetAmount,
          date: operations.date,
        })
        .from(operations)
        .where(
          and(
            or(eq(operations.sourceId, account.id), eq(operations.targetId, account.id)),
            isNull(operations.deletedAt),
            lte(operations.date, lastDate),
          ),
        )
    ).map(({ targetAmount, ...entry }) => (targetAmount === null ? entry : { ...entry, targetAmount }));

    let from = afterOf(account);
    let created = 0;
    let lastOp: string | null = null;
    for (const date of dates) {
      const amount = interestFor(account, entries, rate, debt ? "debt" : "asset", from, date);
      from = date;
      if (amount <= 0 || !Number.isSafeInteger(amount)) continue;
      const entry = { sourceId: debt ? account.id : tile, targetId: payout, amount, date };
      await tx.insert(operations).values({
        id: randomUUID(),
        bookId: account.bookId,
        kind: debt ? "expense" : "income",
        ...entry,
        note: "",
        origin: "interest",
        rev,
      });
      // Проценты с процентов: начисление этого месяца — остаток следующего
      entries.push(entry);
      created += 1;
      lastOp = date;
    }
    await tx.update(items).set({ interestLast: lastDate, rev, updatedAt: new Date() }).where(eq(items.id, account.id));
    if (debt && lastOp) await noteOverspend(tx, { id: account.bookId, ownerId, timezone }, tile, lastOp);
    return created;
  });
}
