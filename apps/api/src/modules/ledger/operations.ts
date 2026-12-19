// Операции: доход, расход, перевод. UUID создает устройство: повторная отправка
// той же операции возвращает уже записанную, дубля нет.
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { items, operationTags, operations, repeatRules, type Operation, type RepeatRule } from "../../db/schema.js";
import { localNow } from "@evercoin/domain";
import { AppError } from "../../lib/errors.js";
import { getSettings } from "../me/settings.js";
import { noteOverspend } from "../push/queue.js";
import { bumpRev, type BookAccess } from "./books.js";
import { closeInterestReminder } from "./interest.js";
import { changeRule, closeReminders, createRule, repeatOut, stopRule, type RepeatInput } from "./repeats.js";
import { checkOpenAccounts, checkTags, resolveFlow } from "./validate.js";

export interface OperationInput {
  id?: string;
  sourceId: string;
  targetId: string;
  amount: number;
  targetAmount?: number | null;
  date: string;
  note?: string;
  tagIds?: string[];
  origin?: "manual" | "assistant";
  // Только внутри сервера, в схеме обычной операции этого поля нет.
  settlementHash?: string;
  // Дату по напоминанию отмечает вызывающий код
  keepReminders?: boolean;
  // Магазин и карта, как в SMS или фразе
  place?: string | null;
  card?: string | null;
  // Счет «Долги»: имя человека или организации
  who?: string | null;
  whoKind?: "org" | null;
  // За какой счет: проценты займа, дивиденды, потеря вклада
  forId?: string | null;
  // Повтор с этой операции. При правке null — остановить повтор
  repeat?: RepeatInput | null;
}

export type OperationPatch = Partial<Omit<OperationInput, "id" | "origin" | "place" | "card" | "keepReminders">> & { scope?: "one" | "following" };

export function publicOperation(op: Operation, tagIds: string[]) {
  return {
    id: op.id,
    kind: op.kind,
    sourceId: op.sourceId,
    targetId: op.targetId,
    amount: op.amount,
    targetAmount: op.targetAmount,
    date: op.date,
    note: op.note,
    tagIds,
    origin: op.origin,
    repeatRuleId: op.repeatRuleId,
    place: op.place,
    card: op.card,
    who: op.who,
    whoKind: op.whoKind,
    forId: op.forId,
    createdAt: op.createdAt.toISOString(),
    rev: op.rev,
    deleted: op.deletedAt !== null,
  };
}

export async function tagsOf(db: Exec, opIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (opIds.length === 0) return map;
  const links = await db.select().from(operationTags).where(inArray(operationTags.operationId, opIds));
  for (const link of links) map.set(link.operationId, [...(map.get(link.operationId) ?? []), link.tagId]);
  return map;
}

export async function operationsOut(db: Exec, ops: Operation[]) {
  const tags = await tagsOf(db, ops.map((op) => op.id));
  return ops.map((op) => publicOperation(op, tags.get(op.id) ?? []));
}

async function opOut(db: Exec, op: Operation, rule?: RepeatRule | null) {
  const [out] = await operationsOut(db, [op]);
  if (!out) throw new Error("операция не найдена");
  return { ...out, repeat: rule && rule.deletedAt === null ? await repeatOut(db, rule) : null };
}

// Счет, за который операция, — из той же книги
async function checkFor(tx: Exec, bookId: string, forId: string | null | undefined) {
  if (!forId) return;
  const [item] = await tx.select({ kind: items.kind }).from(items).where(and(eq(items.id, forId), eq(items.bookId, bookId), isNull(items.deletedAt))).limit(1);
  if (item?.kind !== "account") throw new AppError(400, "common.validation", { field: "forId" });
}
const whoOf = (input: { who?: string | null; whoKind?: "org" | null }) => {
  const who = input.who?.trim() || null;
  return { who, whoKind: who ? (input.whoKind ?? null) : null };
};

async function setTags(tx: Exec, opId: string, tagIds: string[]) {
  await tx.delete(operationTags).where(eq(operationTags.operationId, opId));
  if (tagIds.length > 0) await tx.insert(operationTags).values(tagIds.map((tagId) => ({ operationId: opId, tagId })));
}

async function operationFor(db: Exec, bookId: string, opId: string): Promise<Operation> {
  const [op] = await db
    .select()
    .from(operations)
    .where(and(eq(operations.id, opId), eq(operations.bookId, bookId), isNull(operations.deletedAt)))
    .limit(1);
  if (!op) throw new AppError(404, "common.not_found");
  return op;
}

// Правило, начатое этой операцией (не созданной повтором), если оно действует
export async function ownRule(db: Exec, op: Operation): Promise<RepeatRule | null> {
  if (!op.repeatRuleId || op.origin === "repeat") return null;
  const [rule] = await db
    .select()
    .from(repeatRules)
    .where(and(eq(repeatRules.id, op.repeatRuleId), isNull(repeatRules.deletedAt)))
    .limit(1);
  return rule ?? null;
}

export async function createOperation(ctx: Ctx, book: BookAccess, userId: number, input: OperationInput) {
  const defaultTime = input.repeat ? (await getSettings(ctx, userId)).repeatTime : "09:00";
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const id = input.id ?? randomUUID();
    const [existing] = await tx.select().from(operations).where(eq(operations.id, id)).limit(1);
    if (existing) {
      if (existing.bookId !== book.id) throw new AppError(409, "ledger.id_taken");
      return { operation: await opOut(tx, existing, await ownRule(tx, existing)), created: false };
    }
    const flow = await resolveFlow(tx, book.id, input);
    checkOpenAccounts(flow);
    const tagIds = await checkTags(tx, book.id, input.tagIds ?? []);
    await checkFor(tx, book.id, input.forId);
    const note = input.note ?? "";
    let rule: RepeatRule | null = null;
    if (input.repeat) {
      rule = await createRule(
        tx,
        book,
        userId,
        rev,
        { sourceId: input.sourceId, targetId: input.targetId, amount: input.amount, targetAmount: flow.targetAmount, note, tagIds, ...whoOf(input) },
        input.repeat,
        input.date,
        defaultTime,
      );
    }
    const [op] = await tx
      .insert(operations)
      .values({
        id,
        bookId: book.id,
        kind: flow.kind,
        sourceId: input.sourceId,
        targetId: input.targetId,
        amount: input.amount,
        targetAmount: flow.targetAmount,
        date: input.date,
        note,
        origin: input.origin ?? "manual",
        place: input.place?.trim() || null,
        card: input.card?.trim() || null,
        ...whoOf(input),
        forId: input.forId ?? null,
        settlementHash: input.settlementHash,
        repeatRuleId: rule?.id ?? null,
        createdBy: userId,
        rev,
      })
      .returning();
    if (!op) throw new Error("операция не создана");
    await setTags(tx, op.id, tagIds);
    if (op.kind === "expense") await noteOverspend(tx, book, op.targetId, op.date);
    // Платеж записан — напоминать о нем больше не нужно
    if (!rule && !input.keepReminders && op.date <= localNow(book.timezone).date) {
      await closeReminders(tx, book, op, rev);
      await closeInterestReminder(tx, book, op, rev);
    }
    return { operation: await opOut(tx, op, rule), created: true };
  });
}

// Правка. Операция, с которой начался повтор, меняет и шаблон повтора: как в макете,
// повторы считаются от нее. Операции, созданные повтором, правятся отдельно
export async function updateOperation(ctx: Ctx, book: BookAccess, userId: number, opId: string, patch: OperationPatch) {
  const defaultTime = patch.repeat ? (await getSettings(ctx, userId)).repeatTime : "09:00";
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const op = await operationFor(tx, book.id, opId);
    // Проценты считает worker по счету: сменить им счета — сломать начисление
    if (
      op.origin === "interest" &&
      ((patch.sourceId && patch.sourceId !== op.sourceId) || (patch.targetId && patch.targetId !== op.targetId))
    )
      throw new AppError(400, "ledger.interest_locked");
    const next = {
      sourceId: patch.sourceId ?? op.sourceId,
      targetId: patch.targetId ?? op.targetId,
      amount: patch.amount ?? op.amount,
      targetAmount: patch.targetAmount === undefined ? op.targetAmount : patch.targetAmount,
      date: patch.date ?? op.date,
      note: patch.note ?? op.note,
    };
    // Сменили счет на счет в той же валюте — прежняя сумма зачисления не нужна
    if (patch.targetAmount === undefined && (patch.sourceId || patch.targetId)) {
      const probe = await resolveFlow(tx, book.id, { ...next, targetAmount: null }).catch(() => null);
      if (probe) next.targetAmount = null;
    }
    const flow = await resolveFlow(tx, book.id, next);
    checkOpenAccounts(flow, op);
    await checkFor(tx, book.id, patch.forId);
    const named = patch.who === undefined ? { who: op.who, whoKind: op.whoKind } : whoOf(patch);
    const tagIds =
      patch.tagIds === undefined
        ? ((await tagsOf(tx, [op.id])).get(op.id) ?? [])
        : await checkTags(tx, book.id, patch.tagIds);

    let rule = await ownRule(tx, op);
    const template = { ...next, targetAmount: flow.targetAmount, tagIds, ...named };
    // В шаблон повтора — только то, что поменяли сейчас. Операция могла раньше
    // разойтись с повтором («Только эту»): ее прочие поля в шаблон не попадают
    const ruleChanges = async (base: RepeatRule) => {
      const changes: Partial<Omit<typeof template, "date">> = {};
      if (patch.amount !== undefined) changes.amount = next.amount;
      if (patch.note !== undefined) changes.note = next.note;
      if (patch.tagIds !== undefined) changes.tagIds = tagIds;
      if (patch.who !== undefined) Object.assign(changes, named);
      if (patch.sourceId !== undefined || patch.targetId !== undefined || patch.targetAmount !== undefined) {
        const merged = {
          sourceId: patch.sourceId ?? base.sourceId,
          targetId: patch.targetId ?? base.targetId,
          amount: changes.amount ?? base.amount,
          targetAmount: patch.targetAmount !== undefined ? patch.targetAmount : next.targetAmount,
        };
        const ruleFlow = await resolveFlow(tx, book.id, merged);
        Object.assign(changes, { sourceId: merged.sourceId, targetId: merged.targetId, targetAmount: ruleFlow.targetAmount });
      }
      return changes;
    };
    if (patch.scope === "following" && op.origin === "repeat" && op.repeatRuleId) {
      // Создана повтором: следующие операции пойдут по новому шаблону, расписание прежнее
      const [parent] = await tx
        .select()
        .from(repeatRules)
        .where(and(eq(repeatRules.id, op.repeatRuleId), isNull(repeatRules.deletedAt)))
        .limit(1);
      if (parent) await changeRule(tx, book, parent, rev, await ruleChanges(parent));
    }
    if (patch.scope === "one" && rule) {
      // Только эта: повтор остается прежним и у операции
    } else if (patch.repeat === null && rule) {
      await stopRule(tx, rule.id, rev);
      rule = null;
    } else if (rule) {
      // Дату операции не трогали — и расписание прежнее: его могли поменять в «Запланировано»
      const moved = patch.repeat || patch.date !== undefined;
      rule = await changeRule(tx, book, rule, rev, await ruleChanges(rule), patch.repeat ?? undefined, moved ? next.date : undefined);
    } else if (patch.repeat && op.origin !== "repeat" && op.origin !== "interest") {
      const { date: startDate, ...ruleTemplate } = template;
      rule = await createRule(tx, book, userId, rev, ruleTemplate, patch.repeat, startDate, defaultTime);
    }

    const [updated] = await tx
      .update(operations)
      .set({
        ...next,
        ...named,
        ...(patch.forId === undefined ? {} : { forId: patch.forId }),
        kind: flow.kind,
        targetAmount: flow.targetAmount,
        ...(rule && op.origin !== "repeat" ? { repeatRuleId: rule.id } : {}),
        rev,
        updatedAt: new Date(),
      })
      .where(eq(operations.id, op.id))
      .returning();
    if (patch.tagIds !== undefined) await setTags(tx, op.id, tagIds);
    if (updated?.kind === "expense") await noteOverspend(tx, book, updated.targetId, updated.date);
    return opOut(tx, updated ?? op, rule);
  });
}

// Удаляется только операция. Повтор, начатый ею, удаляется отдельно: DELETE /repeats/:id
export async function deleteOperation(ctx: Ctx, book: BookAccess, opId: string) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const op = await operationFor(tx, book.id, opId);
    await tx.update(operations).set({ deletedAt: new Date(), rev, updatedAt: new Date() }).where(eq(operations.id, op.id));
    return rev;
  });
}

export async function restoreOperation(ctx: Ctx, book: BookAccess, opId: string, deletedRev: number) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const [op] = await tx.select().from(operations)
      .where(and(eq(operations.bookId, book.id), eq(operations.id, opId)))
      .limit(1);
    if (!op) throw new AppError(404, "common.not_found");
    if (!op.deletedAt) return opOut(tx, op, await ownRule(tx, op));
    if (op.rev !== deletedRev) throw new AppError(409, "ledger.changed");
    checkOpenAccounts(await resolveFlow(tx, book.id, op));
    const [restored] = await tx.update(operations)
      .set({ deletedAt: null, rev, updatedAt: new Date() })
      .where(eq(operations.id, op.id))
      .returning();
    return opOut(tx, restored, await ownRule(tx, restored));
  });
}

export async function getOperation(ctx: Ctx, book: BookAccess, opId: string) {
  const op = await operationFor(ctx.db, book.id, opId);
  return opOut(ctx.db, op, await ownRule(ctx.db, op));
}

export interface OperationFilter {
  from?: string;
  to?: string;
  itemId?: string;
  tagId?: string;
  kind?: Operation["kind"];
  q?: string;
  limit: number;
  offset: number;
}

// Лента: новые сверху. Поиск — по заметке, названиям доходов, счетов, расходов и меткам
export async function listOperations(ctx: Ctx, book: BookAccess, filter: OperationFilter) {
  const source = alias(items, "source");
  const target = alias(items, "target");
  const pattern = filter.q ? `%${filter.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : null;
  const rows = await ctx.db
    .select({ op: operations })
    .from(operations)
    .innerJoin(source, eq(source.id, operations.sourceId))
    .innerJoin(target, eq(target.id, operations.targetId))
    .where(
      and(
        eq(operations.bookId, book.id),
        isNull(operations.deletedAt),
        filter.from ? gte(operations.date, filter.from) : undefined,
        filter.to ? lte(operations.date, filter.to) : undefined,
        filter.kind ? eq(operations.kind, filter.kind) : undefined,
        filter.itemId ? or(eq(operations.sourceId, filter.itemId), eq(operations.targetId, filter.itemId)) : undefined,
        filter.tagId
          ? sql`exists (select 1 from operation_tags ot where ot.operation_id = "operations"."id" and ot.tag_id = ${filter.tagId})`
          : undefined,
        pattern
          ? sql`("operations"."note" ilike ${pattern} or "operations"."who" ilike ${pattern} or "source"."name" ilike ${pattern} or "target"."name" ilike ${pattern}
              or exists (select 1 from operation_tags ot join tags t on t.id = ot.tag_id
                         where ot.operation_id = "operations"."id" and t.deleted_at is null and t.name ilike ${pattern}))`
          : undefined,
      ),
    )
    .orderBy(desc(operations.date), desc(operations.createdAt), desc(operations.id))
    .limit(filter.limit + 1)
    .offset(filter.offset);
  const page = rows.slice(0, filter.limit).map((row) => row.op);
  return { operations: await operationsOut(ctx.db, page), more: rows.length > filter.limit };
}

