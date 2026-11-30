import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { changePassword } from "../auth/service.js";
import { Password, UserOut, errors } from "../schemas.js";
import { clientOf, currentUser, requireUser } from "../session.js";
import { publicUser } from "../users.js";

export const meRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook("preHandler", requireUser);

  app.get(
    "/",
    { prefixTrailingSlash: "no-slash", schema: { summary: "Кто вошел", tags: ["me"], response: { 200: UserOut, ...errors } } },
    async (req) => publicUser(currentUser(req).user),
  );

  app.post(
    "/password",
    {
      schema: {
        summary: "Сменить свой пароль: другие сессии завершатся",
        tags: ["me"],
        body: z.object({ currentPassword: Password, password: Password }),
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      const { user, sessionId } = currentUser(req);
      await changePassword(app.ctx, user, sessionId, req.body, clientOf(req));
      return reply.code(204).send(null);
    },
  );
};
