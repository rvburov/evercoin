// Долги для помощника: кто сейчас должен человеку и кому должен он — по
// именам внутри счетов «Долги» и по займам с именем. По ним помощник узнает
// «Антон К.» из SMS и первым предлагает возврат долга
import { and, eq, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import { debtors, isLent, whoKey } from "@evercoin/domain";
import type { Exec } from "../../db/client.js";
import { operations, type Item } from "../../db/schema.js";
import { accountRest } from "../ledger/items.js";

export interface OpenDebt {
  accountId: string;
  name: string;
  org: boolean;
  // С плюсом — должны человеку, с минусом — должен он
  sum: number;
  currency: string;
  // Имя внутри «Долгов», а не отдельный счет займа
  inside: boolean;
}

export const isDebtsItem = (item: Item) => item.kind === "account" && item.terms?.view === "debts";
const isNamedLoan = (item: Item) =>
  item.kind === "account" && Boolean(item.terms?.who) && (isLent(item.terms) || item.terms?.view === "person-loan" || item.terms?.view === "org-loan");

export async function openDebts(db: Exec, list: readonly Item[], today: string): Promise<OpenDebt[]> {
  const live = list.filter((item) => !item.archived);
  const boxes = live.filter(isDebtsItem);
  const found: OpenDebt[] = [];
  if (boxes.length) {
    const ids = boxes.map((item) => item.id);
    const rows = await db
      .select()
      .from(operations)
      .where(and(isNotNull(operations.who), isNull(operations.deletedAt), lte(operations.date, today), or(inArray(operations.sourceId, ids), inArray(operations.targetId, ids)), eq(operations.bookId, boxes[0]!.bookId)));
    const entries = rows.map((op) => ({
      sourceId: op.sourceId,
      targetId: op.targetId,
      amount: op.amount,
      date: op.date,
      ...(op.targetAmount === null ? {} : { targetAmount: op.targetAmount }),
      who: op.who ?? undefined,
      whoKind: op.whoKind ?? undefined,
    }));
    for (const box of boxes)
      for (const one of debtors(box.id, entries))
        if (one.sum) found.push({ accountId: box.id, name: one.name, org: one.org, sum: one.sum, currency: box.currency ?? "RUB", inside: true });
  }
  for (const item of live.filter(isNamedLoan)) {
    const sum = await accountRest(db, item, today);
    if (sum) found.push({ accountId: item.id, name: item.terms!.who!, org: item.terms!.view!.startsWith("org"), sum, currency: item.currency ?? "RUB", inside: false });
  }
  return found;
}

const words = (name: string) => whoKey(name).replace(/[^\p{L}\p{N}\s]+/gu, " ").trim().split(/\s+/).filter(Boolean);
// «Антон К.» и «Антон» — один человек; «Антон К.» и «Антон Смирнов» — разные
export function sameWho(left: string, right: string): boolean {
  const [a, b] = [words(left), words(right)];
  if (!a.length || !b.length || a[0] !== b[0]) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.slice(1).every((word, index) => {
    const other = long[index + 1]!;
    return word === other || (word.length === 1 && other.startsWith(word)) || (other.length === 1 && word.startsWith(other));
  });
}
// Долг этого человека нужной стороны; тезок несколько — самый крупный
export const debtOf = (list: readonly OpenDebt[], name: string, way: "in" | "out", currency?: string) =>
  list
    .filter((one) => (way === "in" ? one.sum > 0 : one.sum < 0) && (!currency || one.currency === currency) && sameWho(one.name, name))
    .sort((left, right) => Math.abs(right.sum) - Math.abs(left.sum))[0];

// Банк пишет людей именем и буквой фамилии: «Антон К.», «Анна Сергеевна К.»
export const isPerson = (place: string) => /^\p{L}{2,}(?:\s\p{L}{2,})?\s\p{L}\.?$/u.test(place.trim());
