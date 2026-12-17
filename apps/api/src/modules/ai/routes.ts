// Помощник: ключи ИИ, расход и лимиты, разбор фраз, голос в текст.
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { bookFor } from "../ledger/books.js";
import { getSettings } from "../me/settings.js";
import { IdParams, errors } from "../schemas.js";
import { currentUser, requireAdmin, requireUser } from "../session.js";
import { actionFile, actionOperations, cancelAction, confirmAction, undoAction } from "./actions.js";
import { AssistantIn, answerAction, ask } from "./assistant.js";
import { Card } from "./card.js";
import { PROVIDER_IDS, transcribe, VOICE_MODEL } from "./providers.js";
import { costMicro, VOICE_MICRO_PER_SECOND } from "./prices.js";
import { hear } from "./speech.js";
import {
  aiStatus,
  checkKey,
  deleteKey,
  keyModels,
  resolveKey,
  saveKey,
  setAccess,
  setModel,
  teamUsage,
  withUsage,
} from "./service.js";

const Provider = z.enum(PROVIDER_IDS);
const ProviderParams = z.object({ provider: Provider });
const ApiKey = z.string().trim().min(8).max(300);
const Model = z.string().trim().min(1).max(100);

const KeyOut = z.object({
  provider: Provider,
  name: z.string(),
  model: z.string(),
  tail: z.string(),
  checkedAt: z.string(),
});
const Usage = z.object({ costMicro: z.number(), tokens: z.number(), requests: z.number() });
const Fact = z.union([z.tuple([z.string(), z.string()]), z.tuple([z.string(), z.string(), z.enum(["plus", "minus"])])]);
// Ответ помощника: карточка в переписке. actionId — для кнопок «Подтвердить»,
// «Отменить» и «Скачать», rows — найденные операции списком, card — блоки
// карточки (docs/ASSISTANT.md); title и facts — для поиска и прежних версий
const AssistantOut = z.object({
  kind: z.enum(["record", "ask", "answer", "text", "confirm", "done", "list", "file"]),
  title: z.string().optional(),
  text: z.string().optional(),
  facts: z.array(Fact).optional(),
  operationId: z.string().optional(),
  actionId: z.string().optional(),
  undo: z.boolean().optional(),
  rows: z
    .array(
      z.object({
        id: z.string(),
        date: z.string(),
        title: z.string(),
        sub: z.string(),
        amount: z.string(),
        tone: z.enum(["plus", "minus"]).optional(),
      }),
    )
    .optional(),
  settings: z.boolean().optional(),
  // Вопрос из answerTo закрыт
  answered: z.boolean().optional(),
  card: Card.optional(),
});
const ActionParams = z.object({ id: z.uuid() });

// Запись голоса: до 5 МБ — это несколько минут
const AUDIO_LIMIT = 5 * 1024 * 1024;

export const aiRoutes: FastifyPluginAsyncZod = async (app) => {
  const ctx = app.ctx;
  app.addHook("preHandler", requireUser);
  app.addContentTypeParser(/^audio\//, { parseAs: "buffer", bodyLimit: AUDIO_LIMIT }, (_req, body, done) => done(null, body));

  app.get(
    "/ai",
    {
      schema: {
        summary: "Помощник: свои ключи, чьим ключом работает, расход за месяц",
        tags: ["ai"],
        response: {
          200: z.object({
            keys: z.array(KeyOut),
            source: z.enum(["own", "admin", "none"]),
            active: z.object({ provider: z.string(), name: z.string(), model: z.string() }).nullable(),
            voice: z.boolean(),
            usage: Usage,
            admin: z
              .object({ open: z.boolean(), available: z.boolean(), limitMicro: z.number(), spent: Usage })
              .nullable(),
          }),
          ...errors,
        },
      },
    },
    async (req) => aiStatus(ctx, currentUser(req).user),
  );

  app.post(
    "/ai/check",
    {
      schema: {
        summary: "Проверить ключ у сервиса и получить его модели. Ключ не сохраняется",
        tags: ["ai"],
        body: z.object({ provider: Provider, key: ApiKey }),
        response: { 200: z.object({ models: z.array(z.string()), suggested: z.string().nullable() }), ...errors },
      },
    },
    async (req) => checkKey(ctx, req.body.provider, req.body.key),
  );

  app.put(
    "/ai/keys/:provider",
    {
      schema: {
        summary: "Подключить сервис: ключ проверяется и хранится зашифрованным",
        tags: ["ai"],
        params: ProviderParams,
        body: z.object({ key: ApiKey, model: Model }),
        response: { 200: KeyOut, ...errors },
      },
    },
    async (req) => saveKey(ctx, currentUser(req).user, req.params.provider, req.body),
  );

  app.patch(
    "/ai/keys/:provider",
    {
      schema: {
        summary: "Сменить модель подключенного сервиса",
        tags: ["ai"],
        params: ProviderParams,
        body: z.object({ model: Model }),
        response: { 200: KeyOut, ...errors },
      },
    },
    async (req) => setModel(ctx, currentUser(req).user, req.params.provider, req.body.model),
  );

  app.get(
    "/ai/keys/:provider/models",
    {
      schema: {
        summary: "Модели подключенного сервиса: сменить модель без повторной вставки ключа",
        tags: ["ai"],
        params: ProviderParams,
        response: { 200: z.object({ models: z.array(z.string()), model: z.string() }), ...errors },
      },
    },
    async (req) => keyModels(ctx, currentUser(req).user, req.params.provider),
  );

  app.delete(
    "/ai/keys/:provider",
    {
      schema: {
        summary: "Отключить сервис: ключ удаляется",
        tags: ["ai"],
        params: ProviderParams,
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await deleteKey(ctx, currentUser(req).user, req.params.provider);
      return reply.code(204).send(null);
    },
  );

  app.post(
    "/books/:bookId/assistant",
    {
      schema: {
        summary: "Фраза помощнику: найти и посчитать, записать, изменить или предложить изменение с подтверждением",
        tags: ["ai"],
        params: z.object({ bookId: z.uuid() }),
        body: AssistantIn,
        response: { 200: AssistantOut, ...errors },
      },
    },
    async (req) => {
      const user = currentUser(req).user;
      return ask(ctx, user, await bookFor(ctx, user, req.params.bookId), req.body);
    },
  );

  app.post(
    "/ai/actions/:id/confirm",
    {
      schema: {
        summary:
          "«Подтвердить»: выполнить предложенное помощником по порядку. choices — выбор в карточке: «rest:UUID счета» → UUID счета или статьи, куда остаток",
        tags: ["ai"],
        params: ActionParams,
        body: z.object({ choices: z.record(z.string().max(80), z.string().max(80)).optional() }).nullish(),
        response: { 200: AssistantOut, ...errors },
      },
    },
    async (req) => confirmAction(ctx, currentUser(req).user, req.params.id, req.body?.choices ?? {}),
  );

  app.post(
    "/ai/actions/:id/answer",
    {
      schema: {
        summary:
          "Ответ на вопрос помощника: счет или статья (itemId) либо вариант (choice) — долг, возврат, доход, стоимость вложений, остаток карты. Без ИИ, счет и статья запоминаются",
        tags: ["ai"],
        params: ActionParams,
        body: z.object({ itemId: z.uuid().optional(), choice: z.string().min(1).max(20).optional() }).refine((body) => Boolean(body.itemId) !== Boolean(body.choice), "нужен itemId или choice"),
        response: { 200: AssistantOut, ...errors },
      },
    },
    async (req) => answerAction(ctx, currentUser(req).user, req.params.id, req.body),
  );

  app.get(
    "/ai/actions/:id/operations",
    {
      schema: {
        summary: "«Показать в ленте»: операции, которые изменит или изменило действие помощника",
        tags: ["ai"],
        params: ActionParams,
        response: { 200: z.object({ ids: z.array(z.string()) }), ...errors },
      },
    },
    async (req) => ({ ids: await actionOperations(ctx, currentUser(req).user, req.params.id) }),
  );

  app.post(
    "/ai/actions/:id/cancel",
    {
      schema: {
        summary: "«Отмена»: не выполнять предложенное",
        tags: ["ai"],
        params: ActionParams,
        response: { 200: AssistantOut, ...errors },
      },
    },
    async (req) => cancelAction(ctx, currentUser(req).user, req.params.id),
  );

  app.post(
    "/ai/actions/:id/undo",
    {
      schema: {
        summary: "«Отменить»: вернуть то, что изменил помощник",
        tags: ["ai"],
        params: ActionParams,
        response: { 200: AssistantOut, ...errors },
      },
    },
    async (req) => undoAction(ctx, currentUser(req).user, req.params.id),
  );

  app.get(
    "/ai/actions/:id/file",
    {
      schema: { summary: "Файл выгрузки помощника: CSV с отобранными операциями", tags: ["ai"], params: ActionParams },
    },
    async (req, reply) => {
      const file = await actionFile(ctx, currentUser(req).user, req.params.id);
      return reply
        .type("text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="${file.name}"`)
        .send(file.csv);
    },
  );

  app.post(
    "/ai/transcribe",
    {
      schema: {
        summary: "Голос в текст (тело — запись audio/*): распознает сервер, запасной — ChatGPT по ключу",
        tags: ["ai"],
        // second — та же запись второй моделью: вернуть с фразой помощнику для сверки чисел
        response: { 200: z.object({ text: z.string(), second: z.string().optional() }), ...errors },
      },
    },
    async (req) => {
      const user = currentUser(req).user;
      const audio = req.body;
      const type = String(req.headers["content-type"] ?? "").split(";")[0]!.trim();
      if (!Buffer.isBuffer(audio) || audio.length < 100 || !type.startsWith("audio/")) throw new AppError(400, "ai.audio");
      const { language } = await getSettings(ctx, user.id);
      const heard = await hear(ctx, audio, language === "ru");
      if (heard) return heard;
      const used = await resolveKey(ctx, user, "voice");
      return withUsage(ctx, user, used, async () => {
        const { text, input, output, seconds } = await transcribe(ctx.fetch, used.key, audio, type, language);
        // Если сервис не прислал расход, используем верхнюю оценку по пределам модели.
        const cost = seconds !== undefined ? seconds * VOICE_MICRO_PER_SECOND : costMicro("openai", VOICE_MODEL, {
          input: input ?? 16_000, output: output ?? 2_000, cached: 0,
        });
        return { result: { text }, usage: { kind: "voice", input, output, seconds, costMicro: cost, model: VOICE_MODEL } };
      });
    },
  );

  app.get(
    "/admin/ai",
    {
      preHandler: requireAdmin,
      schema: {
        summary: "Расход помощника на ключах администратора по людям, доступ и лимиты",
        tags: ["admin", "ai"],
        response: {
          200: z.object({
            people: z.array(
              z.object({
                userId: z.number(),
                name: z.string(),
                login: z.string(),
                admin: z.boolean(),
                open: z.boolean(),
                limitMicro: z.number(),
                month: Usage,
                previous: Usage,
              }),
            ),
          }),
          ...errors,
        },
      },
    },
    async (req) => teamUsage(ctx, currentUser(req).user),
  );

  app.put(
    "/admin/ai/users/:id",
    {
      preHandler: requireAdmin,
      schema: {
        summary: "Открыть или закрыть участнику ключи администратора, лимит в месяц (0 — без лимита)",
        tags: ["admin", "ai"],
        params: IdParams,
        body: z.object({ open: z.boolean(), limitMicro: z.number().int().min(0).max(1_000_000_000) }),
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await setAccess(ctx, req.params.id, req.body);
      return reply.code(204).send(null);
    },
  );
};
