// Доходы, счета и расходы. Планы по месяцам хранятся историей.
// Удаление: с операциями или повтором — в архив (операции остаются), пустой — удаляется.
import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { books, items, operations, repeatRules, type Item } from "../../db/schema.js";
import { cleanName as tidyName, isScheduled, localNow, monthStart, nameIssue, sideOf, startOf, type Terms } from "@evercoin/domain";
import { AppError } from "../../lib/errors.js";
import { getSettings } from "../me/settings.js";
import { noteOverspend } from "../push/queue.js";
import { bumpRev, type BookAccess } from "./books.js";
import { publicOperation } from "./operations.js";
import { plansOf, writePlan } from "./plans.js";
import { resolveFlow } from "./validate.js";

export type ItemKind = Item["kind"];
export type AccountType = NonNullable<Item["accountType"]>;
export type ItemSystem = NonNullable<Item["system"]>;

export interface InterestInput {
  rate: number;
  day: number;
  payoutId?: string | null;
  until?: string | null;
  // В день начисления записать операцию или только напомнить
  mode?: Item["interestMode"];
  // Кредит: счет, с которого платят, и платеж в месяц (проценты и долг вместе)
  payFromId?: string | null;
  payment?: number | null;
  // Своя статья процентов вместо общей
  itemId?: string | null;
}

// Проценты бывают у вклада, вложений и кредита
export const hasInterest = (type: AccountType | null) => type === "deposit" || type === "investment" || type === "loan";
// Вклад, вложения и выданный займ — проценты на плюс, доход «Проценты»;
// кредит и взятый займ — на долг, расход
export const systemOf = (type: AccountType | null, terms?: Terms | null): "interest" | "loan-interest" =>
  sideOf(type, terms) === "debt" ? "loan-interest" : "interest";
// Статья, которую заводит приложение: доход или расход
export const systemKind = (system: ItemSystem) => (system === "interest" || system === "growth" ? ("income" as const) : ("expense" as const));

export const NO_INTEREST = {
  interestRate: null,
  interestDay: null,
  interestPayoutId: null,
  interestUntil: null,
  interestSince: null,
  interestLast: null,
  interestMode: "operation" as const,
  interestPayFromId: null,
  interestPayment: null,
  interestItemId: null,
  interestReminded: null,
};

export interface ItemInput {
  id?: string;
  kind: ItemKind;
  name: string;
  icon: string;
  color?: string | null;
  currency?: string;
  opening?: number;
  included?: boolean;
  position?: number;
  // План в месяц с текущего месяца
  budget?: number;
  accountType?: AccountType;
  interest?: InterestInput | null;
  // Условия счета: вид, срок, лимит карты, бумаги вложений
  terms?: Terms | null;
  system?: ItemSystem;
  // Подсказка помощнику
  hint?: string;
}

export type ItemPatch = Partial<Omit<ItemInput, "id" | "kind" | "budget" | "system">> & { archived?: boolean };

const cleanName = (raw: string) => {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name) throw new AppError(400, "common.validation", { field: "name" });
  return name;
};

// Название с экрана — та же проверка, что у помощника (packages/domain,
// names.ts): без повтора подряд, до 40 знаков, счет — не как другой счет.
// Только новое или измененное: прежние названия правкам не мешают
export async function checkName(db: Exec, bookId: string, kind: ItemKind, raw: string, before?: Item) {
  const name = tidyName(raw);
  if (before && name === tidyName(before.name)) return;
  const others =
    kind === "account"
      ? (
          await db
            .select({ id: items.id, name: items.name })
            .from(items)
            .where(and(eq(items.bookId, bookId), eq(items.kind, "account"), eq(items.archived, false), isNull(items.deletedAt)))
        )
          .filter((row) => row.id !== before?.id)
          .map((row) => row.name)
      : [];
  const issue = nameIssue(name, others);
  if (!issue) return;
  if (issue.issue === "empty") throw new AppError(400, "common.validation", { field: "name" });
  if (issue.issue === "taken") throw new AppError(409, "ledger.name_taken");
  throw new AppError(400, issue.issue === "repeat" ? "ledger.name_repeat" : "ledger.name_long", { fixed: issue.fixed });
}

export function publicItem(item: Item, plans: Map<string, number>) {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    icon: item.icon,
    color: item.color,
    currency: item.currency,
    opening: item.opening,
    included: item.included,
    archived: item.archived,
    position: item.position,
    // План в месяц, один для всех месяцев
    budget: plans.get(item.id) ?? 0,
    accountType: item.accountType,
    interest:
      item.interestRate === null
        ? null
        : {
            rate: item.interestRate,
            day: item.interestDay ?? 1,
            payoutId: item.interestPayoutId,
            until: item.interestUntil,
            since: item.interestSince ?? "",
            last: item.interestLast,
            mode: item.interestMode,
            payFromId: item.interestPayFromId,
            payment: item.interestPayment,
            itemId: item.interestItemId,
          },
    terms: item.terms ?? null,
    system: item.system,
    hint: item.hint,
    rev: item.rev,
    deleted: item.deletedAt !== null,
  };
}

// Первое число текущего месяца по часам книги
export const currentMonth = (timeZone: string) => monthStart(localNow(timeZone).date);

export async function listItems(ctx: Ctx, book: BookAccess) {
  const rows = await ctx.db
    .select()
    .from(items)
    .where(and(eq(items.bookId, book.id), isNull(items.deletedAt)))
    .orderBy(asc(items.kind), asc(items.position), asc(items.createdAt));
  const plans = await plansOf(ctx.db, rows.map((row) => row.id));
  return rows.map((row) => publicItem(row, plans));
}

// Строка книги для изменения. Удаленная — 404
export async function itemFor(db: Exec, bookId: string, itemId: string): Promise<Item> {
  const [item] = await db
    .select()
    .from(items)
    .where(and(eq(items.id, itemId), eq(items.bookId, bookId), isNull(items.deletedAt)))
    .limit(1);
  if (!item) throw new AppError(404, "common.not_found");
  return item;
}

async function itemUsed(db: Exec, itemId: string): Promise<boolean> {
  const [op] = await db
    .select({ id: operations.id })
    .from(operations)
    .where(and(or(eq(operations.sourceId, itemId), eq(operations.targetId, itemId)), isNull(operations.deletedAt)))
    .limit(1);
  if (op) return true;
  const [rule] = await db
    .select({ id: repeatRules.id })
    .from(repeatRules)
    .where(and(or(eq(repeatRules.sourceId, itemId), eq(repeatRules.targetId, itemId)), isNull(repeatRules.deletedAt)))
    .limit(1);
  return rule !== undefined;
}

async function itemOut(db: Exec, item: Item) {
  return publicItem(item, await plansOf(db, [item.id]));
}

const invalid = (field: string) => new AppError(400, "common.validation", { field });

// Статья или счет книги, не удаленные и не в архиве
async function openItem(db: Exec, bookId: string, id: string): Promise<Item | undefined> {
  const [item] = await db
    .select()
    .from(items)
    .where(and(eq(items.id, id), eq(items.bookId, bookId), eq(items.archived, false), isNull(items.deletedAt)))
    .limit(1);
  return item;
}

// Поля процентов счета после правки. Ставка — только у вклада, вложений
// и кредита; счет для процентов — другой свой счет той же валюты, не кредит.
// Новая ставка начисляется с сегодняшнего дня книги, правка прежней сохраняет
// начало и последнее начисление: прошлое не досчитывается
async function interestColumns(
  db: Exec,
  book: BookAccess,
  account: { id: string; accountType: AccountType | null; currency: string | null; terms: Terms | null },
  input: InterestInput | null | undefined,
  before?: Item,
) {
  const running = before !== undefined && before.interestRate !== null;
  if (input === undefined) {
    if (!running) return {};
    if (!hasInterest(account.accountType) || account.terms?.view === "debts") return NO_INTEREST;
    return {
      ...(account.accountType === "loan" || before.interestPayoutId === account.id ? { interestPayoutId: null } : {}),
      // Тип сменился на другую сторону: счет оплаты и статья были не про нее
      ...(sideOf(account.accountType, account.terms) !== sideOf(before.accountType, before.terms)
        ? { interestPayFromId: null, interestPayment: null, interestItemId: null }
        : {}),
    };
  }
  if (input === null) return NO_INTEREST;
  if (!hasInterest(account.accountType) || account.terms?.view === "debts") throw invalid("interest");
  // Без ставки — только расписание: рассрочка, день возврата, платеж по карте
  if (input.rate === 0 && !isScheduled(account.terms)) throw invalid("rate");
  if (account.terms?.method === "end" && !input.until) throw invalid("until");
  const payoutId = input.payoutId ?? null;
  if (payoutId !== null) {
    if (account.accountType === "loan" || payoutId === account.id) throw invalid("payoutId");
    const [payout] = await db
      .select()
      .from(items)
      .where(and(eq(items.id, payoutId), eq(items.bookId, book.id), isNull(items.deletedAt)))
      .limit(1);
    if (
      !payout ||
      payout.kind !== "account" ||
      payout.archived ||
      payout.accountType === "loan" ||
      payout.currency !== account.currency
    )
      throw invalid("payoutId");
  }
  const loan = account.accountType === "loan";
  // Не прислали — остается прежнее: помощник меняет только ставку и срок
  const debt = sideOf(account.accountType, account.terms) === "debt";
  const kept = running && debt === (sideOf(before.accountType, before.terms) === "debt") ? before : undefined;
  const payFromId = input.payFromId === undefined ? (kept?.interestPayFromId ?? null) : input.payFromId;
  // Прежнему кредиту платеж нужен только со счетом оплаты, графику — всегда
  const payment = payFromId === null && !isScheduled(account.terms) ? null : input.payment === undefined ? (kept?.interestPayment ?? null) : input.payment;
  const ownItemId = input.itemId === undefined ? (kept?.interestItemId ?? null) : input.itemId;
  if (input.payFromId) {
    const payer = loan && input.payFromId !== account.id ? await openItem(db, book.id, input.payFromId) : undefined;
    if (payer?.kind !== "account" || payer.accountType === "loan" || payer.currency !== account.currency)
      throw invalid("payFromId");
  }
  if (input.itemId && (await openItem(db, book.id, input.itemId))?.kind !== (debt ? "expense" : "income"))
    throw invalid("itemId");
  const mode = input.mode ?? (running ? before.interestMode : "operation");
  // День выдачи поставили или поменяли — считаем от него: прошлые платежи
  // уже в остатке счета
  const today = localNow(book.timezone).date;
  const begun =
    running && (account.terms?.start === undefined || account.terms.start === before.terms?.start)
      ? { since: before.interestSince ?? today, last: before.interestLast }
      : startOf({ rate: input.rate, day: input.day, until: input.until ?? undefined }, account.terms, today);
  const lastDone = running && before.interestLast !== null && before.interestLast > (begun.last ?? "") ? before.interestLast : (begun.last ?? null);
  return {
    interestMode: mode,
    interestPayFromId: payFromId,
    interestPayment: payment,
    interestItemId: ownItemId,
    interestReminded: running && before.interestDay === input.day ? before.interestReminded : null,
    interestRate: input.rate,
    interestDay: input.day,
    interestPayoutId: payoutId,
    interestUntil: input.until ?? null,
    interestSince: begun.since,
    interestLast: lastDone,
  };
}

// Условия после правки. Сменили тип, а условий не прислали — прежние не подходят
async function termsColumn(db: Exec, book: BookAccess, accountType: AccountType | null, input: Terms | null | undefined, before?: Item) {
  if (input === undefined) return before && accountType === before.accountType ? (before.terms ?? null) : null;
  if (input === null) return null;
  if (input.view !== undefined && accountType !== "loan") throw invalid("view");
  if (input.dividendsId !== undefined && (await openItem(db, book.id, input.dividendsId))?.kind !== "account") throw invalid("dividendsId");
  return input;
}

// Статья процентов нужна, пока у счета ее стороны есть ставка
async function checkInterestLink(db: Exec, item: Item) {
  if (item.system !== "interest" && item.system !== "loan-interest") return;
  const accounts = await db
    .select({ accountType: items.accountType, terms: items.terms })
    .from(items)
    .where(
      and(
        eq(items.bookId, item.bookId),
        eq(items.kind, "account"),
        eq(items.archived, false),
        isNull(items.deletedAt),
        gt(items.interestRate, 0),
        // Со своей статьей общая не нужна
        isNull(items.interestItemId),
      ),
    );
  if (accounts.some((account) => hasInterest(account.accountType) && systemOf(account.accountType, account.terms) === item.system))
    throw new AppError(409, "ledger.interest_linked");
}

export async function createItem(ctx: Ctx, book: BookAccess, userId: number, input: ItemInput) {
  const isAccount = input.kind === "account";
  if (!isAccount && input.currency !== undefined) throw new AppError(400, "ledger.currency_kind");
  if (!isAccount && input.accountType !== undefined) throw invalid("accountType");
  if (!isAccount && (input.interest || input.terms)) throw invalid("interest");
  if (input.system !== undefined && input.kind !== systemKind(input.system))
    throw invalid("system");
  const currency = isAccount ? (input.currency ?? (await getSettings(ctx, userId)).currency) : null;
  const name = cleanName(input.name);
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const id = input.id ?? randomUUID();
    const [existing] = await tx.select().from(items).where(eq(items.id, id)).limit(1);
    if (existing) {
      // Повторная отправка того же: отдаем уже созданное
      if (existing.bookId !== book.id) throw new AppError(409, "ledger.id_taken");
      return { item: await itemOut(tx, existing), created: false };
    }
    if (input.system !== undefined) {
      const [taken] = await tx
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.bookId, book.id), eq(items.system, input.system), isNull(items.deletedAt)))
        .limit(1);
      if (taken) throw new AppError(409, "ledger.system_taken");
    }
    const accountType = isAccount ? (input.accountType ?? null) : null;
    const terms = isAccount ? await termsColumn(tx, book, accountType, input.terms) : null;
    const interest = isAccount ? await interestColumns(tx, book, { id, accountType, currency, terms }, input.interest) : {};
    const [item] = await tx
      .insert(items)
      .values({
        id,
        bookId: book.id,
        kind: input.kind,
        name,
        icon: input.icon,
        color: input.color ?? null,
        currency,
        opening: isAccount ? (input.opening ?? 0) : 0,
        included: isAccount ? (input.included ?? true) : true,
        position: input.position ?? 0,
        accountType,
        terms,
        ...interest,
        system: input.system ?? null,
        hint: input.hint?.trim() ?? "",
        rev,
      })
      .returning();
    if (!item) throw new Error("строка не создана");
    if (input.budget !== undefined && !isAccount) await writePlan(tx, item, currentMonth(book.timezone), input.budget);
    return { item: await itemOut(tx, item), created: true };
  });
}

export async function updateItem(ctx: Ctx, book: BookAccess, itemId: string, patch: ItemPatch) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const item = await itemFor(tx, book.id, itemId);
    const isAccount = item.kind === "account";
    if (patch.currency !== undefined) {
      if (!isAccount) throw new AppError(400, "ledger.currency_kind");
      if (patch.currency !== item.currency && (await itemUsed(tx, item.id))) {
        throw new AppError(409, "ledger.currency_locked");
      }
    }
    if (!isAccount && patch.accountType !== undefined) throw invalid("accountType");
    if (!isAccount && (patch.interest || patch.terms)) throw invalid("interest");
    const archiving = patch.archived === true && !item.archived;
    if (archiving) {
      await checkInterestLink(tx, item);
      await checkEmpty(tx, { ...item, opening: patch.opening ?? item.opening }, localNow(book.timezone).date);
    }
    const accountType = patch.accountType ?? item.accountType;
    const terms = isAccount ? await termsColumn(tx, book, accountType, patch.terms, item) : null;
    // Счет в архиве процентов не получает; вернули — ставку задают заново
    const interest = !isAccount
      ? {}
      : archiving
        ? NO_INTEREST
        : await interestColumns(
            tx,
            book,
            { id: item.id, accountType, currency: patch.currency ?? item.currency, terms },
            patch.interest,
            item,
          );
    const [updated] = await tx
      .update(items)
      .set({
        ...(patch.name === undefined ? {} : { name: cleanName(patch.name) }),
        ...(patch.icon === undefined ? {} : { icon: patch.icon }),
        ...(patch.color === undefined ? {} : { color: patch.color }),
        ...(patch.currency === undefined ? {} : { currency: patch.currency }),
        ...(patch.opening === undefined || !isAccount ? {} : { opening: patch.opening }),
        ...(patch.included === undefined || !isAccount ? {} : { included: patch.included }),
        ...(patch.archived === undefined ? {} : { archived: patch.archived }),
        ...(patch.archived === false ? { closeUndo: null } : {}),
        ...(patch.position === undefined ? {} : { position: patch.position }),
        ...(patch.accountType === undefined ? {} : { accountType: patch.accountType }),
        ...(patch.hint === undefined ? {} : { hint: patch.hint.trim() }),
        terms,
        ...interest,
        rev,
        updatedAt: new Date(),
      })
      .where(eq(items.id, item.id))
      .returning();
    return itemOut(tx, updated ?? item);
  });
}

// План в месяц, один для всех месяцев
export async function setPlan(ctx: Ctx, book: BookAccess, itemId: string, amount: number) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const item = await itemFor(tx, book.id, itemId);
    if (item.kind === "account") throw new AppError(400, "common.validation", { field: "kind" });
    await writePlan(tx, item, currentMonth(book.timezone), amount);
    const [updated] = await tx.update(items).set({ rev, updatedAt: new Date() }).where(eq(items.id, item.id)).returning();
    return itemOut(tx, updated ?? item);
  });
}

// Остаток счета на конец дня или по всем операциям, если дата не задана
export async function accountRest(db: Exec, item: Item, through?: string): Promise<number> {
  const [row] = (
    await db.execute<{ rest: string | null }>(sql`
      select sum(case when ${operations.targetId} = ${item.id} then coalesce(${operations.targetAmount}, ${operations.amount}) else 0 end)
           - sum(case when ${operations.sourceId} = ${item.id} then ${operations.amount} else 0 end) as rest
      from ${operations}
      where ${operations.bookId} = ${item.bookId} and ${operations.deletedAt} is null
        and (${operations.sourceId} = ${item.id} or ${operations.targetId} = ${item.id})
        ${through ? sql`and ${operations.date} <= ${through}` : sql``}`)
  ).rows;
  return Number(BigInt(item.opening) + BigInt(row?.rest ?? 0));
}

async function checkScheduled(db: Exec, item: Item, today: string) {
  const [future] = await db
    .select({ id: operations.id })
    .from(operations)
    .where(and(
      eq(operations.bookId, item.bookId),
      isNull(operations.deletedAt),
      gt(operations.date, today),
      or(eq(operations.sourceId, item.id), eq(operations.targetId, item.id)),
    ))
    .limit(1);
  if (future) throw new AppError(409, "ledger.account_future");
  const [repeat] = await db
    .select({ id: repeatRules.id })
    .from(repeatRules)
    .where(and(
      eq(repeatRules.bookId, item.bookId),
      isNull(repeatRules.deletedAt),
      isNotNull(repeatRules.nextDate),
      or(eq(repeatRules.sourceId, item.id), eq(repeatRules.targetId, item.id)),
    ))
    .limit(1);
  if (repeat) throw new AppError(409, "ledger.account_repeat");
}

// Удалить можно только пустой счет: иначе баланс изменился бы без операции.
// Остаток сначала переводят на свой счет или списывают в расход, долг — доходом
async function checkEmpty(db: Exec, item: Item, today: string) {
  if (item.kind !== "account") return;
  if ((await accountRest(db, item, today)) !== 0) throw new AppError(409, "ledger.account_not_empty");
  await checkScheduled(db, item, today);
}

// С операциями или повтором — в архив, пустой — удаляется. Архивный счет
// остается в общем балансе прошлых периодов: «Учитывать» не снимаем
export async function removeItem(ctx: Ctx, book: BookAccess, itemId: string) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const item = await itemFor(tx, book.id, itemId);
    await checkInterestLink(tx, item);
    await checkEmpty(tx, item, localNow(book.timezone).date);
    const used = (await itemUsed(tx, item.id)) || item.opening !== 0;
    // Удаленный и архивный счет процентов не получает
    const interest = item.kind === "account" ? NO_INTEREST : {};
    const [updated] = await tx
      .update(items)
      .set(
        used
          ? { archived: true, ...interest, closeUndo: null, rev, updatedAt: new Date() }
          : { deletedAt: new Date(), ...interest, closeUndo: null, rev, updatedAt: new Date() },
      )
      .where(eq(items.id, item.id))
      .returning();
    return { result: used ? ("archived" as const) : ("deleted" as const), item: await itemOut(tx, updated ?? item) };
  });
}

export interface CloseAccountInput {
  targetId: string;
  date: string;
  operationId: string;
  expectedRest: number;
  note?: string;
  origin?: "manual" | "assistant";
}

// Счет уже в архиве, а остаток не ноль (удалили старую операцию) — переносим
// так же: счет остается в архиве, «Отменить» вернет только операцию
export async function closeAccount(ctx: Ctx, book: BookAccess, userId: number, itemId: string, input: CloseAccountInput) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const [freshBook] = await tx.select({ timezone: books.timezone }).from(books).where(eq(books.id, book.id));
    const timezone = freshBook?.timezone ?? book.timezone;
    const today = localNow(timezone).date;
    const item = await itemFor(tx, book.id, itemId);
    const [existing] = await tx.select().from(operations).where(eq(operations.id, input.operationId));
    if (existing) {
      if (existing.bookId !== book.id || item.closeUndo?.operationId !== existing.id)
        throw new AppError(409, "ledger.id_taken");
      if (!item.archived || existing.deletedAt || existing.rev !== item.rev)
        throw new AppError(409, "ledger.account_changed");
      return { item: await itemOut(tx, item), operation: publicOperation(existing, []) };
    }
    if (item.kind !== "account" || item.id === input.targetId) throw invalid("targetId");
    if (input.date !== today) throw new AppError(409, "ledger.account_changed");
    const rest = await accountRest(tx, item, today);
    if (!Number.isSafeInteger(rest) || rest === 0 || rest !== input.expectedRest)
      throw new AppError(409, "ledger.account_changed");
    await checkScheduled(tx, item, today);

    const [sourceId, targetId] = rest > 0 ? [item.id, input.targetId] : [input.targetId, item.id];
    const amount = Math.abs(rest);
    const flow = await resolveFlow(tx, book.id, { sourceId, targetId, amount });
    if ((rest > 0 ? flow.target : flow.source).archived) throw invalid("targetId");
    const [operation] = await tx
      .insert(operations)
      .values({
        id: input.operationId,
        bookId: book.id,
        kind: flow.kind,
        sourceId,
        targetId,
        amount,
        date: today,
        note: input.note ?? "",
        origin: input.origin ?? "manual",
        createdBy: userId,
        rev,
      })
      .onConflictDoNothing({ target: operations.id })
      .returning();
    if (!operation) throw new AppError(409, "ledger.id_taken");
    const { interestRate, interestDay, interestPayoutId, interestUntil, interestSince, interestLast } = item;
    const { interestMode, interestPayFromId, interestPayment, interestItemId } = item;
    const closeUndo = {
      operationId: operation.id, ...(item.archived ? { archived: true as const } : {}), interestRate, interestDay, interestPayoutId, interestUntil, interestSince, interestLast,
      interestMode, interestPayFromId, interestPayment, interestItemId,
    };
    const [archived] = await tx
      .update(items)
      .set({ archived: true, ...NO_INTEREST, closeUndo, rev, updatedAt: new Date() })
      .where(eq(items.id, item.id))
      .returning();
    if (!archived) throw new Error("счет не закрыт");
    if (flow.kind === "expense") await noteOverspend(tx, { ...book, timezone }, targetId, today);
    return { item: await itemOut(tx, archived), operation: publicOperation(operation, []) };
  });
}

export async function undoCloseAccount(ctx: Ctx, book: BookAccess, itemId: string, operationId: string, archivedRev: number) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const item = await itemFor(tx, book.id, itemId);
    const [operation] = await tx
      .select()
      .from(operations)
      .where(and(
        eq(operations.id, operationId),
        eq(operations.bookId, book.id),
        or(eq(operations.sourceId, item.id), eq(operations.targetId, item.id)),
      ));
    if (!operation) throw new AppError(404, "common.not_found");
    if (!item.closeUndo && operation.deletedAt && operation.rev === item.rev && item.rev > archivedRev)
      return { item: await itemOut(tx, item) };
    if (
      !item.archived || item.closeUndo?.operationId !== operationId || operation.deletedAt ||
      item.rev !== archivedRev || operation.rev !== archivedRev
    )
      throw new AppError(409, "ledger.account_changed");

    const other = await itemFor(tx, book.id, operation.sourceId === item.id ? operation.targetId : operation.sourceId);
    if (other.kind === "account" && other.archived) throw new AppError(409, "ledger.account_changed");
    const { operationId: _operationId, archived = false, ...interest } = item.closeUndo;
    const now = new Date();
    await tx.update(operations).set({ deletedAt: now, rev, updatedAt: now }).where(eq(operations.id, operation.id));
    const [restored] = await tx
      .update(items)
      .set({ archived, ...interest, closeUndo: null, rev, updatedAt: now })
      .where(eq(items.id, item.id))
      .returning();
    if (!restored) throw new Error("счет не восстановлен");
    return { item: await itemOut(tx, restored) };
  });
}

// Используемые строки книги: с операциями, повторами или остатком
export async function usedItemIds(db: Exec, bookId: string): Promise<Set<string>> {
  const rows = await db.execute<{ id: string }>(sql`
    select ${operations.sourceId} as id from ${operations} where ${operations.bookId} = ${bookId} and ${operations.deletedAt} is null
    union select ${operations.targetId} from ${operations} where ${operations.bookId} = ${bookId} and ${operations.deletedAt} is null
    union select ${repeatRules.sourceId} from ${repeatRules} where ${repeatRules.bookId} = ${bookId} and ${repeatRules.deletedAt} is null
    union select ${repeatRules.targetId} from ${repeatRules} where ${repeatRules.bookId} = ${bookId} and ${repeatRules.deletedAt} is null
  `);
  return new Set(rows.rows.map((row) => row.id));
}
