import { defineConfig } from "vitest/config";

// Тесты на настоящей PostgreSQL: каждый файл создает свою базу (test/helpers.ts)
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
