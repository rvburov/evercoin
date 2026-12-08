// Постановка уведомлений в очередь из записи в учет: повтор записал операцию,
// расход превысил план. Вызывается внутри той же транзакции, что и запись.
// Отправляет worker (service.ts → deliver): так ответ API не ждет push-сервисы.
import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import type { Exec } from "../../db/client.js";
import { budgets, items, notifications, type Notification } from "../../db/schema.js";
import { daysIn, localNow, monthStart } from "@evercoin/domain";
import { countOf, money, monthName, PUSH } from "./format.js";
import { languageOf, settingsOf } from "../me/settings.js";

export type NotificationInput = Pick<Notification, "kind" | "key" | "title" | "body" | "tag"> & {
  // Уже обработано без отправки: например, итогов дня нет — операций не было
  skip?: boolean;
};

export async function queueNotification(db: Exec, userId: number, input: NotificationInput) {
  const { skip, ...values } = input;
  await db
    .insert(notifications)
    .values({ userId, ...values, sentAt: skip ? new Date() : null })
    .onConflictDoNothing();
}

export interface BookRef {
  id: string;
  ownerId: number;
  timezone: string;
}

export const monthEnd = (start: string) =>
  `${start.slice(0, 8)}${String(daysIn(Number(start.slice(0, 4)), Number(start.slice(5, 7)))).padStart(2, "0")}`;

// Расход превысил план текущего месяца — одно уведомление на расход в месяц.
// Операции прошлых месяцев не напоминаем: это правка истории, а не новость
export async function noteOverspend(db: Exec, book: BookRef, categoryId: string, date: string) {
  const month = monthStart(localNow(book.timezone).date);
  if (monthStart(date) !== month) return;
  const [plan] = await db
    .select({ amount: budgets.amount })
    .from(budgets)
    .where(and(eq(budgets.bookId, book.id), eq(budgets.itemId, categoryId), lte(budgets.month, month)))
    .orderBy(desc(budgets.month))
    .limit(1);
  if (!plan || plan.amount <= 0) return;
  const { currency, language } = await settingsOf(db, book.ownerId);
  const result = await db.execute<{ name: string; spent: string }>(sql`
    select c.name, sum(o.amount) as spent
    from items c
    join operations o on o.target_id = c.id and o.book_id = c.book_id
      and o.kind = 'expense' and o.deleted_at is null and o.date between ${month} and ${monthEnd(month)}
    join items a on a.id = o.source_id and a.currency = ${currency}
    where c.id = ${categoryId} and c.book_id = ${book.id} and c.kind = 'expense' and c.deleted_at is null
    group by c.id, c.name`);
  const row = result.rows[0];
  const spent = Number(row?.spent ?? 0);
  if (!row || spent <= plan.amount) return;
  await queueNotification(db, book.ownerId, {
    kind: "over",
    key: `over:${categoryId}:${month.slice(0, 7)}`,
    title: PUSH[language].overTitle(row.name),
    body: PUSH[language].overBody(
      money(spent, currency, false, language), money(plan.amount, currency, false, language), monthName(month, language),
    ),
    tag: `over-${categoryId}`,
  });
}

// Повтор записал операции: одно уведомление на запуск правила
export async function noteRepeat(
  db: Exec,
  book: BookRef,
  rule: { id: string; sourceId: string; targetId: string; amount: number; targetAmount: number | null },
  kind: "income" | "expense" | "transfer",
  lastOperationId: string,
  created: number,
) {
  const found = await db
    .select({ id: items.id, name: items.name, currency: items.currency })
    .from(items)
    .where(inArray(items.id, [rule.sourceId, rule.targetId]));
  const source = found.find((item) => item.id === rule.sourceId);
  const target = found.find((item) => item.id === rule.targetId);
  if (!source || !target) return;
  const lang = await languageOf(db, book.ownerId);
  const words = PUSH[lang];
  const times = created > 1 ? ` · ${countOf(created, ["раз", "раза", "раз"], ["time", "times"], lang)}` : "";
  const text =
    kind === "income"
      ? {
          title: words.repeatTitle(source.name),
          body: words.toAccount(money(rule.amount, target.currency ?? "RUB", true, lang), target.name),
        }
      : kind === "expense"
        ? {
            title: words.repeatTitle(target.name),
            body: words.fromAccount(money(-rule.amount, source.currency ?? "RUB", true, lang), source.name),
          }
        : {
            title: words.transferTitle,
            body: words.transfer(money(rule.amount, source.currency ?? "RUB", false, lang), source.name, target.name),
          };
  await queueNotification(db, book.ownerId, {
    kind: "repeat",
    key: `repeat:${lastOperationId}`,
    title: text.title,
    body: `${text.body}${times}`,
    tag: `repeat-${rule.id}`,
  });
}
