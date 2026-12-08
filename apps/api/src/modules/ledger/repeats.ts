// Повторы: правило хранит шаблон операции и расписание. Операции по нему создает
// worker (src/worker.ts) в поясе книги, в заданное время. Прошлые операции повтора
// остаются в ленте и после удаления правила.
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import type { Exec, Tx } from "../../db/client.js";
import { books, items, operationTags, operations, repeatRules, tags, type RepeatRule } from "../../db/schema.js";
import { addDays, localNow, nextDates, weekdayOf, type RepeatSchedule } from "@evercoin/domain";
import { AppError } from "../../lib/errors.js";
import { noteOverspend, noteRepeat } from "../push/queue.js";
import { bumpRev, type BookAccess } from "./books.js";
import { checkTags, resolveFlow } from "./validate.js";

export interface RepeatInput {
  unit: RepeatSchedule["unit"];
  every: number;
  days?: number[] | null;
  anchor?: string | null;
  until?: string | null;
  // «09:00»; по умолчанию — время повторов из настроек
  time?: string;
}

export interface RuleTemplate {
  sourceId: string;
  targetId: string;
  amount: number;
  targetAmount: number | null;
  note: string;
  tagIds: string[];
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
      ...(reschedule
        ? {
            ...schedule,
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

export interface RepeatPatch extends Partial<RepeatInput> {
  amount?: number;
  targetAmount?: number | null;
  note?: string;
  tagIds?: string[];
}

export async function updateRepeat(ctx: Ctx, book: BookAccess, ruleId: string, patch: RepeatPatch) {
  return ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const rule = await activeRule(tx, book.id, ruleId);
    const template: Partial<RuleTemplate> = {};
    if (patch.amount !== undefined || patch.targetAmount !== undefined) {
      const flow = await resolveFlow(tx, book.id, {
        sourceId: rule.sourceId,
        targetId: rule.targetId,
        amount: patch.amount ?? rule.amount,
        targetAmount: patch.targetAmount === undefined ? rule.targetAmount : patch.targetAmount,
      });
      template.amount = patch.amount ?? rule.amount;
      template.targetAmount = flow.targetAmount;
    }
    if (patch.note !== undefined) template.note = patch.note;
    if (patch.tagIds !== undefined) template.tagIds = await checkTags(tx, book.id, patch.tagIds);
    const scheduleChanged = (["unit", "every", "days", "anchor", "until", "time"] as const).some(
      (key) => patch[key] !== undefined,
    );
    const input: RepeatInput | undefined = scheduleChanged
      ? {
          unit: patch.unit ?? rule.unit,
          every: patch.every ?? rule.every,
          days: patch.days === undefined ? rule.days : patch.days,
          anchor: patch.anchor === undefined ? rule.anchor : patch.anchor,
          until: patch.until === undefined ? rule.until : patch.until,
          time: patch.time ?? rule.time,
        }
      : undefined;
    return repeatOut(tx, await changeRule(tx, book, rule, rev, template, input));
  });
}

export async function deleteRepeat(ctx: Ctx, book: BookAccess, ruleId: string) {
  await ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const rule = await activeRule(tx, book.id, ruleId);
    await stopRule(tx, rule.id, rev);
  });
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
        sql`${repeatRules.nextDate} <= (${now.toISOString()}::timestamptz at time zone ${books.timezone})::date`,
      ),
    )
    .limit(1000);
  let created = 0;
  for (const { id } of due) created += await runRule(ctx, id, now);
  return created;
}

async function runRule(ctx: Ctx, ruleId: string, now: Date): Promise<number> {
  const load = async (tx: Tx) => {
    const [row] = await tx
      .select({ rule: repeatRules, timezone: books.timezone, ownerId: books.ownerId })
      .from(repeatRules)
      .innerJoin(books, eq(books.id, repeatRules.bookId))
      .where(and(eq(repeatRules.id, ruleId), isNull(repeatRules.deletedAt)))
      .limit(1);
    if (!row || row.rule.nextDate === null) return null;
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

    // Архивные статьи сохраняют повторы, а закрытые счета больше не участвуют
    const alive = await tx
      .select({ id: items.id })
      .from(items)
      .where(and(
        inArray(items.id, [rule.sourceId, rule.targetId]),
        isNull(items.deletedAt),
        sql`(${items.kind} <> 'account' or not ${items.archived})`,
      ));
    if (alive.length < 2) {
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
          origin: "repeat",
          repeatRuleId: rule.id,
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
    await tx.update(repeatRules).set({ nextDate: next, rev, updatedAt: new Date() }).where(eq(repeatRules.id, rule.id));
    if (last) {
      await noteRepeat(tx, book, rule, kind, last.id, created);
      if (kind === "expense") await noteOverspend(tx, book, rule.targetId, last.date);
    }
    return created;
  });
}
