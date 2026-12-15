// План статьи на месяц: правила — packages/domain/src/plan.ts, одни для
// экрана, помощника и уведомлений о перерасходе
import { asc, inArray } from "drizzle-orm";
import { planAt, type MonthPlan } from "@evercoin/domain";
import type { Exec } from "../../db/client.js";
import { budgets } from "../../db/schema.js";

// Планы статей по месяцам, по порядку
export async function plansOf(db: Exec, itemIds: string[]): Promise<Map<string, MonthPlan[]>> {
  const plans = new Map<string, MonthPlan[]>();
  if (!itemIds.length) return plans;
  for (const row of await db.select().from(budgets).where(inArray(budgets.itemId, itemIds)).orderBy(asc(budgets.month)))
    plans.set(row.itemId, [...(plans.get(row.itemId) ?? []), { month: row.month.slice(0, 7), amount: row.amount }]);
  return plans;
}

// Сколько в плане у каждой статьи в этом месяце; month — любая его дата
export async function plansAt(db: Exec, itemIds: string[], month: string): Promise<Map<string, number>> {
  return new Map([...(await plansOf(db, itemIds))].map(([id, plans]) => [id, planAt(plans, month.slice(0, 7))]));
}
