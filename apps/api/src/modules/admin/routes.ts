import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { IdParams, InviteOut, UserOut, errors } from "../schemas.js";
import { clientOf, currentUser, requireAdmin } from "../session.js";
import {
  createInvite,
  createResetCode,
  deleteMember,
  listPeople,
  renameMember,
  renewInvite,
  revokeInvite,
  setBlocked,
} from "./service.js";

const IssuedInvite = z.object({ invite: InviteOut, code: z.string() });

export const adminRoutes: FastifyPluginAsyncZod = async (app) => {
  const ctx = app.ctx;
  app.addHook("preHandler", requireAdmin);

  app.get(
    "/people",
    {
      schema: {
        summary: "Участники и действующие приглашения",
        tags: ["admin"],
        response: { 200: z.object({ members: z.array(UserOut), invites: z.array(InviteOut) }), ...errors },
      },
    },
    async () => listPeople(ctx),
  );

  app.post(
    "/invites",
    {
      schema: {
        summary: "Приглашение: имя и логин. Код на 7 дней показывается один раз",
        tags: ["admin"],
        body: z.object({ name: z.string().max(200), login: z.string().max(64) }),
        response: { 201: IssuedInvite, ...errors },
      },
    },
    async (req, reply) => {
      reply.code(201);
      return createInvite(ctx, currentUser(req).user, req.body, clientOf(req));
    },
  );

  app.post(
    "/invites/:id/renew",
    {
      schema: {
        summary: "Новый код приглашения взамен прежнего",
        tags: ["admin"],
        params: IdParams,
        response: { 201: IssuedInvite, ...errors },
      },
    },
    async (req, reply) => {
      reply.code(201);
      return renewInvite(ctx, currentUser(req).user, req.params.id, clientOf(req));
    },
  );

  app.delete(
    "/invites/:id",
    {
      schema: { summary: "Отозвать приглашение", tags: ["admin"], params: IdParams, response: { 204: z.null(), ...errors } },
    },
    async (req, reply) => {
      await revokeInvite(ctx, currentUser(req).user, req.params.id, clientOf(req));
      return reply.code(204).send(null);
    },
  );

  app.post(
    "/users/:id/reset-code",
    {
      schema: {
        summary: "Код сброса пароля участнику на 24 часа. Прежние коды перестают работать",
        tags: ["admin"],
        params: IdParams,
        response: { 201: z.object({ code: z.string(), expiresAt: z.string(), user: UserOut }), ...errors },
      },
    },
    async (req, reply) => {
      reply.code(201);
      return createResetCode(ctx, currentUser(req).user, req.params.id, clientOf(req));
    },
  );

  app.delete(
    "/users/:id",
    {
      schema: {
        summary: "Удалить участника со всеми его операциями",
        tags: ["admin"],
        params: IdParams,
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await deleteMember(ctx, currentUser(req).user, req.params.id, clientOf(req));
      return reply.code(204).send(null);
    },
  );

  app.patch(
    "/users/:id",
    {
      schema: {
        summary: "Имя и логин участника. Сессии остаются, новый логин сообщают участнику",
        tags: ["admin"],
        params: IdParams,
        body: z.object({ name: z.string().max(200).optional(), login: z.string().max(64).optional() }),
        response: { 200: UserOut, ...errors },
      },
    },
    async (req) => renameMember(ctx, currentUser(req).user, req.params.id, req.body, clientOf(req)),
  );

  for (const [path, blocked] of [["block", true], ["unblock", false]] as const) {
    app.post(
      `/users/:id/${path}`,
      {
        schema: {
          summary: blocked ? "Закрыть доступ: сессии завершатся, операции останутся" : "Открыть доступ",
          tags: ["admin"],
          params: IdParams,
          response: { 200: UserOut, ...errors },
        },
      },
      async (req) => setBlocked(ctx, currentUser(req).user, req.params.id, blocked, clientOf(req)),
    );
  }
};
