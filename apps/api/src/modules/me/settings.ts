// Настройки человека, общие для его устройств (как Preferences макета).
// Код-пароль, задержка блокировки и Face ID живут только на устройстве.
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import type { Exec } from "../../db/client.js";
import { userSettings } from "../../db/schema.js";
import { isDate } from "@evercoin/domain";

export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const Alerts = z.object({
  all: z.boolean(),
  repeat: z.boolean(),
  over: z.boolean(),
  day: z.boolean(),
  week: z.boolean(),
  month: z.boolean(),
  remind: z.boolean(),
  // SMS банка разобрана помощником: записал, спрашивает или ждет разбора
  sms: z.boolean(),
});

// Что помощник делает только после «Подтвердить»: остальное — сразу,
// с «Отменить». record — новая операция, editOne/editMany — правка одной
// и нескольких операций, deleteOps — удаление операций, itemNew/itemEdit/
// itemDelete — статьи, tagEdit — новая метка и переименование, tagMerge —
// объединение и удаление меток, repeat — повторы, settings — настройки,
// template — шаблон главного экрана
export const CONFIRM_KEYS = [
  "record",
  "editOne",
  "editMany",
  "deleteOps",
  "itemNew",
  "itemEdit",
  "itemDelete",
  "tagEdit",
  "tagMerge",
  "repeat",
  "settings",
  "template",
] as const;
export type ConfirmKey = (typeof CONFIRM_KEYS)[number];
const Confirm = z.object(Object.fromEntries(CONFIRM_KEYS.map((key) => [key, z.boolean()])) as Record<ConfirmKey, z.ZodBoolean>);

export const SettingsOut = z.object({
  // Кнопка в центре меню: помощник или «Добавить»
  center: z.enum(["assistant", "add"]),
  // Кнопка помощника: true — первое нажатие открывает чат и сразу пишет
  // голос, false — первое только открывает чат, запись — со второго
  voiceOnOpen: z.boolean(),
  aiProvider: z.string().max(40),
  // Валюта новых счетов, ISO 4217
  currency: z.string().regex(/^[A-Z]{3}$/),
  language: z.enum(["ru", "en"]),
  period: z.enum(["week", "month", "year"]),
  startDate: z.string().refine(isDate, "ожидается ГГГГ-ММ-ДД"),
  // Время операций по повторам, «09:00»
  repeatTime: z.string().regex(TIME_RE),
  // Когда присылать итоги дня, недели и месяца и напоминание, по поясу книги
  summaryTime: z.string().regex(TIME_RE),
  remindTime: z.string().regex(TIME_RE),
  colorOverspend: z.boolean(),
  sounds: z.boolean(),
  alerts: Alerts,
  confirm: Confirm,
});
export type Settings = z.infer<typeof SettingsOut>;
z.globalRegistry.add(SettingsOut, { id: "Settings" });

export const SettingsPatch = SettingsOut.omit({ alerts: true, confirm: true })
  .partial()
  .extend({ alerts: Alerts.partial().optional(), confirm: Confirm.partial().optional() });

export const DEFAULT_SETTINGS: Settings = {
  center: "assistant",
  voiceOnOpen: true,
  aiProvider: "deepseek",
  currency: "RUB",
  language: "ru",
  period: "month",
  startDate: "2025-01-01",
  repeatTime: "09:00",
  summaryTime: "21:00",
  remindTime: "21:00",
  colorOverspend: true,
  sounds: false,
  alerts: { all: true, repeat: true, over: true, day: false, week: true, month: true, remind: false, sms: true },
  // Как было до настройки: удаления, правка пачкой, слияние меток и шаблон
  confirm: {
    record: false,
    editOne: false,
    editMany: true,
    deleteOps: true,
    itemNew: false,
    itemEdit: false,
    itemDelete: true,
    tagEdit: false,
    tagMerge: true,
    repeat: false,
    settings: false,
    template: true,
  },
};

// Сохраненное поверх значений по умолчанию; испорченное поле — значение по умолчанию
function merge(stored: Record<string, unknown>): Settings {
  const result: Record<string, unknown> = {
    ...DEFAULT_SETTINGS,
    alerts: { ...DEFAULT_SETTINGS.alerts },
    confirm: { ...DEFAULT_SETTINGS.confirm },
  };
  for (const [key, value] of Object.entries(stored)) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    const field = SettingsOut.shape[key as keyof Settings];
    if (key === "alerts" && value && typeof value === "object") {
      result.alerts = { ...DEFAULT_SETTINGS.alerts, ...Alerts.partial().catch({}).parse(value) };
    } else if (key === "confirm" && value && typeof value === "object") {
      result.confirm = { ...DEFAULT_SETTINGS.confirm, ...Confirm.partial().catch({}).parse(value) };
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
  const next = SettingsOut.parse({
    ...current,
    ...patch,
    alerts: { ...current.alerts, ...patch.alerts },
    confirm: { ...current.confirm, ...patch.confirm },
  });
  await ctx.db
    .insert(userSettings)
    .values({ userId, data: next, updatedAt: new Date() })
    .onConflictDoUpdate({ target: userSettings.userId, set: { data: next, updatedAt: new Date() } });
  return next;
}
