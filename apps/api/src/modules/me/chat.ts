// Переписка с помощником в аккаунте. Устройство присылает свои сообщения
// (PUT /me/chat), догружает изменения (GET /me/chat/changes) и листает
// историю страницами (GET /me/chat) — с поиском, видом и периодом.
// SMS банка и ответы по ним пишет сервер сам: они видны, даже если
// в момент SMS ни одно устройство не было открыто.
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, like, lt, sql, type SQL } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import type { Exec, Tx } from "../../db/client.js";
import { aiActions, chatMessages, type ChatRow, type SmsMessage, type User } from "../../db/schema.js";

// Одно сообщение — не больше 32 КБ: список найденных операций помещается
export const BODY_MAX = 32 * 1024;
const Body = z
  .record(z.string(), z.unknown())
  .refine((body) => JSON.stringify(body).length <= BODY_MAX, "сообщение больше 32 КБ");

export const ChatIn = z.object({
  id: z.string().regex(/^[\w-]{1,80}$/),
  who: z.enum(["me", "bot"]),
  at: z.iso.datetime({ offset: true }),
  body: Body,
});

export const ChatOut = z.object({
  id: z.string(),
  who: z.enum(["me", "bot", "sms"]),
  at: z.string(),
  // Порядок сообщений с одинаковым временем
  n: z.number(),
  rev: z.number(),
  // SMS банка и ответ по ней
  smsId: z.number().nullable(),
  body: z.record(z.string(), z.unknown()),
});
z.globalRegistry.add(ChatOut, { id: "ChatMessage" });

export const ChatQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  // Страница раньше этого сообщения: его at и n
  beforeAt: z.iso.datetime({ offset: true }).optional(),
  beforeN: z.coerce.number().int().min(0).optional(),
  q: z.string().trim().max(100).optional(),
  // sms — SMS банка и ответы по ним, me — сообщения человека, bot — ответы помощника
  kind: z.enum(["all", "sms", "me", "bot"]).default("all"),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

const publicRow = (row: ChatRow) => ({
  id: row.id,
  who: row.who,
  at: row.at.toISOString(),
  n: row.n,
  rev: row.rev,
  smsId: row.smsId,
  body: row.body,
});

// Поиск не зависит от регистра, «ё» и пробелов внутри сумм: «1860» найдет
// «−1 860 ₽»
export function searchable(text: string): string {
  return text
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/(\d)[\s  ]+(?=\d)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

// Что видно в сообщении: тексты, факты, найденные строки, ответ по SMS.
// Служебные поля (id, вид кнопки, черновик) в поиск не идут
// Служебное в теле сообщения: идентификаторы, состояния и числа карточки
const HIDDEN = new Set([
  "id", "entryId", "operationId", "actionId", "action", "ask", "kind", "state", "status", "reason", "tone", "undo", "date", "settings",
  "op", "item", "bar", "move", "value", "share", "count", "feed", "key", "stats", "danger", "tag", "icon", "glyph", "pick", "learned",
  "w", "h", "size",
]);
export function searchText(body: unknown): string {
  const parts: string[] = [];
  const walk = (value: unknown, depth: number) => {
    if (depth > 5 || parts.length > 400) return;
    if (typeof value === "string") parts.push(value);
    else if (typeof value === "number") parts.push(String(value));
    else if (Array.isArray(value)) for (const item of value) walk(item === "plus" || item === "minus" ? null : item, depth + 1);
    else if (value && typeof value === "object")
      for (const [key, item] of Object.entries(value)) if (!HIDDEN.has(key)) walk(item, depth + 1);
  };
  walk(body, 0);
  return searchable(parts.join(" ")).slice(0, 4000);
}

// Номер последнего изменения переписки человека
async function lastRev(db: Exec, userId: number): Promise<number> {
  const [row] = await db
    .select({ rev: sql<string | null>`max(${chatMessages.rev})` })
    .from(chatMessages)
    .where(eq(chatMessages.userId, userId));
  return Number(row?.rev ?? 0);
}

// nextval не ждет фиксации чужой транзакции. Сначала берем блокировку
// владельца до COMMIT, затем выдаем rev во всех путях записи переписки.
export function writeChat<T>(db: Ctx["db"], userId: number, write: (tx: Tx) => Promise<T>) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(1163281203, ${userId})`);
    return write(tx);
  });
}

// Сообщения устройства. Новое — добавляется, прежнее — заменяется (нажатые
// кнопки, «Отменить»). SMS банка устройство не меняет, новые «sms-…»
// не заводит: их пишет только сервер
export async function saveChat(ctx: Ctx, user: User, messages: z.infer<typeof ChatIn>[]) {
  return writeChat(ctx.db, user.id, async (tx) => {
    for (const message of messages) {
      const search = searchText(message.body);
      if (message.id.startsWith("sms-")) {
        await tx
          .update(chatMessages)
          .set({ body: message.body, search, rev: sql`nextval('chat_rev')` })
          .where(and(eq(chatMessages.userId, user.id), eq(chatMessages.id, message.id), eq(chatMessages.who, "bot")));
        continue;
      }
      await tx
        .insert(chatMessages)
        .values({ userId: user.id, id: message.id, who: message.who, at: new Date(message.at), body: message.body, search })
        .onConflictDoUpdate({
          target: [chatMessages.userId, chatMessages.id],
          set: { body: message.body, search, rev: sql`nextval('chat_rev')` },
          setWhere: sql`${chatMessages.who} <> 'sms'`,
        });
    }
    return { rev: await lastRev(tx, user.id) };
  });
}

// Изменения после rev: новые сообщения с других устройств, SMS и ответы по ним
export async function chatChanges(ctx: Ctx, user: User, since: number) {
  const rev = await lastRev(ctx.db, user.id);
  const rows = await ctx.db
    .select()
    .from(chatMessages)
    .where(and(eq(chatMessages.userId, user.id), gt(chatMessages.rev, since)))
    .orderBy(asc(chatMessages.rev))
    .limit(501);
  const more = rows.length > 500;
  const page = rows.slice(0, 500);
  return { messages: page.map(publicRow), rev: more ? (page.at(-1)?.rev ?? since) : rev, more };
}

// Часть слова для LIKE: знаки шаблона — обычные буквы
const likePart = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

// Страница истории: последние limit сообщений раньше before, по порядку.
// Поиск находит и SMS, и ответ по ней, если нашлось одно из двух. Переписка
// может быть в миллионы строк: ищет индекс chat_messages_search, а вторая
// половина пары SMS — ответ добирается отдельно, только для этой страницы
export async function listChat(ctx: Ctx, user: User, query: z.infer<typeof ChatQuery>) {
  const rev = await lastRev(ctx.db, user.id);
  const filters: (SQL | undefined)[] = [eq(chatMessages.userId, user.id)];
  if (query.kind === "sms") filters.push(isNotNull(chatMessages.smsId));
  if (query.kind === "me") filters.push(eq(chatMessages.who, "me"));
  if (query.kind === "bot") filters.push(and(eq(chatMessages.who, "bot"), isNull(chatMessages.smsId)));
  if (query.from) filters.push(gte(chatMessages.at, new Date(query.from)));
  if (query.to) filters.push(lt(chatMessages.at, new Date(query.to)));
  const q = query.q ? searchable(query.q) : "";
  if (q) filters.push(like(chatMessages.search, likePart(q)));
  // Сравнение парой, а не через «или»: база сразу встает на нужное место индекса
  const before = (at: Date, n: number) => sql`(${chatMessages.at}, ${chatMessages.n}) < (${at.toISOString()}::timestamptz, ${n}::bigint)`;
  const found = await ctx.db
    .select()
    .from(chatMessages)
    .where(and(...filters, query.beforeAt ? before(new Date(query.beforeAt), query.beforeN ?? Number.MAX_SAFE_INTEGER) : undefined))
    .orderBy(desc(chatMessages.at), desc(chatMessages.n))
    .limit(query.limit + 1);
  const more = found.length > query.limit;
  const rows = found.slice(0, query.limit);
  const last = rows.at(-1);
  if (q && last) {
    // Найденное в тот же миг, что последняя строка, — на этой же странице:
    // ее пара станет первой, и следующая страница начнется раньше нее
    if (more)
      rows.push(...(await ctx.db.select().from(chatMessages).where(and(...filters, eq(chatMessages.at, last.at), lt(chatMessages.n, last.n)))));
    const have = new Set(rows.map((row) => row.id));
    const smsIds = [...new Set(rows.flatMap((row) => (row.smsId === null ? [] : [row.smsId])))];
    if (smsIds.length) {
      const pairs = await ctx.db.select().from(chatMessages).where(and(eq(chatMessages.userId, user.id), inArray(chatMessages.smsId, smsIds)));
      rows.push(...pairs.filter((row) => !have.has(row.id)));
    }
    rows.sort((a, b) => b.at.getTime() - a.at.getTime() || b.n - a.n);
  }
  return { messages: rows.reverse().map(publicRow), more, rev };
}

// Вопрос, который помощник задает сам: стоимость вложений, остаток карты
// из SMS. Кнопки отвечают без ИИ (ai_actions, ask). id — один вопрос на повод
export async function askInChat(
  db: Ctx["db"],
  input: { userId: number; bookId: string; id: string; text: string; options: { label: string; value: string }[]; payload: Record<string, unknown> },
): Promise<boolean> {
  return writeChat(db, input.userId, async (tx) => {
    const actionId = randomUUID();
    const body = { text: input.text, card: { status: "ask", options: input.options }, action: { id: actionId, kind: "ask" } };
    const [row] = await tx
      .insert(chatMessages)
      .values({ userId: input.userId, id: input.id, who: "bot", at: new Date(), body, search: searchText(body) })
      .onConflictDoNothing()
      .returning({ id: chatMessages.id });
    if (!row) return false;
    await tx.insert(aiActions).values({ id: actionId, userId: input.userId, bookId: input.bookId, kind: "ask", status: "pending", payload: input.payload });
    return true;
  });
}
// «Напомнить завтра»: пора ли спросить о стоимости снова
export async function askedLater(db: Exec, userId: number, accountId: string, date: string): Promise<boolean> {
  const [row] = await db
    .select({ id: aiActions.id })
    .from(aiActions)
    .where(and(eq(aiActions.userId, userId), eq(aiActions.kind, "ask"), sql`${aiActions.payload}->'value'->>'accountId' = ${accountId}`, sql`${aiActions.payload}->'value'->>'again' = ${date}`))
    .limit(1);
  return row !== undefined;
}

// SMS в переписке: сама SMS сразу, ответ — когда помощник ее разобрал.
// Одна SMS — один ответ: разобрана позже или записана после «Записать» —
// меняется тот же ответ, его id остается от первого состояния. Ответ —
// данными SMS: текст по состоянию пишет экран на языке человека
export async function smsToChat(db: Ctx["db"], row: SmsMessage, parsing: boolean) {
  return writeChat(db, row.userId, async (tx) => {
    await tx
      .insert(chatMessages)
      .values({
        userId: row.userId,
        id: `sms-${row.id}`,
        who: "sms",
        at: row.receivedAt,
        body: { sender: row.sender, text: row.text },
        search: searchable(`${row.sender} ${row.text}`),
        smsId: row.id,
      })
      .onConflictDoNothing();
    if (parsing) return;
    const sms = { status: row.status, reason: row.reason, reply: row.reply, operationId: row.operationId };
    const search = searchText(row.reply ?? {});
    const [last] = await tx
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(and(eq(chatMessages.userId, row.userId), eq(chatMessages.smsId, row.id), eq(chatMessages.who, "bot")))
      .orderBy(desc(chatMessages.n))
      .limit(1);
    if (last) {
      await tx
        .update(chatMessages)
        .set({ body: { sms }, search, rev: sql`nextval('chat_rev')` })
        .where(and(eq(chatMessages.userId, row.userId), eq(chatMessages.id, last.id)));
      return;
    }
    await tx
      .insert(chatMessages)
      .values({
        userId: row.userId,
        id: `sms-${row.id}-${row.status}`,
        who: "bot",
        at: row.receivedAt,
        body: { sms },
        search,
        smsId: row.id,
      })
      .onConflictDoNothing();
  });
}
