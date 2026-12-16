// Дымовая проверка стенда через Caddy сайта (CI и deploy/compose.yml), без пакетов:
// вход администратора с кодом из приложения, приглашение, регистрация, учет и операция,
// которую создает worker по повтору, PWA и уведомления, голос в текст.
//   node deploy/smoke.mjs http://127.0.0.1:8090 <логин администратора>   пароль — SMOKE_PASSWORD
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const base = process.argv[2] ?? "http://127.0.0.1:8090";
const adminLogin = process.argv[3] ?? "ci-admin";
const password = process.env.SMOKE_PASSWORD ?? "";
const origin = process.env.SMOKE_ORIGIN ?? "http://localhost:8090";
if (!password) throw new Error("нужен SMOKE_PASSWORD");

function step(name) {
  console.log(`— ${name}`);
}

async function api(method, path, { body, cookie, expect = [200, 201, 204] } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      origin,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(cookie ? { cookie: `evercoin_session=${cookie}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!expect.includes(res.status)) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  const session = /evercoin_session=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];
  return { status: res.status, json: text ? JSON.parse(text) : null, session };
}

// TOTP (RFC 6238): HMAC-SHA1, 6 цифр, 30 секунд
function totp(secret, now = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of secret.replace(/=+$/, "")) bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const hash = createHmac("sha1", key).update(counter).digest();
  const offset = hash[hash.length - 1] & 0xf;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

step("здоровье");
const health = await api("GET", "/api/health");
if (health.json.db !== "ok") throw new Error("база недоступна");

step("администратор: пароль, QR-код, код из приложения");
const first = await api("POST", "/api/v1/auth/login", { body: { login: adminLogin, password } });
if (first.json.status !== "totp_setup_required") throw new Error(`ожидался QR-код: ${first.json.status}`);
const { secret } = (await api("POST", "/api/v1/auth/totp/setup", { body: { loginToken: first.json.loginToken } })).json;
const admin = (await api("POST", "/api/v1/auth/totp/enable", { body: { loginToken: first.json.loginToken, code: totp(secret) } }))
  .session;

step("приглашение и регистрация участника");
const invite = (await api("POST", "/api/v1/admin/invites", { body: { name: "Проверка", login: "smoke.user" }, cookie: admin })).json;
const member = (
  await api("POST", "/api/v1/auth/register", { body: { code: invite.code, login: "smoke.user", password: `${password} m` } })
).session;

step("учет: книга, строки, операция с повтором");
const [book] = (await api("GET", "/api/v1/books", { cookie: member })).json;
const path = (rest) => `/api/v1/books/${book.id}${rest}`;
const item = async (body) => (await api("POST", path("/items"), { body, cookie: member })).json.id;
const card = await item({ kind: "account", name: "Карта", icon: "card", opening: 100_000 });
const food = await item({ kind: "expense", name: "Продукты", icon: "cart" });
// Вчера по UTC: повтор каждый день в 00:00 — сегодняшняя операция положена сразу
const yesterday = new Date(Date.now() - 86_400_000 * 1.5).toISOString().slice(0, 10);
const opId = randomUUID();
const created = await api("POST", path("/operations"), {
  body: { id: opId, sourceId: card, targetId: food, amount: 12_345, date: yesterday, repeat: { unit: "day", every: 1, time: "00:00" } },
  cookie: member,
});
const again = await api("POST", path("/operations"), {
  body: { id: opId, sourceId: card, targetId: food, amount: 12_345, date: yesterday },
  cookie: member,
});
if (again.status !== 200) throw new Error("повторная отправка создала дубль");

step("worker создает операцию по повтору (до 2 минут)");
const ruleId = created.json.repeat.id;
let made = 0;
for (let attempt = 0; attempt < 40 && made === 0; attempt++) {
  const changes = (await api("GET", path("/changes"), { cookie: member })).json;
  made = changes.operations.filter((op) => op.repeatRuleId === ruleId && op.origin === "repeat").length;
  if (made === 0) await sleep(3000);
}
if (made === 0) throw new Error("worker не создал операцию по повтору");

step("итоги и экспорт");
// Книга живет по Москве: с 21:00 UTC там уже завтра, итоги — с запасом
const until = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
const summary = (await api("GET", path(`/summary?from=2000-01-01&to=${until}`), { cookie: member })).json;
const balance = summary.accounts.find((row) => row.itemId === card).balance;
if (balance !== 100_000 - 12_345 * (1 + made)) throw new Error(`неверный остаток: ${balance}`);
const csv = await fetch(base + path("/export.csv"), { headers: { cookie: `evercoin_session=${member}` } });
if (!(await csv.text()).includes("Продукты")) throw new Error("в CSV нет операций");

step("приложение на экран и уведомления");
const manifest = await fetch(base + "/manifest.webmanifest");
if (!manifest.headers.get("content-type")?.includes("application/manifest+json")) throw new Error("манифест без своего типа");
if ((await manifest.json()).short_name !== "Evercoin") throw new Error("неверный манифест");
const sw = await fetch(base + "/sw.js");
if (sw.headers.get("cache-control") !== "no-cache" || !/const PRECACHE = \[[^\]]*"\/"[,\]]/.test(await sw.text()))
  throw new Error("sw.js кэшируется или без списка файлов");
const { publicKey } = (await api("GET", "/api/v1/me/push/key", { cookie: member })).json;
if (Buffer.from(publicKey, "base64url").length !== 65) throw new Error("неверный ключ VAPID");
// Адрес не push-сервиса браузера сервер не принимает: запросы во внутреннюю сеть закрыты
await api("PUT", "/api/v1/me/push/subscription", {
  cookie: member,
  body: { endpoint: "https://api:3000/x", keys: { p256dh: publicKey, auth: "AAAAAAAAAAAAAAAAAAAAAA" } },
  expect: [400],
});
await api("POST", "/api/v1/me/push/test", { cookie: member, expect: [409] });

step("чужая книга и чужой сайт закрыты");
await api("GET", path("/items"), { cookie: admin, expect: [404] });
const evil = await fetch(base + "/api/v1/auth/logout", { method: "POST", headers: { origin: "https://evil.example" } });
if (evil.status !== 403) throw new Error(`запрос с чужого сайта: ${evil.status}`);
step("помощник: без ключа — понятный отказ; ключи администратора открывает администратор");
const aiStatus = (await api("GET", "/api/v1/ai", { cookie: member })).json;
if (aiStatus.source !== "none" || aiStatus.admin?.open !== false) throw new Error(`помощник: ${JSON.stringify(aiStatus)}`);
const noKey = await api("POST", path("/assistant"), { body: { text: "кофе 300" }, cookie: member, expect: [409] });
if (noKey.json.error !== "ai.no_key") throw new Error(`помощник без ключа: ${noKey.json.error}`);
const memberId = (await api("GET", "/api/v1/me", { cookie: member })).json.id;
await api("PUT", `/api/v1/admin/ai/users/${memberId}`, { body: { open: true, limitMicro: 500_000 }, cookie: admin, expect: [204] });
if (!(await api("GET", "/api/v1/ai", { cookie: member })).json.admin.open) throw new Error("ключи администратора не открылись");
await api("GET", "/api/v1/admin/ai", { cookie: member, expect: [403] });

step("голос: записи как с телефона распознает сервер, без ключа ИИ");
if (aiStatus.voice !== true) throw new Error("распознавание голоса не готово");
for (const type of ["mp4", "webm"]) {
  const res = await fetch(`${base}/api/v1/ai/transcribe`, {
    method: "POST",
    headers: { origin, cookie: `evercoin_session=${member}`, "content-type": `audio/${type}` },
    body: await readFile(new URL(`../apps/speech/test/fixtures/coffee.${type}`, import.meta.url)),
  });
  const heard = await res.json();
  if (!/350/.test(heard.text ?? "") || !/триста пятьдесят/.test(heard.second ?? "")) throw new Error(`голос ${type}: ${res.status} ${JSON.stringify(heard)}`);
}

step("удаление: участник — себя по паролю, администратор — участника");
for (const [login, self] of [["smoke.gone.a", true], ["smoke.gone.b", false]]) {
  const code = (await api("POST", "/api/v1/admin/invites", { body: { name: "Удалить", login }, cookie: admin })).json.code;
  const reg = await api("POST", "/api/v1/auth/register", { body: { code, login, password: `${password} g` } });
  if (self) {
    await api("DELETE", "/api/v1/me", { body: { password: "wrong password 2026" }, cookie: reg.session, expect: [400] });
    await api("DELETE", "/api/v1/me", { body: { password: `${password} g` }, cookie: reg.session, expect: [204] });
  } else {
    await api("DELETE", `/api/v1/admin/users/${reg.json.user.id}`, { cookie: admin, expect: [204] });
  }
  await api("GET", "/api/v1/me", { cookie: reg.session, expect: [401] });
  await api("POST", "/api/v1/auth/login", { body: { login, password: `${password} g` }, expect: [401] });
}
await api("DELETE", "/api/v1/me", { body: { password }, cookie: admin, expect: [403] });

console.log("стенд в порядке");
