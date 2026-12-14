// Память помощника: магазины, отправители и карты. Один магазин — одна статья,
// одна карта — один счет: сохраненное название уходит из других записей книги.
import { and, eq, inArray, isNull } from "drizzle-orm";
import { cleanMemoryName, memoryKey, saveMemory, type MemoryEntry } from "@evercoin/domain";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { items, memories, type Memory } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { bumpRev, type BookAccess } from "./books.js";

export const publicMemory = (row: Memory) => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  names: row.names,
  itemId: row.itemId,
  ask: row.ask,
  manual: row.manual,
  createdAt: row.createdAt.toISOString(),
  rev: row.rev,
  deleted: row.deletedAt !== null,
});

// Записи книги; live — только те, чья статья или счет в деле: архивный счет
// и удаленная статья в разборе не участвуют, но вернутся вместе с ними
export async function listMemories(db: Exec, bookId: string, live = false): Promise<Memory[]> {
  const rows = await db
    .select({ memory: memories, archived: items.archived, deletedAt: items.deletedAt })
    .from(memories)
    .leftJoin(items, eq(items.id, memories.itemId))
    .where(and(eq(memories.bookId, bookId), isNull(memories.deletedAt)));
  return rows
    .filter((row) => !live || row.memory.ask || (row.memory.itemId && !row.archived && !row.deletedAt))
    .map((row) => row.memory);
}

const invalid = (field: string) => new AppError(400, "common.validation", { field });

// Запись внутри транзакции, которая уже взяла номер книги (bumpRev)
export async function writeMemories(tx: Exec, bookId: string, rev: number, save: MemoryEntry[], forget: string[] = []) {
  const changed = new Set<string>();
  const now = new Date();
  if (forget.length) {
    const gone = await tx
      .update(memories)
      .set({ deletedAt: now, rev, updatedAt: now })
      .where(and(eq(memories.bookId, bookId), inArray(memories.id, forget), isNull(memories.deletedAt)))
      .returning({ id: memories.id });
    for (const { id } of gone) changed.add(id);
  }
  if (save.length) {
    const itemIds = [...new Set(save.map((entry) => entry.itemId).filter((id): id is string => !!id))];
    const kinds = new Map(
      itemIds.length
        ? (
            await tx
              .select({ id: items.id, kind: items.kind })
              .from(items)
              .where(and(eq(items.bookId, bookId), inArray(items.id, itemIds)))
          ).map((row) => [row.id, row.kind])
        : [],
    );
    const known = new Map(
      (await tx.select().from(memories).where(inArray(memories.id, save.map((entry) => entry.id)))).map((row) => [row.id, row]),
    );
    let list: MemoryEntry[] = await listMemories(tx, bookId);
    for (const raw of save) {
      const before = known.get(raw.id);
      if (before && before.bookId !== bookId) throw new AppError(409, "ledger.id_taken");
      if (before && before.kind !== raw.kind) throw invalid("kind");
      if (!memoryKey(cleanMemoryName(raw.name), raw.kind)) throw invalid("name");
      const itemId = raw.ask ? null : raw.itemId;
      if (raw.ask ? raw.kind === "account" : !itemId || kinds.get(itemId) !== raw.kind) throw invalid("itemId");
      const entry: MemoryEntry = { id: raw.id, kind: raw.kind, name: raw.name, names: raw.names, itemId, ask: raw.ask, manual: raw.manual };
      const plan = saveMemory(list, entry);
      for (const row of plan.save) {
        const values = { name: row.name, names: row.names, itemId: row.itemId, ask: row.ask, manual: row.manual, rev, updatedAt: now, deletedAt: null };
        await tx
          .insert(memories)
          .values({ id: row.id, bookId, kind: row.kind, ...values })
          .onConflictDoUpdate({ target: memories.id, set: values });
        changed.add(row.id);
      }
      if (plan.forget.length) {
        await tx.update(memories).set({ deletedAt: now, rev, updatedAt: now }).where(inArray(memories.id, plan.forget));
        for (const id of plan.forget) changed.add(id);
      }
      const touched = new Set([...plan.save.map((row) => row.id), ...plan.forget]);
      list = [...list.filter((row) => !touched.has(row.id)), ...plan.save];
    }
  }
  if (!changed.size) return [];
  return tx.select().from(memories).where(inArray(memories.id, [...changed]));
}

export async function saveMemories(ctx: Ctx, book: BookAccess, input: { save: MemoryEntry[]; forget: string[] }) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const changed = await writeMemories(tx, book.id, rev, input.save, input.forget);
    return { rev, memories: changed.map(publicMemory) };
  });
}
