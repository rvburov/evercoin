import { sql } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

const Health = z.object({ status: z.enum(["ok", "fail"]), version: z.string(), db: z.enum(["ok", "fail"]) });

// Здоровье для deploy.sh и Docker: версия — хеш коммита образа
export const healthRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    "/api/health",
    { schema: { summary: "Здоровье сервера и базы", tags: ["health"], response: { 200: Health, 503: Health } } },
    async (_req, reply) => {
      const version = app.ctx.config.version;
      try {
        await app.ctx.db.execute(sql`select 1`);
        return { status: "ok" as const, version, db: "ok" as const };
      } catch {
        return reply.code(503).send({ status: "fail", version, db: "fail" });
      }
    },
  );
};
