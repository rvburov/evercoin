// Ключи ИИ, доступ участников к ключам администратора, расход и лимиты
import { and, asc, eq, sql } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { aiAccess, aiKeys, aiUsage, books, users, type AiKey, type User } from "../../db/schema.js";
import { decrypt, encrypt } from "../../lib/crypto.js";
import { AppError } from "../../lib/errors.js";
import { getSettings } from "../me/settings.js";
import { costMicro } from "./prices.js";
import { PROVIDERS, listModels, type ProviderId } from "./providers.js";
import { speechReady } from "./speech.js";

export function publicKey(key: AiKey) {
  return {
    provider: key.provider,
    name: PROVIDERS[key.provider].name,
    model: key.model,
    tail: key.tail,
    checkedAt: key.checkedAt.toISOString(),
  };
}

const ownKeys = (ctx: Ctx, userId: number) =>
  ctx.db.select().from(aiKeys).where(eq(aiKeys.userId, userId)).orderBy(asc(aiKeys.createdAt));

// Проверить ключ у сервиса: он принят, модель есть в списке
export async function checkKey(ctx: Ctx, provider: ProviderId, key: string) {
  const models = await listModels(ctx.fetch, provider, key.trim());
  const preferred = PROVIDERS[provider].model;
  return { models, suggested: models.includes(preferred) ? preferred : (models[0] ?? null) };
}

export async function saveKey(ctx: Ctx, user: User, provider: ProviderId, input: { key: string; model: string }) {
  const key = input.key.trim();
  const { models } = await checkKey(ctx, provider, key);
  if (!models.includes(input.model)) throw new AppError(400, "ai.model_unknown");
  const values = {
    userId: user.id,
    provider,
    model: input.model,
    keyEnc: encrypt(ctx.keys.ai, key),
    tail: key.slice(-4),
    checkedAt: new Date(),
  };
  const [saved] = await ctx.db
    .insert(aiKeys)
    .values(values)
    .onConflictDoUpdate({ target: [aiKeys.userId, aiKeys.provider], set: values })
    .returning();
  if (!saved) throw new Error("ключ не сохранен");
  return publicKey(saved);
}

// Только модель — без повторной вставки ключа
export async function setModel(ctx: Ctx, user: User, provider: ProviderId, model: string) {
  const [key] = await ctx.db
    .select()
    .from(aiKeys)
    .where(and(eq(aiKeys.userId, user.id), eq(aiKeys.provider, provider)))
    .limit(1);
  if (!key) throw new AppError(404, "common.not_found");
  const models = await listModels(ctx.fetch, provider, decrypt(ctx.keys.ai, key.keyEnc));
  if (!models.includes(model)) throw new AppError(400, "ai.model_unknown");
  const [saved] = await ctx.db
    .update(aiKeys)
    .set({ model, checkedAt: new Date() })
    .where(eq(aiKeys.id, key.id))
    .returning();
  return publicKey(saved ?? key);
}

// Модели подключенного сервиса — для смены модели без повторной вставки ключа
export async function keyModels(ctx: Ctx, user: User, provider: ProviderId) {
  const [key] = await ctx.db
    .select()
    .from(aiKeys)
    .where(and(eq(aiKeys.userId, user.id), eq(aiKeys.provider, provider)))
    .limit(1);
  if (!key) throw new AppError(404, "common.not_found");
  return { models: await listModels(ctx.fetch, provider, decrypt(ctx.keys.ai, key.keyEnc)), model: key.model };
}

export async function deleteKey(ctx: Ctx, user: User, provider: ProviderId) {
  await ctx.db.delete(aiKeys).where(and(eq(aiKeys.userId, user.id), eq(aiKeys.provider, provider)));
}

// Пояс для месяца расхода — пояс своей книги, как у итогов
async function zoneOf(ctx: Ctx, userId: number): Promise<string> {
  const [book] = await ctx.db
    .select({ timezone: books.timezone })
    .from(books)
    .where(eq(books.ownerId, userId))
    .orderBy(asc(books.createdAt))
    .limit(1);
  return book?.timezone ?? "Europe/Moscow";
}

const monthFrom = (zone: string, back = 0) =>
  sql`((date_trunc('month', now() at time zone ${zone}) - make_interval(months => ${back})) at time zone ${zone})`;

interface UsageTotal {
  costMicro: number;
  tokens: number;
  requests: number;
}

const usageSelect = {
  costMicro: sql<string>`coalesce(sum(${aiUsage.costMicro}), 0)`,
  tokens: sql<string>`coalesce(sum(${aiUsage.inputTokens} + ${aiUsage.outputTokens}), 0)`,
  requests: sql<number>`count(*)::int`,
};
const toTotal = (row?: { costMicro: string; tokens: string; requests: number }): UsageTotal => ({
  costMicro: Number(row?.costMicro ?? 0),
  tokens: Number(row?.tokens ?? 0),
  requests: row?.requests ?? 0,
});

// Расход участника на ключах администратора в текущем месяце
async function spentOnAdmin(db: Exec, userId: number, zone: string): Promise<UsageTotal> {
  const [row] = await db
    .select(usageSelect)
    .from(aiUsage)
    .where(
      and(
        eq(aiUsage.userId, userId),
        sql`${aiUsage.keyOwnerId} is distinct from ${userId}`,
        sql`${aiUsage.createdAt} >= ${monthFrom(zone)}`,
      ),
    );
  return toTotal(row);
}

async function adminWithKeys(ctx: Ctx): Promise<{ admin: User; keys: AiKey[] } | null> {
  const admins = await ctx.db
    .select()
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.status, "active")))
    .orderBy(asc(users.id));
  for (const admin of admins) {
    const keys = await ownKeys(ctx, admin.id);
    if (keys.length) return { admin, keys };
  }
  return null;
}

async function accessOf(db: Exec, userId: number) {
  const [row] = await db.select().from(aiAccess).where(eq(aiAccess.userId, userId)).limit(1);
  return { open: row?.open ?? false, limitMicro: row?.limitMicro ?? 1_000_000 };
}

// Чьим ключом работает помощник: свой сервис из настроек, любой свой,
// ключи администратора (если открыты и лимит не кончился)
export interface Resolved {
  provider: ProviderId;
  model: string;
  key: string;
  ownerId: number;
  // Лимит действует только на ключах администратора
  limited: boolean;
}

function pick(keys: AiKey[], preferred: string): AiKey | undefined {
  return keys.find((key) => key.provider === preferred) ?? keys[0];
}

export async function resolveKey(ctx: Ctx, user: User, need: "chat" | "voice"): Promise<Resolved> {
  const preferred = (await getSettings(ctx, user.id)).aiProvider;
  const filter = (keys: AiKey[]) => (need === "voice" ? keys.filter((key) => key.provider === "openai") : keys);
  const own = pick(filter(await ownKeys(ctx, user.id)), preferred);
  if (own) return unpack(ctx, own, false);
  if (user.role !== "admin") {
    const access = await accessOf(ctx.db, user.id);
    const shared = access.open ? await adminWithKeys(ctx) : null;
    const key = shared && pick(filter(shared.keys), (await getSettings(ctx, shared.admin.id)).aiProvider);
    if (key) {
      if (access.limitMicro > 0) {
        const spent = await spentOnAdmin(ctx.db, user.id, await zoneOf(ctx, user.id));
        if (spent.costMicro >= access.limitMicro) throw new AppError(429, "ai.limit");
      }
      return unpack(ctx, key, true);
    }
  }
  throw new AppError(409, need === "voice" ? "ai.no_voice" : "ai.no_key");
}

function unpack(ctx: Ctx, key: AiKey, limited: boolean): Resolved {
  return { provider: key.provider, model: key.model, key: decrypt(ctx.keys.ai, key.keyEnc), ownerId: key.userId, limited };
}

interface UsageEntry {
  kind: "chat" | "voice";
  input?: number;
  cached?: number;
  written?: number;
  output?: number;
  seconds?: number;
  costMicro?: number;
  model?: string;
}

async function recordUsage(db: Exec, user: User, used: Resolved, entry: UsageEntry) {
  const model = entry.model ?? used.model;
  await db.insert(aiUsage).values({
    userId: user.id,
    keyOwnerId: used.ownerId,
    provider: used.provider,
    model,
    kind: entry.kind,
    inputTokens: entry.input ?? 0,
    cachedTokens: entry.cached ?? 0,
    outputTokens: entry.output ?? 0,
    seconds: entry.seconds ?? 0,
    costMicro:
      entry.costMicro ??
      costMicro(used.provider, model, {
        input: entry.input ?? 0,
        cached: entry.cached ?? 0,
        written: entry.written ?? 0,
        output: entry.output ?? 0,
      }),
  });
}

export async function withUsage<T>(
  ctx: Ctx, user: User, used: Resolved, run: () => Promise<{ result: T; usage: UsageEntry }>,
): Promise<T> {
  if (!used.limited) {
    const { result, usage } = await run();
    await recordUsage(ctx.db, user, used, usage);
    return result;
  }
  const zone = await zoneOf(ctx, user.id);
  return ctx.db.transaction(async (tx) => {
    // На ключах администратора учитываем расход до следующего вызова участника.
    const lock = await tx.execute<{ held: boolean }>(sql`select pg_try_advisory_xact_lock(1163281202, ${user.id}) as held`);
    if (!lock.rows[0]?.held) throw new AppError(429, "ai.busy");
    const access = await accessOf(tx, user.id);
    if (!access.open) throw new AppError(409, "ai.no_key");
    if (access.limitMicro > 0 && (await spentOnAdmin(tx, user.id, zone)).costMicro >= access.limitMicro) {
      throw new AppError(429, "ai.limit");
    }
    const { result, usage } = await run();
    await recordUsage(tx, user, used, usage);
    return result;
  });
}

// Экран «Помощник» в настройках: свои ключи, чьим ключом работает, расход за месяц
export async function aiStatus(ctx: Ctx, user: User) {
  const keys = (await ownKeys(ctx, user.id)).map(publicKey);
  const zone = await zoneOf(ctx, user.id);
  const [mine] = await ctx.db
    .select(usageSelect)
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, user.id), sql`${aiUsage.createdAt} >= ${monthFrom(zone)}`));
  let admin: { open: boolean; available: boolean; limitMicro: number; spent: UsageTotal } | null = null;
  if (user.role !== "admin") {
    const access = await accessOf(ctx.db, user.id);
    const shared = await adminWithKeys(ctx);
    admin = {
      open: access.open,
      available: access.open && shared !== null,
      limitMicro: access.limitMicro,
      spent: await spentOnAdmin(ctx.db, user.id, zone),
    };
  }
  let source: "own" | "admin" | "none" = "none";
  let active: { provider: string; name: string; model: string } | null = null;
  try {
    const used = await resolveKey(ctx, user, "chat");
    source = used.limited ? "admin" : "own";
    active = { provider: used.provider, name: PROVIDERS[used.provider].name, model: used.model };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    if (error.code === "ai.limit") source = "admin";
  }
  let voice = await speechReady(ctx);
  if (!voice)
    voice = await resolveKey(ctx, user, "voice").then(() => true, () => false);
  return { keys, source, active, voice, usage: toTotal(mine), admin };
}

// Администратор: расход на его ключах по людям за этот и прошлый месяц, доступ и лимиты
export async function teamUsage(ctx: Ctx, admin: User) {
  const zone = await zoneOf(ctx, admin.id);
  const people = await ctx.db.select().from(users).orderBy(asc(users.id));
  const access = await ctx.db.select().from(aiAccess);
  const rows = (back: number) =>
    ctx.db
      .select({ userId: aiUsage.userId, ...usageSelect })
      .from(aiUsage)
      .where(
        and(
          eq(aiUsage.keyOwnerId, admin.id),
          sql`${aiUsage.createdAt} >= ${monthFrom(zone, back)}`,
          back ? sql`${aiUsage.createdAt} < ${monthFrom(zone, back - 1)}` : sql`true`,
        ),
      )
      .groupBy(aiUsage.userId);
  const now = new Map((await rows(0)).map((row) => [row.userId, toTotal(row)]));
  const before = new Map((await rows(1)).map((row) => [row.userId, toTotal(row)]));
  return {
    people: people.map((person) => {
      const rule = access.find((row) => row.userId === person.id);
      return {
        userId: person.id,
        name: person.name,
        login: person.login,
        admin: person.role === "admin",
        open: person.role === "admin" ? true : (rule?.open ?? false),
        limitMicro: person.role === "admin" ? 0 : (rule?.limitMicro ?? 1_000_000),
        month: now.get(person.id) ?? toTotal(),
        previous: before.get(person.id) ?? toTotal(),
      };
    }),
  };
}

export async function setAccess(ctx: Ctx, userId: number, input: { open: boolean; limitMicro: number }) {
  const [person] = await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!person) throw new AppError(404, "common.not_found");
  if (person.role === "admin") throw new AppError(400, "common.validation");
  const values = { userId, open: input.open, limitMicro: input.limitMicro, updatedAt: new Date() };
  await ctx.db.insert(aiAccess).values(values).onConflictDoUpdate({ target: aiAccess.userId, set: values });
}
