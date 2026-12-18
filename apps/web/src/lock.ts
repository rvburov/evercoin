// Код-пароль на этом устройстве: 4 цифры закрывают приложение от чужих глаз.
// Это не пароль аккаунта: на сервер ничего не уходит. Хранится только хеш
// с солью — по отдельности для демо и для каждого вошедшего человека.
// Face ID и отпечаток — через WebAuthn: ключ создается на устройстве,
// проверку лица или пальца делает сама система.

const KEY = (scope: string) => `evercoin-lock-${scope}`;
// После 5 неверных кодов — пауза, каждые следующие 5 удваивают ее
const FREE_TRIES = 5;
const PAUSE_MS = 30_000;
// «3 минуты без кода»: столько можно не видеть приложение без блокировки
export const GRACE_MS = 3 * 60_000;

interface Saved {
  salt: string;
  hash: string;
  // Ключ Face ID или отпечатка на этом устройстве
  credential?: string;
  failures?: number;
  until?: number;
}

function read(scope: string): Saved | null {
  try {
    const value = JSON.parse(localStorage.getItem(KEY(scope)) || "null") as Saved | null;
    return value && typeof value.salt === "string" && typeof value.hash === "string" ? value : null;
  } catch {
    return null;
  }
}
function write(scope: string, value: Saved) {
  try {
    localStorage.setItem(KEY(scope), JSON.stringify(value));
  } catch {
    // Память браузера заполнена — блокировка останется до перезагрузки
  }
}

const toBase64 = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));

async function digest(code: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}:${code}`);
  if (crypto.subtle) {
    const key = await crypto.subtle.importKey("raw", data, "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: fromBase64(salt), iterations: 100_000 },
      key,
      256,
    );
    return toBase64(bits);
  }
  // Без защищенного контекста (макет из файла) — простой хеш: 4 цифры
  // все равно перебираются, код только закрывает экран от чужих глаз
  let hash = 0x811c9dc5;
  for (const byte of data) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return "f" + hash.toString(16);
}

export const hasPin = (scope: string) => read(scope) !== null;

// Пока виден экран кода, клавиши получает только он: приложение под ним
// не разобрано и слушает клавиатуру. Слушатель ставится при загрузке
// модуля — раньше всех остальных, поэтому может их остановить
let keysTo: ((event: KeyboardEvent) => void) | null = null;
if (typeof window !== "undefined")
  window.addEventListener(
    "keydown",
    (event) => {
      if (!keysTo) return;
      event.stopImmediatePropagation();
      keysTo(event);
    },
    true,
  );
export function takeKeys(handler: (event: KeyboardEvent) => void): () => void {
  keysTo = handler;
  return () => {
    if (keysTo === handler) keysTo = null;
  };
}

export async function savePin(scope: string, code: string): Promise<void> {
  const old = read(scope);
  const salt = toBase64(random(16));
  // Один ключ содержит и признак включения, и саму проверку. При ошибке
  // setItem предыдущий код остается действующим, ошибка доходит до экрана.
  const value = { salt, hash: await digest(code, salt), credential: old?.credential };
  localStorage.setItem(KEY(scope), JSON.stringify(value));
  if (read(scope)?.hash !== value.hash) throw new Error("PIN storage failed");
}

export function clearPin(scope: string) {
  try {
    localStorage.removeItem(KEY(scope));
    return localStorage.getItem(KEY(scope)) === null;
  } catch {
    return false;
  }
}

// Сколько ждать до следующей попытки, мс; 0 — можно вводить
export function pauseLeft(scope: string): number {
  const until = read(scope)?.until ?? 0;
  return Math.max(0, until - Date.now());
}

export type Check = { ok: true } | { ok: false; left: number; pause: number };

export async function checkPin(scope: string, code: string): Promise<Check> {
  const saved = read(scope);
  if (!saved) return { ok: true };
  if (pauseLeft(scope) > 0) return { ok: false, left: 0, pause: pauseLeft(scope) };
  if ((await digest(code, saved.salt)) === saved.hash) {
    write(scope, { salt: saved.salt, hash: saved.hash, credential: saved.credential });
    return { ok: true };
  }
  const failures = (saved.failures ?? 0) + 1;
  const rounds = Math.floor(failures / FREE_TRIES);
  const pause = failures % FREE_TRIES === 0 ? PAUSE_MS * 2 ** (rounds - 1) : 0;
  write(scope, { ...saved, failures, until: pause ? Date.now() + pause : saved.until });
  return { ok: false, left: FREE_TRIES - (failures % FREE_TRIES), pause };
}

// ---------- Face ID и отпечаток ----------

export async function biometricAvailable(): Promise<boolean> {
  try {
    return (
      window.isSecureContext &&
      typeof PublicKeyCredential !== "undefined" &&
      (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
    );
  } catch {
    return false;
  }
}

export const hasBiometric = (scope: string) => Boolean(read(scope)?.credential);

// Создать ключ на устройстве: система спросит лицо или палец
export async function enableBiometric(scope: string, name: string): Promise<void> {
  const saved = read(scope);
  if (!saved) throw new Error("Сначала задайте код-пароль");
  const credential = (await navigator.credentials.create({
    publicKey: {
      rp: { name: "Evercoin", id: location.hostname },
      user: { id: random(16), name: `evercoin-lock-${scope}`, displayName: name || "Evercoin" },
      challenge: random(32),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        userVerification: "required",
        residentKey: "discouraged",
      },
      timeout: 60_000,
      attestation: "none",
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error("Face ID не подключен");
  write(scope, { ...saved, credential: toBase64(credential.rawId) });
}

export function disableBiometric(scope: string) {
  const saved = read(scope);
  if (saved) write(scope, { salt: saved.salt, hash: saved.hash, failures: saved.failures, until: saved.until });
}

// Открыть по лицу или пальцу. Подпись не проверяем: ключ создан этим же
// устройством, а сама система открывает его только после проверки.
// signal — отменить запрос: зависший запрос иначе не дает спросить снова
export async function unlockBiometric(scope: string, signal?: AbortSignal): Promise<boolean> {
  const id = read(scope)?.credential;
  if (!id) return false;
  try {
    const result = await navigator.credentials.get({
      publicKey: {
        challenge: random(32),
        rpId: location.hostname,
        allowCredentials: [{ type: "public-key", id: fromBase64(id) }],
        userVerification: "required",
        timeout: 30_000,
      },
      signal,
    });
    if (!result) return false;
    const saved = read(scope);
    if (saved) write(scope, { salt: saved.salt, hash: saved.hash, credential: saved.credential });
    return true;
  } catch {
    return false;
  }
}
