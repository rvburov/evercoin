// Постановка уведомлений в очередь из записи в учет: повтор записал операцию,
// расход превысил план. Вызывается внутри той же транзакции, что и запись.
// Отправляет worker (service.ts → deliver): так ответ API не ждет push-сервисы.
import { inArray, sql } from "drizzle-orm";
import type { Exec } from "../../db/client.js";
import { items, notifications, type Item, type Notification, type RepeatRule } from "../../db/schema.js";
import { daysIn, localNow, monthStart } from "@evercoin/domain";
import { countOf, dayLabel, money, monthName, PUSH } from "./format.js";
import { languageOf, settingsOf } from "../me/settings.js";
import { plansOf } from "../ledger/plans.js";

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
  const today = localNow(book.timezone).date;
  const month = monthStart(today);
  // Будущая операция расходом станет в свой день
  if (monthStart(date) !== month || date > today) return;
  const plan = (await plansOf(db, [categoryId])).get(categoryId) ?? 0;
  if (plan <= 0) return;
  const { currency, language } = await settingsOf(db, book.ownerId);
  const result = await db.execute<{ name: string; spent: string }>(sql`
    select c.name, sum(o.amount) as spent
    from items c
    join operations o on o.target_id = c.id and o.book_id = c.book_id
      and o.kind = 'expense' and o.deleted_at is null and o.date between ${month} and ${today}
    join items a on a.id = o.source_id and a.currency = ${currency}
    where c.id = ${categoryId} and c.book_id = ${book.id} and c.kind = 'expense' and c.deleted_at is null
    group by c.id, c.name`);
  const row = result.rows[0];
  const spent = Number(row?.spent ?? 0);
  if (!row || spent <= plan) return;
  await queueNotification(db, book.ownerId, {
    kind: "over",
    key: `over:${categoryId}:${month.slice(0, 7)}`,
    title: PUSH[language].overTitle(row.name),
    body: PUSH[language].overBody(
      money(spent, currency, false, language), money(plan, currency, false, language), monthName(month, language),
    ),
    tag: `over-${categoryId}`,
  });
}

// Повтор записал операции: одно уведомление на запуск правила
export async function noteRepeat(
  db: Exec,
  book: BookRef,
  rule: Pick<RepeatRule, "id" | "sourceId" | "targetId" | "amount" | "targetAmount" | "unit">,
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
  const once = rule.unit === "once";
  const times = created > 1 ? ` · ${countOf(created, ["раз", "раза", "раз"], ["time", "times"], lang)}` : "";
  const text =
    kind === "income"
      ? {
          title: (once ? words.plannedTitle : words.repeatTitle)(source.name),
          body: words.toAccount(money(rule.amount, target.currency ?? "RUB", true, lang), target.name),
        }
      : kind === "expense"
        ? {
            title: (once ? words.plannedTitle : words.repeatTitle)(target.name),
            body: words.fromAccount(money(-rule.amount, source.currency ?? "RUB", true, lang), source.name),
          }
        : {
            title: once ? words.plannedTransfer : words.transferTitle,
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

// «24 декабря», а в сам день — «сегодня»
const whenText = (date: string, timezone: string, lang: "ru" | "en") =>
  date === localNow(timezone).date ? PUSH[lang].today : dayLabel(date, lang);

// Напоминание из «Запланировано»: операции еще нет, деньги не изменились
export async function noteReminder(
  db: Exec,
  book: BookRef,
  rule: Pick<RepeatRule, "id" | "sourceId" | "targetId" | "amount" | "note">,
  kind: "income" | "expense" | "transfer",
  date: string,
) {
  const found = await db
    .select({ id: items.id, name: items.name, currency: items.currency })
    .from(items)
    .where(inArray(items.id, [rule.sourceId, rule.targetId]));
  const source = found.find((item) => item.id === rule.sourceId);
  const target = found.find((item) => item.id === rule.targetId);
  if (!source || !target) return;
  const lang = await languageOf(db, book.ownerId);
  const account = kind === "income" ? target : source;
  const sum = rule.amount > 0 ? money(rule.amount, account.currency ?? "RUB", false, lang) : "";
  await queueNotification(db, book.ownerId, {
    kind: "repeat",
    key: `reminder:${rule.id}:${date}`,
    title: PUSH[lang].reminderTitle(rule.note || (kind === "income" ? source.name : target.name)),
    body: [sum, whenText(date, book.timezone, lang), account.name].filter(Boolean).join(" · "),
    tag: `reminder-${rule.id}`,
  });
}

// Срок вклада заканчивается
export async function noteDepositEnd(db: Exec, book: BookRef, account: Pick<Item, "id" | "name">, until: string) {
  const lang = await languageOf(db, book.ownerId);
  await queueNotification(db, book.ownerId, {
    kind: "repeat",
    key: `deposit:${account.id}:${until}`,
    title: PUSH[lang].reminderTitle(account.name),
    body: PUSH[lang].depositEnd(whenText(until, book.timezone, lang)),
    tag: `interest-${account.id}`,
  });
}
// Пора обновить стоимость вложений
export async function noteValue(db: Exec, book: BookRef, account: Pick<Item, "id" | "name">, date: string) {
  const lang = await languageOf(db, book.ownerId);
  await queueNotification(db, book.ownerId, {
    kind: "repeat",
    key: `value:${account.id}:${date}`,
    title: PUSH[lang].reminderTitle(account.name),
    body: PUSH[lang].updateValue,
    tag: `value-${account.id}`,
  });
}

// День платежа по кредиту или процентов по вкладу
export async function noteInterest(
  db: Exec,
  book: BookRef,
  account: Pick<Item, "id" | "name" | "currency">,
  due: { debt: boolean; interest: number; payment: number | null; date: string },
) {
  const lang = await languageOf(db, book.ownerId);
  const words = PUSH[lang];
  const currency = account.currency ?? "RUB";
  const interest = due.interest > 0 ? words.interestAbout(money(due.interest, currency, false, lang)) : "";
  const body = [
    due.debt && due.payment ? words.payment(money(due.payment, currency, false, lang)) : "",
    interest,
    whenText(due.date, book.timezone, lang),
  ];
  await queueNotification(db, book.ownerId, {
    kind: "repeat",
    key: `interest:${account.id}:${due.date}`,
    title: words.reminderTitle(account.name),
    body: body.filter(Boolean).join(" · "),
    tag: `interest-${account.id}`,
  });
}
