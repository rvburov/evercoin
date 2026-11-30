// Код из приложения-аутентификатора (TOTP, 6 цифр, 30 секунд) — только для администратора.
import { Secret, TOTP } from "otpauth";
import QRCode from "qrcode";

const PERIOD = 30;

const totpFor = (secret: string, login: string) =>
  new TOTP({
    issuer: "Evercoin",
    label: login,
    algorithm: "SHA1",
    digits: 6,
    period: PERIOD,
    secret: Secret.fromBase32(secret),
  });

export const newTotpSecret = () => new Secret({ size: 20 }).base32;

export async function totpSetup(secret: string, login: string) {
  const uri = totpFor(secret, login).toString();
  return { secret, uri, qrSvg: await QRCode.toString(uri, { type: "svg", margin: 1 }) };
}

// Шаг принятого кода или null. Окно ±1 шаг: часы телефона могут немного спешить
export function totpStep(secret: string, login: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const delta = totpFor(secret, login).validate({ token: code, timestamp: now, window: 1 });
  if (delta === null) return null;
  return Math.floor(now / 1000 / PERIOD) + delta;
}

export function totpCode(secret: string, now = Date.now()): string {
  return TOTP.generate({ secret: Secret.fromBase32(secret), period: PERIOD, digits: 6, timestamp: now });
}
