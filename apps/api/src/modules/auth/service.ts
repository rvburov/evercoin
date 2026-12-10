// Вход как в AI Capper: логин и пароль; администратор — еще код из приложения.
// Аккаунт — по коду приглашения, забытый пароль — по коду сброса от администратора.
import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import type { Client, Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { accessCodes, users, type User } from "../../db/schema.js";
import { decrypt, encrypt, signToken, verifyToken } from "../../lib/crypto.js";
import { hashCode, normalizeCode } from "../../lib/codes.js";
import { AppError } from "../../lib/errors.js";
import { dummyHash, verifyPassword } from "../../lib/passwords.js";
import { newTotpSecret, totpSetup, totpStep } from "../../lib/totp.js";
import { audit } from "../audit.js";
import {
  LOGIN_RE,
  assertNotLocked,
  checkLogin,
  createSession,
  findUserByLogin,
  lockAccess,
  lockUser,
  lockVerifiedUser,
  newPasswordHash,
  normalizeLogin,
  recordFailure,
  removeUser,
  renameUser,
  revokeSessions,
} from "../users.js";

// Шаг между паролем и кодом из приложения — 5 минут
const LOGIN_TOKEN_SECONDS = 300;

export type LoginResult =
  | { status: "ok"; user: User; sessionToken: string }
  | { status: "totp_required" | "totp_setup_required"; loginToken: string };

const loginToken = (ctx: Ctx, user: User, stage: "totp" | "setup") =>
  signToken(ctx.keys.token, { uid: user.id, stage, pv: user.passwordChangedAt.getTime() }, LOGIN_TOKEN_SECONDS);

// Администратор после пароля. Токен перестает действовать после смены пароля
async function userFromLoginToken(ctx: Ctx, tx: Exec, token: string, stage: "totp" | "setup"): Promise<User> {
  const payload = verifyToken(ctx.keys.token, token);
  if (!payload || payload.stage !== stage || typeof payload.uid !== "number") {
    throw new AppError(401, "auth.login_token_invalid");
  }
  const user = await lockUser(tx, payload.uid);
  // Настройка QR — только пока код не включен: старый токен не перезапишет секрет
  const stageOk = stage === "totp" ? user?.totpEnabledAt !== null : user?.totpEnabledAt === null;
  if (
    !user ||
    !stageOk ||
    user.role !== "admin" ||
    user.status !== "active" ||
    user.passwordChangedAt.getTime() !== payload.pv
  ) {
    throw new AppError(401, "auth.login_token_invalid");
  }
  return user;
}

export async function login(ctx: Ctx, input: { login: string; password: string }, client: Client): Promise<LoginResult> {
  await assertNotLocked(ctx.db, client);
  const user = await findUserByLogin(ctx.db, input.login);
  // Несуществующий логин проверяется так же долго, как настоящий
  const valid = await verifyPassword(user?.passwordHash ?? (await dummyHash()), input.password);
  if (!user || !valid) {
    await recordFailure(ctx.db, client, "login", normalizeLogin(input.login));
    throw new AppError(401, "auth.invalid_credentials");
  }
  if (user.status !== "active") throw new AppError(403, "auth.blocked");
  if (user.role === "admin") {
    const stage = user.totpEnabledAt ? "totp" : "setup";
    return {
      status: stage === "totp" ? "totp_required" : "totp_setup_required",
      loginToken: loginToken(ctx, user, stage),
    };
  }
  return ctx.db.transaction(async (tx) => {
    const current = await lockVerifiedUser(tx, user);
    const sessionToken = await createSession(tx, current.id, client);
    await audit(tx, client, "login", { actorId: current.id });
    return { status: "ok", user: current, sessionToken } as const;
  });
}

// Код принимается один раз: шаг должен быть новее последнего принятого
async function acceptTotp(ctx: Ctx, tx: Exec, user: User, code: string): Promise<boolean> {
  if (!user.totpSecret) return false;
  const step = totpStep(decrypt(ctx.keys.totp, user.totpSecret), user.login, code);
  // Условие в самом UPDATE: два одновременных запроса с одним кодом не пройдут оба
  const accepted =
    step !== null &&
    (await tx
      .update(users)
      .set({ totpLastStep: step })
      .where(and(eq(users.id, user.id), or(isNull(users.totpLastStep), lt(users.totpLastStep, step))))
      .returning({ id: users.id })).length > 0;
  return accepted;
}

export async function confirmTotp(ctx: Ctx, input: { loginToken: string; code: string }, client: Client) {
  await assertNotLocked(ctx.db, client);
  const result = await ctx.db.transaction(async (tx) => {
    const user = await userFromLoginToken(ctx, tx, input.loginToken, "totp");
    if (!(await acceptTotp(ctx, tx, user, input.code))) return { failedLogin: user.login };
    const sessionToken = await createSession(tx, user.id, client);
    await audit(tx, client, "login", { actorId: user.id, details: { totp: true } });
    return { user, sessionToken };
  });
  if (result.failedLogin !== undefined) {
    await recordFailure(ctx.db, client, "totp", result.failedLogin);
    throw new AppError(401, "auth.totp_invalid");
  }
  return result;
}

// Первый вход администратора: новый секрет и QR-код. Повторный вызов выдает новый
export async function startTotpSetup(ctx: Ctx, input: { loginToken: string }) {
  const secret = newTotpSecret();
  const user = await ctx.db.transaction(async (tx) => {
    const current = await userFromLoginToken(ctx, tx, input.loginToken, "setup");
    await tx.update(users).set({ totpSecret: encrypt(ctx.keys.totp, secret), totpLastStep: null }).where(eq(users.id, current.id));
    return current;
  });
  return totpSetup(secret, user.login);
}

export async function enableTotp(ctx: Ctx, input: { loginToken: string; code: string }, client: Client) {
  await assertNotLocked(ctx.db, client);
  const result = await ctx.db.transaction(async (tx) => {
    const user = await userFromLoginToken(ctx, tx, input.loginToken, "setup");
    if (!user.totpSecret) throw new AppError(400, "auth.totp_not_ready");
    if (!(await acceptTotp(ctx, tx, user, input.code))) return { failedLogin: user.login };
    const [enabled] = await tx.update(users).set({ totpEnabledAt: new Date() }).where(eq(users.id, user.id)).returning();
    const sessionToken = await createSession(tx, user.id, client);
    await audit(tx, client, "totp_enabled", { actorId: user.id, targetUserId: user.id });
    return { user: enabled ?? user, sessionToken };
  });
  if (result.failedLogin !== undefined) {
    await recordFailure(ctx.db, client, "totp", result.failedLogin);
    throw new AppError(401, "auth.totp_invalid");
  }
  return result;
}

// Регистрация по коду приглашения. Любое несовпадение — одна и та же ошибка
export async function register(
  ctx: Ctx,
  input: { code: string; login: string; password: string },
  client: Client,
) {
  await assertNotLocked(ctx.db, client);
  const login = normalizeLogin(input.login);
  const code = normalizeCode("invite", input.code);
  const invalid = async () => {
    await recordFailure(ctx.db, client, "register", login);
    return new AppError(400, "auth.invite_invalid");
  };
  if (!code || !LOGIN_RE.test(login)) throw await invalid();
  // Пароль проверяем до транзакции: база утечек — запрос по сети
  const passwordHash = await newPasswordHash(ctx, input.password);
  const created = await ctx.db.transaction(async (tx) => {
    await lockAccess(tx);
    const [invite] = await tx
      .select()
      .from(accessCodes)
      .where(
        and(
          eq(accessCodes.codeHash, hashCode(ctx.keys, code)),
          eq(accessCodes.kind, "invite"),
          isNull(accessCodes.usedAt),
          isNull(accessCodes.revokedAt),
          gt(accessCodes.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (!invite || invite.login !== login || (await findUserByLogin(tx, login))) return null;
    const [user] = await tx
      .insert(users)
      .values({
        login,
        name: invite.name ?? login,
        role: "member",
        passwordHash,
        createdBy: invite.createdBy,
      })
      .returning();
    if (!user) throw new Error("пользователь не создан");
    await tx.update(accessCodes).set({ usedAt: new Date(), usedBy: user.id }).where(eq(accessCodes.id, invite.id));
    await audit(tx, client, "register", { actorId: user.id, details: { inviteId: invite.id } });
    return { user, sessionToken: await createSession(tx, user.id, client) };
  });
  if (!created) throw await invalid();
  return created;
}

// Новый пароль по коду сброса: все сессии человека завершаются
export async function resetPassword(
  ctx: Ctx,
  input: { login: string; code: string; password: string },
  client: Client,
) {
  await assertNotLocked(ctx.db, client);
  const login = normalizeLogin(input.login);
  const code = normalizeCode("password_reset", input.code);
  const invalid = async () => {
    await recordFailure(ctx.db, client, "reset", login);
    return new AppError(400, "auth.reset_invalid");
  };
  if (!code) throw await invalid();
  const passwordHash = await newPasswordHash(ctx, input.password);
  const done = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ code: accessCodes, user: users })
      .from(accessCodes)
      .innerJoin(users, eq(users.id, accessCodes.userId))
      .where(
        and(
          eq(accessCodes.codeHash, hashCode(ctx.keys, code)),
          eq(accessCodes.kind, "password_reset"),
          isNull(accessCodes.usedAt),
          isNull(accessCodes.revokedAt),
          gt(accessCodes.expiresAt, new Date()),
          eq(users.login, login),
        ),
      )
      .limit(1)
      .for("update", { of: accessCodes });
    if (!row || row.user.role !== "member") return false;
    await tx
      .update(users)
      .set({ passwordHash, passwordChangedAt: new Date() })
      .where(eq(users.id, row.user.id));
    await tx
      .update(accessCodes)
      .set({ usedAt: new Date(), usedBy: row.user.id })
      .where(eq(accessCodes.id, row.code.id));
    await revokeSessions(tx, row.user.id);
    await audit(tx, client, "password_reset", { actorId: row.user.id, targetUserId: row.user.id });
    return true;
  });
  if (!done) throw await invalid();
}

// Смена своего пароля: остальные сессии завершаются, эта остается
// Удалить свой аккаунт: нужен текущий пароль. Администратора — только командой на сервере
export async function deleteAccount(ctx: Ctx, user: User, input: { password: string }, client: Client) {
  if (user.role === "admin") throw new AppError(403, "admin.delete_terminal");
  await assertNotLocked(ctx.db, client);
  if (!(await verifyPassword(user.passwordHash, input.password))) {
    await recordFailure(ctx.db, client, "password", user.login);
    throw new AppError(400, "auth.password_wrong");
  }
  await removeUser(ctx, user, user.id, client);
}

// Свои имя и логин. Логин — только с текущим паролем: иначе чужой человек
// с разблокированным телефоном сменит его, и владелец не войдет
export async function updateProfile(
  ctx: Ctx,
  user: User,
  input: { name?: string; login?: string; currentPassword?: string },
  client: Client,
) {
  const newLogin = input.login !== undefined && checkLogin(input.login) !== user.login;
  if (!newLogin) return renameUser(ctx, user, { name: input.name }, user.id, client);
  await assertNotLocked(ctx.db, client);
  if (!input.currentPassword || !(await verifyPassword(user.passwordHash, input.currentPassword))) {
    await recordFailure(ctx.db, client, "password", user.login);
    throw new AppError(400, "auth.password_wrong");
  }
  return renameUser(ctx, user, input, user.id, client, user);
}

export async function changePassword(
  ctx: Ctx,
  user: User,
  sessionId: number,
  input: { currentPassword: string; password: string },
  client: Client,
) {
  await assertNotLocked(ctx.db, client);
  if (!(await verifyPassword(user.passwordHash, input.currentPassword))) {
    await recordFailure(ctx.db, client, "password", user.login);
    throw new AppError(400, "auth.password_wrong");
  }
  const passwordHash = await newPasswordHash(ctx, input.password);
  await ctx.db.transaction(async (tx) => {
    await lockVerifiedUser(tx, user);
    await tx.update(users).set({ passwordHash, passwordChangedAt: new Date() }).where(eq(users.id, user.id));
    await revokeSessions(tx, user.id, sessionId);
    await audit(tx, client, "password_changed", { actorId: user.id, targetUserId: user.id });
  });
}
