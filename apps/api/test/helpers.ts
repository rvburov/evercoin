// Общее для тестов: своя база на каждый файл, сервер через inject, вход администратора.
import { randomBytes } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { loadConfig, type Config } from "../src/config.js";
import { createDb } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrate.js";
import type { Ctx } from "../src/context.js";
import type { Fetch } from "../src/lib/passwords.js";
import { totpCode } from "../src/lib/totp.js";
import { createAdmin } from "../src/modules/admin/service.js";
import { COOKIE } from "../src/modules/session.js";
import { TERMINAL } from "../src/context.js";

// Локально: docker run -p 127.0.0.1:5491:5432 -e POSTGRES_PASSWORD=test postgres:18-alpine
const BASE_URL = process.env.EVERCOIN_TEST_DATABASE_URL ?? "postgres://postgres:test@127.0.0.1:5491/postgres";

export const ORIGIN = "https://evercoin.test";
export const PASSWORD = "correct horse 2026";

export interface TestEnv {
  app: FastifyInstance;
  ctx: Ctx;
  config: Config;
  warnings: string[];
  close: () => Promise<void>;
}

export async function setup(options: { hibp?: boolean; fetch?: Fetch; speech?: string } = {}): Promise<TestEnv> {
  const name = `evercoin_test_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: BASE_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = new URL(BASE_URL);
  url.pathname = `/${name}`;

  const config = loadConfig({
    DATABASE_URL: url.toString(),
    EVERCOIN_SECRET_KEY: randomBytes(32).toString("hex"),
    EVERCOIN_PUBLIC_ORIGIN: ORIGIN,
    EVERCOIN_HIBP: options.hibp ? "on" : "off",
    EVERCOIN_VERSION: "test",
    EVERCOIN_SPEECH_URL: options.speech ?? "",
    LOG_LEVEL: "silent",
  });
  const { db, pool } = createDb(config.databaseUrl);
  await runMigrations(db);
  const app = await buildApp({ config, db, fetch: options.fetch });
  const warnings: string[] = [];
  app.ctx.warn = (message) => warnings.push(message);
  await app.ready();

  return {
    app,
    ctx: app.ctx,
    config,
    warnings,
    close: async () => {
      await app.close();
      await pool.end();
      const cleanup = new pg.Client({ connectionString: BASE_URL });
      await cleanup.connect();
      await cleanup.query(`drop database if exists ${name} with (force)`);
      await cleanup.end();
    },
  };
}

let ipCounter = 0;
// Каждому сценарию свой IP: пауза после ошибок одного теста не мешает другим
export const nextIp = () => `198.51.100.${(ipCounter = (ipCounter % 250) + 1)}`;

export interface Call {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  url: string;
  body?: unknown;
  cookie?: string | null;
  ip?: string;
  origin?: string | null;
}

export function call(app: FastifyInstance, { method = "POST", url, body, cookie, ip = "203.0.113.1", origin = ORIGIN }: Call) {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = `${COOKIE}=${cookie}`;
  if (origin) headers.origin = origin;
  return app.inject({
    method,
    url,
    headers,
    remoteAddress: ip,
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

export function sessionCookie(res: LightMyRequestResponse): string {
  const found = res.cookies.find((item) => item.name === COOKIE);
  if (!found?.value) throw new Error(`нет cookie сессии: ${res.statusCode} ${res.body}`);
  return found.value;
}

// Администратор с включенным кодом из приложения и его сессия
export async function adminSession(env: TestEnv, login = "roman") {
  await createAdmin(env.ctx, { login, name: "Роман", password: PASSWORD }, TERMINAL);
  const ip = nextIp();
  const first = await call(env.app, { url: "/api/v1/auth/login", body: { login, password: PASSWORD }, ip });
  const { loginToken } = first.json<{ loginToken: string }>();
  const setupRes = await call(env.app, { url: "/api/v1/auth/totp/setup", body: { loginToken }, ip });
  const { secret } = setupRes.json<{ secret: string }>();
  const enabled = await call(env.app, {
    url: "/api/v1/auth/totp/enable",
    body: { loginToken, code: totpCode(secret) },
    ip,
  });
  return { cookie: sessionCookie(enabled), secret, user: enabled.json<{ user: { id: number } }>().user };
}

// Участник: приглашение от администратора и регистрация
export async function memberSession(env: TestEnv, adminCookie: string, login = "maria", password = PASSWORD) {
  const ip = nextIp();
  const invite = await call(env.app, {
    url: "/api/v1/admin/invites",
    body: { name: "Мария", login },
    cookie: adminCookie,
    ip,
  });
  const { code } = invite.json<{ code: string }>();
  const registered = await call(env.app, { url: "/api/v1/auth/register", body: { code, login, password }, ip });
  return { cookie: sessionCookie(registered), user: registered.json<{ user: { id: number } }>().user };
}
