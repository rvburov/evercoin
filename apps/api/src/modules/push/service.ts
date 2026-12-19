// Уведомления: подписки устройств, отправка, итоги дня, недели и месяца
// и напоминание. Повторы и перерасход ставит в очередь учет (queue.ts).
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import { notifications, pushSubscriptions, sessions, users } from "../../db/schema.js";
import { addDays, localNow, monthStart, weekdayOf } from "@evercoin/domain";
import { AppError } from "../../lib/errors.js";
import { pushEndpointAllowed, sendPush, type PushMessage } from "../../lib/webpush.js";
import { summary } from "../ledger/summary.js";
import { getSettings, type Settings } from "../me/settings.js";
import { countOf, dayLabel, money, monthOf, PUSH, rangeLabel, type Lang } from "./format.js";
import { monthEnd, queueNotification, type NotificationInput } from "./queue.js";

export interface SubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

// Больше устройств у одного человека не бывает: старые подписки уходят
const MAX_DEVICES = 20;
// Пролежавшее дольше (worker не работал) уже не новость
const STALE_MS = 12 * 3600_000;

const keyLength = (value: string) => Buffer.from(value, "base64url").length;

export async function subscribe(ctx: Ctx, userId: number, sessionId: number, input: SubscriptionInput, userAgent: string | null) {
  if (!pushEndpointAllowed(input.endpoint)) throw new AppError(400, "push.endpoint");
  const { p256dh, auth } = input.keys;
  if (keyLength(p256dh) !== 65 || Buffer.from(p256dh, "base64url")[0] !== 4 || keyLength(auth) !== 16) {
    throw new AppError(400, "push.keys");
  }
  const values = { userId, sessionId, p256dh, auth, userAgent: userAgent?.slice(0, 300) ?? null, failures: 0 };
  await ctx.db
    .insert(pushSubscriptions)
    .values({ endpoint: input.endpoint, ...values })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: values });
  await ctx.db.execute(sql`
    delete from push_subscriptions where user_id = ${userId} and id not in (
      select id from push_subscriptions where user_id = ${userId} order by id desc limit ${MAX_DEVICES})`);
}

export async function unsubscribe(ctx: Ctx, userId: number, endpoint: string) {
  await ctx.db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}

// Устройства, где человек сейчас вошел
async function liveTargets(ctx: Ctx, userId: number) {
  return ctx.db
    .select({
      id: pushSubscriptions.id,
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
      failures: pushSubscriptions.failures,
    })
    .from(pushSubscriptions)
    .innerJoin(sessions, eq(sessions.id, pushSubscriptions.sessionId))
    .innerJoin(users, eq(users.id, pushSubscriptions.userId))
    .where(
      and(
        eq(pushSubscriptions.userId, userId),
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, new Date()),
        eq(users.status, "active"),
      ),
    );
}

export async function sendToUser(
  ctx: Ctx,
  userId: number,
  message: PushMessage,
  options: Parameters<typeof sendPush>[4] = {},
): Promise<{ sent: number; failed: number }> {
  const { sent, failed } = await sendBatch(ctx, userId, message, options, null);
  return { sent, failed };
}

export function temporaryPushStatus(status: number) {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

// pending — устройства, которым повторяем уже посланное уведомление
async function sendBatch(
  ctx: Ctx, userId: number, message: PushMessage, options: Parameters<typeof sendPush>[4],
  pending: number[] | null,
) {
  let sent = 0;
  let failed = 0;
  const retry: number[] = [];
  for (const target of await liveTargets(ctx, userId)) {
    if (pending && !pending.includes(target.id)) continue;
    let status = 0;
    try {
      status = await sendPush(ctx.fetch, ctx.vapid, target, message, options);
    } catch {
      status = 0;
    }
    if (status >= 200 && status < 300) {
      sent += 1;
      await ctx.db
        .update(pushSubscriptions)
        .set({ failures: 0, lastSentAt: new Date() })
        .where(eq(pushSubscriptions.id, target.id));
    } else if (status === 404 || status === 410) {
      // Браузер отписался или переустановлен: подписки больше нет
      await ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, target.id));
    } else {
      failed += 1;
      // Адрес подписки — секрет устройства: в журнал только сервис
      ctx.warn(`push: ${new URL(target.endpoint).hostname} ответил ${status || "без ответа"}`);
      // Подписку удаляют десять недошедших уведомлений подряд. Повтор того же
      // уведомления сбоем не считаем: иначе ее удалит и короткий перерыв сервиса
      const failures = target.failures + (pending ? 0 : 1);
      if (failures >= 10) {
        await ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, target.id));
        continue;
      }
      if (temporaryPushStatus(status)) retry.push(target.id);
      if (!pending) await ctx.db.update(pushSubscriptions).set({ failures }).where(eq(pushSubscriptions.id, target.id));
    }
  }
  return { sent, failed, retry };
}

export async function sendTest(ctx: Ctx, userId: number) {
  const result = await sendToUser(
    ctx,
    userId,
    { title: "Evercoin", body: PUSH[(await getSettings(ctx, userId)).language].test, tag: "test", url: "/" },
    { ttl: 600, urgency: "high" },
  );
  if (result.sent === 0 && result.failed === 0) throw new AppError(409, "push.no_devices");
  return result;
}

// Захватываем только очередное уведомление. После остановки процесса
// захват истечет. Повторяем временные ошибки только для нужных устройств.
export async function deliver(ctx: Ctx, now = new Date()): Promise<number> {
  const settings = new Map<number, Settings>();
  const started = Date.now();
  let sent = 0;
  for (let i = 0; i < 500; i++) {
    const at = new Date(now.getTime() + Date.now() - started);
    const claim = await ctx.db.execute<{
      id: number; user_id: number; kind: keyof Settings["alerts"]; title: string; body: string;
      tag: string; created_at: Date; attempts: number; pending_devices: number[] | null;
    }>(sql`
      update notifications set retry_at = ${at.toISOString()}::timestamptz + interval '5 minutes', attempts = attempts + 1
      where id = (select id from notifications
        where sent_at is null and failed_at is null and (retry_at is null or retry_at <= ${at.toISOString()}::timestamptz)
        order by id limit 1 for update skip locked)
      returning id, user_id, kind, title, body, tag, created_at, attempts, pending_devices`);
    const row = claim.rows[0];
    if (!row) break;
    const owned = and(eq(notifications.id, row.id), eq(notifications.attempts, row.attempts));
    let retry: number[] = [];
    let failed = false;
    if (at.getTime() - new Date(row.created_at).getTime() <= STALE_MS) {
      let own = settings.get(row.user_id);
      if (!own) settings.set(row.user_id, (own = await getSettings(ctx, row.user_id)));
      if (own.alerts.all && own.alerts[row.kind]) {
        const message = { title: row.title, body: row.body, tag: row.tag, url: urlOf(row.kind, row.tag) };
        const result = await sendBatch(ctx, row.user_id, message, {}, row.pending_devices);
        sent += result.sent;
        retry = result.retry;
        failed = result.failed > 0;
      }
    }
    if (retry.length && row.attempts < 5) {
      const retryAt = new Date(at.getTime() + 60_000 * 2 ** (row.attempts - 1));
      await ctx.db.update(notifications).set({ retryAt, pendingDevices: retry }).where(owned);
    } else {
      await ctx.db.update(notifications)
        .set({ retryAt: null, pendingDevices: null, ...(failed ? { failedAt: at } : { sentAt: at }) })
        .where(owned);
    }
  }
  return sent;
}

// Что открыть по нажатию: вопрос и запись по SMS, вопрос о стоимости
// вложений — переписка с помощником,
// остальное — приложение как было. Адрес разбирает сайт (src/openFrom.ts)
const urlOf = (kind: keyof Settings["alerts"], tag: string) => (kind === "sms" || tag.startsWith("value-") ? "/?open=assistant" : "/");

type Totals = Awaited<ReturnType<typeof summary>>["totals"];

// «расход 2 340 ₽, доход 50 000 ₽»: в основной валюте; без курса — по каждой валюте, где были деньги
function totalsText(totals: Totals, withNet: boolean, lang: Lang): string {
  return totals
    .filter((line) => line.income !== 0 || line.expense !== 0)
    .map((line) =>
      PUSH[lang].totals(
        money(line.expense, line.currency, false, lang),
        money(line.income, line.currency, false, lang),
        withNet ? money(line.net, line.currency, true, lang) : undefined,
      ),
    )
    .join("; ");
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// Итоги и напоминание: во время из настроек по поясу книги, только тем, у кого есть
// устройство с уведомлениями. Ключ дня не дает отправить второй раз
export async function planDigests(ctx: Ctx, now = new Date()): Promise<number> {
  const owners = await ctx.db.execute<{ user_id: number; book_id: string; timezone: string }>(sql`
    select distinct on (u.id) u.id as user_id, b.id as book_id, b.timezone
    from users u
    join books b on b.owner_id = u.id
    where u.status = 'active' and exists (
      select 1 from push_subscriptions ps join sessions s on s.id = ps.session_id
      where ps.user_id = u.id and s.revoked_at is null and s.expires_at > ${now.toISOString()}::timestamptz)
    order by u.id, b.created_at`);
  let queued = 0;
  for (const owner of owners.rows) {
    const local = localNow(owner.timezone, now);
    const settings = await getSettings(ctx, owner.user_id);
    if (!settings.alerts.all) continue;
    const date = local.date;
    const wanted: Array<{ kind: NotificationInput["kind"]; key: string; from: string }> = [];
    const digests = local.time >= settings.summaryTime;
    if (settings.alerts.day && digests) wanted.push({ kind: "day", key: `day:${date}`, from: date });
    if (digests && settings.alerts.week && weekdayOf(date) === 7) wanted.push({ kind: "week", key: `week:${date}`, from: addDays(date, -6) });
    if (digests && settings.alerts.month && date === monthEnd(monthStart(date)))
      wanted.push({ kind: "month", key: `month:${date.slice(0, 7)}`, from: monthStart(date) });
    if (settings.alerts.remind && local.time >= settings.remindTime) wanted.push({ kind: "remind", key: `remind:${date}`, from: date });
    if (wanted.length === 0) continue;

    const done = await ctx.db
      .select({ key: notifications.key })
      .from(notifications)
      .where(and(eq(notifications.userId, owner.user_id), inArray(notifications.key, wanted.map((item) => item.key))));
    const book = { id: owner.book_id };
    for (const item of wanted) {
      if (done.some((row) => row.key === item.key)) continue;
      const input = await digest(ctx, book, item.kind, item.key, item.from, date, settings.language, settings.currency);
      await queueNotification(ctx.db, owner.user_id, input);
      if (!input.skip) queued += 1;
    }
  }
  return queued;
}

async function digest(
  ctx: Ctx,
  book: { id: string },
  kind: NotificationInput["kind"],
  key: string,
  from: string,
  to: string,
  lang: Lang,
  currency: string,
): Promise<NotificationInput> {
  const words = PUSH[lang];
  if (kind === "remind") {
    const [row] = await ctx.db.execute<{ count: number }>(sql`
      select count(*)::int as count from operations
      where book_id = ${book.id} and deleted_at is null and date = ${to}`).then((result) => result.rows);
    return {
      kind,
      key,
      tag: "remind",
      title: words.remindTitle,
      body: words.remindBody,
      skip: (row?.count ?? 0) > 0,
    };
  }
  // Все валюты — в основной по курсу, как плашка периода
  const totals = await summary(ctx, book, from, to, currency);
  const count = totals.categories.reduce((sum, line) => sum + line.count, 0);
  const text = totalsText(totals.totals, kind !== "day", lang);
  const title =
    kind === "day"
      ? words.dayTitle(dayLabel(to, lang))
      : kind === "week"
        ? words.weekTitle(rangeLabel(from, to, lang))
        : words.monthTitle(monthOf(to, lang));
  return {
    kind,
    key,
    tag: kind,
    title,
    body:
      count === 0
        ? words.empty
        : `${capital(text)} · ${countOf(count, ["операция", "операции", "операций"], ["operation", "operations"], lang)}`,
    // Пустой день не присылаем: для этого есть напоминание
    skip: kind === "day" && count === 0,
  };
}

// Подписки закончившихся и закрытых сессий, старые уведомления
export async function cleanupPush(ctx: Ctx) {
  await ctx.db.execute(sql`
    delete from push_subscriptions ps using sessions s
    where s.id = ps.session_id and (s.revoked_at is not null or s.expires_at < now())`);
  await ctx.db.delete(notifications).where(sql`${notifications.createdAt} < now() - interval '60 days'`);
}
