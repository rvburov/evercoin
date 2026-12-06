// Доходы, счета и расходы. Планы по месяцам хранятся историей.
// Удаление: с операциями или повтором — в архив (операции остаются), пустой — удаляется.
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { budgets, items, operations, repeatRules, type Budget, type Item } from "../../db/schema.js";
import { cleanName as tidyName, localNow, monthStart, nameIssue } from "@evercoin/domain";
import { AppError } from "../../lib/errors.js";
import { getSettings } from "../me/settings.js";
import { bumpRev, type BookAccess } from "./books.js";

export type ItemKind = Item["kind"];
export type AccountType = NonNullable<Item["accountType"]>;
export type ItemSystem = NonNullable<Item["system"]>;

export interface InterestInput {
  rate: number;
  day: number;
  payoutId?: string | null;
  until?: string | null;
}

// Проценты бывают у вклада, вложений и кредита
export const hasInterest = (type: AccountType | null) => type === "deposit" || type === "investment" || type === "loan";
// Вклад и вложения — проценты на плюс, доход «Проценты»; кредит — на долг, расход
export const systemOf = (type: AccountType | null): ItemSystem => (type === "loan" ? "loan-interest" : "interest");

export const NO_INTEREST = {
  interestRate: null,
  interestDay: null,
  interestPayoutId: null,
  interestUntil: null,
  interestSince: null,
  interestLast: null,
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
  system?: ItemSystem;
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

export function publicItem(item: Item, history: Budget[], thisMonth: string) {
  const own = history.filter((row) => row.itemId === item.id).sort((a, b) => a.month.localeCompare(b.month));
  const current = own.filter((row) => row.month <= thisMonth).pop();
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
    // План текущего месяца и вся история: «2026-11» — с какого месяца
    budget: current?.amount ?? 0,
    budgets: own.map((row) => ({ month: row.month.slice(0, 7), amount: row.amount })),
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
          },
    system: item.system,
    rev: item.rev,
    deleted: item.deletedAt !== null,
  };
}

export async function budgetsFor(db: Exec, itemIds: string[]): Promise<Budget[]> {
  if (itemIds.length === 0) return [];
  return db.select().from(budgets).where(inArray(budgets.itemId, itemIds));
}

// Первое число текущего месяца по часам книги
export const currentMonth = (timeZone: string) => monthStart(localNow(timeZone).date);

export async function listItems(ctx: Ctx, book: BookAccess) {
  const rows = await ctx.db
    .select()
    .from(items)
    .where(and(eq(items.bookId, book.id), isNull(items.deletedAt)))
    .orderBy(asc(items.kind), asc(items.position), asc(items.createdAt));
  const history = await budgetsFor(ctx.db, rows.map((row) => row.id));
  return rows.map((row) => publicItem(row, history, currentMonth(book.timezone)));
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

async function setBudgetRow(db: Exec, item: Item, month: string, amount: number) {
  await db
    .insert(budgets)
    .values({ itemId: item.id, bookId: item.bookId, month, amount })
    .onConflictDoUpdate({ target: [budgets.itemId, budgets.month], set: { amount, updatedAt: new Date() } });
}

async function itemOut(db: Exec, item: Item, month: string) {
  return publicItem(item, await budgetsFor(db, [item.id]), month);
}

const invalid = (field: string) => new AppError(400, "common.validation", { field });

// Поля процентов счета после правки. Ставка — только у вклада, вложений
// и кредита; счет для процентов — другой свой счет той же валюты, не кредит.
// Новая ставка начисляется с сегодняшнего дня книги, правка прежней сохраняет
// начало и последнее начисление: прошлое не досчитывается
async function interestColumns(
  db: Exec,
  book: BookAccess,
  account: { id: string; accountType: AccountType | null; currency: string | null },
  input: InterestInput | null | undefined,
  before?: Item,
) {
  const running = before !== undefined && before.interestRate !== null;
  if (input === undefined) {
    if (!running) return {};
    if (!hasInterest(account.accountType)) return NO_INTEREST;
    return account.accountType === "loan" || before.interestPayoutId === account.id ? { interestPayoutId: null } : {};
  }
  if (input === null) return NO_INTEREST;
  if (!hasInterest(account.accountType)) throw invalid("interest");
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
  return {
    interestRate: input.rate,
    interestDay: input.day,
    interestPayoutId: payoutId,
    interestUntil: input.until ?? null,
    interestSince: running ? before.interestSince : localNow(book.timezone).date,
    interestLast: running ? before.interestLast : null,
  };
}

// Статья процентов нужна, пока у счета ее стороны есть ставка
async function checkInterestLink(db: Exec, item: Item) {
  if (item.system === null) return;
  const accounts = await db
    .select({ accountType: items.accountType })
    .from(items)
    .where(
      and(
        eq(items.bookId, item.bookId),
        eq(items.kind, "account"),
        eq(items.archived, false),
        isNull(items.deletedAt),
        isNotNull(items.interestRate),
      ),
    );
  if (accounts.some((account) => hasInterest(account.accountType) && systemOf(account.accountType) === item.system))
    throw new AppError(409, "ledger.interest_linked");
}

export async function createItem(ctx: Ctx, book: BookAccess, userId: number, input: ItemInput) {
  const isAccount = input.kind === "account";
  if (!isAccount && input.currency !== undefined) throw new AppError(400, "ledger.currency_kind");
  if (!isAccount && input.accountType !== undefined) throw invalid("accountType");
  if (!isAccount && input.interest) throw invalid("interest");
  if (input.system !== undefined && input.kind !== (input.system === "interest" ? "income" : "expense"))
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
      return { item: await itemOut(tx, existing, currentMonth(book.timezone)), created: false };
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
    const interest = isAccount ? await interestColumns(tx, book, { id, accountType, currency }, input.interest) : {};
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
        ...interest,
        system: input.system ?? null,
        rev,
      })
      .returning();
    if (!item) throw new Error("строка не создана");
    if (input.budget !== undefined && !isAccount) await setBudgetRow(tx, item, currentMonth(book.timezone), input.budget);
    return { item: await itemOut(tx, item, currentMonth(book.timezone)), created: true };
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
    if (!isAccount && patch.interest) throw invalid("interest");
    const archiving = patch.archived === true && !item.archived;
    if (archiving) {
      await checkInterestLink(tx, item);
      await checkEmpty(tx, item);
    }
    const accountType = patch.accountType ?? item.accountType;
    // Счет в архиве процентов не получает; вернули — ставку задают заново
    const interest = !isAccount
      ? {}
      : archiving
        ? NO_INTEREST
        : await interestColumns(
            tx,
            book,
            { id: item.id, accountType, currency: patch.currency ?? item.currency },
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
        ...(patch.position === undefined ? {} : { position: patch.position }),
        ...(patch.accountType === undefined ? {} : { accountType: patch.accountType }),
        ...interest,
        rev,
        updatedAt: new Date(),
      })
      .where(eq(items.id, item.id))
      .returning();
    return itemOut(tx, updated ?? item, currentMonth(book.timezone));
  });
}

// План с месяца month («2026-11-01») и дальше, пока не задан следующий
export async function setBudget(ctx: Ctx, book: BookAccess, itemId: string, month: string, amount: number) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const item = await itemFor(tx, book.id, itemId);
    if (item.kind === "account") throw new AppError(400, "common.validation", { field: "kind" });
    await setBudgetRow(tx, item, month, amount);
    const [updated] = await tx.update(items).set({ rev, updatedAt: new Date() }).where(eq(items.id, item.id)).returning();
    return itemOut(tx, updated ?? item, currentMonth(book.timezone));
  });
}

// Остаток счета по всем операциям, с «Зачислено» у перевода между валютами
export async function accountRest(db: Exec, item: Item): Promise<number> {
  const [row] = (
    await db.execute<{ rest: string | null }>(sql`
      select sum(case when ${operations.targetId} = ${item.id} then coalesce(${operations.targetAmount}, ${operations.amount}) else 0 end)
           - sum(case when ${operations.sourceId} = ${item.id} then ${operations.amount} else 0 end) as rest
      from ${operations}
      where ${operations.deletedAt} is null and (${operations.sourceId} = ${item.id} or ${operations.targetId} = ${item.id})`)
  ).rows;
  return item.opening + Number(row?.rest ?? 0);
}

// Удалить можно только пустой счет: иначе баланс изменился бы без операции.
// Остаток сначала переводят на свой счет или списывают в расход, долг — доходом
async function checkEmpty(db: Exec, item: Item) {
  if (item.kind === "account" && (await accountRest(db, item)) !== 0)
    throw new AppError(409, "ledger.account_not_empty");
}

// С операциями или повтором — в архив, пустой — удаляется. Архивный счет
// остается в общем балансе прошлых периодов: «Учитывать» не снимаем
export async function removeItem(ctx: Ctx, book: BookAccess, itemId: string) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const item = await itemFor(tx, book.id, itemId);
    await checkInterestLink(tx, item);
    await checkEmpty(tx, item);
    const used = (await itemUsed(tx, item.id)) || item.opening !== 0;
    // Удаленный и архивный счет процентов не получает
    const interest = item.kind === "account" ? NO_INTEREST : {};
    const [updated] = await tx
      .update(items)
      .set(
        used
          ? { archived: true, ...interest, rev, updatedAt: new Date() }
          : { deletedAt: new Date(), ...interest, rev, updatedAt: new Date() },
      )
      .where(eq(items.id, item.id))
      .returning();
    return { result: used ? ("archived" as const) : ("deleted" as const), item: await itemOut(tx, updated ?? item, currentMonth(book.timezone)) };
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
