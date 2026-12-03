// Скрипт экрана загрузки встроен в страницу, и CSP сайта разрешает его по хешу:
// текст и хеш в deploy/Caddyfile должны совпадать, иначе на сайте он не выполнится
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STATUS_BAR_KEY as scriptKey, bootScript, bootScriptHash } from "../boot.mjs";
import { STATUS_BAR_KEY } from "./boot";

describe("экран загрузки", () => {
  it("CSP сайта разрешает встроенный скрипт по его хешу", () => {
    const caddy = readFileSync(new URL("../../../deploy/Caddyfile", import.meta.url), "utf8");
    const policy = caddy.match(/Content-Security-Policy "([^"]+)"/)?.[1] ?? "";
    const scripts = policy.split(";").find((part) => part.trim().startsWith("script-src")) ?? "";
    expect(scripts, `в script-src нужен '${bootScriptHash}'`).toContain(`'${bootScriptHash}'`);
  });

  it("скрипт и приложение помнят высоту полосы с часами под одним ключом", () => {
    expect(scriptKey).toBe(STATUS_BAR_KEY);
    expect(bootScript).toContain(STATUS_BAR_KEY);
  });
});
