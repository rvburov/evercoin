import { defineConfig } from "drizzle-kit";

// Миграции генерируются из схемы: pnpm --filter @evercoin/api db:generate
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
