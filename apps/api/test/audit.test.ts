// Эти проверки используют только память процесса. PostgreSQL не запускается.
import { describe, expect, it, vi } from "vitest";
import type { Ctx } from "../src/context.js";
import { books, notifications, type User } from "../src/db/schema.js";
import { sendPush } from "../src/lib/webpush.js";
import { importSms } from "../src/modules/import/sms.js";
import type { BookAccess } from "../src/modules/ledger/books.js";
import { doneInterest } from "../src/modules/ledger/interest.js";
import { createOperation } from "../src/modules/ledger/operations.js";
import { settlePayment } from "../src/modules/ledger/settlements.js";
import { summary } from "../src/modules/ledger/summary.js";
import { saveFile } from "../src/modules/me/files.js";
import { deliver, temporaryPushStatus } from "../src/modules/push/service.js";
import { resetRatesCache } from "../src/modules/rates/service.js";
import { lateQueues, queues } from "../src/worker-health.js";

vi.mock("../src/modules/ledger/operations.js", () => ({ createOperation: vi.fn(), deleteOperation: vi.fn() }));
vi.mock("../src/modules/ledger/interest.js", () => ({ doneInterest: vi.fn() }));
vi.mock("../src/modules/ledger/repeats.js", () => ({ doneRepeat: vi.fn() }));
vi.mock("../src/lib/webpush.js", () => ({ sendPush: vi.fn() }));
vi.mock("../src/modules/me/settings.js", async (original) => ({
  ...await original<typeof import("../src/modules/me/settings.js")>(),
  getSettings: async () => ({ alerts: { all: true, day: true } }),
}));

const ctxOf = (db: unknown) => ({ db, warn: vi.fn() }) as unknown as Ctx;
const user = { id: 1 } as User;
const book = { id: "book", timezone: "UTC" } as BookAccess;
const date = "2026-11-14";

describe("запись платежа", () => {
  const target = { id: "loan", kind: "interest" as const, date };
  const parts = [
    { id: "a", sourceId: "card", targetId: "expense", amount: 10000, date },
    { id: "b", sourceId: "card", targetId: "loan", amount: 90000, date },
  ];
  // Снимок фиксируется только при успешном завершении всего обработчика.
  function fixture(failAt?: number) {
    type Row = typeof parts[number] & { bookId: string; targetAmount: null; forId: null };
    let saved: { rows: Row[]; done: boolean } = { rows: [], done: false };
    const db = {
      async transaction(run: (tx: unknown) => Promise<void>) {
        const draft = structuredClone(saved);
        const tx = {
          select: () => ({ from: (table: unknown) => ({
            where: () => table === books ? { for: () => [book] } : draft.rows,
          }) }),
        };
        vi.mocked(doneInterest).mockImplementation(async (scope, _book, _id, _date, strict) => {
          expect(scope.db).toBe(tx);
          expect(strict).toBe("interest");
          if (draft.done || failAt === 0) throw new Error("дата");
          draft.done = true;
        });
        vi.mocked(createOperation).mockImplementation(async (scope, _book, _user, input) => {
          expect(scope.db).toBe(tx);
          if (draft.rows.length + 1 === failAt) throw new Error("операция");
          draft.rows.push({ ...input, id: input.id!, bookId: book.id, targetAmount: null, forId: null });
          return { created: true, operation: {} } as Awaited<ReturnType<typeof createOperation>>;
        });
        await run(tx);
        saved = draft;
      },
    };
    return {
      pay: (operations = parts) => settlePayment(ctxOf(db), book, user.id, { target, operations }),
      state: () => saved,
    };
  }

  it.each([0, 1, 2])("сбой на шаге %i оставляет дату и операции без изменений", async (step) => {
    const f = fixture(step);
    await expect(f.pay()).rejects.toThrow(step ? "операция" : "дата");
    expect(f.state()).toEqual({ rows: [], done: false });
  });

  it("после потери ответа повтор того же платежа безопасен, подмена суммы отклоняется", async () => {
    const f = fixture();
    await f.pay();
    await f.pay();
    await expect(f.pay(parts.map((p) => ({ ...p, amount: p.amount + 1 })))).rejects.toMatchObject({ code: "ledger.changed" });
    await expect(f.pay(parts.slice(0, 1))).rejects.toMatchObject({ code: "ledger.changed" });
    expect(f.state().done).toBe(true);
    expect(f.state().rows.map((p) => p.amount)).toEqual([10000, 90000]);
  });
});

it("повторная загрузка не запускает вытеснение оригиналов", async () => {
  const original = { id: "doc", size: 1024 };
  const execute = vi.fn();
  const update = vi.fn();
  const tx = {
    execute, update,
    insert: () => ({ values: () => ({ onConflictDoNothing: () => ({ returning: () => [] }) }) }),
    select: () => ({ from: () => ({ where: () => [original] }) }),
  };
  const ctx = ctxOf({ transaction: (run: (t: typeof tx) => unknown) => run(tx) });
  const data = Buffer.from("%PDF-1.4".padEnd(1024)).toString("base64");
  expect(await saveFile(ctx, user, { id: "doc", kind: "pdf", data, name: "" })).toEqual(original);
  expect(execute).toHaveBeenCalledOnce();
  expect(update).not.toHaveBeenCalled();
});

it("хеш SMS совпадает для одного момента в разных поясах", async () => {
  const hashes: string[] = [];
  const ctx = ctxOf({
    select: () => ({ from: () => ({
      where: () => ({ limit: () => [] }),
      innerJoin: () => ({ where: () => ({ orderBy: () => ({ limit: () => [{ book, role: "owner" }] }) }) }),
    }) }),
    insert: () => ({ values: ({ hash }: { hash: string }) => {
      hashes.push(hash);
      return { onConflictDoNothing: () => ({ returning: () => [] }) };
    } }),
  });
  for (const at of ["10:30:00Z", "13:30:00+03:00", "10:31:00Z"]) {
    const select = vi.spyOn(ctx.db, "select");
    select.mockReturnValueOnce({ from: () => ({ where: () => [{ count: 0 }] }) } as never);
    await importSms(ctx, user, { date: date + "T" + at, sender: "Банк", text: "Покупка 150 рублей" });
  }
  expect(hashes).toHaveLength(3);
  expect(hashes[0]).toBe(hashes[1]);
  expect(hashes[0]).not.toBe(hashes[2]);
});

it("два расхода по центу и два счета округляются каждый отдельно", async () => {
  resetRatesCache();
  const rates = [{ date, values: { USD: 1, RUB: 90.4 } }];
  const groups = [
    [{ item_id: "food", kind: "expense", currency: "USD", amount: "1", count: 2, date }],
    ["a", "b"].map((id) => ({ id, currency: "USD", balance: "-1", included: true, archived: false })),
  ];
  const ctx = ctxOf({
    select: () => ({ from: () => ({ where: () => ({ orderBy: () => rates }) }) }),
    transaction: (run: (tx: unknown) => unknown) => run({ execute: () => ({ rows: groups.shift() }) }),
  });
  const result = await summary(ctx, book, date, date, "RUB");
  expect(result.totals).toMatchObject([{ expense: 180, balance: -180 }]);
  resetRatesCache();
});

it("временный сбой доставки повторяется только для второго устройства", async () => {
  const sent = vi.mocked(sendPush).mockResolvedValueOnce(201).mockResolvedValueOnce(503).mockResolvedValueOnce(201);
  const targets = [1, 2].map((id) => ({ id, failures: 0, endpoint: "https://example.test/" + id }));
  const query = { innerJoin: () => query, where: () => targets };
  const updates: Record<string, unknown>[] = [];
  const now = new Date();
  const row = { id: 10, user_id: 1, kind: "day", tag: "day", title: "Итог", body: "тест", created_at: now, attempts: 1, pending_devices: null };
  const results = [[row], [], [{ ...row, attempts: 2, pending_devices: [2] }], []];
  const ctx = ctxOf({
    execute: () => ({ rows: results.shift() }),
    select: () => ({ from: () => query }),
    update: (table: unknown) => ({ set: (values: Record<string, unknown>) => ({
      where: () => { if (table === notifications) updates.push(values); },
    }) }),
  });
  expect(await deliver(ctx, now)).toBe(1);
  expect(updates[0]).toEqual({ retryAt: expect.any(Date), pendingDevices: [2] });
  expect(await deliver(ctx, new Date(+now + 61_000))).toBe(1);
  expect(updates[1]).toMatchObject({ sentAt: expect.any(Date), pendingDevices: null });
  expect(sent.mock.calls.map((args) => args[2].endpoint)).toEqual([targets[0]!.endpoint, targets[1]!.endpoint, targets[1]!.endpoint]);
  expect([0, 408, 429, 503, 410, 400].map(temporaryPushStatus)).toEqual([true, true, true, true, false, false]);
});

it("работа остальных очередей не скрывает сбой одной", () => {
  const now = 90 * 60_000;
  const ok = Object.fromEntries(queues.map((queue) => [queue, now]));
  for (const queue of queues) {
    expect(lateQueues(0, { ...ok, [queue]: 0 }, {}, now)).toEqual([queue]);
    expect(lateQueues(0, ok, { [queue]: now / 1000 }, now)).toEqual([queue]);
  }
  expect(lateQueues(0, {}, {}, 60_000)).toEqual([]);
});

it("при переносе напоминания проверяет срок под блокировкой, время операции учитывает до лимита", async () => {
  const { runDueReminders, runDueRepeats } = await vi.importActual<typeof import("../src/modules/ledger/repeats.js")>(
    "../src/modules/ledger/repeats.js",
  );
  // Настоящий построитель SQL, вместо сетевого клиента — функция. На первой
  // выборке напоминание есть, к моменту блокировки уже перенесено на завтра.
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const queries: string[] = [];
  const query = async ({ text }: { text: string }) => {
    queries.push(text);
    return { rows: queries.length === 1 ? [["r1"]] : [] };
  };
  const ctx = ctxOf(drizzle({ client: { query } as never }));
  expect(await runDueReminders(ctx)).toBe(0);
  expect(await runDueRepeats(ctx)).toBe(0);
  const selects = queries.filter((text) => text.startsWith("select"));
  expect(selects).toHaveLength(3);
  expect(selects[1]).toMatch(/where .*"mode".*"reminded".*at time zone .*"next_date".*"time"::time.*for update/i);
  expect(selects[2]).toMatch(/where .*"next_date" \+ .*"time"::time <= .*at time zone .*order by .*limit/i);
  expect(queries.some((text) => text.startsWith("update"))).toBe(false);
});

it("второе устройство не может повторно закрыть уже оплаченную дату", async () => {
  const { doneInterest: mark } = await vi.importActual<typeof import("../src/modules/ledger/interest.js")>(
    "../src/modules/ledger/interest.js",
  );
  const account = {
    id: "loan", interestRate: 1200, interestSince: "2025-01-01", interestDay: 14,
    interestLast: null, interestUntil: null, archived: false, terms: null,
  };
  const saved = vi.fn((values: unknown) => Object.assign(account, values));
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ limit: () => [account] }) }) }),
    update: (table: unknown) => ({ set: (values: unknown) => ({
      where: () => table === books ? { returning: () => [{ rev: 1 }] } : saved(values),
    }) }),
  };
  const ctx = ctxOf({ transaction: (run: (t: typeof tx) => unknown) => run(tx) });
  const day = "2025-02-14";
  await mark(ctx, book, "loan", day, "interest");
  await expect(mark(ctx, book, "loan", day, "interest")).rejects.toMatchObject({ code: "ledger.changed" });
  await expect(mark(ctx, book, "loan", "2025-03-15", "interest")).rejects.toMatchObject({ code: "ledger.changed" });
  expect(saved).toHaveBeenCalledOnce();
});

it("при недоступности распознавания голосовой маршрут обращается только к локальному сервису", async () => {
  const { aiRoutes } = await import("../src/modules/ai/routes.js");
  const fetch = vi.fn().mockRejectedValue(new Error("timeout"));
  let transcribe: ((req: unknown) => Promise<unknown>) | undefined;
  const app = {
    ctx: { config: { speechUrl: "http://speech:3100" }, fetch, warn: vi.fn() },
    addHook: vi.fn(), addContentTypeParser: vi.fn(), get: vi.fn(), put: vi.fn(), delete: vi.fn(), patch: vi.fn(),
    post(path: string, _options: unknown, handler: typeof transcribe) {
      if (path === "/ai/transcribe") transcribe = handler;
    },
  };
  await aiRoutes(app as never, {});
  const req = { auth: { user }, headers: { "content-type": "audio/webm" }, body: Buffer.alloc(200) };
  await expect(transcribe!(req)).rejects.toMatchObject({ code: "ai.no_voice" });
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0]![0]).toMatch(/^http:\/\/speech:3100\/transcribe\?/);
});
