// План статьи: одна сумма в месяц для всех месяцев. В budgets у статьи одна
// строка; month в ней — месяц, когда план задали
import { asc, eq, inArray } from "drizzle-orm";
import type { Exec } from "../../db/client.js";
import { budgets, type Item } from "../../db/schema.js";

// Планы статей; статьи без плана в ответе нет
export async function plansOf(db: Exec, itemIds: string[]): Promise<Map<string, number>> {
  if (!itemIds.length) return new Map();
  const rows = await db.select().from(budgets).where(inArray(budgets.itemId, itemIds)).orderBy(asc(budgets.month));
  return new Map(rows.map((row) => [row.itemId, row.amount]));
}

// Новый план вместо прежнего
export async function writePlan(db: Exec, item: Pick<Item, "id" | "bookId">, month: string, amount: number) {
  await db.delete(budgets).where(eq(budgets.itemId, item.id));
  await db.insert(budgets).values({ itemId: item.id, bookId: item.bookId, month, amount });
}
