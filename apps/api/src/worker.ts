// Фоновые задачи на pg-boss (очередь в той же PostgreSQL): раз в минуту — операции
// по повторам, проценты по счетам и уведомления. Отдельный процесс: docker compose сервис worker, тот же образ, что api.
import { writeFile } from "node:fs/promises";
import { PgBoss } from "pg-boss";
import { loadConfig } from "./config.js";
import { createCtx } from "./context.js";
import { createDb } from "./db/client.js";
import { resumeSms } from "./modules/import/sms.js";
import { runDueInterest } from "./modules/ledger/interest.js";
import { runDueReminders, runDueRepeats } from "./modules/ledger/repeats.js";
import { cleanupFiles } from "./modules/me/files.js";
import { syncRates } from "./modules/rates/service.js";
import { cleanupPush, deliver, planDigests } from "./modules/push/service.js";
import { cleanup } from "./modules/users.js";

// Проверка здоровья контейнера смотрит, давно ли worker отметился здесь
export const HEARTBEAT = "/tmp/evercoin-worker-heartbeat";

const config = loadConfig();
const { db, pool } = createDb(config.databaseUrl);
const log = (level: "info" | "error", msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ level, time: new Date().toISOString(), msg, ...extra }));
const ctx = createCtx(db, config, { warn: (message) => log("error", message) });

const boss = new PgBoss({ connectionString: config.databaseUrl, schema: "pgboss", application_name: "evercoin-worker" });
boss.on("error", (err) => log("error", "pg-boss", { err: String(err) }));
await boss.start();

await boss.createQueue("repeats", { policy: "exclusive", expireInSeconds: 300, retryLimit: 1 });
await boss.schedule("repeats", "* * * * *");
await boss.work("repeats", async () => {
  const created = await runDueRepeats(ctx);
  if (created > 0) log("info", "операции по повторам", { created });
  const reminded = await runDueReminders(ctx);
  if (reminded > 0) log("info", "напоминания", { reminded });
  await writeFile(HEARTBEAT, new Date().toISOString());
});

// Проценты по счетам: в день начисления по поясу книги, раз в месяц
await boss.createQueue("interest", { policy: "exclusive", expireInSeconds: 300, retryLimit: 1 });
await boss.schedule("interest", "* * * * *");
await boss.work("interest", async () => {
  const created = await runDueInterest(ctx);
  if (created > 0) log("info", "проценты по счетам", { created });
});

// Уведомления: итоги и напоминание во время из настроек по поясу книги, затем отправка очереди.
// Повторы и перерасход попадают в очередь вместе с записью операции
await boss.createQueue("notify", { policy: "exclusive", expireInSeconds: 300, retryLimit: 0 });
await boss.schedule("notify", "* * * * *");
await boss.work("notify", async () => {
  await planDigests(ctx);
  const sent = await deliver(ctx);
  if (sent > 0) log("info", "уведомления", { sent });
});

// Курсы валют: свежий день и недостающие прошлые, раз в час и сразу при запуске
await boss.createQueue("rates", { policy: "exclusive", expireInSeconds: 600, retryLimit: 0 });
await boss.schedule("rates", "23 * * * *");
await boss.work("rates", async () => {
  const saved = await syncRates(ctx);
  if (saved > 0) log("info", "курсы валют", { saved });
});
await boss.send("rates", {});

await boss.createQueue("cleanup", { policy: "exclusive" });
await boss.schedule("cleanup", "17 * * * *");
await boss.work("cleanup", async () => {
  await cleanup(db);
  await cleanupPush(ctx);
  const files = await cleanupFiles(ctx);
  if (files > 0) log("info", "старые файлы переписки", { files });
});

await boss.createQueue("sms-recovery", { policy: "exclusive", expireInSeconds: 900, retryLimit: 0 });
await boss.schedule("sms-recovery", "* * * * *");
await boss.work("sms-recovery", async () => { await resumeSms(ctx); });

await writeFile(HEARTBEAT, new Date().toISOString());
log("info", "worker запущен", { version: config.version });

let closing = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    if (closing) return;
    closing = true;
    boss
      .stop({ graceful: true, timeout: 20_000 })
      .then(() => pool.end())
      .then(
        () => process.exit(0),
        (err: unknown) => {
          log("error", "остановка с ошибкой", { err: String(err) });
          process.exit(1);
        },
      );
  });
}
