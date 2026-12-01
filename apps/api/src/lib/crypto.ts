// Ключи сервера и криптография: HMAC кодов, подписанные токены шага входа,
// шифрование секрета TOTP. Все ключи выводятся из EVERCOIN_SECRET_KEY через HKDF.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export interface Keys {
  code: Buffer;
  token: Buffer;
  totp: Buffer;
  // Ключи ИИ пользователей
  ai: Buffer;
}

export function deriveKeys(secret: Buffer): Keys {
  const derive = (info: string) => Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), info, 32));
  return {
    code: derive("evercoin:access-code"),
    token: derive("evercoin:login-token"),
    totp: derive("evercoin:totp-secret"),
    ai: derive("evercoin:ai-key"),
  };
}

export const randomToken = () => randomBytes(32).toString("base64url");
export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
export const hmac = (key: Buffer, value: string) => createHmac("sha256", key).update(value).digest("hex");

// AES-256-GCM: "v1:" + base64(iv | tag | шифротекст)
export function encrypt(key: Buffer, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
}

export function decrypt(key: Buffer, value: string): string {
  if (!value.startsWith("v1:")) throw new Error("неизвестный формат шифра");
  const raw = Buffer.from(value.slice(3), "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

// Короткоживущий подписанный токен: base64url(JSON) + "." + base64url(HMAC)
export function signToken(key: Buffer, payload: Record<string, unknown>, ttlSeconds: number): string {
  const body = Buffer.from(
    JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds }),
  ).toString("base64url");
  const signature = createHmac("sha256", key).update(body).digest("base64url");
  return `${body}.${signature}`;
}

export function verifyToken(key: Buffer, token: string): Record<string, unknown> | null {
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  const expected = createHmac("sha256", key).update(body).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof payload.exp !== "number" || payload.exp < Date.now() / 1000) return null;
    return payload;
  } catch {
    return null;
  }
}
