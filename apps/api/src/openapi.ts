// Описание API для клиентов: shared/openapi.json. С --check только сверяет (для CI).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";

const target = fileURLToPath(new URL("../../../shared/openapi.json", import.meta.url));

// База не нужна: пул не подключается, пока нет запросов
const config = loadConfig({
  DATABASE_URL: "postgres://openapi@127.0.0.1:1/openapi",
  EVERCOIN_SECRET_KEY: "0".repeat(64),
  LOG_LEVEL: "silent",
});
const { db, pool } = createDb(config.databaseUrl);
const app = await buildApp({ config, db });
await app.ready();
const text = `${JSON.stringify(app.swagger(), null, 2)}\n`;
await app.close();
await pool.end();

if (process.argv.includes("--check")) {
  const current = await readFile(target, "utf8").catch(() => "");
  if (current !== text) {
    console.error("shared/openapi.json устарел: выполните pnpm --filter @evercoin/api openapi");
    process.exit(1);
  }
  console.log("shared/openapi.json совпадает с кодом");
} else {
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, text);
  console.log(`записан ${target}`);
}
