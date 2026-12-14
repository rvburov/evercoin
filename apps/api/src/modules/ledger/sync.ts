// Синхронизация: все, что изменилось в книге после номера since, включая удаленное.
// Читается одним снимком базы: номер книги и строки согласованы.
import { and, asc, eq, gt } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import { books, items, memories, operations, repeatRules, tags } from "../../db/schema.js";
import { publicBook, type BookAccess } from "./books.js";
import { budgetsFor, currentMonth, publicItem } from "./items.js";
import { publicMemory } from "./memories.js";
import { operationsOut } from "./operations.js";
import { publicRepeat } from "./repeats.js";
import { publicTag } from "./tags.js";

export async function changes(ctx: Ctx, book: BookAccess, since: number) {
  return ctx.db.transaction(
    async (tx) => {
      const [fresh] = await tx.select().from(books).where(eq(books.id, book.id)).limit(1);
      // Порядок плиток — по позиции, при равной — по дате создания
      const changedItems = await tx
        .select()
        .from(items)
        .where(and(eq(items.bookId, book.id), gt(items.rev, since)))
        .orderBy(asc(items.position), asc(items.createdAt));
      const history = await budgetsFor(tx, changedItems.map((item) => item.id));
      const changedTags = await tx.select().from(tags).where(and(eq(tags.bookId, book.id), gt(tags.rev, since)));
      const changedOps = await tx
        .select()
        .from(operations)
        .where(and(eq(operations.bookId, book.id), gt(operations.rev, since)));
      const changedRules = await tx
        .select()
        .from(repeatRules)
        .where(and(eq(repeatRules.bookId, book.id), gt(repeatRules.rev, since)));
      const changedMemories = await tx.select().from(memories).where(and(eq(memories.bookId, book.id), gt(memories.rev, since)));
      // Вид повтора — по строкам книги: они в этом же снимке
      const kinds = new Map(
        (await tx.select({ id: items.id, kind: items.kind }).from(items).where(eq(items.bookId, book.id))).map((row) => [
          row.id,
          row.kind,
        ]),
      );
      const month = currentMonth((fresh ?? book).timezone);
      return {
        book: publicBook({ ...(fresh ?? book), role: book.role }),
        // Следующий запрос — с since = rev
        rev: fresh?.rev ?? book.rev,
        items: changedItems.map((item) => publicItem(item, history, month)),
        tags: changedTags.map(publicTag),
        operations: await operationsOut(tx, changedOps),
        repeats: changedRules.map((rule) =>
          publicRepeat(
            rule,
            kinds.get(rule.sourceId) === "income"
              ? "income"
              : kinds.get(rule.targetId) === "expense"
                ? "expense"
                : "transfer",
          ),
        ),
        memories: changedMemories.map(publicMemory),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
