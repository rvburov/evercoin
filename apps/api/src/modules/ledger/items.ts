// Доходы, счета и расходы. Планы по месяцам хранятся историей.
// Удаление: с операциями или повтором — в архив (операции остаются), пустой — удаляется.
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { budgets, items, operations, repeatRules, type Budget, type Item } from "../../db/schema.js";
import { localNow, monthStart } from "../../domain/dates.js";
import { AppError } from "../../lib/errors.js";
import { getSettings } from "../me/settings.js";
import { bumpRev, type BookAccess } from "./books.js";

export type ItemKind = Item["kind"];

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
}

export type ItemPatch = Partial<Omit<ItemInput, "id" | "kind" | "budget">> & { archived?: boolean };

const cleanName = (raw: string) => {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name) throw new AppError(400, "common.validation", { field: "name" });
  return name;
};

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

export async function createItem(ctx: Ctx, book: BookAccess, userId: number, input: ItemInput) {
  const isAccount = input.kind === "account";
  if (!isAccount && input.currency !== undefined) throw new AppError(400, "ledger.currency_kind");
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

// С операциями или повтором — в архив, пустой — удаляется
export async function removeItem(ctx: Ctx, book: BookAccess, itemId: string) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const item = await itemFor(tx, book.id, itemId);
    const used = (await itemUsed(tx, item.id)) || item.opening !== 0;
    const [updated] = await tx
      .update(items)
      .set(
        used
          ? { archived: true, included: false, rev, updatedAt: new Date() }
          : { deletedAt: new Date(), rev, updatedAt: new Date() },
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
