// Что из файла уже записано: по SMS, вручную или из прошлого файла
import { and, eq, gte, isNull, lte } from "drizzle-orm";
import { addDays } from "@evercoin/domain";
import { operations } from "../../db/schema.js";
import type { Agent } from "./agent.js";

// Банк проводит покупку на день-два позже
const NEAR_DAYS = 2;

export interface Known { id: string; kind: "income" | "expense" | "transfer"; amount: number; targetAmount: number | null; date: string }

// Что из файла уже записано. Одна запись закрывает одну строку: два кофе
// по 290 ₽ за день — две операции. Сначала совпадения день в день
export function splitKnown<T extends { date: string; out: boolean; amount: number }>(rows: T[], known: Known[]): { fresh: T[]; old: T[]; closed: string[] } {
  const closed: string[] = [];
  const free = new Set(known);
  const old = new Set<T>();
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
  for (let gap = 0; gap <= NEAR_DAYS; gap++)
    for (const row of rows) {
      if (old.has(row)) continue;
      for (const op of free) {
        const way = op.kind === "transfer" || (row.out ? op.kind === "expense" : op.kind === "income");
        const same = op.amount === row.amount || (!row.out && op.kind === "transfer" && op.targetAmount === row.amount);
        if (!way || !same || days(op.date, row.date) !== gap) continue;
        free.delete(op);
        closed.push(op.id);
        old.add(row);
        break;
      }
    }
  return { fresh: rows.filter((row) => !old.has(row)), old: [...old], closed };
}

export async function knownAround(agent: Agent, rows: { date: string }[]): Promise<Known[]> {
  if (!rows.length) return [];
  const dates = rows.map((row) => row.date).sort();
  return agent.ctx.db
    .select({ id: operations.id, kind: operations.kind, amount: operations.amount, targetAmount: operations.targetAmount, date: operations.date })
    .from(operations)
    .where(
      and(
        eq(operations.bookId, agent.book.id),
        isNull(operations.deletedAt),
        gte(operations.date, addDays(dates[0]!, -NEAR_DAYS)),
        lte(operations.date, addDays(dates.at(-1)!, NEAR_DAYS)),
      ),
    );
}
