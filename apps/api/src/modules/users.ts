// Пользователи: поиск, вид для клиента, логин, пароль и сессии. Общее для входа,
// раздела «Доступ» и команд терминала.
import { and, count, eq, gt, isNull, min, ne, sql } from "drizzle-orm";
import type { Client, Ctx } from "../context.js";
import type { Exec } from "../db/client.js";
import { accessCodes, loginFailures, sessions, users, type User } from "../db/schema.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { AppError } from "../lib/errors.js";
import { checkNewPassword, hashPassword } from "../lib/passwords.js";
import { audit } from "./audit.js";

export const SESSION_DAYS = 30;
export const LOCK_FAILURES = 5;
export const LOCK_MINUTES = 15;
export const LOGIN_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
// Действия с логинами и кодами идут по одному: два одинаковых логина не появятся
const ACCESS_LOCK = 0x45564331;

export const normalizeLogin = (raw: string) => raw.trim().toLowerCase();

export function checkName(raw: string) {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > 60) throw new AppError(400, "common.validation", { field: "name" });
  return name;
}

export function checkLogin(raw: string) {
  const login = normalizeLogin(raw);
  if (!LOGIN_RE.test(login)) throw new AppError(400, "common.validation", { field: "login" });
  return login;
}

export async function lockAccess(db: Exec) {
  await db.execute(sql`select pg_advisory_xact_lock(${ACCESS_LOCK})`);
}

export function publicUser(user: User) {
  return {
    id: user.id,
    login: user.login,
    name: user.name,
    role: user.role,
    status: user.status,
    totpEnabled: user.totpEnabledAt !== null,
    createdAt: user.createdAt.toISOString(),
  };
}

export async function findUserByLogin(db: Exec, login: string): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.login, normalizeLogin(login))).limit(1);
  return user;
}

export async function lockUser(db: Exec, id: number): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.id, id)).for("update");
  return user;
}

export async function lockVerifiedUser(db: Exec, verified: User): Promise<User> {
  const user = await lockUser(db, verified.id);
  if (user?.status !== "active" || user.passwordHash !== verified.passwordHash) {
    throw new AppError(401, "auth.invalid_credentials");
  }
  return user;
}

// Логин занят пользователем или действующим приглашением
export async function loginTaken(db: Exec, login: string): Promise<boolean> {
  if (await findUserByLogin(db, login)) return true;
  const [invite] = await db
    .select({ id: accessCodes.id })
    .from(accessCodes)
    .where(
      and(
        eq(accessCodes.kind, "invite"),
        eq(accessCodes.login, login),
        isNull(accessCodes.usedAt),
        isNull(accessCodes.revokedAt),
        gt(accessCodes.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return invite !== undefined;
}

export async function newPasswordHash(ctx: Ctx, password: string) {
  await checkNewPassword(password, {
    hibp: ctx.config.hibp,
    fetch: ctx.fetch,
    onUnavailable: () => ctx.warn("проверка пароля по базе утечек недоступна, пароль принят"),
  });
  return hashPassword(password);
}

// ---------- сессии ----------

export async function createSession(db: Exec, userId: number, client: Client): Promise<string> {
  const token = randomToken();
  await db.insert(sessions).values({
    tokenHash: sha256(token),
    userId,
    expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
    ip: client.ip,
    userAgent: client.userAgent?.slice(0, 300) ?? null,
  });
  return token;
}

export async function sessionUser(db: Exec, token: string) {
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, sha256(token)),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, new Date()),
        eq(users.status, "active"),
      ),
    )
    .limit(1);
  if (!row) return null;
  // Время последнего визита — не чаще раза в 5 минут
  if (Date.now() - row.session.lastSeenAt.getTime() > 300_000) {
    await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, row.session.id));
  }
  return row;
}

export async function revokeSessions(db: Exec, userId: number, exceptSessionId?: number) {
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        exceptSessionId === undefined ? undefined : ne(sessions.id, exceptSessionId),
      ),
    );
}

// ---------- пауза после неудачных попыток ----------

type FailureKind = (typeof loginFailures.$inferInsert)["kind"];

export async function recordFailure(db: Exec, client: Client, kind: FailureKind, login?: string) {
  if (!client.ip) return;
  await db.insert(loginFailures).values({ ip: client.ip, kind, login: login?.slice(0, 64) ?? null });
}

// Сколько секунд ждать этому IP: 5 неудач за 15 минут закрывают вход с него
export async function lockedSeconds(db: Exec, client: Client): Promise<number> {
  if (!client.ip) return 0;
  const since = new Date(Date.now() - LOCK_MINUTES * 60_000);
  const [row] = await db
    .select({ failures: count(), first: min(loginFailures.at) })
    .from(loginFailures)
    .where(and(eq(loginFailures.ip, client.ip), gt(loginFailures.at, since)));
  if (!row || row.failures < LOCK_FAILURES || !row.first) return 0;
  const until = row.first.getTime() + LOCK_MINUTES * 60_000;
  return Math.max(1, Math.ceil((until - Date.now()) / 1000));
}

export async function assertNotLocked(db: Exec, client: Client) {
  const wait = await lockedSeconds(db, client);
  if (wait > 0) throw new AppError(429, "auth.locked", { retryAfter: wait });
}

// Старые неудачи и закончившиеся сессии больше не нужны
export async function cleanup(db: Exec) {
  await db.delete(loginFailures).where(sql`${loginFailures.at} < now() - interval '1 day'`);
  await db.delete(sessions).where(sql`${sessions.expiresAt} < now() - interval '30 days'`);
}

// Выход: сессия по хешу токена. Возвращает id пользователя, если сессия была
export async function revokeSessionByHash(db: Exec, tokenHash: string): Promise<number | null> {
  const [row] = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)))
    .returning({ userId: sessions.userId });
  return row?.userId ?? null;
}

// Удаление человека со всем учетом: книги, операции, настройки, сессии и уведомления
// уходят каскадом. В журнале остаются логин и кто удалил
export async function removeUser(ctx: Ctx, user: User, actorId: number | null, client: Client) {
  const self = actorId === user.id;
  await ctx.db.transaction(async (tx) => {
    await lockAccess(tx);
    if (self) await lockVerifiedUser(tx, user);
    await audit(tx, client, self ? "account_delete" : "user_delete", {
      actorId: self ? null : actorId,
      details: { login: user.login },
    });
    await tx.delete(users).where(eq(users.id, user.id));
  });
}

// Новые имя и логин: свои или участника. Логин не занят ни аккаунтом, ни
// приглашением. Сессии остаются: вход держится на номере аккаунта, не на логине.
// verified — свой аккаунт после проверки пароля: пока шла проверка, пароль
// не сменился и доступ не закрыт
export async function renameUser(
  ctx: Ctx,
  target: User,
  input: { name?: string; login?: string },
  actorId: number,
  client: Client,
  verified?: User,
) {
  const name = input.name === undefined ? target.name : checkName(input.name);
  const login = input.login === undefined ? target.login : checkLogin(input.login);
  if (name === target.name && login === target.login) return publicUser(target);
  return ctx.db.transaction(async (tx) => {
    await lockAccess(tx);
    if (verified) await lockVerifiedUser(tx, verified);
    if (login !== target.login && (await loginTaken(tx, login))) throw new AppError(409, "admin.login_taken");
    const [updated] = await tx.update(users).set({ name, login }).where(eq(users.id, target.id)).returning();
    if (!updated) throw new AppError(404, "common.not_found");
    const details: Record<string, unknown> = {};
    if (name !== target.name) details.name = { from: target.name, to: name };
    if (login !== target.login) details.login = { from: target.login, to: login };
    await audit(tx, client, "profile", { actorId, targetUserId: target.id, details });
    return publicUser(updated);
  });
}
