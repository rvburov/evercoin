// Проценты по счетам. Раз в месяц, после завершения дня начисления по поясу книги, worker
// (src/worker.ts) записывает операцию: вклад и вложения — доход «Проценты» →
// этот счет или счет для процентов, кредит — счет кредита → расход «Проценты
// по кредиту», долг растет. У кредита со счетом оплаты — платеж с этого счета
// в сам день: проценты в расход, остальное на кредит. С mode = reminder ничего
// не пишется, только уведомление: дату отмечает doneInterest.
// Только вперед: с дня, когда задали ставку.
// Сумма — interestFor из packages/domain, та же, что в макете.
import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, isNull, lte, or } from "drizzle-orm";
import { accountBalance, accrualDates, addDays, interestFor, localNow, splitPayment, type LedgerEntry } from "@evercoin/domain";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { books, items, operations, type Item, type Operation } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { languageOf, settingsOf } from "../me/settings.js";
import { noteInterest, noteOverspend } from "../push/queue.js";
import { bumpRev, type BookAccess } from "./books.js";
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

// Платеж со счета и напоминание — в сам день, во время повторов из настроек.
// Проценты на остаток — когда известен остаток на конец дня, после полуночи
const sameDay = (account: Item) => account.interestMode === "reminder" || account.interestPayFromId !== null;

// Дни начисления, которые уже пора записать или о которых пора напомнить
function datesOf(account: Item, timezone: string, now: Date, time: string): string[] {
  if (
    account.interestRate === null ||
    account.interestDay === null ||
    account.interestSince === null ||
    account.archived ||
    account.deletedAt !== null ||
    !hasInterest(account.accountType)
  )
    return [];
  const local = localNow(timezone, now);
  const lastDay = sameDay(account) && local.time >= time ? local.date : addDays(local.date, -1);
  return accrualDates(account.interestDay, afterOf(account), lastDay, account.interestUntil ?? undefined);
}

// Счета со ставкой, у которых пришел день начисления
export async function runDueInterest(ctx: Ctx, now = new Date()): Promise<number> {
  const rows = await ctx.db
    .select({ account: items, timezone: books.timezone, ownerId: books.ownerId })
    .from(items)
    .innerJoin(books, eq(books.id, items.bookId))
    .where(
      and(eq(items.kind, "account"), isNotNull(items.interestRate), eq(items.archived, false), isNull(items.deletedAt)),
    );
  let created = 0;
  const times = new Map<number, string>();
  for (const { account, timezone, ownerId } of rows) {
    if (!times.has(ownerId)) times.set(ownerId, (await settingsOf(ctx.db, ownerId)).repeatTime);
    const time = times.get(ownerId)!;
    const date = datesOf(account, timezone, now, time).at(-1);
    if (date === undefined) continue;
    if (account.interestMode === "operation") created += await accrue(ctx, account.id, now, time);
    else if (account.interestReminded !== date) await remind(ctx, { id: account.bookId, ownerId, timezone }, account, date);
  }
  return created;
}

// Уведомление о платеже или процентах: одно на дату. rev не трогаем —
// устройство видит дату само, по дню начисления
async function remind(ctx: Ctx, book: { id: string; ownerId: number; timezone: string }, account: Item, date: string) {
  await ctx.db.transaction(async (tx) => {
    const debt = systemOf(account.accountType) === "loan-interest";
    const interest = interestFor(
      account,
      await entriesOf(tx, account.id, date),
      account.interestRate ?? 0,
      debt ? "debt" : "asset",
      afterOf(account),
      date,
    );
    await noteInterest(tx, book, account, { debt, interest, payment: account.interestPayment, date });
    await tx.update(items).set({ interestReminded: date }).where(eq(items.id, account.id));
  });
}

// Движения счета до дня включительно
async function entriesOf(db: Exec, accountId: string, upTo: string): Promise<LedgerEntry[]> {
  const rows = await db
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
        or(eq(operations.sourceId, accountId), eq(operations.targetId, accountId)),
        isNull(operations.deletedAt),
        lte(operations.date, upTo),
      ),
    );
  return rows.map(({ targetAmount, ...entry }) => (targetAmount === null ? entry : { ...entry, targetAmount }));
}

// Напоминание записали или пропустили: следующее — через месяц. Операции
// устройство присылает отдельно
export async function doneInterest(ctx: Ctx, book: BookAccess, itemId: string, date: string) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const [account] = await tx
      .select()
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.bookId, book.id), isNull(items.deletedAt)))
      .limit(1);
    if (!account) throw new AppError(404, "common.not_found");
    if (account.interestRate === null || date <= afterOf(account)) return;
    if (date > addDays(localNow(book.timezone).date, 1)) throw new AppError(400, "common.validation", { field: "date" });
    await tx.update(items).set({ interestLast: date, rev, updatedAt: new Date() }).where(eq(items.id, account.id));
  });
}

// За сколько дней до даты операция уже считается этим платежом
const EARLY = 3;

// Платеж по кредиту уже записан — человеком или помощником из SMS банка:
// перевод на кредит или расход в статью процентов с похожей суммой
export async function closeInterestReminder(tx: Exec, book: BookAccess, op: Operation, rev: number) {
  if (op.kind === "income") return;
  const accounts = await tx
    .select()
    .from(items)
    .where(
      and(
        eq(items.bookId, book.id),
        eq(items.interestMode, "reminder"),
        eq(items.accountType, "loan"),
        isNotNull(items.interestRate),
        eq(items.archived, false),
        isNull(items.deletedAt),
      ),
    );
  if (!accounts.length) return;
  const today = localNow(book.timezone).date;
  const [target] = await tx.select({ system: items.system }).from(items).where(eq(items.id, op.targetId)).limit(1);
  for (const account of accounts) {
    const after = afterOf(account);
    const date = accrualDates(account.interestDay ?? 1, after, addDays(today, EARLY), account.interestUntil ?? undefined).at(-1);
    if (date === undefined || op.date < addDays(date, -EARLY) || op.date <= after) continue;
    const payment = account.interestPayment;
    const close = (sum: number, want: number) => Math.abs(sum - want) * 5 <= want;
    let mine = op.kind === "transfer" && op.targetId === account.id && (payment === null || op.amount * 5 <= payment * 6);
    if (op.kind === "expense" && (account.interestItemId ?? "") === (target?.system === "loan-interest" ? "" : op.targetId)) {
      const entries = await entriesOf(tx, account.id, date);
      mine = close(op.amount, interestFor(account, entries, account.interestRate ?? 0, "debt", after, date));
    }
    if (!mine) continue;
    await tx.update(items).set({ interestLast: date, rev, updatedAt: new Date() }).where(eq(items.id, account.id));
    return;
  }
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

// Счет, с которого платят кредит: жив, той же валюты и не кредит
async function payerOf(tx: Exec, account: Item): Promise<string | null> {
  if (account.interestPayFromId === null) return null;
  const [payer] = await tx.select().from(items).where(eq(items.id, account.interestPayFromId)).limit(1);
  return payer && payer.deletedAt === null && !payer.archived && payer.accountType !== "loan" && payer.currency === account.currency
    ? payer.id
    : null;
}

// Своя статья процентов, если она на месте, иначе общая
async function tileOf(tx: Exec, account: Item, ownerId: number, system: ItemSystem, rev: number) {
  if (account.interestItemId !== null) {
    const [own] = await tx.select().from(items).where(eq(items.id, account.interestItemId)).limit(1);
    if (own && own.deletedAt === null && !own.archived) return own.id;
  }
  return systemItem(tx, account.bookId, ownerId, system, rev);
}

async function accrue(ctx: Ctx, accountId: string, now: Date, time: string): Promise<number> {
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
    if (!row || rate === null || row.account.interestMode !== "operation") return 0;
    const { account, timezone, ownerId } = row;
    const dates = datesOf(account, timezone, now, time);
    const lastDate = dates.at(-1);
    if (lastDate === undefined) return 0;

    const system = systemOf(account.accountType);
    const debt = system === "loan-interest";
    const tile = await tileOf(tx, account, ownerId, system, rev);
    const payout = debt ? tile : await payoutOf(tx, account);
    const payer = debt ? await payerOf(tx, account) : null;
    const entries = await entriesOf(tx, account.id, lastDate);

    let from = afterOf(account);
    let created = 0;
    let lastOp: string | null = null;
    for (const date of dates) {
      const amount = interestFor(account, entries, rate, debt ? "debt" : "asset", from, date);
      from = date;
      if (amount < 0 || !Number.isSafeInteger(amount)) continue;
      const owed = -accountBalance(account, entries.filter((entry) => entry.date <= date));
      // Кредит со счетом оплаты: платеж с него, проценты — расход, остальное гасит долг
      const parts = payer && account.interestPayment ? splitPayment(account.interestPayment, amount, owed) : { interest: amount, principal: 0 };
      const made = [
        { kind: debt ? ("expense" as const) : ("income" as const), sourceId: debt ? (payer ?? account.id) : tile, targetId: payout, amount: parts.interest, date },
        ...(payer ? [{ kind: "transfer" as const, sourceId: payer, targetId: account.id, amount: parts.principal, date }] : []),
      ].filter((entry) => entry.amount > 0);
      for (const entry of made) {
        await tx.insert(operations).values({ id: randomUUID(), bookId: account.bookId, ...entry, note: "", origin: "interest", rev });
        // Проценты с процентов: начисление этого месяца — остаток следующего
        entries.push(entry);
        created += 1;
        lastOp = date;
      }
    }
    await tx.update(items).set({ interestLast: lastDate, rev, updatedAt: new Date() }).where(eq(items.id, account.id));
    if (debt && lastOp) await noteOverspend(tx, { id: account.bookId, ownerId, timezone }, tile, lastOp);
    return created;
  });
}
