// Web Push без сторонних библиотек: подпись сервера VAPID (RFC 8292) и шифрование
// сообщения aes128gcm (RFC 8291). Ключ VAPID выводится из EVERCOIN_SECRET_KEY —
// нового секрета на сервере не нужно. Смена EVERCOIN_SECRET_KEY меняет и его:
// устройства подписываются заново при следующем открытии приложения.
import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
  type ECDH,
  type KeyObject,
} from "node:crypto";
import type { Fetch } from "./passwords.js";

export interface Vapid {
  // Открытый ключ P-256 без сжатия, base64url: его браузер получает при подписке
  publicKey: string;
  privateKey: KeyObject;
  // Кто отправляет: адрес сайта (https:) — так требует RFC 8292
  subject: string;
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

// Порядок группы кривой P-256: закрытый ключ — число от 1 до n − 1
const P256_ORDER = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");

export function deriveVapid(secret: Buffer, subject: string): Vapid {
  for (let counter = 0; ; counter++) {
    const d = Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), `evercoin:vapid:${counter}`, 32));
    const value = BigInt(`0x${d.toString("hex")}`);
    // Случай почти невозможный (2^-32), но ключ должен быть правильным всегда
    if (value === 0n || value >= P256_ORDER) continue;
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(d);
    const pub = ecdh.getPublicKey();
    const privateKey = createPrivateKey({
      key: {
        kty: "EC",
        crv: "P-256",
        d: d.toString("base64url"),
        x: pub.subarray(1, 33).toString("base64url"),
        y: pub.subarray(33).toString("base64url"),
      },
      format: "jwk",
    });
    return { publicKey: pub.toString("base64url"), privateKey, subject };
  }
}

// Заголовок Authorization: JWT ES256 для origin push-сервиса на 12 часов
export function vapidAuthorization(vapid: Vapid, endpoint: string, now = Date.now()): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 3600,
    sub: vapid.subject,
  })}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key: vapid.privateKey, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${signature.toString("base64url")}, k=${vapid.publicKey}`;
}

const RECORD_SIZE = 4096;

// Шифрование одной записью: salt | rs | idlen | ключ сервера | шифротекст с тегом.
// sender и salt передают только тесты (пример из RFC 8291), иначе — новые на каждое сообщение
export function encryptPayload(
  target: Pick<PushTarget, "p256dh" | "auth">,
  plaintext: Buffer,
  sender: ECDH = newSender(),
  salt: Buffer = randomBytes(16),
): Buffer {
  const uaPublic = Buffer.from(target.p256dh, "base64url");
  const authSecret = Buffer.from(target.auth, "base64url");
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length !== 16) {
    throw new Error("неверные ключи подписки");
  }
  // Запись: текст, разделитель 0x02 и тег 16 байт — не больше RECORD_SIZE
  if (plaintext.length + 17 > RECORD_SIZE) throw new Error("сообщение слишком длинное");
  const asPublic = sender.getPublicKey();
  const ecdhSecret = sender.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

function newSender(): ECDH {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return ecdh;
}

// Адреса push-сервисов браузеров. Другие не принимаем: иначе сервер можно было бы
// заставить слать запросы куда угодно, в том числе во внутреннюю сеть
const PUSH_HOSTS = [
  "fcm.googleapis.com", // Chrome, Edge на Android, Яндекс Браузер, Samsung Internet
  ".push.services.mozilla.com", // Firefox
  "web.push.apple.com", // Safari, приложения на экране iPhone
  ".push.apple.com",
  ".notify.windows.com", // Edge на Windows
];

export function pushEndpointAllowed(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) return false;
  return PUSH_HOSTS.some((host) => (host.startsWith(".") ? url.hostname.endsWith(host) : url.hostname === host));
}

export interface PushMessage {
  title: string;
  body: string;
  tag: string;
  url?: string;
}

// Отправка одного сообщения. Возвращает код ответа push-сервиса: 201 — принято,
// 404 и 410 — подписки больше нет. Сеть и таймаут — исключение
export async function sendPush(
  fetchImpl: Fetch,
  vapid: Vapid,
  target: PushTarget,
  message: PushMessage,
  options: { ttl?: number; urgency?: "low" | "normal" | "high" } = {},
): Promise<number> {
  const body = encryptPayload(target, Buffer.from(JSON.stringify(message)));
  const res = await fetchImpl(target.endpoint, {
    method: "POST",
    headers: {
      authorization: vapidAuthorization(vapid, target.endpoint),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(options.ttl ?? 12 * 3600),
      urgency: options.urgency ?? "normal",
    },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  await res.arrayBuffer().catch(() => undefined);
  return res.status;
}
