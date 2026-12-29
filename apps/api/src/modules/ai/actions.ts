// Действия помощника после ответа: «Подтвердить» и «Отмена» предложенного,
// «Отменить» сделанного и файл выгрузки. Хранятся в ai_actions: план, шаги
// для отмены или список операций выгрузки. Чужое действие — 404
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { aiActions, books, smsMessages, type AiAction, type User } from "../../db/schema.js";
import { localNow } from "@evercoin/domain";
import { AppError } from "../../lib/errors.js";
import { smsToChat } from "../me/chat.js";
import { getSettings } from "../me/settings.js";
import { bookFor } from "../ledger/books.js";
import { exportCsv } from "../ledger/export.js";
import { execute, isToolError, itemById, loadAgent, Plan, SmsRecord, Step, undoSteps, type Agent, type Fact } from "./agent.js";
import { needsReview, reviewKey } from "./review.js";
import { Part, cardOf, choicesOf, type Card } from "./card.js";
import type { Lang } from "../push/format.js";

// «Подтвердить» действует час, «Отменить» — неделю
export const CONFIRM_MS = 60 * 60 * 1000;
const UNDO_MS = 7 * 24 * 60 * 60 * 1000;

// plan — одно действие (прежние карточки), plans — по порядку; parts —
// части карточки; before — сделанное сразу до карточки; steps — после
// «Подтвердить», для «Отменить»
const ConfirmPayload = z.object({
  review: z.object({ rev: z.number(), day: z.string(), lang: z.string() }).optional(),
  plan: Plan.optional(),
  plans: z.array(Plan).optional(),
  parts: z.array(Part).optional(),
  title: z.string(),
  before: z.array(Step).optional(),
  steps: z.array(Step).optional(),
  sms: SmsRecord.optional(),
});
const ChangePayload = z.object({ steps: z.array(Step) });
const ExportPayload = z.object({ ids: z.array(z.string()), name: z.string() });
// Операции ответа-списка или итога: «Показать в ленте»
const ListPayload = z.object({ ids: z.array(z.string()) });

export interface ActionReply {
  kind: "done" | "text";
  title?: string;
  text?: string;
  facts?: Fact[];
  // Записанная операция: «Изменить» открывает ее
  operationId?: string;
  actionId?: string;
  undo?: boolean;
  settings?: boolean;
  card?: Card;
}

const SAY = {
  ru: {
    changed: "Данные изменились. Запросите новый план и проверьте его еще раз.",
    rollback: (step: number, why: string) => `${step ? `Шаг ${step} не выполнен` : "Не выполнено"}: ${why}. Изменения из карточки отменены.`,
    why: {
      changed: "данные изменились после показа карточки",
      partly: "часть операций не удалось изменить",
      other: "сервер не смог выполнить этот шаг",
      "ledger.account_not_empty": "на счете остались деньги",
      "ledger.account_future": "на счете есть будущие операции",
      "ledger.account_repeat": "на счете есть действующие повторы",
      "ledger.account_archived": "счет в архиве",
      "ledger.direction": "так деньги не ходят",
      "ledger.interest_locked": "у начисления процентов счета не меняются",
    } as Record<string, string>,
    gone: "Это предложение устарело — попросите еще раз.",
    cancelled: "Хорошо, ничего не меняю.",
    undone: "Отменил: все как было.",
    undonePart: (n: number) => `Отменил, но ${n} не вернулось: их успели изменить.`,
    noUndo: "Это уже не отменить.",
    notRecorded: "Не записал: так решили вы.",
    recorded: (n: number) => `Записал ${n} ${n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "операции" : n % 10 === 1 && n % 100 !== 11 ? "операцию" : "операций"}`,
  },
  en: {
    changed: "The data changed. Ask for a new plan and review it again.",
    rollback: (step: number, why: string) => `${step ? `Step ${step} failed` : "Not done"}: ${why}. All changes in the card were rolled back.`,
    why: {
      changed: "the data changed after the card was shown",
      partly: "some operations could not be changed",
      other: "the server could not complete this step",
      "ledger.account_not_empty": "the account still has money",
      "ledger.account_future": "the account has future operations",
      "ledger.account_repeat": "the account has active repeats",
      "ledger.account_archived": "the account is archived",
      "ledger.direction": "money cannot move this way",
      "ledger.interest_locked": "interest accounts cannot be changed",
    } as Record<string, string>,
    gone: "This suggestion has expired — please ask again.",
    cancelled: "OK, nothing changed.",
    undone: "Undone: everything is back.",
    undonePart: (n: number) => `Undone, but ${n} could not be restored: they changed since.`,
    noUndo: "This can no longer be undone.",
    notRecorded: "Not recorded, as you asked.",
    recorded: (n: number) => `Recorded ${n} operations`,
  },
};

export async function saveAction(
  ctx: Ctx,
  agent: Agent,
  kind: AiAction["kind"],
  status: AiAction["status"],
  payload: Record<string, unknown>,
): Promise<string> {
  const id = randomUUID();
  await ctx.db.insert(aiActions).values({ id, userId: agent.user.id, bookId: agent.book.id, kind, status, payload });
  return id;
}

export async function actionFor(ctx: Ctx, user: User, id: string): Promise<AiAction> {
  const [action] = await ctx.db
    .select()
    .from(aiActions)
    .where(and(eq(aiActions.id, id), eq(aiActions.userId, user.id)))
    .limit(1);
  if (!action) throw new AppError(404, "common.not_found");
  return action;
}

export async function agentFor(ctx: Ctx, user: User, action: AiAction) {
  const book = await bookFor(ctx, user, action.bookId);
  await ctx.db.select({ id: books.id }).from(books).where(eq(books.id, book.id)).for("update");
  const lang = (await getSettings(ctx, user.id)).language;
  return loadAgent(ctx, user, book, lang, localNow(book.timezone).date);
}

// «Подтвердить»: выполнить действия по порядку. choices — выбор в карточке
// («rest:UUID» → куда остаток счета). Ответ — та же карточка после:
// статус и итог, «Отменить» — на все шаги разом
export async function confirmAction(ctx: Ctx, user: User, id: string, choices: Record<string, string> = {}): Promise<ActionReply> {
  return ctx.db.transaction((tx) => confirmInTransaction({ ...ctx, db: tx }, user, id, choices));
}

async function confirmInTransaction(ctx: Ctx, user: User, id: string, choices: Record<string, string>): Promise<ActionReply> {
  const action = await actionFor(ctx, user, id);
  const agent = await agentFor(ctx, user, action);
  const say = SAY[agent.lang];
  if (action.kind !== "confirm" || action.status !== "pending" || Date.now() - action.createdAt.getTime() > CONFIRM_MS)
    return { kind: "text", text: say.gone };
  const parsed = ConfirmPayload.safeParse(action.payload);
  const plans = parsed.data?.plans ?? (parsed.data?.plan ? [parsed.data.plan] : []);
  if (!parsed.success || !plans.length) return { kind: "text", text: say.gone };
  // agentFor уже заблокировал книгу. Читаем ревизию заново после ожидания блокировки.
  const guarded = plans.some(needsReview);
  const review = parsed.data.review;
  if (guarded) {
    const [book] = await ctx.db.select({ rev: books.rev }).from(books).where(eq(books.id, agent.book.id));
    if (!review || review.rev !== book?.rev || review.day !== agent.today || review.lang !== agent.lang) {
      await ctx.db.update(aiActions).set({ status: "cancelled", updatedAt: new Date() })
        .where(and(eq(aiActions.id, id), eq(aiActions.status, "pending")));
      return { kind: "text", text: say.changed, card: { status: "cancelled", note: say.changed } };
    }
    for (const [index, plan] of plans.entries()) {
      if (needsReview(plan) && choices[reviewKey(index)] !== "yes") throw new AppError(400, "ai.choose");
    }
  }
  if (parsed.data.sms) {
    const [sms] = await ctx.db.select({ id: smsMessages.id }).from(smsMessages).where(and(
      eq(smsMessages.id, parsed.data.sms.id), eq(smsMessages.userId, user.id), eq(smsMessages.status, "asked"),
      sql`${smsMessages.reply}->>'actionId' = ${id}`,
    )).for("update");
    if (!sms) return { kind: "text", text: say.gone };
    agent.sms = { ...parsed.data.sms, claimAt: undefined };
  }
  // Куда остаток счета — выбрано в карточке
  const ready = plans.map((plan) => {
    if (plan.tool === "delete_item" && !plan.rest && plan.expectedRest)
      return { ...plan, rest: choices[`rest:${plan.id}`] };
    // Чей файл и куда отнести незнакомые магазины
    if (plan.tool === "create_operations") return { ...plan, accountId: plan.accountId ?? choices.account ?? null, choices: { expense: choices.expense, income: choices.income } };
    return plan;
  });
  const asked = choicesOf(parsed.data.parts ?? []);
  const asks = new Set(asked.map((ask) => ask.key));
  // Для остатка и файла — только варианты из карточки
  for (const ask of asked) {
    if (ask.key.startsWith("review:")) continue;
    if (!ask.groups.some((group) => group.options.some((option) => option.value === choices[ask.key]))) throw new AppError(400, "ai.choose");
    if (choices[ask.key] !== "skip" && itemById(agent, choices[ask.key]!)?.archived !== false) throw new AppError(400, "ai.choose");
  }
  if ([...asks].some((key) => !choices[key])) throw new AppError(400, "ai.choose");
  // Сначала занять: второе нажатие не выполнит план дважды
  const [taken] = await ctx.db
    .update(aiActions)
    .set({ status: "done", updatedAt: new Date() })
    .where(and(eq(aiActions.id, id), eq(aiActions.status, "pending")))
    .returning();
  if (!taken) return { kind: "text", text: say.gone };
  agent.steps.push(...(parsed.data.before ?? []));
  // Вложенная транзакция откатывает все шаги, в том числе уже выполненные
  // переносы, если следующая правка не удалась. Карточка остается закрытой.
  let failed = 0;
  // На каком шаге и почему остановились: это видно в карточке
  let step = 0;
  let partly = false;
  try {
    await ctx.db.transaction(async (tx) => {
      agent.ctx = { ...ctx, db: tx };
      for (const [index, plan] of ready.entries()) {
        step = index;
        const result = await execute(agent, plan);
        failed += result.failed;
        if (guarded && (result.failed || ((plan.tool === "change_operations" || plan.tool === "delete_operations") && result.count !== plan.ids.length))) {
          partly = true;
          throw new AppError(409, "ledger.changed");
        }
      }
    });
  } catch (error) {
    if (!isToolError(error) && !(error instanceof AppError)) throw error;
    await ctx.db.update(aiActions).set({ status: "cancelled", updatedAt: new Date() }).where(eq(aiActions.id, id));
    const note = say.rollback(ready.length > 1 ? step + 1 : 0, reasonOf(agent.lang, error, partly));
    return { kind: "text", text: note, card: { status: "cancelled", note } };
  }
  await ctx.db
    .update(aiActions)
    .set({ payload: { ...parsed.data, steps: agent.steps }, updatedAt: new Date() })
    .where(eq(aiActions.id, id));
  const parts = parsed.data.parts;
  const card: Card | undefined = parts?.length
    ? {
        ...cardOf(parts, "after", agent.lang),
        ...(failed ? { note: agent.done.find((fact) => !fact[1])?.[0] ?? "" } : {}),
        // Записанная операция — строкой, как в ленте
        ...(agent.recorded.length === 1 && parts.every((part) => part.kind === "op.new" || part.kind === "ops.new") ? { status: "recorded" as const, op: agent.recorded[0] } : {}),
        // Из файла или с фото несколько: число — сколько записано на деле
        ...(agent.recorded.length > 1 && parts.every((part) => part.kind === "op.new" || part.kind === "ops.new")
          ? { title: say.recorded(agent.recorded.length), feed: agent.recorded.length }
          : {}),
        ...(agent.learned.length ? { learned: agent.learned } : {}),
      }
    : undefined;
  const result: ActionReply = {
    kind: "done",
    title: card?.title ?? (agent.done[0]?.[1] || undefined),
    facts: agent.done.slice(1),
    ...(agent.recorded.length === 1 ? { operationId: agent.recorded[0] } : {}),
    actionId: id,
    undo: agent.steps.length > 0,
    ...(agent.settingsChanged ? { settings: true } : {}),
    ...(card ? { card } : {}),
  };
  if (agent.recorded.length) {
    const title = `${result.title ?? ""} ${agent.lang === "en" ? "from SMS" : "из SMS"}`.trim();
    const [sms] = await ctx.db.update(smsMessages).set({
      status: "recorded", reason: null, operationId: agent.recorded[0], reply: { ...result, title }, updatedAt: new Date(),
    }).where(and(eq(smsMessages.userId, user.id), eq(smsMessages.status, "asked"), sql`${smsMessages.reply}->>'actionId' = ${id}`)).returning();
    if (sms) await smsToChat(ctx.db, sms, false);
  }
  return result;
}

// Причина отката простыми словами. Подсказки инструментов написаны
// для модели по-русски: человеку — только короткие и без ссылок
function reasonOf(lang: Lang, error: unknown, partly: boolean) {
  const why = SAY[lang].why;
  if (partly) return why.partly!;
  if (error instanceof AppError) return why[error.code === "ledger.changed" ? "changed" : error.code] ?? why.other!;
  // До двоеточия — что случилось, после — совет модели
  const text = error instanceof Error ? (error.message.split(":")[0] ?? "").trim() : "";
  return lang === "ru" && text && text.length <= 80 && !/[@_a-z]/i.test(text) ? text : why.other!;
}

export async function cancelAction(ctx: Ctx, user: User, id: string): Promise<ActionReply> {
  const action = await actionFor(ctx, user, id);
  const lang = (await getSettings(ctx, user.id)).language;
  const [cancelled] = await ctx.db
    .update(aiActions)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(and(eq(aiActions.id, action.id), eq(aiActions.status, "pending")))
    .returning({ status: aiActions.status });
  if (!cancelled) return { kind: "text", text: SAY[lang].gone };
  // Вопрос по SMS закрыт на всех устройствах: «Не записывать»
  if (action.kind === "ask") {
    const [sms] = await ctx.db.update(smsMessages)
      .set({ status: "skipped", reason: "none", reply: { kind: "text", text: SAY[lang].notRecorded }, updatedAt: new Date() })
      .where(and(eq(smsMessages.userId, user.id), eq(smsMessages.status, "asked"), sql`${smsMessages.reply}->>'actionId' = ${id}`))
      .returning();
    if (sms) await smsToChat(ctx.db, sms, false);
    return { kind: "text", text: SAY[lang].notRecorded, card: { status: "cancelled" } };
  }
  return { kind: "text", text: SAY[lang].cancelled, card: { status: "cancelled" } };
}

// «Отменить»: вернуть снимки в обратном порядке
export async function undoAction(ctx: Ctx, user: User, id: string): Promise<ActionReply> {
  return ctx.db.transaction((tx) => undoInTransaction({ ...ctx, db: tx }, user, id));
}

async function undoInTransaction(ctx: Ctx, user: User, id: string): Promise<ActionReply> {
  const action = await actionFor(ctx, user, id);
  const book = await bookFor(ctx, user, action.bookId);
  await ctx.db.select({ id: books.id }).from(books).where(eq(books.id, book.id)).for("update");
  const lang = (await getSettings(ctx, user.id)).language;
  const say = SAY[lang];
  const steps =
    action.kind === "confirm" ? ConfirmPayload.safeParse(action.payload).data?.steps : ChangePayload.safeParse(action.payload).data?.steps;
  if (action.status !== "done" || !steps?.length || Date.now() - action.createdAt.getTime() > UNDO_MS)
    return { kind: "text", text: say.noUndo };
  const [taken] = await ctx.db
    .update(aiActions)
    .set({ status: "undone", updatedAt: new Date() })
    .where(and(eq(aiActions.id, id), eq(aiActions.status, "done")))
    .returning();
  if (!taken) return { kind: "text", text: say.noUndo };
  const failed = await undoSteps(ctx, user, book, steps);
  return {
    kind: "text",
    text: failed ? say.undonePart(failed) : say.undone,
    settings: steps.some((step) => step.t === "settings.before"),
    card: { status: "undone", ...(failed ? { note: say.undonePart(failed) } : {}) },
  };
}

// «Показать в ленте»: операции карточки — что изменит или изменило действие
export async function actionOperations(ctx: Ctx, user: User, id: string): Promise<string[]> {
  const action = await actionFor(ctx, user, id);
  const ids = new Set<string>();
  if (action.kind === "confirm") {
    const payload = ConfirmPayload.safeParse(action.payload).data;
    for (const step of payload?.steps ?? []) if (step.t === "op.created") ids.add(step.id);
    for (const plan of payload?.plans ?? (payload?.plan ? [payload.plan] : []))
      if (plan.tool === "change_operations" || plan.tool === "delete_operations") for (const op of plan.ids) ids.add(op);
  } else if (action.kind === "list") {
    for (const op of ListPayload.safeParse(action.payload).data?.ids ?? []) ids.add(op);
  } else if (action.kind === "change") {
    for (const step of ChangePayload.safeParse(action.payload).data?.steps ?? []) {
      if (step.t === "op.before") ids.add(step.row.id);
      if (step.t === "op.created") ids.add(step.id);
    }
  }
  return [...ids].slice(0, 5000);
}

// Файл выгрузки: CSV только с отобранными операциями
export async function actionFile(ctx: Ctx, user: User, id: string): Promise<{ name: string; csv: string }> {
  const action = await actionFor(ctx, user, id);
  const payload = ExportPayload.safeParse(action.payload);
  if (action.kind !== "export" || !payload.success) throw new AppError(404, "common.not_found");
  const book = await bookFor(ctx, user, action.bookId);
  const lang = (await getSettings(ctx, user.id)).language;
  return { name: payload.data.name, csv: await exportCsv(ctx, book, lang, new Set(payload.data.ids)) };
}
