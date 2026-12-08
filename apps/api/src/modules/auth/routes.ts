import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { sha256 } from "../../lib/crypto.js";
import { audit } from "../audit.js";
import { Login, Password, SignedIn, UserOut, errors } from "../schemas.js";
import { COOKIE, checkExpectedUser, clearSessionCookie, clientOf, setSessionCookie } from "../session.js";
import { publicUser, revokeSessionByHash, sessionUser } from "../users.js";
import { confirmTotp, enableTotp, login, register, resetPassword, startTotpSetup } from "./service.js";

const LoginToken = z.string().min(1).max(1000);
const Code = z.string().trim().min(1).max(32);

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const ctx = app.ctx;

  app.post(
    "/login",
    {
      schema: {
        summary: "Вход по логину и паролю. Администратору дальше нужен код из приложения",
        tags: ["auth"],
        body: z.object({ login: Login, password: Password }),
        response: {
          200: z.object({
            status: z.enum(["ok", "totp_required", "totp_setup_required"]),
            user: UserOut.optional(),
            loginToken: z.string().optional(),
          }),
          ...errors,
        },
      },
    },
    async (req, reply) => {
      const result = await login(ctx, req.body, clientOf(req));
      if (result.status !== "ok") return { status: result.status, loginToken: result.loginToken };
      setSessionCookie(req, reply, result.sessionToken);
      return { status: result.status, user: publicUser(result.user) };
    },
  );

  app.post(
    "/totp",
    {
      schema: {
        summary: "Второй шаг входа администратора: 6 цифр из приложения",
        tags: ["auth"],
        body: z.object({ loginToken: LoginToken, code: Code }),
        response: { 200: SignedIn, ...errors },
      },
    },
    async (req, reply) => {
      const { user, sessionToken } = await confirmTotp(ctx, req.body, clientOf(req));
      setSessionCookie(req, reply, sessionToken);
      return { status: "ok" as const, user: publicUser(user) };
    },
  );

  app.post(
    "/totp/setup",
    {
      schema: {
        summary: "Первый вход администратора: секрет и QR-код для приложения-аутентификатора",
        tags: ["auth"],
        body: z.object({ loginToken: LoginToken }),
        response: { 200: z.object({ secret: z.string(), uri: z.string(), qrSvg: z.string() }), ...errors },
      },
    },
    async (req) => startTotpSetup(ctx, req.body),
  );

  app.post(
    "/totp/enable",
    {
      schema: {
        summary: "Включить код из приложения: первый код подтверждает настройку",
        tags: ["auth"],
        body: z.object({ loginToken: LoginToken, code: Code }),
        response: { 200: SignedIn, ...errors },
      },
    },
    async (req, reply) => {
      const { user, sessionToken } = await enableTotp(ctx, req.body, clientOf(req));
      setSessionCookie(req, reply, sessionToken);
      return { status: "ok" as const, user: publicUser(user) };
    },
  );

  app.post(
    "/register",
    {
      schema: {
        summary: "Регистрация по коду приглашения EVC-XXXX-XXXX",
        tags: ["auth"],
        body: z.object({ code: Code, login: Login, password: Password }),
        response: { 201: SignedIn, ...errors },
      },
    },
    async (req, reply) => {
      const { user, sessionToken } = await register(ctx, req.body, clientOf(req));
      setSessionCookie(req, reply, sessionToken);
      reply.code(201);
      return { status: "ok" as const, user: publicUser(user) };
    },
  );

  app.post(
    "/reset",
    {
      schema: {
        summary: "Новый пароль по коду сброса RST-XXXX-XXXX от администратора",
        tags: ["auth"],
        body: z.object({ login: Login, code: Code, password: Password }),
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await resetPassword(ctx, req.body, clientOf(req));
      return reply.code(204).send(null);
    },
  );

  app.get(
    "/session",
    {
      schema: {
        summary: "Кто вошел. Без входа — user: null и 200: приложение решает, показать ли экран входа",
        tags: ["auth"],
        response: { 200: z.object({ user: UserOut.nullable() }) },
      },
    },
    async (req) => {
      const token = req.cookies[COOKIE];
      const found = token ? await sessionUser(ctx.db, token) : null;
      return { user: found ? publicUser(found.user) : null };
    },
  );

  app.post(
    "/logout",
    { schema: { summary: "Выход: сессия завершается", tags: ["auth"], response: { 204: z.null() } } },
    async (req, reply) => {
      const token = req.cookies[COOKIE];
      if (token) {
        const found = await sessionUser(ctx.db, token);
        if (found) checkExpectedUser(req, found.user.id);
        const userId = await revokeSessionByHash(ctx.db, sha256(token));
        if (userId) await audit(ctx.db, clientOf(req), "logout", { actorId: userId });
      }
      clearSessionCookie(req, reply);
      return reply.code(204).send(null);
    },
  );
};
