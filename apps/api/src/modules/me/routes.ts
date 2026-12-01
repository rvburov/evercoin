import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { changePassword, deleteAccount } from "../auth/service.js";
import { Password, UserOut, errors } from "../schemas.js";
import { clearSessionCookie, clientOf, currentUser, requireUser } from "../session.js";
import { publicUser } from "../users.js";
import { SettingsOut, SettingsPatch, getSettings, updateSettings } from "./settings.js";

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

  app.delete(
    "/",
    {
      schema: {
        summary: "Удалить свой аккаунт со всеми операциями (нужен пароль). Администратора — только командой на сервере",
        tags: ["me"],
        body: z.object({ password: Password }),
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await deleteAccount(app.ctx, currentUser(req).user, req.body, clientOf(req));
      clearSessionCookie(req, reply);
      return reply.code(204).send(null);
    },
  );

  app.get(
    "/settings",
    {
      schema: {
        summary: "Настройки, общие для устройств (код-пароль и Face ID — только на устройстве)",
        tags: ["me"],
        response: { 200: SettingsOut, ...errors },
      },
    },
    async (req) => getSettings(app.ctx, currentUser(req).user.id),
  );

  app.patch(
    "/settings",
    {
      schema: {
        summary: "Изменить часть настроек",
        tags: ["me"],
        body: SettingsPatch,
        response: { 200: SettingsOut, ...errors },
      },
    },
    async (req) => updateSettings(app.ctx, currentUser(req).user.id, req.body),
  );
};
