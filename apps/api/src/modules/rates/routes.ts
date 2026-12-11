import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { errors } from "../schemas.js";
import { requireUser } from "../session.js";
import { listRates } from "./service.js";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const RatesOut = z.object({
  rates: z.array(z.object({ date: Day, values: z.record(z.string(), z.number()) })),
});

export const ratesRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook("preHandler", requireUser);
  app.get(
    "/rates",
    {
      schema: {
        summary: "Курсы валют по дням: сколько единиц валюты за 1 доллар США. С since — начиная с этого дня",
        tags: ["ledger"],
        querystring: z.object({ since: Day.optional() }),
        response: { 200: RatesOut, ...errors },
      },
    },
    async (req) => ({ rates: await listRates(app.ctx.db, req.query.since) }),
  );
};
