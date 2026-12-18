// Запланировано: правило хранит шаблон операции и расписание. Операции по нему создает
// worker (src/worker.ts) в поясе книги, в заданное время; правило-напоминание только
// присылает уведомление и ждет, пока дату запишут или пропустят (doneRepeat).
// Прошлые операции повтора остаются в ленте и после удаления правила.
import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, isNotNull, ne, sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import type { Exec, Tx } from "../../db/client.js";
import { books, items, operationTags, operations, repeatRules, tags, type Operation, type RepeatRule } from "../../db/schema.js";
import { addDays, dateAfter, localNow, nextDates, scheduleAt, weekdayOf, type RepeatSchedule } from "@evercoin/domain";
import { AppError } from "../../lib/errors.js";
import { noteOverspend, noteReminder, noteRepeat } from "../push/queue.js";
import { getSettings } from "../me/settings.js";
import { bumpRev, type BookAccess } from "./books.js";
import { checkOpenAccounts, checkTags, resolveFlow } from "./validate.js";

export interface RepeatInput {
  unit: RepeatSchedule["unit"];
  every: number;
  days?: number[] | null;
  anchor?: string | null;
  until?: string | null;
  // «09:00»; по умолчанию — время повторов из настроек
  time?: string;
  // В день повтора записать операцию или только напомнить, за before дней
  mode?: RepeatRule["mode"];
  before?: number;
}

export interface RuleTemplate {
  sourceId: string;
  targetId: string;
  amount: number;
  targetAmount: number | null;
  note: string;
  tagIds: string[];
  // Счет «Долги»: имя
  who?: string | null;
  whoKind?: "org" | null;
}

// Расписание из ввода: у недели дни (по умолчанию — день первой операции),
// у месяца и года — дата отсчета (по умолчанию — дата первой операции)
export function scheduleFrom(input: RepeatInput, startDate: string) {
  const until = input.until ?? null;
  if (until !== null && until < startDate) throw new AppError(400, "ledger.repeat_until");
  const days =
    input.unit === "week" ? [...new Set(input.days?.length ? input.days : [weekdayOf(startDate)])].sort() : null;
  const anchor = input.unit === "month" || input.unit === "year" ? (input.anchor ?? startDate) : null;
  return { unit: input.unit, every: input.every, days, anchor, until };
}

// Первая дата после первой операции, не раньше сегодняшнего дня книги: прошлое
// задним числом не создается
export function firstNext(startDate: string, schedule: RepeatSchedule, today: string): string | null {
  const yesterday = addDays(today, -1);
  return nextDates(startDate, schedule, 1, startDate > yesterday ? startDate : yesterday)[0] ?? null;
}

export function publicRepeat(rule: RepeatRule, kind: "income" | "expense" | "transfer") {
  const next = rule.nextDate === null ? [] : [rule.nextDate, ...nextDates(rule.startDate, rule, 2, rule.nextDate)];
  return {
    id: rule.id,
    kind,
    sourceId: rule.sourceId,
    targetId: rule.targetId,
    amount: rule.amount,
    targetAmount: rule.targetAmount,
    note: rule.note,
    tagIds: rule.tagIds,
    mode: rule.mode,
    before: rule.before,
    unit: rule.unit,
    every: rule.every,
    days: rule.days,
    anchor: rule.anchor,
    startDate: rule.startDate,
    until: rule.until,
    time: rule.time,
    nextDate: rule.nextDate,
    // Три ближайшие даты: «Следующие: …»
    next,
    who: rule.who,
    whoKind: rule.whoKind,
    rev: rule.rev,
    deleted: rule.deletedAt !== null,
  };
}

const kindOf = async (db: Exec, rule: Pick<RepeatRule, "sourceId" | "targetId">) => {
  const found = await db
    .select({ id: items.id, kind: items.kind })
    .from(items)
    .where(inArray(items.id, [rule.sourceId, rule.targetId]));
  const source = found.find((item) => item.id === rule.sourceId)?.kind;
  const target = found.find((item) => item.id === rule.targetId)?.kind;
  if (source === "income") return "income" as const;
  return target === "expense" ? ("expense" as const) : ("transfer" as const);
};

export async function repeatOut(db: Exec, rule: RepeatRule) {
  return publicRepeat(rule, await kindOf(db, rule));
}

export async function createRule(
  tx: Exec,
  book: BookAccess,
  userId: number,
  rev: number,
  template: RuleTemplate,
  input: RepeatInput,
  startDate: string,
  defaultTime: string,
): Promise<RepeatRule> {
  const schedule = scheduleFrom(input, startDate);
  const [rule] = await tx
    .insert(repeatRules)
    .values({
      id: randomUUID(),
      bookId: book.id,
      ...template,
      ...schedule,
      startDate,
      mode: input.mode ?? "operation",
      before: input.before ?? 0,
      time: input.time ?? defaultTime,
      nextDate: firstNext(startDate, schedule, localNow(book.timezone).date),
      createdBy: userId,
      rev,
    })
    .returning();
  if (!rule) throw new Error("повтор не создан");
  return rule;
}

// Новое расписание, шаблон или дата первой операции. Даты пересчитываются
// от сегодняшнего дня
export async function changeRule(
  tx: Exec,
  book: BookAccess,
  rule: RepeatRule,
  rev: number,
  template: Partial<RuleTemplate>,
  input?: RepeatInput,
  startDate = rule.startDate,
): Promise<RepeatRule> {
  const reschedule = input !== undefined || startDate !== rule.startDate;
  const schedule = scheduleFrom(input ?? { ...rule, time: rule.time }, startDate);
  const [updated] = await tx
    .update(repeatRules)
    .set({
      ...template,
      ...(input?.mode === undefined ? {} : { mode: input.mode, reminded: null }),
      ...(input?.before === undefined ? {} : { before: input.before, reminded: null }),
      ...(reschedule
        ? {
            ...schedule,
            reminded: null,
            startDate,
            time: input?.time ?? rule.time,
            nextDate: firstNext(startDate, schedule, localNow(book.timezone).date),
          }
        : {}),
      rev,
      updatedAt: new Date(),
    })
    .where(eq(repeatRules.id, rule.id))
    .returning();
  return updated ?? rule;
}

export async function stopRule(tx: Exec, ruleId: string, rev: number) {
  await tx
    .update(repeatRules)
    .set({ deletedAt: new Date(), nextDate: null, rev, updatedAt: new Date() })
    .where(and(eq(repeatRules.id, ruleId), isNull(repeatRules.deletedAt)));
}

export async function activeRule(db: Exec, bookId: string, ruleId: string): Promise<RepeatRule> {
  const [rule] = await db
    .select()
    .from(repeatRules)
    .where(and(eq(repeatRules.id, ruleId), eq(repeatRules.bookId, bookId), isNull(repeatRules.deletedAt)))
    .limit(1);
  if (!rule) throw new AppError(404, "common.not_found");
  return rule;
}

// «Все повторы»: действующие правила книги
export async function listRepeats(ctx: Ctx, book: BookAccess) {
  const rules = await ctx.db
    .select()
    .from(repeatRules)
    .where(and(eq(repeatRules.bookId, book.id), isNull(repeatRules.deletedAt)))
    .orderBy(asc(repeatRules.nextDate), asc(repeatRules.createdAt));
  return Promise.all(rules.map((rule) => repeatOut(ctx.db, rule)));
}

// Будущая операция, с которой начался повтор, — это и есть его ближайшая дата.
// Дату или повтор поменяли в «Запланировано» — ее место занимает правило
async function dropAhead(tx: Exec, book: BookAccess, ruleId: string, rev: number, date?: string) {
  const gone = await tx
    .update(operations)
    .set({ deletedAt: new Date(), rev, updatedAt: new Date() })
    .where(
      and(
        eq(operations.repeatRuleId, ruleId),
        ne(operations.origin, "repeat"),
        isNull(operations.deletedAt),
        gt(operations.date, localNow(book.timezone).date),
        date === undefined ? undefined : eq(operations.date, date),
      ),
    )
    .returning({ id: operations.id });
  return gone.length > 0;
}

export interface PlanInput extends RepeatInput {
  id?: string;
  sourceId: string;
  targetId: string;
  // 0 — напоминание без суммы
  amount: number;
  targetAmount?: number | null;
  note?: string;
  tagIds?: string[];
  who?: string | null;
  whoKind?: "org" | null;
  // Первая дата
  date: string;
}

// Сумма нужна операции, у напоминания ее может не быть
const checkAmount = (mode: RepeatRule["mode"], amount: number) => {
  if (mode === "operation" && amount <= 0) throw new AppError(400, "common.validation", { field: "amount" });
};
// Операция задним числом не планируется. День запаса — на разницу часов устройства и книги
const checkDate = (book: BookAccess, mode: RepeatRule["mode"], date: string) => {
  if (mode === "operation" && date < addDays(localNow(book.timezone).date, -1)) throw new AppError(400, "ledger.plan_past");
};

// Новая строка «Запланировано»: без операции в ленте, первая дата еще впереди
export async function createPlan(ctx: Ctx, book: BookAccess, userId: number, input: PlanInput) {
  const time = input.time ?? (await getSettings(ctx, userId)).repeatTime;
  const mode = input.mode ?? "operation";
  checkAmount(mode, input.amount);
  checkDate(book, mode, input.date);
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const id = input.id ?? randomUUID();
    const [existing] = await tx.select().from(repeatRules).where(eq(repeatRules.id, id)).limit(1);
    if (existing) {
      if (existing.bookId !== book.id) throw new AppError(409, "ledger.id_taken");
      return { repeat: await repeatOut(tx, existing), created: false };
    }
    const flow = await resolveFlow(tx, book.id, input, input.amount === 0);
    checkOpenAccounts(flow);
    const [rule] = await tx
      .insert(repeatRules)
      .values({
        id,
        bookId: book.id,
        sourceId: input.sourceId,
        targetId: input.targetId,
        amount: input.amount,
        targetAmount: flow.targetAmount,
        note: input.note ?? "",
        tagIds: await checkTags(tx, book.id, input.tagIds ?? []),
        who: input.who ?? null,
        whoKind: input.who ? (input.whoKind ?? null) : null,
        mode,
        before: input.before ?? 0,
        ...scheduleFrom(scheduleAt(input, input.date), input.date),
        startDate: input.date,
        nextDate: input.date,
        time,
        createdBy: userId,
        rev,
      })
      .returning();
    if (!rule) throw new Error("запись не запланирована");
    return { repeat: publicRepeat(rule, flow.kind), created: true };
  });
}

export interface RepeatPatch extends Partial<RepeatInput> {
  sourceId?: string;
  targetId?: string;
  // Ближайшая дата: расписание считается от нее
  date?: string;
  amount?: number;
  targetAmount?: number | null;
  note?: string;
  tagIds?: string[];
  who?: string | null;
  whoKind?: "org" | null;
}

export async function updateRepeat(ctx: Ctx, book: BookAccess, ruleId: string, patch: RepeatPatch) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const rule = await activeRule(tx, book.id, ruleId);
    const template: Partial<RuleTemplate> = {};
    const mode = patch.mode ?? rule.mode;
    const amount = patch.amount ?? rule.amount;
    checkAmount(mode, amount);
    if ([patch.amount, patch.targetAmount, patch.sourceId, patch.targetId].some((value) => value !== undefined)) {
      const sides = { sourceId: patch.sourceId ?? rule.sourceId, targetId: patch.targetId ?? rule.targetId };
      const flow = await resolveFlow(
        tx,
        book.id,
        { ...sides, amount, targetAmount: patch.targetAmount === undefined ? rule.targetAmount : patch.targetAmount },
        amount === 0,
      );
      checkOpenAccounts(flow, rule);
      Object.assign(template, sides, { amount, targetAmount: flow.targetAmount });
    }
    if (patch.note !== undefined) template.note = patch.note;
    if (patch.who !== undefined) Object.assign(template, { who: patch.who, whoKind: patch.who ? (patch.whoKind ?? null) : null });
    if (patch.tagIds !== undefined) template.tagIds = await checkTags(tx, book.id, patch.tagIds);
    const scheduleChanged = (["unit", "every", "days", "anchor", "until", "time"] as const).some(
      (key) => patch[key] !== undefined,
    );
    const input: RepeatInput = {
      unit: patch.unit ?? rule.unit,
      every: patch.every ?? rule.every,
      days: patch.days === undefined ? rule.days : patch.days,
      anchor: patch.anchor === undefined ? rule.anchor : patch.anchor,
      until: patch.until === undefined ? rule.until : patch.until,
      time: patch.time ?? rule.time,
    };
    // Просроченное напоминание стало операцией: она запишется сегодня, а не задним числом
    const today = localNow(book.timezone).date;
    const late = mode === "operation" && rule.mode === "reminder" && rule.nextDate !== null && rule.nextDate < today;
    const date = patch.date ?? (late ? today : undefined);
    if (date === undefined && scheduleChanged)
      return repeatOut(
        tx,
        await changeRule(tx, book, rule, rev, template, { ...input, mode: patch.mode, before: patch.before }),
      );
    if (date !== undefined) {
      checkDate(book, mode, date);
      await dropAhead(tx, book, rule.id, rev);
    }
    const moved = date !== undefined || patch.mode !== undefined || patch.before !== undefined;
    const [updated] = await tx
      .update(repeatRules)
      .set({
        ...template,
        mode,
        before: patch.before ?? rule.before,
        ...(date === undefined
          ? {}
          : { ...scheduleFrom(scheduleAt(input, date), date), startDate: date, nextDate: date, time: input.time }),
        ...(moved ? { reminded: null } : {}),
        rev,
        updatedAt: new Date(),
      })
      .where(eq(repeatRules.id, rule.id))
      .returning();
    return repeatOut(tx, updated ?? rule);
  });
}

export async function deleteRepeat(ctx: Ctx, book: BookAccess, ruleId: string) {
  await ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const rule = await activeRule(tx, book.id, ruleId);
    await dropAhead(tx, book, rule.id, rev);
    await stopRule(tx, rule.id, rev);
  });
}

// Дата записана или пропущена: ближайшей становится следующая
async function advance(tx: Exec, book: Pick<BookAccess, "timezone">, rule: RepeatRule, date: string, rev: number) {
  const next = dateAfter(rule.startDate, rule, date, localNow(book.timezone).date);
  const [updated] = await tx
    .update(repeatRules)
    .set({
      nextDate: next,
      reminded: null,
      // Разовая запись сделала свое: в списке ей делать нечего
      ...(rule.unit === "once" ? { deletedAt: new Date() } : {}),
      rev,
      updatedAt: new Date(),
    })
    .where(eq(repeatRules.id, rule.id))
    .returning();
  return updated ?? rule;
}

// «Записать» и «Пропустить» у напоминания, «Записать сейчас» у повтора. Операцию
// и отметку при оплате сохраняем вместе. Повторный пропуск безопасен.
export async function doneRepeat(ctx: Ctx, book: BookAccess, ruleId: string, date: string, payment = false) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const [rule] = await tx
      .select()
      .from(repeatRules)
      .where(and(eq(repeatRules.id, ruleId), eq(repeatRules.bookId, book.id)))
      .limit(1);
    if (!rule) throw new AppError(404, "common.not_found");
    if (!rule.deletedAt && (await dropAhead(tx, book, rule.id, rev, date))) return repeatOut(tx, rule);
    if (rule.deletedAt || rule.nextDate !== date) {
      if (payment) throw new AppError(409, "ledger.changed");
      return repeatOut(tx, rule);
    }
    return repeatOut(tx, await advance(tx, book, rule, date, rev));
  });
}

// За сколько дней до даты запись уже считается этим платежом
const EARLY = { once: 3, day: 0, week: 1, month: 3, year: 3 };

// Платеж уже записали — сам человек или помощник из SMS банка: напоминание о нем
// закрывается. Те же счет и статья, сумма отличается не больше чем на пятую часть
export async function closeReminders(tx: Exec, book: BookAccess, op: Operation, rev: number) {
  const rules = await tx
    .select()
    .from(repeatRules)
    .where(
      and(
        eq(repeatRules.bookId, book.id),
        eq(repeatRules.mode, "reminder"),
        eq(repeatRules.sourceId, op.sourceId),
        eq(repeatRules.targetId, op.targetId),
        isNull(repeatRules.deletedAt),
        isNotNull(repeatRules.nextDate),
        gt(repeatRules.amount, 0),
      ),
    )
    .orderBy(asc(repeatRules.nextDate));
  const rule = rules.find(
    (row) =>
      (row.who ?? "").toLowerCase() === (op.who ?? "").toLowerCase() &&
      op.date >= addDays(row.nextDate!, -EARLY[row.unit]) && Math.abs(op.amount - row.amount) * 5 <= row.amount,
  );
  if (rule) await advance(tx, book, rule, rule.nextDate!, rev);
}

// ---------- worker ----------

// Больше за один проход по правилу не создается: защита от ошибки в расписании
const MAX_PER_RULE = 100;

// Операции по повторам, время которых пришло. Повторный запуск не создает дублей:
// одна операция на правило и дату (уникальный индекс)
export async function runDueRepeats(ctx: Ctx, now = new Date()): Promise<number> {
  const due = await ctx.db
    .select({ id: repeatRules.id })
    .from(repeatRules)
    .innerJoin(books, eq(books.id, repeatRules.bookId))
    .where(
      and(
        isNull(repeatRules.deletedAt),
        isNotNull(repeatRules.nextDate),
        eq(repeatRules.mode, "operation"),
        sql`${repeatRules.nextDate} + ${repeatRules.time}::time <= (${now.toISOString()}::timestamptz at time zone ${books.timezone})`,
      ),
    )
    .orderBy(asc(repeatRules.nextDate), asc(repeatRules.time), asc(repeatRules.id))
    .limit(1000);
  let created = 0;
  for (const { id } of due) created += await runRule(ctx, id, now);
  return created;
}

// Архивные статьи сохраняют повторы, а закрытые счета больше не участвуют
async function sidesAlive(tx: Exec, rule: RepeatRule) {
  const alive = await tx
    .select({ id: items.id })
    .from(items)
    .where(and(
      inArray(items.id, [rule.sourceId, rule.targetId]),
      isNull(items.deletedAt),
      sql`(${items.kind} <> 'account' or not ${items.archived})`,
    ));
  return alive.length === 2;
}

// Напоминания, время которых пришло: одно уведомление на дату. Дата остается
// ближайшей, пока ее не запишут или не пропустят
export async function runDueReminders(ctx: Ctx, now = new Date()): Promise<number> {
  const local = sql`(${now.toISOString()}::timestamptz at time zone ${books.timezone})`;
  const ready = and(
    isNull(repeatRules.deletedAt),
    isNotNull(repeatRules.nextDate),
    eq(repeatRules.mode, "reminder"),
    sql`${repeatRules.reminded} is distinct from ${repeatRules.nextDate}`,
    sql`${local} >= (${repeatRules.nextDate} - ${repeatRules.before}) + ${repeatRules.time}::time`,
  );
  const due = await ctx.db
    .select({ id: repeatRules.id })
    .from(repeatRules)
    .innerJoin(books, eq(books.id, repeatRules.bookId))
    .where(ready)
    .orderBy(asc(repeatRules.nextDate), asc(repeatRules.time), asc(repeatRules.id))
    .limit(1000);
  let sent = 0;
  for (const { id } of due)
    sent += await ctx.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ rule: repeatRules, timezone: books.timezone, ownerId: books.ownerId })
        .from(repeatRules)
        .innerJoin(books, eq(books.id, repeatRules.bookId))
        .where(and(eq(repeatRules.id, id), ready))
        .for("update", { of: repeatRules });
      const date = row?.rule.nextDate;
      if (!row || !date || row.rule.deletedAt || row.rule.reminded === date) return 0;
      // Служебная отметка: устройствам забирать нечего, rev не трогаем
      await tx.update(repeatRules).set({ reminded: date }).where(eq(repeatRules.id, id));
      if (!(await sidesAlive(tx, row.rule))) return 0;
      const book = { id: row.rule.bookId, ownerId: row.ownerId, timezone: row.timezone };
      await noteReminder(tx, book, row.rule, await kindOf(tx, row.rule), date);
      return 1;
    });
  return sent;
}

async function runRule(ctx: Ctx, ruleId: string, now: Date): Promise<number> {
  const load = async (tx: Tx) => {
    const [row] = await tx
      .select({ rule: repeatRules, timezone: books.timezone, ownerId: books.ownerId })
      .from(repeatRules)
      .innerJoin(books, eq(books.id, repeatRules.bookId))
      .where(and(eq(repeatRules.id, ruleId), isNull(repeatRules.deletedAt)))
      .limit(1);
    if (!row || row.rule.nextDate === null || row.rule.mode !== "operation") return null;
    const local = localNow(row.timezone, now);
    const due = (date: string) => date < local.date || (date === local.date && row.rule.time <= local.time);
    const book = { id: row.rule.bookId, ownerId: row.ownerId, timezone: row.timezone };
    return due(row.rule.nextDate) ? { rule: row.rule, nextDate: row.rule.nextDate, due, book } : null;
  };
  return ctx.db.transaction(async (tx) => {
    // Без блокировки: правило сегодня, но время не пришло — rev книги не трогаем,
    // иначе устройства каждую минуту забирали бы пустые изменения
    const early = await load(tx);
    if (!early) return 0;
    // Сначала книга, потом правило — в том же порядке, что и запросы API: иначе
    // worker и правка повтора могут ждать друг друга. Правило перечитываем после блокировки
    const rev = await bumpRev(tx, early.rule.bookId);
    const row = await load(tx);
    if (!row) return 0;
    const { rule, due: isDue, book } = row;

    if (!(await sidesAlive(tx, rule))) {
      await tx.update(repeatRules).set({ nextDate: null, rev, updatedAt: new Date() }).where(eq(repeatRules.id, rule.id));
      return 0;
    }
    const liveTags =
      rule.tagIds.length === 0
        ? []
        : (
            await tx
              .select({ id: tags.id })
              .from(tags)
              .where(and(inArray(tags.id, rule.tagIds), isNull(tags.deletedAt)))
          ).map((tag) => tag.id);
    const kind = await kindOf(tx, rule);
    const once = rule.unit === "once";

    let next: string | null = row.nextDate;
    let created = 0;
    let last: { id: string; date: string } | null = null;
    for (let count = 0; next !== null && isDue(next) && count < MAX_PER_RULE; count++) {
      const [op] = await tx
        .insert(operations)
        .values({
          id: randomUUID(),
          bookId: rule.bookId,
          kind,
          sourceId: rule.sourceId,
          targetId: rule.targetId,
          amount: rule.amount,
          targetAmount: rule.targetAmount,
          date: next,
          note: rule.note,
          who: rule.who,
          whoKind: rule.whoKind,
          // Разовая запись — обычная операция: повтора у нее нет
          origin: once ? "manual" : "repeat",
          repeatRuleId: once ? null : rule.id,
          createdBy: rule.createdBy,
          rev,
        })
        .onConflictDoNothing()
        .returning({ id: operations.id });
      if (op) {
        created += 1;
        last = { id: op.id, date: next };
        if (liveTags.length > 0) {
          await tx.insert(operationTags).values(liveTags.map((tagId) => ({ operationId: op.id, tagId })));
        }
      }
      next = nextDates(rule.startDate, rule, 1, next)[0] ?? null;
    }
    await tx
      .update(repeatRules)
      .set({ nextDate: next, ...(once ? { deletedAt: new Date() } : {}), rev, updatedAt: new Date() })
      .where(eq(repeatRules.id, rule.id));
    if (last) {
      await noteRepeat(tx, book, rule, kind, last.id, created);
      if (kind === "expense") await noteOverspend(tx, book, rule.targetId, last.date);
    }
    return created;
  });
}
