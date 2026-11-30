// Книги учета и доступ к ним. Сейчас у каждого одна своя книга, она создается
// при первом обращении. Каждый запрос к учету проверяет, что человек в книге.
import { and, asc, eq, sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { bookMembers, books, users, type Book, type User } from "../../db/schema.js";
import { isTimeZone } from "../../domain/dates.js";
import { AppError } from "../../lib/errors.js";

export type BookRole = "owner" | "editor";
export type BookAccess = Book & { role: BookRole };

export const publicBook = (book: BookAccess) => ({
  id: book.id,
  name: book.name,
  timezone: book.timezone,
  role: book.role,
  rev: book.rev,
});

async function memberBooks(db: Exec, userId: number): Promise<BookAccess[]> {
  const rows = await db
    .select({ book: books, role: bookMembers.role })
    .from(bookMembers)
    .innerJoin(books, eq(books.id, bookMembers.bookId))
    .where(eq(bookMembers.userId, userId))
    .orderBy(asc(books.createdAt));
  return rows.map((row) => ({ ...row.book, role: row.role }));
}

// Книги человека. Нет ни одной — создается своя
export async function listBooks(ctx: Ctx, user: User): Promise<BookAccess[]> {
  const found = await memberBooks(ctx.db, user.id);
  if (found.length > 0) return found;
  return ctx.db.transaction(async (tx) => {
    // Два первых запроса одновременно не создадут две книги
    await tx.execute(sql`select 1 from ${users} where ${users.id} = ${user.id} for update`);
    const again = await memberBooks(tx, user.id);
    if (again.length > 0) return again;
    const [book] = await tx.insert(books).values({ name: "Мой учет", ownerId: user.id }).returning();
    if (!book) throw new Error("книга не создана");
    await tx.insert(bookMembers).values({ bookId: book.id, userId: user.id, role: "owner" });
    return [{ ...book, role: "owner" as const }];
  });
}

// Книга, если человек в ней. Чужая и несуществующая — одинаково 404
export async function bookFor(ctx: Ctx, user: User, bookId: string): Promise<BookAccess> {
  const [row] = await ctx.db
    .select({ book: books, role: bookMembers.role })
    .from(bookMembers)
    .innerJoin(books, eq(books.id, bookMembers.bookId))
    .where(and(eq(bookMembers.bookId, bookId), eq(bookMembers.userId, user.id)))
    .limit(1);
  if (!row) throw new AppError(404, "common.not_found");
  return { ...row.book, role: row.role };
}

// Новый номер изменения книги. Блокирует строку книги до конца транзакции: записи
// в одну книгу идут по очереди, и номера фиксируются в порядке номеров
export async function bumpRev(db: Exec, bookId: string): Promise<number> {
  const [row] = await db
    .update(books)
    .set({ rev: sql`${books.rev} + 1`, updatedAt: new Date() })
    .where(eq(books.id, bookId))
    .returning({ rev: books.rev });
  if (!row) throw new AppError(404, "common.not_found");
  return row.rev;
}

export async function updateBook(ctx: Ctx, book: BookAccess, input: { name?: string; timezone?: string }) {
  if (input.timezone !== undefined && !isTimeZone(input.timezone)) throw new AppError(400, "ledger.timezone");
  const name = input.name?.trim().replace(/\s+/g, " ");
  if (name !== undefined && !name) throw new AppError(400, "common.validation", { field: "name" });
  const [updated] = await ctx.db
    .update(books)
    .set({
      ...(name === undefined ? {} : { name }),
      ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
      updatedAt: new Date(),
    })
    .where(eq(books.id, book.id))
    .returning();
  return publicBook({ ...(updated ?? book), role: book.role });
}
