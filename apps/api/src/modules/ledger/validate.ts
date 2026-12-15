// Проверки денег и меток, общие для операций и повторов.
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Exec } from "../../db/client.js";
import { items, tags, type Item, type Operation } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";

export interface Flow {
  sourceId: string;
  targetId: string;
  amount: number;
  targetAmount?: number | null;
}

// У старой операции свой счет может быть в архиве. У новой стороны — открытый.
export function checkOpenAccounts(flow: { source: Item; target: Item }, before?: Pick<Flow, "sourceId" | "targetId">) {
  if ((flow.source.kind === "account" && flow.source.archived && flow.source.id !== before?.sourceId)
    || (flow.target.kind === "account" && flow.target.archived && flow.target.id !== before?.targetId)) {
    throw new AppError(409, "ledger.account_archived");
  }
}

// Направление денег: доход — источник → счет, расход — счет → расход, перевод —
// счет → свой счет. При переводе между валютами нужна сумма зачисления
export async function resolveFlow(
  db: Exec,
  bookId: string,
  flow: Flow,
  // Напоминание без суммы: сумму зачисления не спрашиваем
  noAmount = false,
): Promise<{ kind: Operation["kind"]; targetAmount: number | null; source: Item; target: Item }> {
  const found = await db
    .select()
    .from(items)
    .where(and(eq(items.bookId, bookId), inArray(items.id, [flow.sourceId, flow.targetId]), isNull(items.deletedAt)));
  const source = found.find((item) => item.id === flow.sourceId);
  const target = found.find((item) => item.id === flow.targetId);
  if (!source || !target) throw new AppError(400, "ledger.item_missing");
  let kind: Operation["kind"];
  if (source.kind === "income" && target.kind === "account") kind = "income";
  else if (source.kind === "account" && target.kind === "expense") kind = "expense";
  else if (source.kind === "account" && target.kind === "account" && source.id !== target.id) kind = "transfer";
  else throw new AppError(400, "ledger.direction");

  const crossCurrency = kind === "transfer" && source.currency !== target.currency;
  const targetAmount = noAmount ? null : (flow.targetAmount ?? null);
  if (crossCurrency && targetAmount === null && !noAmount) throw new AppError(400, "ledger.target_amount");
  if (!crossCurrency && targetAmount !== null) throw new AppError(400, "ledger.target_amount_extra");
  return { kind, targetAmount, source, target };
}

// Метки книги, не удаленные. Повторы в списке убираются
export async function checkTags(db: Exec, bookId: string, tagIds: string[]): Promise<string[]> {
  const unique = [...new Set(tagIds)];
  if (unique.length === 0) return [];
  const found = await db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.bookId, bookId), inArray(tags.id, unique), isNull(tags.deletedAt)));
  if (found.length !== unique.length) throw new AppError(400, "ledger.tag_missing");
  return unique;
}
