// Сессия в httpOnly-cookie: вход, проверка, выход. Роли — администратор и участник.
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Client } from "../context.js";
import type { User } from "../db/schema.js";
import { AppError } from "../lib/errors.js";
import { SESSION_DAYS, sessionUser } from "./users.js";

export const COOKIE = "evercoin_session";
const EXPECTED_USER = "x-evercoin-user";

declare module "fastify" {
  interface FastifyRequest {
    auth: { user: User; sessionId: number } | null;
  }
}

export const clientOf = (req: FastifyRequest): Client => ({
  ip: req.ip,
  userAgent: req.headers["user-agent"] ?? null,
  source: "web",
});

export function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string) {
  reply.setCookie(COOKIE, token, {
    httpOnly: true,
    secure: req.server.ctx.config.cookieSecure,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 86_400,
  });
}

export function clearSessionCookie(req: FastifyRequest, reply: FastifyReply) {
  reply.clearCookie(COOKIE, { path: "/", httpOnly: true, secure: req.server.ctx.config.cookieSecure, sameSite: "lax" });
}

export function checkExpectedUser(req: FastifyRequest, userId: number) {
  const expected = req.headers[EXPECTED_USER];
  if (expected !== undefined && expected !== String(userId)) throw new AppError(401, "auth.unauthorized");
}

export async function requireUser(req: FastifyRequest) {
  const token = req.cookies[COOKIE];
  const found = token ? await sessionUser(req.server.ctx.db, token) : null;
  if (!found) throw new AppError(401, "auth.unauthorized");
  checkExpectedUser(req, found.user.id);
  req.auth = { user: found.user, sessionId: found.session.id };
}

export async function requireAdmin(req: FastifyRequest) {
  await requireUser(req);
  if (req.auth?.user.role !== "admin") throw new AppError(403, "auth.forbidden");
}

export function currentUser(req: FastifyRequest) {
  if (!req.auth) throw new AppError(401, "auth.unauthorized");
  return req.auth;
}
