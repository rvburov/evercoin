// Метки операций — как подкатегории. Имя в книге не повторяется без учета регистра.
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { operationTags, operations, repeatRules, tags, type Tag } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { bumpRev, type BookAccess } from "./books.js";
import { itemFor } from "./items.js";

export const publicTag = (tag: Tag) => ({
  id: tag.id,
  name: tag.name,
  itemId: tag.itemId,
  rev: tag.rev,
  deleted: tag.deletedAt !== null,
});

// Привязать метку можно только к доходу или расходу этой книги
async function checkItem(db: Exec, bookId: string, itemId: string | null | undefined) {
  if (!itemId) return null;
  const item = await itemFor(db, bookId, itemId);
  if (item.kind === "account") throw new AppError(400, "common.validation", { field: "itemId" });
  return item.id;
}

const cleanName = (raw: string) => {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name) throw new AppError(400, "common.validation", { field: "name" });
  return name;
};

async function nameTaken(db: Exec, bookId: string, name: string, exceptId?: string) {
  const [found] = await db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.bookId, bookId), isNull(tags.deletedAt), sql`lower(${tags.name}) = lower(${name})`))
    .limit(1);
  return found !== undefined && found.id !== exceptId;
}

// Метки с числом операций: окно «Метки» показывает его рядом с именем
export async function listTags(ctx: Ctx, book: BookAccess) {
  const rows = await ctx.db
    .select({
      tag: tags,
      // Имена таблиц явно: в подзапросе без них id указал бы не на ту таблицу
      count: sql<number>`(select count(*)::int from operation_tags ot join operations o on o.id = ot.operation_id
                          where ot.tag_id = "tags"."id" and o.deleted_at is null)`,
    })
    .from(tags)
    .where(and(eq(tags.bookId, book.id), isNull(tags.deletedAt)))
    .orderBy(asc(tags.name));
  return rows.map((row) => ({ ...publicTag(row.tag), count: row.count }));
}

async function tagFor(db: Exec, bookId: string, tagId: string) {
  const [tag] = await db
    .select()
    .from(tags)
    .where(and(eq(tags.id, tagId), eq(tags.bookId, bookId), isNull(tags.deletedAt)))
    .limit(1);
  if (!tag) throw new AppError(404, "common.not_found");
  return tag;
}

export async function createTag(
  ctx: Ctx,
  book: BookAccess,
  input: { id?: string; name: string; itemId?: string | null },
) {
  const name = cleanName(input.name);
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const id = input.id ?? randomUUID();
    const [existing] = await tx.select().from(tags).where(eq(tags.id, id)).limit(1);
    if (existing) {
      if (existing.bookId !== book.id) throw new AppError(409, "ledger.id_taken");
      return { tag: publicTag(existing), created: false };
    }
    if (await nameTaken(tx, book.id, name)) throw new AppError(409, "ledger.tag_taken");
    const itemId = await checkItem(tx, book.id, input.itemId);
    const [tag] = await tx.insert(tags).values({ id, bookId: book.id, name, itemId, rev }).returning();
    if (!tag) throw new Error("метка не создана");
    return { tag: publicTag(tag), created: true };
  });
}

export async function updateTag(
  ctx: Ctx,
  book: BookAccess,
  tagId: string,
  input: { name?: string; itemId?: string | null },
) {
  const name = input.name === undefined ? undefined : cleanName(input.name);
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const tag = await tagFor(tx, book.id, tagId);
    if (name !== undefined && (await nameTaken(tx, book.id, name, tag.id))) throw new AppError(409, "ledger.tag_taken");
    const itemId = input.itemId === undefined ? undefined : await checkItem(tx, book.id, input.itemId);
    const [updated] = await tx
      .update(tags)
      .set({ name, itemId, rev, updatedAt: new Date() })
      .where(eq(tags.id, tag.id))
      .returning();
    return publicTag(updated ?? tag);
  });
}

// Метка снимается со всех операций и повторов: их rev меняется, устройства получат
// новый список меток
export async function deleteTag(ctx: Ctx, book: BookAccess, tagId: string) {
  await ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const tag = await tagFor(tx, book.id, tagId);
    const links = await tx.delete(operationTags).where(eq(operationTags.tagId, tag.id)).returning();
    const opIds = links.map((link) => link.operationId);
    if (opIds.length > 0) {
      await tx.update(operations).set({ rev, updatedAt: new Date() }).where(inArray(operations.id, opIds));
    }
    await tx
      .update(repeatRules)
      .set({ tagIds: sql`array_remove(${repeatRules.tagIds}, ${tag.id}::uuid)`, rev, updatedAt: new Date() })
      .where(and(eq(repeatRules.bookId, book.id), sql`${tag.id}::uuid = any(${repeatRules.tagIds})`));
    await tx.update(tags).set({ deletedAt: new Date(), rev, updatedAt: new Date() }).where(eq(tags.id, tag.id));
  });
}

// «Отменить» после удаления: метка возвращается на те же операции и повторы.
// Удаленные с тех пор операции и повторы пропускаются; имя успели занять — ошибка
export async function restoreTag(
  ctx: Ctx,
  book: BookAccess,
  tagId: string,
  input: { operationIds: string[]; repeatIds: string[] },
) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const [tag] = await tx
      .select()
      .from(tags)
      .where(and(eq(tags.id, tagId), eq(tags.bookId, book.id)))
      .limit(1);
    if (!tag) throw new AppError(404, "common.not_found");
    if (tag.deletedAt) {
      if (await nameTaken(tx, book.id, tag.name)) throw new AppError(409, "ledger.tag_taken");
      await tx.update(tags).set({ deletedAt: null, rev, updatedAt: new Date() }).where(eq(tags.id, tag.id));
    }
    const opIds = [...new Set(input.operationIds)];
    if (opIds.length) {
      const live = await tx
        .select({ id: operations.id })
        .from(operations)
        .where(and(eq(operations.bookId, book.id), inArray(operations.id, opIds), isNull(operations.deletedAt)));
      const ids = live.map((op) => op.id);
      if (ids.length) {
        await tx
          .insert(operationTags)
          .values(ids.map((operationId) => ({ operationId, tagId: tag.id })))
          .onConflictDoNothing();
        await tx.update(operations).set({ rev, updatedAt: new Date() }).where(inArray(operations.id, ids));
      }
    }
    const ruleIds = [...new Set(input.repeatIds)];
    if (ruleIds.length)
      await tx
        .update(repeatRules)
        .set({ tagIds: sql`array_append(${repeatRules.tagIds}, ${tag.id}::uuid)`, rev, updatedAt: new Date() })
        .where(
          and(
            eq(repeatRules.bookId, book.id),
            inArray(repeatRules.id, ruleIds),
            isNull(repeatRules.deletedAt),
            sql`not (${tag.id}::uuid = any(${repeatRules.tagIds}))`,
          ),
        );
    const [restored] = await tx.select().from(tags).where(eq(tags.id, tag.id)).limit(1);
    return publicTag(restored ?? tag);
  });
}
