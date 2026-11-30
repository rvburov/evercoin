// Пароли: хеш Argon2id (по умолчанию в @node-rs/argon2), правила и проверка по базе
// утечек Have I Been Pwned: уходят только первые 5 знаков SHA-1, сам пароль — никуда.
import { createHash } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { AppError } from "./errors.js";

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

export const hashPassword = (password: string) => hash(password);

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

// Хеш для несуществующего логина: проверка идет столько же, сколько для настоящего
let dummy: Promise<string> | undefined;
export const dummyHash = () => (dummy ??= hash("evercoin-dummy-password-1"));

export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN) return "auth.password_short";
  if (password.length > PASSWORD_MAX) return "auth.password_long";
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) return "auth.password_weak";
  return null;
}

export type Fetch = typeof fetch;

// Сколько раз пароль встречался в утечках. null — сервис недоступен
export async function pwnedCount(password: string, fetchImpl: Fetch = fetch): Promise<number | null> {
  const sha1 = createHash("sha1").update(password).digest("hex").toUpperCase();
  try {
    const response = await fetchImpl(`https://api.pwnedpasswords.com/range/${sha1.slice(0, 5)}`, {
      headers: { "Add-Padding": "true", "User-Agent": "evercoin-password-check" },
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return null;
    for (const line of (await response.text()).split("\n")) {
      const [suffix, count] = line.trim().split(":");
      if (suffix === sha1.slice(5)) return Number(count) || 0;
    }
    return 0;
  } catch {
    return null;
  }
}

// Правила и утечки. Сервис утечек недоступен — пароль принимается: вход важнее
export async function checkNewPassword(
  password: string,
  options: { hibp: boolean; fetch?: Fetch; onUnavailable?: () => void },
) {
  const problem = passwordProblem(password);
  if (problem) throw new AppError(400, problem);
  if (!options.hibp) return;
  const count = await pwnedCount(password, options.fetch);
  if (count === null) options.onUnavailable?.();
  else if (count > 0) throw new AppError(400, "auth.password_leaked");
}
