// Настройки сервера из переменных окружения. Секреты — только отсюда, не из кода.
import { z } from "zod";

const Env = z.object({
  DATABASE_URL: z.string().min(1, "нужен адрес базы"),
  // Каталог подписанных выпусков только для чтения. Без него выдача отключена.
  EVERCOIN_APPS_ORIGIN: z.url().optional(),
  EVERCOIN_ANDROID_RELEASES: z.string().optional(),
  // 32 байта в hex: из него выводятся ключи кодов, токенов входа и шифрования TOTP
  EVERCOIN_SECRET_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, "ожидается 64 знака hex"),
  EVERCOIN_PUBLIC_ORIGIN: z.url().default("http://localhost:3000"),
  EVERCOIN_COOKIE_SECURE: z.enum(["true", "false"]).default("true"),
  // Адреса, которым верим в X-Forwarded-For: Caddy сайта
  EVERCOIN_TRUSTED_PROXIES: z.string().default("127.0.0.1"),
  // Проверка пароля по базе утечек Have I Been Pwned
  EVERCOIN_HIBP: z.enum(["on", "off"]).default("on"),
  // Сервис распознавания голоса (apps/speech); пусто — его нет
  EVERCOIN_SPEECH_URL: z.union([z.literal(""), z.url()]).default(""),
  EVERCOIN_VERSION: z.string().default("dev"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export interface Config {
  databaseUrl: string;
  appsOrigin?: string;
  androidReleases?: string;
  secretKey: Buffer;
  publicOrigin: string;
  cookieSecure: boolean;
  trustedProxies: string[];
  hibp: boolean;
  speechUrl: string | null;
  version: string;
  port: number;
  logLevel: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`Неверные настройки сервера:\n${problems.join("\n")}`);
  }
  const value = parsed.data;
  return {
    databaseUrl: value.DATABASE_URL,
    appsOrigin: value.EVERCOIN_APPS_ORIGIN ? new URL(value.EVERCOIN_APPS_ORIGIN).origin : undefined,
    androidReleases: value.EVERCOIN_ANDROID_RELEASES || undefined,
    secretKey: Buffer.from(value.EVERCOIN_SECRET_KEY, "hex"),
    publicOrigin: new URL(value.EVERCOIN_PUBLIC_ORIGIN).origin,
    cookieSecure: value.EVERCOIN_COOKIE_SECURE === "true",
    trustedProxies: value.EVERCOIN_TRUSTED_PROXIES.split(",").map((item) => item.trim()).filter(Boolean),
    hibp: value.EVERCOIN_HIBP === "on",
    speechUrl: value.EVERCOIN_SPEECH_URL.replace(/\/+$/, "") || null,
    version: value.EVERCOIN_VERSION,
    port: value.PORT,
    logLevel: value.LOG_LEVEL,
  };
}
