// Web Push: ключ сервера, подписка этого устройства, пробное уведомление.
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { errors } from "../schemas.js";
import { currentUser, requireUser } from "../session.js";
import { sendTest, subscribe, unsubscribe } from "./service.js";

const Endpoint = z.string().url().max(1000);
const Key = z.string().regex(/^[A-Za-z0-9_-]+=*$/).max(200);

export const pushRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook("preHandler", requireUser);

  app.get(
    "/key",
    {
      schema: {
        summary: "Открытый ключ сервера (VAPID) для подписки браузера",
        tags: ["push"],
        response: { 200: z.object({ publicKey: z.string() }), ...errors },
      },
    },
    async () => ({ publicKey: app.ctx.vapid.publicKey }),
  );

  app.put(
    "/subscription",
    {
      schema: {
        summary: "Включить уведомления на этом устройстве: подписка живет, пока жива сессия входа",
        tags: ["push"],
        body: z.object({ endpoint: Endpoint, keys: z.object({ p256dh: Key, auth: Key }) }),
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      const { user, sessionId } = currentUser(req);
      await subscribe(app.ctx, user.id, sessionId, req.body, req.headers["user-agent"] ?? null);
      return reply.code(204).send(null);
    },
  );

  app.delete(
    "/subscription",
    {
      schema: {
        summary: "Выключить уведомления на устройстве",
        tags: ["push"],
        body: z.object({ endpoint: Endpoint }),
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await unsubscribe(app.ctx, currentUser(req).user.id, req.body.endpoint);
      return reply.code(204).send(null);
    },
  );

  app.post(
    "/test",
    {
      schema: {
        summary: "Пробное уведомление на все свои устройства",
        tags: ["push"],
        response: { 200: z.object({ sent: z.number().int(), failed: z.number().int() }), ...errors },
      },
    },
    async (req) => sendTest(app.ctx, currentUser(req).user.id),
  );
};
