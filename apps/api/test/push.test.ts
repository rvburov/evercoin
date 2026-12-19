// Уведомления: шифрование по примеру RFC 8291, подпись VAPID, подписка устройства
// и ее связь с сессией, пробное уведомление, повтор, перерасход, итоги и напоминание.
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify, type ECDH } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { notifications, pushSubscriptions } from "../src/db/schema.js";
import { localNow } from "@evercoin/domain";
import { deriveVapid, encryptPayload, pushEndpointAllowed, vapidAuthorization } from "../src/lib/webpush.js";
import { runDueRepeats } from "../src/modules/ledger/repeats.js";
import { dayLabel, money, plural, rangeLabel } from "../src/modules/push/format.js";
import { queueNotification } from "../src/modules/push/queue.js";
import { deliver, planDigests } from "../src/modules/push/service.js";
import {
  ORIGIN,
  PASSWORD,
  adminSession,
  call,
  memberSession,
  nextIp,
  sessionCookie,
  setup,
  type Call,
  type TestEnv,
} from "./helpers.js";

const b64 = (value: string) => Buffer.from(value.replace(/\s+/g, ""), "base64url");

describe("шифрование и подпись", () => {
  it("aes128gcm совпадает с примером RFC 8291 байт в байт", () => {
    const sender = createECDH("prime256v1");
    sender.setPrivateKey(b64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"));
    const body = encryptPayload(
      {
        p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        // Открытый пример из RFC 8291, не секрет
        auth: "BTBZMqHH6r4Tts7J_aSIgg", // gitleaks:allow
      },
      Buffer.from("When I grow up, I want to be a watermelon"),
      sender,
      b64("DGv6ra1nlYgDCS1FRnbzlw"),
    );
    expect(body.toString("base64url")).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
        "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
        "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("ключ VAPID выводится из секрета сервера, подпись JWT проверяется его открытым ключом", () => {
    const secret = Buffer.alloc(32, 7);
    const vapid = deriveVapid(secret, ORIGIN);
    expect(deriveVapid(secret, ORIGIN).publicKey).toBe(vapid.publicKey);
    expect(deriveVapid(Buffer.alloc(32, 8), ORIGIN).publicKey).not.toBe(vapid.publicKey);
    const pub = b64(vapid.publicKey);
    expect(pub).toHaveLength(65);

    const now = Date.UTC(2026, 10, 30, 12);
    const header = vapidAuthorization(vapid, "https://fcm.googleapis.com/fcm/send/abc", now);
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, head, claims, signature, key] = match!;
    expect(key).toBe(vapid.publicKey);
    expect(JSON.parse(b64(head!).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(b64(claims!).toString())).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: now / 1000 + 12 * 3600,
      sub: ORIGIN,
    });
    const publicKey = createPublicKey({
      key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") },
      format: "jwk",
    });
    const ok = verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, b64(signature!));
    expect(ok).toBe(true);
  });

  it("принимаются только push-сервисы браузеров по https", () => {
    for (const ok of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/QK2x",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
    ])
      expect(pushEndpointAllowed(ok), ok).toBe(true);
    for (const bad of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.example/x",
      "https://fcm.googleapis.com:8443/x",
      "https://user@fcm.googleapis.com/x",
      "https://127.0.0.1/x",
      "https://postgres/x",
      "not a url",
    ])
      expect(pushEndpointAllowed(bad), bad).toBe(false);
  });

  it("суммы, даты и числа в текстах", () => {
    expect(money(1_234_567, "RUB")).toBe("12 346 ₽");
    expect(money(-50_000, "RUB", true)).toBe("−500 ₽");
    expect(money(50_000, "USD", true)).toBe("+500 $");
    expect(rangeLabel("2026-05-25", "2026-05-31")).toBe("25–31 мая");
    expect(rangeLabel("2026-11-30", "2026-12-06")).toBe("30 ноября – 6 декабря");
    expect([1, 2, 5, 11, 21, 112].map((n) => plural(n, ["операция", "операции", "операций"]))).toEqual([
      "1 операция",
      "2 операции",
      "5 операций",
      "11 операций",
      "21 операция",
      "112 операций",
    ]);
  });

  it("по-английски: знак валюты впереди, даты с английскими месяцами", () => {
    expect(money(1_234_567, "RUB", false, "en")).toBe("₽12,346");
    expect(money(50_000, "USD", true, "en")).toBe("+$500");
    expect(money(-50_000, "KZT", true, "en")).toBe("−500 KZT");
    expect(rangeLabel("2026-11-30", "2026-12-06", "en")).toBe("30 November – 6 December");
    expect(dayLabel("2026-05-25", "en")).toBe("25 May");
  });
});

// Устройство: ключи как у браузера, расшифровка как в браузере
interface Device {
  endpoint: string;
  ecdh: ECDH;
  auth: Buffer;
}
const devices = new Map<string, Device>();
function device(name: string): Device {
  let found = devices.get(name);
  if (!found) {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    found = { endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, ecdh, auth: Buffer.alloc(16, name.length) };
    devices.set(name, found);
  }
  return found;
}
const keysOf = (dev: Device) => ({ p256dh: dev.ecdh.getPublicKey().toString("base64url"), auth: dev.auth.toString("base64url") });

function open(dev: Device, body: Buffer): { title: string; body: string; tag: string; url?: string } {
  const salt = body.subarray(0, 16);
  const asPublic = body.subarray(21, 21 + body[20]!);
  const sealed = body.subarray(21 + body[20]!);
  const secret = dev.ecdh.computeSecret(asPublic);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), dev.ecdh.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", secret, dev.auth, info, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  expect(plain[plain.length - 1]).toBe(2);
  return JSON.parse(plain.subarray(0, -1).toString("utf8"));
}

// Push-сервис: запоминает запросы, отвечает кодом из status (по умолчанию 201)
const sent: Array<{ url: string; headers: Record<string, string>; body: Buffer }> = [];
const status = new Map<string, number>();
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  sent.push({ url, headers: init?.headers as Record<string, string>, body: Buffer.from(init?.body as Uint8Array) });
  return new Response(null, { status: status.get(url) ?? 201 });
}) as typeof fetch;

let env: TestEnv;
let cookie: string;
let login: string;
let book = "";
const ids: Record<string, string> = {};
const TZ = "Europe/Moscow";
const moscow = (date: string, time: string) => new Date(`${date}T${time}:00+03:00`);

const m = (req: Omit<Call, "cookie">, as: string | null = cookie) => call(env.app, { ...req, cookie: as });
const url = (path: string) => `/api/v1/books/${book}${path}`;
const queued = (userKind?: string) =>
  env.ctx.db
    .select()
    .from(notifications)
    .then((rows) => rows.filter((row) => !userKind || row.kind === userKind));

beforeAll(async () => {
  env = await setup({ fetch: fakeFetch });
  const admin = await adminSession(env);
  login = "olga";
  cookie = (await memberSession(env, admin.cookie, login)).cookie;
  book = (await m({ method: "GET", url: "/api/v1/books" })).json()[0].id;
  await m({ method: "PATCH", url: url(""), body: { timezone: TZ } });
  for (const [key, body] of Object.entries({
    salary: { kind: "income", name: "Зарплата", icon: "money" },
    card: { kind: "account", name: "Карта", icon: "card", currency: "RUB" },
    food: { kind: "expense", name: "Продукты", icon: "food", budget: 1_000_000 },
  })) {
    const res = await m({ url: url("/items"), body });
    expect(res.statusCode, res.body).toBe(201);
    ids[key] = res.json().id;
  }
});
afterAll(() => env.close());
beforeEach(() => {
  sent.length = 0;
  status.clear();
});

describe("подписка устройства", () => {
  it("ключ сервера, неверный адрес и ключи отклоняются", async () => {
    const key = await m({ method: "GET", url: "/api/v1/me/push/key" });
    expect(key.json()).toEqual({ publicKey: env.ctx.vapid.publicKey });
    expect((await m({ method: "GET", url: "/api/v1/me/push/key" }, null)).statusCode).toBe(401);

    const dev = device("bad");
    const evil = await m({ method: "PUT", url: "/api/v1/me/push/subscription", body: { endpoint: "https://evil.example/x", keys: keysOf(dev) } });
    expect(evil.statusCode).toBe(400);
    expect(evil.json().error).toBe("push.endpoint");
    const short = await m({
      method: "PUT",
      url: "/api/v1/me/push/subscription",
      body: { endpoint: dev.endpoint, keys: { p256dh: keysOf(dev).p256dh.slice(0, 20), auth: keysOf(dev).auth } },
    });
    expect(short.json().error).toBe("push.keys");
  });

  it("без устройств пробное уведомление — понятная ошибка", async () => {
    const res = await m({ url: "/api/v1/me/push/test" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("push.no_devices");
  });

  it("пробное уведомление приходит зашифрованным, с подписью сервера", async () => {
    const dev = device("phone");
    const res = await m({ method: "PUT", url: "/api/v1/me/push/subscription", body: { endpoint: dev.endpoint, keys: keysOf(dev) } });
    expect(res.statusCode, res.body).toBe(204);
    // Повторная подписка того же браузера — та же строка
    await m({ method: "PUT", url: "/api/v1/me/push/subscription", body: { endpoint: dev.endpoint, keys: keysOf(dev) } });
    expect(await env.ctx.db.select().from(pushSubscriptions)).toHaveLength(1);

    const test = await m({ url: "/api/v1/me/push/test" });
    expect(test.json()).toEqual({ sent: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request!.url).toBe(dev.endpoint);
    expect(request!.headers["content-encoding"]).toBe("aes128gcm");
    expect(request!.headers.authorization).toMatch(/^vapid t=.+, k=/);
    expect(request!.headers.urgency).toBe("high");
    expect(open(dev, request!.body)).toEqual({ title: "Evercoin", body: "Уведомления работают", tag: "test", url: "/" });
  });

  it("после выхода на устройстве уведомления туда не идут", async () => {
    const ip = nextIp();
    const second = await call(env.app, { url: "/api/v1/auth/login", body: { login, password: PASSWORD }, ip });
    const other = sessionCookie(second);
    const dev = device("laptop");
    await m({ method: "PUT", url: "/api/v1/me/push/subscription", body: { endpoint: dev.endpoint, keys: keysOf(dev) } }, other);
    expect((await m({ url: "/api/v1/me/push/test" })).json()).toEqual({ sent: 2, failed: 0 });

    await m({ url: "/api/v1/auth/logout" }, other);
    sent.length = 0;
    expect((await m({ url: "/api/v1/me/push/test" })).json()).toEqual({ sent: 1, failed: 0 });
    expect(sent.map((row) => row.url)).toEqual([device("phone").endpoint]);
  });

  it("410 от push-сервиса удаляет подписку, другие ошибки — нет", async () => {
    const dev = device("old");
    await m({ method: "PUT", url: "/api/v1/me/push/subscription", body: { endpoint: dev.endpoint, keys: keysOf(dev) } });
    status.set(dev.endpoint, 410);
    status.set(device("phone").endpoint, 500);
    expect((await m({ url: "/api/v1/me/push/test" })).json()).toEqual({ sent: 0, failed: 1 });
    const left = await env.ctx.db.select().from(pushSubscriptions);
    expect(left.map((row) => row.endpoint).sort()).toEqual([device("laptop").endpoint, device("phone").endpoint].sort());
    expect(left.find((row) => row.endpoint === device("phone").endpoint)?.failures).toBe(1);
    expect(env.warnings.at(-1)).toBe("push: fcm.googleapis.com ответил 500");
  });

  it("выключение на устройстве", async () => {
    const res = await m({ method: "DELETE", url: "/api/v1/me/push/subscription", body: { endpoint: device("phone").endpoint } });
    expect(res.statusCode).toBe(204);
    const dev = device("phone");
    await m({ method: "PUT", url: "/api/v1/me/push/subscription", body: { endpoint: dev.endpoint, keys: keysOf(dev) } });
  });
});

describe("что приходит", () => {
  const today = () => localNow(TZ).date;

  it("перерасход: один раз за месяц, по расходам в основной валюте", async () => {
    const foreign = await m({ url: url("/items"), body: { kind: "account", name: "Доллары", icon: "card", currency: "USD" } });
    expect(foreign.statusCode, foreign.body).toBe(201);
    const dollarSpend = await m({
      url: url("/operations"),
      body: { sourceId: foreign.json().id, targetId: ids.food, amount: 2_000_000, date: today() },
    });
    expect(dollarSpend.statusCode, dollarSpend.body).toBe(201);
    expect(await queued("over")).toHaveLength(0);
    const spend = (amount: number) =>
      m({ url: url("/operations"), body: { sourceId: ids.card, targetId: ids.food, amount, date: today() } });
    expect((await spend(600_000)).statusCode).toBe(201);
    expect(await queued("over")).toHaveLength(0);
    expect((await spend(500_000)).statusCode).toBe(201);
    expect((await spend(100_000)).statusCode).toBe(201);
    const over = await queued("over");
    expect(over).toHaveLength(1);
    expect(over[0]).toMatchObject({
      title: "Перерасход: Продукты",
      body: `Потрачено 11 000 ₽ из 10 000 ₽ за ${["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"][Number(today().slice(5, 7)) - 1]}`,
      tag: `over-${ids.food}`,
      sentAt: null,
    });

    expect(await deliver(env.ctx)).toBe(1);
    expect(open(device("phone"), sent[0]!.body)).toMatchObject({ title: "Перерасход: Продукты", url: "/" });
    // Уже отправлено — второй раз не уходит
    sent.length = 0;
    expect(await deliver(env.ctx)).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("уведомление по SMS открывает переписку с помощником", async () => {
    const [device1] = await env.ctx.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, device("phone").endpoint));
    await queueNotification(env.ctx.db, device1!.userId, { kind: "sms", key: "sms:1:asked", tag: "sms-1", title: "SMS банка", body: "Помощник спрашивает: ответьте в переписке" });
    expect(await deliver(env.ctx)).toBe(1);
    expect(open(device("phone"), sent[0]!.body)).toMatchObject({ tag: "sms-1", url: "/?open=assistant" });
  });

  it("сбой push-сервиса: повторы одного уведомления — один сбой устройства, подписка остается", async () => {
    const phone = device("phone");
    const mine = async () =>
      (await env.ctx.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, phone.endpoint)))[0];
    const { userId } = (await mine())!;
    const note = (key: string) => queueNotification(env.ctx.db, userId, { kind: "sms", key, tag: key, title: "SMS банка", body: "Проверка" });
    for (const key of ["outage:1", "outage:2", "outage:3"]) await note(key);
    status.set(phone.endpoint, 503);
    // Попытки через 0, 1, 3, 7 и 15 минут, дальше уведомление больше не повторяется
    const start = Date.now();
    for (let minute = 0; minute <= 20; minute++) expect(await deliver(env.ctx, new Date(start + minute * 60_000))).toBe(0);
    expect(sent).toHaveLength(15);
    expect((await mine())?.failures).toBe(3);
    expect((await queued("sms")).filter((row) => row.key.startsWith("outage:") && row.failedAt)).toHaveLength(3);

    // Девять сбоев подряд — еще не повод удалить, и повторы для такого устройства идут
    await env.ctx.db.update(pushSubscriptions).set({ failures: 8 }).where(eq(pushSubscriptions.endpoint, phone.endpoint));
    await note("outage:4");
    await deliver(env.ctx, new Date(start));
    expect((await mine())?.failures).toBe(9);
    status.clear();
    expect(await deliver(env.ctx, new Date(start + 2 * 60_000))).toBe(1);
    expect((await mine())?.failures).toBe(0);
  });

  it("десять уведомлений подряд не дошли — подписка удаляется", async () => {
    const dev = device("dead");
    await m({ method: "PUT", url: "/api/v1/me/push/subscription", body: { endpoint: dev.endpoint, keys: keysOf(dev) } });
    const mine = () => env.ctx.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, dev.endpoint));
    const { userId } = (await mine())[0]!;
    status.set(dev.endpoint, 503);
    for (let index = 1; index <= 10; index++) {
      expect(await mine(), `перед уведомлением ${index}`).toHaveLength(1);
      await queueNotification(env.ctx.db, userId, { kind: "sms", key: `dead:${index}`, tag: "dead", title: "SMS банка", body: "Проверка" });
      await deliver(env.ctx);
    }
    expect(await mine()).toHaveLength(0);
    // Повторы этих уведомлений больше никуда не идут
    sent.length = 0;
    await deliver(env.ctx, new Date(Date.now() + 2 * 60_000));
    expect(sent).toHaveLength(0);
  });

  it("выключенный в настройках вид не отправляется", async () => {
    await m({ method: "PATCH", url: "/api/v1/me/settings", body: { alerts: { repeat: false } } });
    const res = await m({
      url: url("/operations"),
      body: { sourceId: ids.salary, targetId: ids.card, amount: 10_000_000, date: today(), repeat: { unit: "day", every: 1, time: "09:00" } },
    });
    expect(res.statusCode, res.body).toBe(201);
    ids.rule = res.json().repeat.id;
    const tomorrow = new Date(Date.now() + 86_400_000);
    const next = localNow(TZ, tomorrow).date;
    expect(await runDueRepeats(env.ctx, moscow(next, "09:00"))).toBe(1);
    const repeat = await queued("repeat");
    expect(repeat).toHaveLength(1);
    expect(repeat[0]).toMatchObject({ title: "Повтор: Зарплата", body: "+100 000 ₽ на счет «Карта»", tag: `repeat-${ids.rule}` });
    expect(await deliver(env.ctx)).toBe(0);
    expect(sent).toHaveLength(0);
    await m({ method: "PATCH", url: "/api/v1/me/settings", body: { alerts: { repeat: true } } });
    await m({ method: "DELETE", url: url(`/repeats/${ids.rule}`) });
  });

  it("итоги дня, недели и месяца в 21:00 по поясу книги; напоминание — если операций не было", async () => {
    await m({ method: "PATCH", url: "/api/v1/me/settings", body: { alerts: { day: true, remind: true } } });
    // 31 мая 2026 — воскресенье и последний день месяца
    for (const [date, amount] of [
      ["2026-05-31", 250_000],
      ["2026-05-27", 100_000],
      ["2026-05-03", 50_000],
    ] as const) {
      await m({ url: url("/operations"), body: { sourceId: ids.card, targetId: ids.food, amount, date } });
    }
    await m({ url: url("/operations"), body: { sourceId: ids.salary, targetId: ids.card, amount: 5_000_000, date: "2026-05-29" } });

    expect(await planDigests(env.ctx, moscow("2026-05-31", "20:59"))).toBe(0);
    expect(await planDigests(env.ctx, moscow("2026-05-31", "21:00"))).toBe(3);
    expect(await planDigests(env.ctx, moscow("2026-05-31", "21:01"))).toBe(0);
    const rows = await env.ctx.db.select().from(notifications);
    const byKey = (key: string) => rows.find((row) => row.key === key);
    expect(byKey("day:2026-05-31")).toMatchObject({
      title: "Итоги дня, 31 мая",
      body: "Расход 2 500 ₽, доход 0 ₽ · 1 операция",
      sentAt: null,
    });
    expect(byKey("week:2026-05-31")).toMatchObject({
      title: "Итоги недели, 25–31 мая",
      body: "Расход 3 500 ₽, доход 50 000 ₽, итог +46 500 ₽ · 3 операции",
    });
    expect(byKey("month:2026-05")).toMatchObject({
      title: "Итоги мая",
      body: "Расход 4 000 ₽, доход 50 000 ₽, итог +46 000 ₽ · 4 операции",
    });
    // Операции 31 мая были — напоминание отмечено без отправки
    expect(byKey("remind:2026-05-31")?.sentAt).not.toBeNull();

    // В понедельник без операций: напоминание есть, пустых итогов дня нет
    expect(await planDigests(env.ctx, moscow("2026-06-01", "21:30"))).toBe(1);
    const after = await env.ctx.db.select().from(notifications);
    expect(after.find((row) => row.key === "remind:2026-06-01")).toMatchObject({ title: "Запишите расходы за сегодня", sentAt: null });
    expect(after.find((row) => row.key === "day:2026-06-01")?.sentAt).not.toBeNull();

    expect(await deliver(env.ctx)).toBe(4);
    const titles = sent.map((row) => open(device("phone"), row.body).title);
    expect(titles).toEqual(["Итоги дня, 31 мая", "Итоги недели, 25–31 мая", "Итоги мая", "Запишите расходы за сегодня"]);
  });

  it("время итогов и напоминания — из настроек", async () => {
    await m({ method: "PATCH", url: "/api/v1/me/settings", body: { summaryTime: "08:30", remindTime: "19:00" } });
    // 3 июня операций нет: пустые итоги дня отмечены в 08:30, напоминание — в 19:00
    expect(await planDigests(env.ctx, moscow("2026-06-03", "08:29"))).toBe(0);
    expect(await planDigests(env.ctx, moscow("2026-06-03", "18:59"))).toBe(0);
    let rows = await env.ctx.db.select().from(notifications);
    expect(rows.find((row) => row.key === "day:2026-06-03")?.sentAt).not.toBeNull();
    expect(rows.find((row) => row.key === "remind:2026-06-03")).toBeUndefined();
    expect(await planDigests(env.ctx, moscow("2026-06-03", "19:00"))).toBe(1);
    rows = await env.ctx.db.select().from(notifications);
    expect(rows.find((row) => row.key === "remind:2026-06-03")).toMatchObject({ sentAt: null });
    const bad = await m({ method: "PATCH", url: "/api/v1/me/settings", body: { remindTime: "25:00" } });
    expect(bad.statusCode).toBe(400);
    await m({ method: "PATCH", url: "/api/v1/me/settings", body: { summaryTime: "21:00", remindTime: "21:00" } });
    await deliver(env.ctx);
    sent.length = 0;
  });

  it("без устройств итоги не считаются, «Присылать уведомления» выключает все", async () => {
    await m({ method: "PATCH", url: "/api/v1/me/settings", body: { alerts: { all: false } } });
    expect(await planDigests(env.ctx, moscow("2026-06-02", "21:00"))).toBe(0);
    await m({ method: "PATCH", url: "/api/v1/me/settings", body: { alerts: { all: true } } });
    await env.ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, (await queued())[0]!.userId));
    expect(await planDigests(env.ctx, moscow("2026-06-02", "21:00"))).toBe(0);
  });
});
