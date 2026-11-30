// Коды от администратора: EVC-XXXX-XXXX (приглашение) и RST-XXXX-XXXX (сброс пароля).
// 8 знаков из 31 без похожих 0/O и 1/I/L — около 40 бит случайности.
import { randomInt } from "node:crypto";
import { hmac, type Keys } from "./crypto.js";

export type CodeKind = "invite" | "password_reset";
const PREFIX: Record<CodeKind, string> = { invite: "EVC", password_reset: "RST" };
const CHARS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function generateCode(kind: CodeKind): string {
  const part = () => Array.from({ length: 4 }, () => CHARS[randomInt(CHARS.length)]).join("");
  return `${PREFIX[kind]}-${part()}-${part()}`;
}

// Ввод человека → канонический вид. Регистр, пробелы и дефисы не важны, приставку
// можно не вводить. null — не похоже на код этого вида
export function normalizeCode(kind: CodeKind, raw: string): string | null {
  let body = raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (body.startsWith(PREFIX[kind]) && body.length === PREFIX[kind].length + 8) {
    body = body.slice(PREFIX[kind].length);
  }
  if (body.length !== 8 || [...body].some((char) => !CHARS.includes(char))) return null;
  return `${PREFIX[kind]}-${body.slice(0, 4)}-${body.slice(4)}`;
}

export const hashCode = (keys: Keys, code: string) => hmac(keys.code, code);
