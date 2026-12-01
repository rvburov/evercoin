// Настройки человека, общие для его устройств (как Preferences макета).
// Код-пароль, задержка блокировки и Face ID живут только на устройстве.
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { userSettings } from "../../db/schema.js";
import { isDate } from "../../domain/dates.js";

export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const Alerts = z.object({
  all: z.boolean(),
  repeat: z.boolean(),
  over: z.boolean(),
  day: z.boolean(),
  week: z.boolean(),
  month: z.boolean(),
  remind: z.boolean(),
});

export const SettingsOut = z.object({
  // Кнопка в центре меню: помощник или «Добавить»
  center: z.enum(["assistant", "add"]),
  aiProvider: z.string().max(40),
  // Валюта новых счетов, ISO 4217
  currency: z.string().regex(/^[A-Z]{3}$/),
  language: z.enum(["ru", "en"]),
  period: z.enum(["week", "month", "year"]),
  startDate: z.string().refine(isDate, "ожидается ГГГГ-ММ-ДД"),
  // Время операций по повторам, «09:00»
  repeatTime: z.string().regex(TIME_RE),
  colorOverspend: z.boolean(),
  sounds: z.boolean(),
  alerts: Alerts,
});
export type Settings = z.infer<typeof SettingsOut>;
z.globalRegistry.add(SettingsOut, { id: "Settings" });

export const SettingsPatch = SettingsOut.omit({ alerts: true }).partial().extend({ alerts: Alerts.partial().optional() });

export const DEFAULT_SETTINGS: Settings = {
  center: "assistant",
  aiProvider: "deepseek",
  currency: "RUB",
  language: "ru",
  period: "month",
  startDate: "2025-01-01",
  repeatTime: "09:00",
  colorOverspend: true,
  sounds: false,
  alerts: { all: true, repeat: true, over: true, day: false, week: true, month: true, remind: false },
};

// Сохраненное поверх значений по умолчанию; испорченное поле — значение по умолчанию
function merge(stored: Record<string, unknown>): Settings {
  const result: Record<string, unknown> = { ...DEFAULT_SETTINGS, alerts: { ...DEFAULT_SETTINGS.alerts } };
  for (const [key, value] of Object.entries(stored)) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    const field = SettingsOut.shape[key as keyof Settings];
    if (key === "alerts" && value && typeof value === "object") {
      result.alerts = { ...DEFAULT_SETTINGS.alerts, ...Alerts.partial().catch({}).parse(value) };
    } else if (field.safeParse(value).success) {
      result[key] = value;
    }
  }
  return SettingsOut.parse(result);
}

export async function getSettings(ctx: Ctx, userId: number): Promise<Settings> {
  const [row] = await ctx.db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return merge(row?.data ?? {});
}

// Язык человека для уведомлений и помощника; db — и внутри транзакции
export async function languageOf(db: Exec, userId: number): Promise<Settings["language"]> {
  const [row] = await db.select({ data: userSettings.data }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return row?.data.language === "en" ? "en" : "ru";
}

export async function updateSettings(ctx: Ctx, userId: number, patch: z.infer<typeof SettingsPatch>): Promise<Settings> {
  const current = await getSettings(ctx, userId);
  const next = SettingsOut.parse({ ...current, ...patch, alerts: { ...current.alerts, ...patch.alerts } });
  await ctx.db
    .insert(userSettings)
    .values({ userId, data: next, updatedAt: new Date() })
    .onConflictDoUpdate({ target: userSettings.userId, set: { data: next, updatedAt: new Date() } });
  return next;
}
