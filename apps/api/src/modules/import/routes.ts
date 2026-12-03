// Импорт из SMS: прием SMS по ключу импорта (без входа) и настройки в приложении.
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { IdParams, errors } from "../schemas.js";
import { currentUser, requireUser } from "../session.js";
import { SmsIn, deleteSms, dropKey, importSms, keyInfo, listSms, newKey, retrySms, userByKey } from "./sms.js";

const KeyOut = z.object({ tail: z.string(), createdAt: z.string(), usedAt: z.string().nullable() });
const Status = z.enum(["recorded", "asked", "unparsed", "skipped"]);
const SmsOut = z.object({
  id: z.number(),
  sender: z.string(),
  text: z.string(),
  receivedAt: z.string(),
  status: Status,
  reason: z.string().nullable(),
  // Карточка помощника для переписки — как ответ POST …/assistant
  reply: z.record(z.string(), z.unknown()).nullable(),
  operationId: z.string().nullable(),
  updatedAt: z.string(),
});

export const importRoutes: FastifyPluginAsyncZod = async (app) => {
  const ctx = app.ctx;

  app.post(
    "/sms",
    {
      schema: {
        summary:
          "Принять SMS банка. Ключ импорта — в заголовке Authorization: Bearer … или X-Evercoin-Key. " +
          "Каждая SMS попадает в переписку помощника. Помощник записывает расход, доход, перевод или возврат либо спрашивает. " +
          "SMS с кодом (цифры закрыты), без суммы и отказы банка — skipped, без помощника; повтор той же SMS — duplicate. " +
          "Если помощник думает дольше 20 с — pending, SMS дописывается сама",
        tags: ["import"],
        body: SmsIn,
        response: {
          200: z.object({ status: z.enum(["skipped", "duplicate", "pending", "recorded", "asked", "unparsed"]), id: z.number().optional() }),
          ...errors,
        },
      },
    },
    async (req) => {
      const header = req.headers.authorization ?? req.headers["x-evercoin-key"];
      const user = await userByKey(ctx, Array.isArray(header) ? header[0] : header);
      return importSms(ctx, user, req.body);
    },
  );

  app.get(
    "/sms/key",
    {
      preHandler: requireUser,
      schema: { summary: "Ключ импорта: есть ли, последние 4 знака, когда пользовались", tags: ["import"], response: { 200: z.object({ key: KeyOut.nullable() }), ...errors } },
    },
    async (req) => keyInfo(ctx, currentUser(req).user),
  );

  app.post(
    "/sms/key",
    {
      preHandler: requireUser,
      schema: {
        summary: "Новый ключ импорта вместо прежнего. Целиком показывается один раз",
        tags: ["import"],
        response: { 200: KeyOut.extend({ key: z.string() }), ...errors },
      },
    },
    async (req) => newKey(ctx, currentUser(req).user),
  );

  app.delete(
    "/sms/key",
    {
      preHandler: requireUser,
      schema: { summary: "Отозвать ключ импорта", tags: ["import"], response: { 204: z.null(), ...errors } },
    },
    async (req, reply) => {
      await dropKey(ctx, currentUser(req).user);
      return reply.code(204).send(null);
    },
  );

  app.get(
    "/sms",
    {
      preHandler: requireUser,
      schema: {
        summary: "SMS из импорта: изменившиеся после since (для переписки) или последние 50",
        tags: ["import"],
        querystring: z.object({ since: z.string().max(40).optional(), status: Status.optional() }),
        response: { 200: z.object({ messages: z.array(SmsOut) }), ...errors },
      },
    },
    async (req) => listSms(ctx, currentUser(req).user, req.query),
  );

  app.post(
    "/sms/:id/parse",
    {
      preHandler: requireUser,
      schema: { summary: "Разобрать SMS снова: появился ключ ИИ или кончился лимит", tags: ["import"], params: IdParams, response: { 200: SmsOut, ...errors } },
    },
    async (req) => retrySms(ctx, currentUser(req).user, req.params.id),
  );

  app.delete(
    "/sms/:id",
    {
      preHandler: requireUser,
      schema: { summary: "Удалить SMS из импорта", tags: ["import"], params: IdParams, response: { 204: z.null(), ...errors } },
    },
    async (req, reply) => {
      await deleteSms(ctx, currentUser(req).user, req.params.id);
      return reply.code(204).send(null);
    },
  );
};
