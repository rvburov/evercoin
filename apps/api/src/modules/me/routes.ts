import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { changePassword, deleteAccount, updateProfile } from "../auth/service.js";
import { Password, UserOut, errors } from "../schemas.js";
import { clearSessionCookie, clientOf, currentUser, requireUser } from "../session.js";
import { publicUser } from "../users.js";
import { ChatIn, ChatOut, ChatQuery, chatChanges, listChat, saveChat } from "./chat.js";
import { SettingsOut, SettingsPatch, getSettings, updateSettings } from "./settings.js";

export const meRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook("preHandler", requireUser);

  app.get(
    "/",
    { prefixTrailingSlash: "no-slash", schema: { summary: "Кто вошел", tags: ["me"], response: { 200: UserOut, ...errors } } },
    async (req) => publicUser(currentUser(req).user),
  );

  app.patch(
    "/profile",
    {
      schema: {
        summary: "Свои имя и логин. Новый логин — с текущим паролем, сессии остаются",
        tags: ["me"],
        body: z.object({
          name: z.string().max(200).optional(),
          login: z.string().max(64).optional(),
          currentPassword: Password.optional(),
        }),
        response: { 200: UserOut, ...errors },
      },
    },
    async (req) => updateProfile(app.ctx, currentUser(req).user, req.body, clientOf(req)),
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

  // Переписка с помощником: хранится в аккаунте, видна с любого устройства
  app.get(
    "/chat",
    {
      schema: {
        summary:
          "Переписка с помощником страницей: последние limit сообщений раньше beforeAt/beforeN, по порядку. " +
          "Поиск q по тексту, kind — sms (SMS банка и ответы по ним), me или bot, период from–to. rev — номер последнего изменения",
        tags: ["me"],
        querystring: ChatQuery,
        response: { 200: z.object({ messages: z.array(ChatOut), more: z.boolean(), rev: z.number() }), ...errors },
      },
    },
    async (req) => listChat(app.ctx, currentUser(req).user, req.query),
  );

  app.get(
    "/chat/changes",
    {
      schema: {
        summary: "Сообщения, измененные после since (rev): с других устройств, SMS банка и ответы по ним",
        tags: ["me"],
        querystring: z.object({ since: z.coerce.number().int().min(0).default(0) }),
        response: { 200: z.object({ messages: z.array(ChatOut), more: z.boolean(), rev: z.number() }), ...errors },
      },
    },
    async (req) => chatChanges(app.ctx, currentUser(req).user, req.query.since),
  );

  app.put(
    "/chat",
    {
      // До 20 сообщений по 32 КБ
      bodyLimit: 1024 * 1024,
      schema: {
        summary:
          "Сохранить сообщения устройства: новые добавляются, прежние заменяются (нажатые кнопки). " +
          "SMS банка меняет только сервер",
        tags: ["me"],
        body: z.object({ messages: z.array(ChatIn).min(1).max(20) }),
        response: { 200: z.object({ rev: z.number() }), ...errors },
      },
    },
    async (req) => saveChat(app.ctx, currentUser(req).user, req.body.messages),
  );
};
