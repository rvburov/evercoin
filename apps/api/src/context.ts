// Общее для маршрутов, сервисов и команд терминала.
import type { Config } from "./config.js";
import type { Db, Tx } from "./db/client.js";
import { deriveKeys, type Keys } from "./lib/crypto.js";
import type { Fetch } from "./lib/passwords.js";
import { deriveVapid, type Vapid } from "./lib/webpush.js";

export interface Ctx {
  db: Db | Tx;
  config: Config;
  keys: Keys;
  // Ключ сервера для Web Push
  vapid: Vapid;
  fetch: Fetch;
  warn: (message: string) => void;
}

// Откуда пришел запрос: IP — от Caddy сайта (X-Forwarded-For), у терминала — null
export interface Client {
  ip: string | null;
  userAgent: string | null;
  source: "web" | "terminal";
}

export const TERMINAL: Client = { ip: null, userAgent: null, source: "terminal" };

export function createCtx(db: Db, config: Config, extra: Partial<Pick<Ctx, "fetch" | "warn">> = {}): Ctx {
  return {
    db,
    config,
    keys: deriveKeys(config.secretKey),
    vapid: deriveVapid(config.secretKey, config.publicOrigin),
    fetch: extra.fetch ?? fetch,
    warn: extra.warn ?? ((message) => console.warn(message)),
  };
}
