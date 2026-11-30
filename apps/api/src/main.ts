// Запуск сервера. Миграции — отдельным шагом выкладки (node dist/db/migrate.js).
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { cleanup } from "./modules/users.js";

const config = loadConfig();
const { db, pool } = createDb(config.databaseUrl);
const app = await buildApp({ config, db });

// Раз в час убираем старые неудачные попытки и закончившиеся сессии
const timer = setInterval(() => {
  cleanup(db).catch((err: unknown) => app.log.error({ err }, "уборка не удалась"));
}, 3_600_000);
timer.unref();

let closing = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    if (closing) return;
    closing = true;
    clearInterval(timer);
    app
      .close()
      .then(() => pool.end())
      .then(
        () => process.exit(0),
        (err: unknown) => {
          app.log.error({ err }, "остановка с ошибкой");
          process.exit(1);
        },
      );
  });
}

await app.listen({ host: "0.0.0.0", port: config.port });
