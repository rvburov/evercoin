// Учет: книги, доходы, счета и расходы, метки, операции, повторы, итоги,
// синхронизация, экспорт и шаблоны. Все — только для вошедших и только своя книга.
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { items } from "../../db/schema.js";
import { errors } from "../schemas.js";
import { currentUser, requireUser } from "../session.js";
import { bookFor, listBooks, publicBook, updateBook } from "./books.js";
import { exportCsv, exportJson } from "./export.js";
import { checkName, closeAccount, createItem, itemFor, listItems, removeItem, setPlan, undoCloseAccount, updateItem } from "./items.js";
import { saveMemories } from "./memories.js";
import { createOperation, deleteOperation, getOperation, listOperations, restoreOperation, updateOperation } from "./operations.js";
import { doneInterest } from "./interest.js";
import { Settlement, settlePayment } from "./settlements.js";
import { createPlan, deleteRepeat, doneRepeat, listRepeats, updateRepeat } from "./repeats.js";
import {
  BookOut,
  ChangesOut,
  Day,
  DoneDate,
  ItemCreate,
  ItemOut,
  ItemPatch,
  MemoryOut,
  MemorySave,
  Month,
  OperationCreate,
  OperationFull,
  OperationOut,
  OperationPatch,
  OperationQuery,
  RepeatCreate,
  RepeatOut,
  RepeatPatch,
  SummaryOut,
  TagOut,
  TemplateOut,
  Uuid,
} from "./schemas.js";
import { summary } from "./summary.js";
import { changes } from "./sync.js";
import { createTag, deleteTag, listTags, restoreTag, updateTag } from "./tags.js";
import { applyTemplate, templatesIn } from "./templates.js";
import { getSettings } from "../me/settings.js";

const BookParams = z.object({ bookId: Uuid });
const ItemParams = BookParams.extend({ itemId: Uuid });
const TagParams = BookParams.extend({ tagId: Uuid });
const OpParams = BookParams.extend({ operationId: Uuid });
const RepeatParams = BookParams.extend({ repeatId: Uuid });
const Created = <T extends z.ZodType>(schema: T) => ({ 200: schema, 201: schema, ...errors });
const NoContent = { 204: z.null(), ...errors };
const UndoQuery = z.object({ undo: z.literal("1").optional() });
const DeletedRev = z.object({ rev: z.number().int().nonnegative() });
const UndoableDelete = { 200: DeletedRev, ...NoContent };

export const ledgerRoutes: FastifyPluginAsyncZod = async (app) => {
  const ctx = app.ctx;
  app.addHook("preHandler", requireUser);
  // Параметры уже проверены схемой маршрута
  const bookOf = (req: FastifyRequest) => bookFor(ctx, currentUser(req).user, (req.params as { bookId: string }).bookId);
  const userId = (req: FastifyRequest) => currentUser(req).user.id;

  app.get(
    "/templates",
    { schema: { summary: "Шаблоны главного экрана", tags: ["ledger"], response: { 200: z.array(TemplateOut), ...errors } } },
    async (req) => templatesIn((await getSettings(ctx, userId(req))).language),
  );

  // ---------- книги ----------

  app.get(
    "/books",
    {
      schema: {
        summary: "Книги учета. Первая создается при первом запросе",
        tags: ["ledger"],
        response: { 200: z.array(BookOut), ...errors },
      },
    },
    async (req) => (await listBooks(ctx, currentUser(req).user)).map(publicBook),
  );

  app.patch(
    "/books/:bookId",
    {
      schema: {
        summary: "Название книги и часовой пояс (по нему — «сегодня» и время повторов)",
        tags: ["ledger"],
        params: BookParams,
        body: z.object({ name: z.string().max(60).optional(), timezone: z.string().max(64).optional() }),
        response: { 200: BookOut, ...errors },
      },
    },
    async (req) => updateBook(ctx, await bookOf(req), req.body),
  );

  app.get(
    "/books/:bookId/changes",
    {
      schema: {
        summary: "Синхронизация: все изменения после since, включая удаленное. Ответ rev — since следующего запроса",
        tags: ["ledger"],
        params: BookParams,
        querystring: z.object({ since: z.coerce.number().int().min(0).default(0) }),
        response: { 200: ChangesOut, ...errors },
      },
    },
    async (req) => changes(ctx, await bookOf(req), req.query.since),
  );

  app.get(
    "/books/:bookId/summary",
    {
      schema: {
        summary:
          "Итоги периода: суммы по доходам и расходам, остатки счетов на конец, баланс. С currency — все в этой валюте по курсу: доход и расход — на день операции, остаток — на конец периода",
        tags: ["ledger"],
        params: BookParams,
        querystring: z.object({ from: Day, to: Day, currency: z.string().regex(/^[A-Z]{3}$/).optional() }),
        response: { 200: SummaryOut, ...errors },
      },
    },
    async (req) => summary(ctx, await bookOf(req), req.query.from, req.query.to, req.query.currency),
  );

  app.get(
    "/books/:bookId/export.csv",
    {
      schema: { summary: "Операции в CSV для Excel", tags: ["ledger"], params: BookParams },
    },
    async (req, reply) => {
      const book = await bookOf(req);
      return reply
        .type("text/csv; charset=utf-8")
        .header("content-disposition", 'attachment; filename="evercoin.csv"')
        .send(await exportCsv(ctx, book, (await getSettings(ctx, userId(req))).language));
    },
  );

  app.get(
    "/books/:bookId/export.json",
    {
      schema: { summary: "Вся книга в JSON", tags: ["ledger"], params: BookParams },
    },
    async (req, reply) => {
      const book = await bookOf(req);
      return reply
        .header("content-disposition", 'attachment; filename="evercoin.json"')
        .send(await exportJson(ctx, book));
    },
  );

  app.post(
    "/books/:bookId/templates/:templateId/apply",
    {
      schema: {
        summary: "Применить шаблон: остается все с операциями, повтором или остатком",
        tags: ["ledger"],
        params: BookParams.extend({ templateId: z.string().max(40) }),
        response: { 200: z.array(ItemOut), ...errors },
      },
    },
    async (req) => applyTemplate(ctx, await bookOf(req), userId(req), req.params.templateId),
  );

  // ---------- доходы, счета, расходы ----------

  app.get(
    "/books/:bookId/items",
    {
      schema: {
        summary: "Доходы, счета и расходы, включая архив",
        tags: ["ledger"],
        params: BookParams,
        response: { 200: z.array(ItemOut), ...errors },
      },
    },
    async (req) => listItems(ctx, await bookOf(req)),
  );

  app.post(
    "/books/:bookId/items",
    {
      schema: {
        summary: "Новый доход, счет или расход. Повтор с тем же id вернет уже созданный (200)",
        tags: ["ledger"],
        params: BookParams,
        body: ItemCreate,
        response: Created(ItemOut),
      },
    },
    async (req, reply) => {
      const book = await bookOf(req);
      // Статьи процентов называет приложение; повтор отправки — уже созданная
      const [again] = req.body.id ? await ctx.db.select({ id: items.id }).from(items).where(eq(items.id, req.body.id)).limit(1) : [];
      if (!req.body.system && !again) await checkName(ctx.db, book.id, req.body.kind, req.body.name);
      const { item, created } = await createItem(ctx, book, userId(req), req.body);
      return reply.code(created ? 201 : 200).send(item);
    },
  );

  app.patch(
    "/books/:bookId/items/:itemId",
    {
      schema: {
        summary: "Изменить: название, значок, цвет, остаток, «Учитывать в общем балансе», архив",
        tags: ["ledger"],
        params: ItemParams,
        body: ItemPatch,
        response: { 200: ItemOut, ...errors },
      },
    },
    async (req) => {
      const book = await bookOf(req);
      if (req.body.name !== undefined) {
        const before = await itemFor(ctx.db, book.id, req.params.itemId);
        if (!before.system) await checkName(ctx.db, book.id, before.kind, req.body.name, before);
      }
      return updateItem(ctx, book, req.params.itemId, req.body);
    },
  );

  app.delete(
    "/books/:bookId/items/:itemId",
    {
      schema: {
        summary: "Удалить: с операциями, повтором или остатком — в архив, пустой — совсем",
        tags: ["ledger"],
        params: ItemParams,
        response: { 200: z.object({ result: z.enum(["archived", "deleted"]), item: ItemOut }), ...errors },
      },
    },
    async (req) => removeItem(ctx, await bookOf(req), req.params.itemId),
  );

  app.put(
    "/books/:bookId/items/:itemId/budgets/:month",
    {
      schema: {
        summary: "План в месяц, один для всех месяцев. 0 — без плана. Месяц в адресе и through остались от прежних версий приложения и ничего не меняют",
        tags: ["ledger"],
        params: ItemParams.extend({ month: Month }),
        body: z.object({ amount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), through: Month.optional() }),
        response: { 200: ItemOut, ...errors },
      },
    },
    async (req) => setPlan(ctx, await bookOf(req), req.params.itemId, req.body.amount),
  );

  app.post(
    "/books/:bookId/items/:itemId/close",
    {
      schema: {
        summary: "Перенести остаток и закрыть счет одной транзакцией",
        tags: ["ledger"],
        params: ItemParams,
        body: z.object({
          targetId: Uuid,
          date: Day,
          operationId: Uuid,
          expectedRest: z.number().safe(),
          note: z.string().max(200).optional(),
        }),
        response: { 200: z.object({ item: ItemOut, operation: OperationOut }), ...errors },
      },
    },
    async (req) => closeAccount(ctx, await bookOf(req), userId(req), req.params.itemId, req.body),
  );

  app.post(
    "/books/:bookId/items/:itemId/undo-close",
    {
      schema: {
        summary: "Открыть счет и отменить перенос остатка одной транзакцией",
        tags: ["ledger"],
        params: ItemParams,
        body: z.object({ operationId: Uuid, rev: DeletedRev.shape.rev }),
        response: { 200: z.object({ item: ItemOut }), ...errors },
      },
    },
    async (req) => undoCloseAccount(ctx, await bookOf(req), req.params.itemId, req.body.operationId, req.body.rev),
  );

  // ---------- метки ----------

  app.get(
    "/books/:bookId/tags",
    {
      schema: {
        summary: "Метки с числом операций",
        tags: ["ledger"],
        params: BookParams,
        response: { 200: z.array(TagOut.extend({ count: z.number().int() })), ...errors },
      },
    },
    async (req) => listTags(ctx, await bookOf(req)),
  );

  app.post(
    "/books/:bookId/tags",
    {
      schema: {
        summary: "Новая метка",
        tags: ["ledger"],
        params: BookParams,
        body: z.object({ id: Uuid.optional(), name: z.string().max(40), itemId: Uuid.nullable().optional() }),
        response: Created(TagOut),
      },
    },
    async (req, reply) => {
      const { tag, created } = await createTag(ctx, await bookOf(req), req.body);
      return reply.code(created ? 201 : 200).send(tag);
    },
  );

  app.patch(
    "/books/:bookId/tags/:tagId",
    {
      schema: {
        summary: "Переименовать метку или привязать к статье (itemId null — общая)",
        tags: ["ledger"],
        params: TagParams,
        body: z.object({ name: z.string().max(40).optional(), itemId: Uuid.nullable().optional() }),
        response: { 200: TagOut, ...errors },
      },
    },
    async (req) => updateTag(ctx, await bookOf(req), req.params.tagId, req.body),
  );

  app.delete(
    "/books/:bookId/tags/:tagId",
    {
      schema: { summary: "Удалить метку: снимается с операций и повторов", tags: ["ledger"], params: TagParams, querystring: UndoQuery, response: UndoableDelete },
    },
    async (req, reply) => {
      const rev = await deleteTag(ctx, await bookOf(req), req.params.tagId);
      if (req.query.undo) return reply.code(200).send({ rev });
      return reply.code(204).send(null);
    },
  );

  app.post(
    "/books/:bookId/tags/:tagId/restore",
    {
      schema: {
        summary: "Вернуть удаленную метку на ее операции и повторы — «Отменить»",
        tags: ["ledger"],
        params: TagParams,
        body: z.object({
          rev: DeletedRev.shape.rev.optional(),
          operationIds: z.array(Uuid).max(100_000).optional(),
          repeatIds: z.array(Uuid).max(10_000).optional(),
        }),
        response: { 200: TagOut, ...errors },
      },
    },
    async (req) => restoreTag(ctx, await bookOf(req), req.params.tagId, req.body),
  );

  // ---------- память помощника ----------

  app.post(
    "/books/:bookId/memories",
    {
      schema: {
        summary: "Память помощника: сохранить и забыть магазины, отправителей и карты. Название уходит из других записей",
        tags: ["ledger"],
        params: BookParams,
        body: MemorySave,
        response: { 200: z.object({ rev: z.number().int(), memories: z.array(MemoryOut) }), ...errors },
      },
    },
    async (req) => saveMemories(ctx, await bookOf(req), req.body),
  );

  // ---------- операции ----------

  app.get(
    "/books/:bookId/operations",
    {
      schema: {
        summary: "Лента: новые сверху. Фильтры: даты, строка, метка, вид, поиск",
        tags: ["ledger"],
        params: BookParams,
        querystring: OperationQuery,
        response: { 200: z.object({ operations: z.array(OperationOut), more: z.boolean() }), ...errors },
      },
    },
    async (req) => listOperations(ctx, await bookOf(req), req.query),
  );

  app.post(
    "/books/:bookId/settlements",
    {
      schema: {
        summary: "Платеж и отметка даты одной транзакцией",
        tags: ["ledger"],
        params: BookParams,
        body: Settlement,
        response: NoContent,
      },
    },
    async (req, reply) => {
      await settlePayment(ctx, await bookOf(req), userId(req), req.body);
      return reply.code(204).send(null);
    },
  );

  app.post(
    "/books/:bookId/operations",
    {
      schema: {
        summary: "Новая операция; с repeat — и повтор. Повтор отправки с тем же id вернет уже записанную (200)",
        tags: ["ledger"],
        params: BookParams,
        body: OperationCreate,
        response: Created(OperationFull),
      },
    },
    async (req, reply) => {
      const { operation, created } = await createOperation(ctx, await bookOf(req), userId(req), req.body);
      return reply.code(created ? 201 : 200).send(operation);
    },
  );

  app.get(
    "/books/:bookId/operations/:operationId",
    {
      schema: { summary: "Операция и ее повтор", tags: ["ledger"], params: OpParams, response: { 200: OperationFull, ...errors } },
    },
    async (req) => getOperation(ctx, await bookOf(req), req.params.operationId),
  );

  app.patch(
    "/books/:bookId/operations/:operationId",
    {
      schema: {
        summary: "Изменить операцию. repeat: null останавливает повтор, начатый ею",
        tags: ["ledger"],
        params: OpParams,
        body: OperationPatch,
        response: { 200: OperationFull, ...errors },
      },
    },
    async (req) => updateOperation(ctx, await bookOf(req), userId(req), req.params.operationId, req.body),
  );

  app.delete(
    "/books/:bookId/operations/:operationId",
    {
      schema: { summary: "Удалить операцию (повтор — отдельно)", tags: ["ledger"], params: OpParams, querystring: UndoQuery, response: UndoableDelete },
    },
    async (req, reply) => {
      const rev = await deleteOperation(ctx, await bookOf(req), req.params.operationId);
      if (req.query.undo) return reply.code(200).send({ rev });
      return reply.code(204).send(null);
    },
  );

  app.post(
    "/books/:bookId/operations/:operationId/restore",
    {
      schema: {
        summary: "Восстановить операцию с исходным ID и связью с повтором",
        tags: ["ledger"], params: OpParams, body: DeletedRev, response: { 200: OperationFull, ...errors },
      },
    },
    async (req) => restoreOperation(ctx, await bookOf(req), req.params.operationId, req.body.rev),
  );

  // ---------- повторы ----------

  app.get(
    "/books/:bookId/repeats",
    {
      schema: {
        summary: "Все повторы с тремя ближайшими датами",
        tags: ["ledger"],
        params: BookParams,
        response: { 200: z.array(RepeatOut), ...errors },
      },
    },
    async (req) => listRepeats(ctx, await bookOf(req)),
  );

  app.post(
    "/books/:bookId/repeats",
    {
      schema: {
        summary: "Запланировать операцию или напоминание. Повтор отправки с тем же id вернет уже созданное (200)",
        tags: ["ledger"],
        params: BookParams,
        body: RepeatCreate,
        response: Created(RepeatOut),
      },
    },
    async (req, reply) => {
      const { repeat, created } = await createPlan(ctx, await bookOf(req), userId(req), req.body);
      return reply.code(created ? 201 : 200).send(repeat);
    },
  );

  app.post(
    "/books/:bookId/repeats/:repeatId/done",
    {
      schema: {
        summary: "Пропустить дату и перейти к следующей",
        tags: ["ledger"],
        params: RepeatParams,
        body: DoneDate,
        response: { 200: RepeatOut, ...errors },
      },
    },
    async (req) => doneRepeat(ctx, await bookOf(req), req.params.repeatId, req.body.date),
  );

  app.post(
    "/books/:bookId/items/:itemId/interest/done",
    {
      schema: {
        summary: "Напоминание о платеже или процентах счета записано или пропущено",
        tags: ["ledger"],
        params: ItemParams,
        body: DoneDate,
        response: NoContent,
      },
    },
    async (req, reply) => {
      await doneInterest(ctx, await bookOf(req), req.params.itemId, req.body.date);
      return reply.code(204).send(null);
    },
  );

  app.patch(
    "/books/:bookId/repeats/:repeatId",
    {
      schema: {
        summary: "Изменить запланированное. date — новая ближайшая дата, расписание считается от нее",
        tags: ["ledger"],
        params: RepeatParams,
        body: RepeatPatch,
        response: { 200: RepeatOut, ...errors },
      },
    },
    async (req) => updateRepeat(ctx, await bookOf(req), req.params.repeatId, req.body),
  );

  app.delete(
    "/books/:bookId/repeats/:repeatId",
    {
      schema: {
        summary: "Удалить запланированное: прошлые операции остаются в ленте",
        tags: ["ledger"],
        params: RepeatParams,
        response: NoContent,
      },
    },
    async (req, reply) => {
      await deleteRepeat(ctx, await bookOf(req), req.params.repeatId);
      return reply.code(204).send(null);
    },
  );
};
