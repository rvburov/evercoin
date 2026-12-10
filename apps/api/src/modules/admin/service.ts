// Раздел «Доступ» и команды терминала: администратор, приглашения, коды сброса,
// блокировка. Код показывается один раз — в ответе на создание.
import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import type { Client, Ctx } from "../../context.js";
import { accessCodes, users, type AccessCode, type User } from "../../db/schema.js";
import { generateCode, hashCode, type CodeKind } from "../../lib/codes.js";
import { AppError } from "../../lib/errors.js";
import { audit } from "../audit.js";
import {
  checkLogin,
  checkName,
  findUserByLogin,
  lockAccess,
  loginTaken,
  newPasswordHash,
  publicUser,
  removeUser,
  renameUser,
  revokeSessions,
} from "../users.js";

export const INVITE_DAYS = 7;
export const RESET_HOURS = 24;

const activeCode = (kind: CodeKind) =>
  and(
    eq(accessCodes.kind, kind),
    isNull(accessCodes.usedAt),
    isNull(accessCodes.revokedAt),
    gt(accessCodes.expiresAt, new Date()),
  );

export function publicInvite(invite: AccessCode) {
  return {
    id: invite.id,
    login: invite.login ?? "",
    name: invite.name ?? "",
    createdAt: invite.createdAt.toISOString(),
    expiresAt: invite.expiresAt.toISOString(),
  };
}

// ---------- терминал ----------

export async function createAdmin(ctx: Ctx, input: { login: string; name: string; password: string }, client: Client) {
  const login = checkLogin(input.login);
  const name = checkName(input.name);
  const passwordHash = await newPasswordHash(ctx, input.password);
  return ctx.db.transaction(async (tx) => {
    await lockAccess(tx);
    if (await loginTaken(tx, login)) throw new AppError(409, "admin.login_taken");
    const [user] = await tx.insert(users).values({ login, name, role: "admin", passwordHash }).returning();
    if (!user) throw new Error("администратор не создан");
    await audit(tx, client, "admin_created", { targetUserId: user.id, details: { login } });
    return user;
  });
}

async function userOrFail(ctx: Ctx, login: string): Promise<User> {
  const user = await findUserByLogin(ctx.db, login);
  if (!user) throw new AppError(404, "common.not_found");
  return user;
}

// Новый пароль любому, в том числе администратору. Сессии завершаются
export async function setPasswordFromTerminal(ctx: Ctx, input: { login: string; password: string }, client: Client) {
  const user = await userOrFail(ctx, input.login);
  const passwordHash = await newPasswordHash(ctx, input.password);
  await ctx.db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash, passwordChangedAt: new Date() }).where(eq(users.id, user.id));
    await revokeSessions(tx, user.id);
    await audit(tx, client, "password_set", { targetUserId: user.id });
  });
  return user;
}

// Код из приложения сброшен: при следующем входе — снова QR-код
export async function resetTotp(ctx: Ctx, input: { login: string }, client: Client) {
  const user = await userOrFail(ctx, input.login);
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null })
      .where(eq(users.id, user.id));
    await revokeSessions(tx, user.id);
    await audit(tx, client, "totp_reset", { targetUserId: user.id });
  });
  return user;
}

export async function listUsers(ctx: Ctx) {
  return ctx.db.select().from(users).orderBy(asc(users.id));
}

// ---------- раздел «Доступ» ----------

export async function listPeople(ctx: Ctx) {
  const members = await ctx.db.select().from(users).orderBy(asc(users.id));
  const invites = await ctx.db.select().from(accessCodes).where(activeCode("invite")).orderBy(desc(accessCodes.createdAt));
  return { members: members.map(publicUser), invites: invites.map(publicInvite) };
}

async function issueInvite(ctx: Ctx, actor: User | null, login: string, name: string, client: Client) {
  return ctx.db.transaction(async (tx) => {
    await lockAccess(tx);
    if (await loginTaken(tx, login)) throw new AppError(409, "admin.login_taken");
    const code = generateCode("invite");
    const [invite] = await tx
      .insert(accessCodes)
      .values({
        kind: "invite",
        codeHash: hashCode(ctx.keys, code),
        login,
        name,
        createdBy: actor?.id ?? null,
        expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000),
      })
      .returning();
    if (!invite) throw new Error("приглашение не создано");
    await audit(tx, client, "invite", { actorId: actor?.id, details: { inviteId: invite.id, login } });
    return { invite: publicInvite(invite), code };
  });
}

export function createInvite(ctx: Ctx, actor: User | null, input: { name: string; login: string }, client: Client) {
  return issueInvite(ctx, actor, checkLogin(input.login), checkName(input.name), client);
}

async function activeInvite(ctx: Ctx, inviteId: number) {
  const [invite] = await ctx.db
    .select()
    .from(accessCodes)
    .where(and(eq(accessCodes.id, inviteId), activeCode("invite")))
    .limit(1);
  if (!invite) throw new AppError(404, "common.not_found");
  return invite;
}

export async function revokeInvite(ctx: Ctx, actor: User | null, inviteId: number, client: Client) {
  const invite = await activeInvite(ctx, inviteId);
  await ctx.db.update(accessCodes).set({ revokedAt: new Date() }).where(eq(accessCodes.id, invite.id));
  await audit(ctx.db, client, "invite_revoke", { actorId: actor?.id, details: { inviteId: invite.id } });
  return invite;
}

// Новый код взамен прежнего: прежний перестает работать
export async function renewInvite(ctx: Ctx, actor: User | null, inviteId: number, client: Client) {
  const invite = await revokeInvite(ctx, actor, inviteId, client);
  return issueInvite(ctx, actor, invite.login ?? "", invite.name ?? "", client);
}

async function memberOrFail(ctx: Ctx, actor: User | null, userId: number) {
  const [user] = await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new AppError(404, "common.not_found");
  // Пароль и код администратора — только командой на сервере
  if (user.role !== "member" || user.id === actor?.id) throw new AppError(403, "admin.terminal_only");
  return user;
}

export async function createResetCode(ctx: Ctx, actor: User | null, userId: number, client: Client) {
  const user = await memberOrFail(ctx, actor, userId);
  return ctx.db.transaction(async (tx) => {
    await lockAccess(tx);
    // Прежние коды сброса этого человека перестают работать
    await tx
      .update(accessCodes)
      .set({ revokedAt: new Date() })
      .where(and(activeCode("password_reset"), eq(accessCodes.userId, user.id)));
    const code = generateCode("password_reset");
    const [reset] = await tx
      .insert(accessCodes)
      .values({
        kind: "password_reset",
        codeHash: hashCode(ctx.keys, code),
        userId: user.id,
        createdBy: actor?.id ?? null,
        expiresAt: new Date(Date.now() + RESET_HOURS * 3_600_000),
      })
      .returning();
    if (!reset) throw new Error("код сброса не создан");
    await audit(tx, client, "reset_code", { actorId: actor?.id, targetUserId: user.id, details: { codeId: reset.id } });
    return { code, expiresAt: reset.expiresAt.toISOString(), user: publicUser(user) };
  });
}

// Закрыть или открыть доступ. Закрытие завершает сессии, операции остаются
// Удаление участника со всем учетом: книги, операции, настройки, сессии, уведомления.
// В журнале остаются логин и кто удалил. Администратора удаляют только командой на сервере
export async function deleteMember(ctx: Ctx, actor: User | null, userId: number, client: Client) {
  const user = await memberOrFail(ctx, actor, userId);
  await removeUser(ctx, user, actor?.id ?? null, client);
}

export async function setBlocked(ctx: Ctx, actor: User | null, userId: number, blocked: boolean, client: Client) {
  const user = await memberOrFail(ctx, actor, userId);
  return ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(users)
      .set({ status: blocked ? "blocked" : "active" })
      .where(eq(users.id, user.id))
      .returning();
    if (blocked) await revokeSessions(tx, user.id);
    await audit(tx, client, blocked ? "block" : "unblock", { actorId: actor?.id, targetUserId: user.id });
    return publicUser(updated ?? user);
  });
}

// Имя и логин участника. Свои администратор меняет в профиле (с паролем)
export async function renameMember(
  ctx: Ctx,
  actor: User,
  userId: number,
  input: { name?: string; login?: string },
  client: Client,
) {
  const [user] = await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new AppError(404, "common.not_found");
  if (user.role !== "member" || user.id === actor.id) throw new AppError(403, "admin.not_member");
  return renameUser(ctx, user, input, actor.id, client);
}
