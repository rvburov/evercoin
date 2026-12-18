// Проценты по счетам. Раз в месяц, после завершения дня начисления по поясу книги, worker
// (src/worker.ts) записывает операцию: вклад и вложения — доход «Проценты» →
// этот счет или счет для процентов, кредит — счет кредита → расход «Проценты
// по кредиту», долг растет. У кредита со счетом оплаты — платеж с этого счета
// в сам день: проценты в расход, остальное на кредит. С mode = reminder ничего
// не пишется, только уведомление: дату отмечает doneInterest.
// Только вперед: с дня, когда задали ставку.
// Сумма — interestFor из packages/domain, та же, что в макете.
import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import {
  accountBalance, addDays, afterOf as lastPaid, daysIn, dueDates, isScheduled, localNow, payOn, sideOf, splitPayment,
  type LedgerEntry, type PayRule,
} from "@evercoin/domain";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { books, items, operations, type Item, type Operation } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { askInChat, askedLater } from "../me/chat.js";
import { languageOf, settingsOf } from "../me/settings.js";
import { money, PUSH } from "../push/format.js";
import { noteDepositEnd, noteInterest, noteOverspend, noteValue } from "../push/queue.js";
import { bumpRev, type BookAccess } from "./books.js";
import { accountRest, hasInterest, systemKind, systemOf, type ItemSystem } from "./items.js";
import { colorFor } from "./templates.js";

const NAMES: Record<ItemSystem, Record<"ru" | "en", string>> = {
  interest: { ru: "Проценты", en: "Interest" },
  "loan-interest": { ru: "Проценты по кредиту", en: "Loan interest" },
  growth: { ru: "Вложения", en: "Investments" },
  loss: { ru: "Вложения", en: "Investments" },
};

// Расписание счета для общих расчетов: те же поля, что у устройств
const ruleOf = (account: Item): PayRule => ({
  rate: account.interestRate ?? 0,
  day: account.interestDay ?? 1,
  since: account.interestSince ?? "",
  ...(account.interestLast === null ? {} : { last: account.interestLast }),
  ...(account.interestUntil === null ? {} : { until: account.interestUntil }),
  ...(account.interestPayment === null ? {} : { payment: account.interestPayment }),
});
// После какого дня считать: прошлое начисление или день, когда задали ставку
const afterOf = (account: Item) => lastPaid(ruleOf(account));
const sideFor = (account: Item) => sideOf(account.accountType, account.terms);
const dueOn = (account: Item, entries: readonly LedgerEntry[], after: string, date: string) =>
  payOn(account, entries, ruleOf(account), account.terms, sideFor(account), after, date);
// Прежние кредиты без условий: платеж со счета оплаты делится на проценты и долг
const isLegacy = (account: Item) => account.terms?.method === undefined && account.terms?.view !== "credit-card";

// Платеж со счета и напоминание — в сам день, во время повторов из настроек.
// Проценты на остаток — когда известен остаток на конец дня, после полуночи
const sameDay = (account: Item) => account.interestMode === "reminder" || account.interestPayFromId !== null;

// Дни начисления, которые уже пора записать или о которых пора напомнить:
// напоминание приходит за terms.before дней
function datesOf(account: Item, timezone: string, now: Date, time: string, remind = account.interestMode === "reminder"): string[] {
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
  const lastDay = (remind || sameDay(account)) && local.time >= time ? local.date : addDays(local.date, -1);
  return dueDates(ruleOf(account), account.terms, afterOf(account), remind ? addDays(lastDay, account.terms?.before ?? 0) : lastDay);
}

// Счета со ставкой, у которых пришел день начисления
export async function runDueInterest(ctx: Ctx, now = new Date()): Promise<number> {
  const rows = await ctx.db
    .select({ account: items, timezone: books.timezone, ownerId: books.ownerId })
    .from(items)
    .innerJoin(books, eq(books.id, items.bookId))
    .where(
      and(
        eq(items.kind, "account"),
        or(isNotNull(items.interestRate), sql`${items.terms} ? 'remindDay'`),
        eq(items.archived, false),
        isNull(items.deletedAt),
      ),
    );
  let created = 0;
  const times = new Map<number, string>();
  for (const { account, timezone, ownerId } of rows) {
    if (!times.has(ownerId)) times.set(ownerId, (await settingsOf(ctx.db, ownerId)).repeatTime);
    const time = times.get(ownerId)!;
    const book = { id: account.bookId, ownerId, timezone };
    await remindTerms(ctx, book, account, localNow(timezone, now), time);
    if (account.interestRate === null) continue;
    // Платить не с чего — только напомнить
    const manual = account.interestMode === "reminder" || (isScheduled(account.terms) && (await payerOf(ctx.db, account)) === null);
    const date = datesOf(account, timezone, now, time, manual).at(-1);
    if (date === undefined) continue;
    if (!manual) created += await accrue(ctx, account.id, now, time);
    else if (account.interestReminded !== date) await remind(ctx, book, account, date);
  }
  return created;
}

// Срок вклада заканчивается; пора обновить стоимость вложений. Одно уведомление
// на дату: ключ очереди не дает второго
async function remindTerms(ctx: Ctx, book: { id: string; ownerId: number; timezone: string }, account: Item, local: { date: string; time: string }, time: string) {
  if (local.time < time) return;
  const { terms, accountType, interestUntil } = account;
  if (accountType === "deposit" && interestUntil !== null && terms && local.date === addDays(interestUntil, -(terms.before ?? 3)))
    await noteDepositEnd(ctx.db, book, account, interestUntil);
  if (accountType === "investment" && terms?.remindDay !== undefined && terms.valued !== local.date) {
    const last = daysIn(Number(local.date.slice(0, 4)), Number(local.date.slice(5, 7)));
    const due = Number(local.date.slice(8)) === Math.min(terms.remindDay, last);
    if (due || (await askedLater(ctx.db, book.ownerId, account.id, local.date))) await askValue(ctx, book, account, local.date);
  }
}

// Уведомление и вопрос в переписке: в ответ достаточно суммы. Одно на дату
async function askValue(ctx: Ctx, book: { id: string; ownerId: number; timezone: string }, account: Item, date: string) {
  const lang = await languageOf(ctx.db, book.ownerId);
  const words = PUSH[lang];
  await ctx.db.transaction(async (tx) => {
    const rest = await accountRest(tx, account, date);
    const asked = await askInChat(tx, {
      userId: book.ownerId,
      bookId: book.id,
      id: `value-${account.id}-${date}`,
      text: words.askValue(account.name, money(rest, account.currency ?? "RUB", false, lang)),
      options: [{ label: words.valueSame, value: "same" }, { label: words.valueLater, value: "tomorrow" }],
      payload: { value: { accountId: account.id } },
    });
    if (asked) await noteValue(tx, book, account, date);
  });
}

// Уведомление о платеже или процентах: одно на дату. rev не трогаем —
// устройство видит дату само, по дню начисления
async function remind(ctx: Ctx, book: { id: string; ownerId: number; timezone: string }, account: Item, date: string) {
  await ctx.db.transaction(async (tx) => {
    const due = dueOn(account, await entriesOf(tx, account.id, date), afterOf(account), date);
    const payment = isLegacy(account) ? account.interestPayment : due.interest + due.principal || null;
    // Долг уже погашен — напоминать не о чем
    if (!isScheduled(account.terms) || payment)
      await noteInterest(tx, book, account, { debt: sideFor(account) === "debt" || isScheduled(account.terms), interest: due.interest, payment, date });
    await tx.update(items).set({ interestReminded: date }).where(eq(items.id, account.id));
  });
}

// Ближайший платеж или начисление — для ответа помощника; null — платить нечего
export async function nextPayment(db: Exec, account: Item, today: string): Promise<{ date: string; interest: number; principal: number } | null> {
  if (account.archived || account.interestRate === null || account.interestSince === null) return null;
  const after = afterOf(account);
  const date = dueDates(ruleOf(account), account.terms, after, addDays(today, 400))[0];
  if (date === undefined) return null;
  const due = dueOn(account, await entriesOf(db, account.id, date), after, date);
  if (isLegacy(account) && account.interestPayment) return { date, interest: due.interest, principal: Math.max(account.interestPayment - due.interest, 0) };
  return { date, ...due };
}

// Движения счета до дня включительно
async function entriesOf(db: Exec, accountId: string, upTo: string): Promise<(LedgerEntry & { id?: string })[]> {
  const rows = await db
    .select({
      id: operations.id,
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

// Отдельный пропуск можно повторять. При оплате устаревшая дата отменяет всю запись.
export async function doneInterest(ctx: Ctx, book: BookAccess, itemId: string, date: string, payment?: "interest" | "partial") {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const [account] = await tx
      .select()
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.bookId, book.id), isNull(items.deletedAt)))
      .limit(1);
    if (!account) throw new AppError(404, "common.not_found");
    if (account.interestRate === null || date <= afterOf(account)) {
      if (payment) throw new AppError(409, "ledger.changed");
      return;
    }
    if (payment) {
      if (account.archived || !dueDates(ruleOf(account), account.terms, addDays(date, -1), date).length)
        throw new AppError(409, "ledger.changed");
      // Частичный возврат до конца срока оставляет напоминание на остаток.
      if (payment === "partial") {
        if (account.terms?.method !== "end" || date <= localNow(book.timezone).date)
          throw new AppError(409, "ledger.changed");
        return;
      }
    }
    // Платеж внесли заранее: ближайшая дата — до двух месяцев вперед
    if (date > addDays(localNow(book.timezone).date, 62)) throw new AppError(400, "common.validation", { field: "date" });
    await tx.update(items).set({ interestLast: date, rev, updatedAt: new Date() }).where(eq(items.id, account.id));
  });
}

// За сколько дней до даты операция уже считается этим платежом
const EARLY = 3;

// Платеж уже записан — человеком или помощником из SMS банка: перевод на кредит
// (у выданного займа — с него) или расход в статью процентов с похожей суммой
export async function closeInterestReminder(tx: Exec, book: BookAccess, op: Operation, rev: number) {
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
  const close = (sum: number, want: number) => Math.abs(sum - want) * 5 <= want;
  for (const account of accounts) {
    const debt = sideFor(account) === "debt";
    if (op.kind === "income" && debt) continue;
    const early = Math.max(EARLY, account.terms?.before ?? 0);
    const after = afterOf(account);
    const date = dueDates(ruleOf(account), account.terms, after, addDays(today, early)).at(-1);
    if (date === undefined || op.date < addDays(date, -early) || op.date <= after) continue;
    const entries = await entriesOf(tx, account.id, date);
    const moved = op.kind === "transfer" && (debt ? op.targetId : op.sourceId) === account.id;
    let mine = false;
    if (isScheduled(account.terms)) {
      // Сколько ждали до этой операции. Платеж по карте закрыт, когда внесли все
      const before = entries.filter((entry) => entry.id !== op.id);
      const due = dueOn(account, before, after, date);
      const card = account.terms?.view === "credit-card";
      mine = moved && (card ? dueOn(account, entries, after, date).principal === 0 : close(op.amount, due.principal) || close(op.amount, due.interest + due.principal));
      mine ||= op.forId === account.id && due.principal === 0 && close(op.amount, due.interest);
    } else {
      const payment = account.interestPayment;
      mine = debt && moved && (payment === null || op.amount * 5 <= payment * 6);
      if (op.kind === "expense" && (account.interestItemId ?? "") === (target?.system === "loan-interest" ? "" : op.targetId))
        mine = close(op.amount, dueOn(account, entries, after, date).interest);
    }
    if (!mine) continue;
    await tx.update(items).set({ interestLast: date, rev, updatedAt: new Date() }).where(eq(items.id, account.id));
    return;
  }
}

// Статья процентов книги: архивная возвращается на главную, удаленную
// заводим заново на языке владельца книги
export async function systemItem(tx: Exec, bookId: string, ownerId: number, system: ItemSystem, rev: number) {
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
  const kind = systemKind(system);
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
    icon: system === "growth" || system === "loss" ? "chart" : "percent",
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

    const system = systemOf(account.accountType, account.terms);
    const debt = system === "loan-interest";
    const scheduled = isScheduled(account.terms);
    const payer = debt || scheduled ? await payerOf(tx, account) : null;
    if (scheduled && payer === null) return 0;
    const tile = rate > 0 ? await tileOf(tx, account, ownerId, system, rev) : "";
    const payout = debt ? tile : scheduled ? payer! : await payoutOf(tx, account);
    const entries = await entriesOf(tx, account.id, lastDate);

    let from = afterOf(account);
    let created = 0;
    let lastOp: string | null = null;
    for (const date of dates) {
      const due = dueOn(account, entries, from, date);
      from = date;
      if (due.interest < 0 || !Number.isSafeInteger(due.interest)) continue;
      const owed = -accountBalance(account, entries.filter((entry) => entry.date <= date));
      // Прежний кредит со счетом оплаты: платеж с него, проценты — расход, остальное гасит долг
      const parts = !scheduled && payer && account.interestPayment ? splitPayment(account.interestPayment, due.interest, owed) : due;
      const made = [
        { kind: debt ? ("expense" as const) : ("income" as const), sourceId: debt ? (payer ?? account.id) : tile, targetId: payout, amount: parts.interest, date },
        ...(payer
          ? [{ kind: "transfer" as const, sourceId: debt ? payer : account.id, targetId: debt ? account.id : payer, amount: parts.principal, date }]
          : []),
      ].filter((entry) => entry.amount > 0);
      for (const entry of made) {
        await tx.insert(operations).values({ id: randomUUID(), bookId: account.bookId, ...entry, note: "", origin: "interest", forId: account.id, rev });
        // Проценты с процентов: начисление этого месяца — остаток следующего
        entries.push(entry);
        created += 1;
        lastOp = date;
      }
    }
    await tx.update(items).set({ interestLast: lastDate, rev, updatedAt: new Date() }).where(eq(items.id, account.id));
    if (debt && tile && lastOp) await noteOverspend(tx, { id: account.bookId, ownerId, timezone }, tile, lastOp);
    return created;
  });
}
