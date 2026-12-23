// Сборка сервера: проверка и сериализация по zod, cookie, ошибки одного вида,
// защита от запросов с чужих сайтов и маршруты /api.
import cookie from "@fastify/cookie";
import swagger from "@fastify/swagger";
import { DrizzleQueryError } from "drizzle-orm";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import pg from "pg";
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import type { Config } from "./config.js";
import { createCtx, type Ctx } from "./context.js";
import type { Db } from "./db/client.js";
import { AppError, MESSAGES } from "./lib/errors.js";
import type { Fetch } from "./lib/passwords.js";
import { adminRoutes } from "./modules/admin/routes.js";
import { authRoutes } from "./modules/auth/routes.js";
import { healthRoutes } from "./modules/health/routes.js";
import { ledgerRoutes } from "./modules/ledger/routes.js";
import { meRoutes } from "./modules/me/routes.js";
import { aiRoutes } from "./modules/ai/routes.js";
import { importRoutes } from "./modules/import/routes.js";
import { ratesRoutes } from "./modules/rates/routes.js";
import { pushRoutes } from "./modules/push/routes.js";

declare module "fastify" {
  interface FastifyInstance {
    ctx: Ctx;
  }
}

export interface AppOptions {
  config: Config;
  db: Db;
  fetch?: Fetch;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const errorBody = (code: string, extra: Record<string, unknown> = {}) => ({
  error: code,
  message: MESSAGES[code] ?? code,
  ...extra,
});

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { config } = options;
  const app = Fastify({
    logger: { level: config.logLevel },
    // IP клиента — из X-Forwarded-For только от Caddy сайта
    trustProxy: config.trustedProxies,
    bodyLimit: 64 * 1024,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate(
    "ctx",
    createCtx(options.db, config, { fetch: options.fetch, warn: (message) => app.log.warn(message) }),
  );
  app.decorateRequest("auth", null);

  await app.register(cookie);
  await app.register(swagger, {
    openapi: {
      info: { title: "Evercoin API", version: "1" },
      servers: [{ url: "/" }],
    },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });

  // Cookie браузер шлет и с чужих сайтов: изменяющий запрос принимаем только
  // со своего адреса. Без Origin приходят не браузеры — им cookie не подставит никто
  app.addHook("onRequest", async (req) => {
    if (SAFE_METHODS.has(req.method)) return;
    const origin = req.headers.origin;
    const expected = config.appsOrigin && req.headers.host === new URL(config.appsOrigin).host
      ? config.appsOrigin : config.publicOrigin;
    if (origin !== undefined && origin !== expected) throw new AppError(403, "auth.origin");
  });

  // Ответы о входе и людях не кешируются
  app.addHook("onSend", async (_req, reply) => {
    if (!reply.hasHeader("cache-control")) reply.header("cache-control", "no-store");
  });

  app.setErrorHandler((error: FastifyError, req, reply) => {
    if (error instanceof AppError) {
      if (typeof error.extra.retryAfter === "number") reply.header("retry-after", String(error.extra.retryAfter));
      return reply.code(error.status).send(errorBody(error.code, error.extra));
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      const issues = error.validation.map((item) => ({
        path: item.instancePath || "/",
        message: item.message ?? "",
      }));
      return reply.code(400).send(errorBody("common.validation", { issues }));
    }
    if (isResponseSerializationError(error)) {
      req.log.error({ route: req.routeOptions.url }, "ответ не совпал со схемой");
      return reply.code(500).send(errorBody("common.internal"));
    }
    // Ошибки самого Fastify: неверный JSON, слишком большое тело и подобное
    if (typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send(errorBody("common.validation"));
    }
    const cause = error instanceof DrizzleQueryError ? error.cause : error;
    if (error instanceof DrizzleQueryError || cause instanceof pg.DatabaseError) {
      req.log.error({ code: cause instanceof pg.DatabaseError ? cause.code : undefined }, "ошибка базы");
    } else {
      req.log.error({ err: error }, "ошибка сервера");
    }
    return reply.code(500).send(errorBody("common.internal"));
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send(errorBody("common.not_found")));

  await app.register(healthRoutes);
  await app.register(authRoutes, { prefix: "/api/v1/auth" });
  await app.register(meRoutes, { prefix: "/api/v1/me" });
  await app.register(pushRoutes, { prefix: "/api/v1/me/push" });
  await app.register(adminRoutes, { prefix: "/api/v1/admin" });
  await app.register(ledgerRoutes, { prefix: "/api/v1" });
  await app.register(aiRoutes, { prefix: "/api/v1" });
  await app.register(importRoutes, { prefix: "/api/v1/import" });
  await app.register(ratesRoutes, { prefix: "/api/v1" });
  return app;
}
