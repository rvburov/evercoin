// Запись по расписанию. Блокировка книги упорядочивает платежи с двух
// устройств, а UUID операций позволяют повторить запрос после потери ответа.
import { createHash } from "node:crypto";
import { localNow } from "@evercoin/domain";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { books, operations } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { type BookAccess } from "./books.js";
import { doneInterest } from "./interest.js";
import { createOperation, deleteOperation, ownRule } from "./operations.js";
import { doneRepeat } from "./repeats.js";
import { Day, OperationCreate, Uuid } from "./schemas.js";

export const Settlement = z.object({
  target: z.object({ kind: z.enum(["interest", "partial", "repeat", "future"]), id: Uuid, date: Day }),
  operations: z.array(OperationCreate.extend({ id: Uuid })).min(1).max(2),
});

export async function settlePayment(ctx: Ctx, book: BookAccess, userId: number, input: z.infer<typeof Settlement>) {
  const { target, operations: parts } = input;
  const ids = parts.map((part) => part.id);
  if (new Set(ids).size !== parts.length) throw new AppError(400, "common.validation");
  // Схема запроса задает порядок полей. Привязываем каждую часть ко
  // всему платежу, в том числе к дате, счету и UUID второй операции.
  const settlementHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  await ctx.db.transaction(async (tx) => {
    const scope = { ...ctx, db: tx };
    const [locked] = await tx.select({ id: books.id }).from(books).where(eq(books.id, book.id)).for("update");
    if (!locked) throw new AppError(404, "common.not_found");
    const found = await tx.select().from(operations)
      .where(and(eq(operations.bookId, book.id), inArray(operations.id, ids)));
    if (found.length) {
      // Нельзя дозаписать новую часть к старому платежу или незаметно
      // принять другую сумму под тем же идентификатором.
      if (!parts.every((part) => found.some((op) =>
        op.settlementHash === settlementHash && op.id === part.id && !op.deletedAt && op.date === part.date &&
        op.sourceId === part.sourceId && op.targetId === part.targetId && op.amount === part.amount &&
        op.targetAmount === (part.targetAmount ?? null) && op.forId === (part.forId ?? null)
      ))) throw new AppError(409, "ledger.changed");
      return;
    }
    // Все вложенные транзакции работают в том же соединении. Сбой любой
    // части откатывает и дату, и обе операции, и связанные уведомления.
    if (target.kind === "interest" || target.kind === "partial")
      await doneInterest(scope, book, target.id, target.date, target.kind);
    if (target.kind === "repeat") await doneRepeat(scope, book, target.id, target.date, true);
    if (target.kind === "future") {
      const [planned] = await tx.select().from(operations)
        .where(and(eq(operations.bookId, book.id), eq(operations.id, target.id)));
      if (!planned || planned.deletedAt || planned.date !== target.date || planned.date <= localNow(book.timezone).date)
        throw new AppError(409, "ledger.changed");
      // Действующий повтор сам ведет свои даты. Остановленный и разовый остаются
      // у операции только ссылкой: на экране это обычная будущая операция
      const rule = await ownRule(tx, planned);
      if (rule && rule.unit !== "once") throw new AppError(409, "ledger.changed");
      await deleteOperation(scope, book, target.id);
    }
    for (const part of parts) {
      const { created } = await createOperation(scope, book, userId, { ...part, settlementHash, keepReminders: true });
      if (!created) throw new AppError(409, "ledger.changed");
    }
  });
}
