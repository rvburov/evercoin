// Миграции базы. На сервере — отдельный шаг deploy.sh до перезапуска api:
// если они упали, работает прежняя версия. Только вперед: вниз не откатываются.
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb, type Db } from "./client.js";

// И из src/db, и из dist/db папка миграций — apps/api/drizzle
export const MIGRATIONS = fileURLToPath(new URL("../../drizzle", import.meta.url));

export async function runMigrations(db: Db) {
  await migrate(db, { migrationsFolder: MIGRATIONS });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("нужен DATABASE_URL");
    process.exit(1);
  }
  const { db, pool } = createDb(url);
  try {
    await runMigrations(db);
    console.log("миграции применены");
  } finally {
    await pool.end();
  }
}
