// Действия помощника после ответа: «Подтвердить» и «Отмена» предложенного,
// «Отменить» сделанного и файл выгрузки. Хранятся в ai_actions: план, шаги
// для отмены или список операций выгрузки. Чужое действие — 404
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { aiActions, smsMessages, type AiAction, type User } from "../../db/schema.js";
import { localNow } from "@evercoin/domain";
import { AppError } from "../../lib/errors.js";
import { getSettings } from "../me/settings.js";
import { bookFor } from "../ledger/books.js";
import { exportCsv } from "../ledger/export.js";
import { execute, isToolError, loadAgent, Plan, Step, undoSteps, type Agent, type Fact } from "./agent.js";

// «Подтвердить» действует час, «Отменить» — неделю
const CONFIRM_MS = 60 * 60 * 1000;
const UNDO_MS = 7 * 24 * 60 * 60 * 1000;

const ConfirmPayload = z.object({ plan: Plan, title: z.string(), steps: z.array(Step).optional() });
const ChangePayload = z.object({ steps: z.array(Step) });
const ExportPayload = z.object({ ids: z.array(z.string()), name: z.string() });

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
}

const SAY = {
  ru: {
    gone: "Это предложение устарело — попросите еще раз.",
    cancelled: "Хорошо, ничего не меняю.",
    undone: "Отменил: все как было.",
    undonePart: (n: number) => `Отменил, но ${n} не вернулось: их успели изменить.`,
    noUndo: "Это уже не отменить.",
  },
  en: {
    gone: "This suggestion has expired — please ask again.",
    cancelled: "OK, nothing changed.",
    undone: "Undone: everything is back.",
    undonePart: (n: number) => `Undone, but ${n} could not be restored: they changed since.`,
    noUndo: "This can no longer be undone.",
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

async function actionFor(ctx: Ctx, user: User, id: string): Promise<AiAction> {
  const [action] = await ctx.db
    .select()
    .from(aiActions)
    .where(and(eq(aiActions.id, id), eq(aiActions.userId, user.id)))
    .limit(1);
  if (!action) throw new AppError(404, "common.not_found");
  return action;
}

async function agentFor(ctx: Ctx, user: User, action: AiAction) {
  const book = await bookFor(ctx, user, action.bookId);
  const lang = (await getSettings(ctx, user.id)).language;
  return loadAgent(ctx, user, book, lang, localNow(book.timezone).date);
}

// «Подтвердить»: выполнить план. Ответ — карточка «Готово» с «Отменить»
export async function confirmAction(ctx: Ctx, user: User, id: string): Promise<ActionReply> {
  const action = await actionFor(ctx, user, id);
  const agent = await agentFor(ctx, user, action);
  const say = SAY[agent.lang];
  if (action.kind !== "confirm" || action.status !== "pending" || Date.now() - action.createdAt.getTime() > CONFIRM_MS)
    return { kind: "text", text: say.gone };
  const parsed = ConfirmPayload.safeParse(action.payload);
  if (!parsed.success) return { kind: "text", text: say.gone };
  // Сначала занять: второе нажатие не выполнит план дважды
  const [taken] = await ctx.db
    .update(aiActions)
    .set({ status: "done", updatedAt: new Date() })
    .where(and(eq(aiActions.id, id), eq(aiActions.status, "pending")))
    .returning();
  if (!taken) return { kind: "text", text: say.gone };
  try {
    await execute(agent, parsed.data.plan);
  } catch (error) {
    // Отложенное действие уже не выполнить: статью или метку успели удалить
    if (!isToolError(error) || agent.steps.length) throw error;
    return { kind: "text", text: say.gone };
  }
  await ctx.db
    .update(aiActions)
    .set({ payload: { ...parsed.data, steps: agent.steps }, updatedAt: new Date() })
    .where(eq(aiActions.id, id));
  // Запись по SMS ждала «Подтвердить»: SMS записана, разбирать ее больше не нужно
  if (agent.recorded.length)
    await ctx.db
      .update(smsMessages)
      .set({ status: "recorded", reason: null, operationId: agent.recorded[0], updatedAt: new Date() })
      .where(and(eq(smsMessages.userId, user.id), eq(smsMessages.status, "asked"), sql`${smsMessages.reply}->>'actionId' = ${id}`));
  return {
    kind: "done",
    title: agent.done[0]?.[1] || undefined,
    facts: agent.done.slice(1),
    ...(agent.recorded.length === 1 ? { operationId: agent.recorded[0] } : {}),
    actionId: id,
    undo: agent.steps.length > 0,
    ...(agent.settingsChanged ? { settings: true } : {}),
  };
}

export async function cancelAction(ctx: Ctx, user: User, id: string): Promise<ActionReply> {
  const action = await actionFor(ctx, user, id);
  const lang = (await getSettings(ctx, user.id)).language;
  await ctx.db
    .update(aiActions)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(and(eq(aiActions.id, action.id), eq(aiActions.status, "pending")));
  return { kind: "text", text: SAY[lang].cancelled };
}

// «Отменить»: вернуть снимки в обратном порядке
export async function undoAction(ctx: Ctx, user: User, id: string): Promise<ActionReply> {
  const action = await actionFor(ctx, user, id);
  const book = await bookFor(ctx, user, action.bookId);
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
  };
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
