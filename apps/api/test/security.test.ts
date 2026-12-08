// Защита: пауза после ошибок, чужой Origin, правила пароля и база утечек,
// смена пароля, cookie, вид ошибок и здоровье.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { normalizeCode, generateCode } from "../src/lib/codes.js";
import { decrypt, deriveKeys, encrypt, signToken, verifyToken } from "../src/lib/crypto.js";
import { COOKIE } from "../src/modules/session.js";
import { PASSWORD, adminSession, call, memberSession, nextIp, sessionCookie, setup, type TestEnv } from "./helpers.js";

const LEAKED = "password1234";
const sha1 = (value: string) => createHash("sha1").update(value).digest("hex").toUpperCase();

// Поддельная база утечек: LEAKED встречался, остальные — нет. "down" — сервис недоступен
let hibpMode: "up" | "down" = "up";
const requested: string[] = [];
const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input);
  requested.push(url);
  if (hibpMode === "down") throw new Error("network");
  const hash = sha1(LEAKED);
  const body = url.endsWith(hash.slice(0, 5)) ? `${hash.slice(5)}:42\r\n0000000000000000000000000000000000A:0` : "";
  return new Response(body, { status: 200 });
}) as typeof fetch;

let env: TestEnv;
let admin: Awaited<ReturnType<typeof adminSession>>;
beforeAll(async () => {
  env = await setup({ hibp: true, fetch: fakeFetch });
  admin = await adminSession(env);
});
afterAll(() => env.close());

describe("пауза после неудачных попыток", () => {
  it("5 ошибок с одного IP за 15 минут закрывают вход с него", async () => {
    await memberSession(env, admin.cookie, "lock.me");
    const ip = nextIp();
    for (let i = 0; i < 5; i += 1) {
      const res = await call(env.app, { url: "/api/v1/auth/login", body: { login: "lock.me", password: "wrong pass 1" }, ip });
      expect(res.statusCode).toBe(401);
      expect(res.json().message).toBe("Неверный логин или пароль");
    }
    const locked = await call(env.app, { url: "/api/v1/auth/login", body: { login: "lock.me", password: PASSWORD }, ip });
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error).toBe("auth.locked");
    expect(Number(locked.headers["retry-after"])).toBeGreaterThan(800);

    // Неверные коды приглашения тоже считаются
    const register = await call(env.app, { url: "/api/v1/auth/register", body: { code: "EVC-2222-2222", login: "x.y.z", password: PASSWORD }, ip });
    expect(register.statusCode).toBe(429);

    const otherIp = await call(env.app, { url: "/api/v1/auth/login", body: { login: "lock.me", password: PASSWORD }, ip: nextIp() });
    expect(otherIp.statusCode).toBe(200);
  });

  it("несуществующий логин отвечает так же, как неверный пароль", async () => {
    const ip = nextIp();
    const missing = await call(env.app, { url: "/api/v1/auth/login", body: { login: "nobody", password: PASSWORD }, ip });
    const wrong = await call(env.app, { url: "/api/v1/auth/login", body: { login: "roman", password: "wrong pass 1" }, ip });
    expect(missing.statusCode).toBe(401);
    expect(missing.json()).toEqual(wrong.json());
  });
});

describe("запросы с чужих сайтов", () => {
  it("изменяющий запрос с чужим Origin отклоняется, без Origin и со своим — проходит", async () => {
    const body = { login: "roman", password: "wrong pass 1" };
    const evil = await call(env.app, { url: "/api/v1/auth/login", body, origin: "https://evil.example", ip: nextIp() });
    expect(evil.statusCode).toBe(403);
    expect(evil.json().error).toBe("auth.origin");
    const nullOrigin = await call(env.app, { url: "/api/v1/auth/logout", origin: "null", cookie: admin.cookie });
    expect(nullOrigin.statusCode).toBe(403);
    expect((await call(env.app, { method: "GET", url: "/api/v1/me", cookie: admin.cookie })).statusCode).toBe(200);
    expect((await call(env.app, { url: "/api/v1/auth/login", body, origin: null, ip: nextIp() })).statusCode).toBe(401);
    // GET с чужого сайта не меняет данные — его не проверяем
    const read = await call(env.app, { method: "GET", url: "/api/v1/me", cookie: admin.cookie, origin: "https://evil.example" });
    expect(read.statusCode).toBe(200);
  });
});

describe("пароль", () => {
  const register = async (password: string) => {
    const invite = (
      await call(env.app, {
        url: "/api/v1/admin/invites",
        body: { name: "Т", login: `t${Math.random().toString(36).slice(2, 10)}` },
        cookie: admin.cookie,
      })
    ).json();
    return call(env.app, {
      url: "/api/v1/auth/register",
      body: { code: invite.code, login: invite.invite.login, password },
      ip: nextIp(),
    });
  };

  it("правила: от 12 знаков, буквы и цифры, не из утечек", async () => {
    expect((await register("short1")).json().error).toBe("auth.password_short");
    expect((await register("onlyletterspass")).json().error).toBe("auth.password_weak");
    expect((await register("123456789012345")).json().error).toBe("auth.password_weak");
    expect((await register("x".repeat(129) + "1")).json().error).toBe("auth.password_long");
    requested.length = 0;
    const leaked = await register(LEAKED);
    expect(leaked.json()).toMatchObject({ error: "auth.password_leaked" });
    // В сервис уходят только первые 5 знаков SHA-1
    expect(requested).toEqual([`https://api.pwnedpasswords.com/range/${sha1(LEAKED).slice(0, 5)}`]);
    expect((await register("пароль по-русски 2026")).statusCode).toBe(201);
  });

  it("база утечек недоступна — пароль принимается, в журнале предупреждение", async () => {
    hibpMode = "down";
    try {
      expect((await register("another good one 5")).statusCode).toBe(201);
      expect(env.warnings.join()).toContain("недоступна");
    } finally {
      hibpMode = "up";
    }
  });

  it("смена своего пароля: нужен текущий, другие сессии завершаются", async () => {
    const member = await memberSession(env, admin.cookie, "changer");
    const ip = nextIp();
    const second = sessionCookie(
      await call(env.app, { url: "/api/v1/auth/login", body: { login: "changer", password: PASSWORD }, ip }),
    );
    const wrong = await call(env.app, {
      url: "/api/v1/me/password",
      body: { currentPassword: "nope nope 123", password: "brand new pass 9" },
      cookie: member.cookie,
      ip,
    });
    expect(wrong.json().error).toBe("auth.password_wrong");
    const ok = await call(env.app, {
      url: "/api/v1/me/password",
      body: { currentPassword: PASSWORD, password: "brand new pass 9" },
      cookie: member.cookie,
      ip,
    });
    expect(ok.statusCode).toBe(204);
    expect((await call(env.app, { method: "GET", url: "/api/v1/me", cookie: member.cookie })).statusCode).toBe(200);
    expect((await call(env.app, { method: "GET", url: "/api/v1/me", cookie: second })).statusCode).toBe(401);
  });
});

describe("сессия и ответы", () => {
  it("ожидаемый аккаунт ограничивает запросы переписки и выход", async () => {
    const member = await memberSession(env, admin.cookie, "tab.session");
    const session = await call(env.app, { method: "GET", url: "/api/v1/auth/session", cookie: member.cookie });
    const headers = { cookie: `${COOKIE}=${member.cookie}`, "x-evercoin-user": String(admin.user.id) };
    const chat = await env.app.inject({ method: "GET", url: "/api/v1/me/chat", headers });
    expect(chat.statusCode).toBe(401);
    const logout = await env.app.inject({ method: "POST", url: "/api/v1/auth/logout", headers });
    expect(logout.statusCode).toBe(401);
    expect(logout.cookies).toEqual([]);
    headers["x-evercoin-user"] = String(session.json().user.id);
    expect((await env.app.inject({ method: "GET", url: "/api/v1/me/chat", headers })).statusCode).toBe(200);
  });

  it("cookie: httpOnly, SameSite=Lax, на 30 дней; выход завершает сессию", async () => {
    const member = await memberSession(env, admin.cookie, "cookie.user");
    const ip = nextIp();
    const res = await call(env.app, { url: "/api/v1/auth/login", body: { login: "cookie.user", password: PASSWORD }, ip });
    const cookie = res.cookies.find((item) => item.name === COOKIE);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/", maxAge: 30 * 86_400, secure: true });
    expect(res.headers["cache-control"]).toBe("no-store");

    const who = await call(env.app, { method: "GET", url: "/api/v1/auth/session", cookie: member.cookie });
    expect(who.json().user).toMatchObject({ login: "cookie.user", role: "member" });
    const out = await call(env.app, { url: "/api/v1/auth/logout", cookie: member.cookie });
    expect(out.statusCode).toBe(204);
    // Без входа — 200 и user: null, чтобы браузер не писал ошибку в консоль
    const anon = await call(env.app, { method: "GET", url: "/api/v1/auth/session", cookie: member.cookie });
    expect(anon.statusCode).toBe(200);
    expect(anon.json()).toEqual({ user: null });
    expect((await call(env.app, { method: "GET", url: "/api/v1/me", cookie: member.cookie })).statusCode).toBe(401);
    expect((await call(env.app, { url: "/api/v1/auth/logout" })).statusCode).toBe(204);
  });

  it("ошибки одного вида: код, текст и поля", async () => {
    const res = await call(env.app, { url: "/api/v1/auth/login", body: { login: "roman" } });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body).toMatchObject({ error: "common.validation", message: "Неверные данные запроса" });
    expect(body.issues[0].path).toBe("/password");

    const broken = await env.app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { "content-type": "application/json" },
      payload: "{",
    });
    expect(broken.statusCode).toBe(400);
    expect(broken.json().error).toBe("common.validation");

    const missing = await call(env.app, { method: "GET", url: "/api/v1/nothing" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error).toBe("common.not_found");
  });

  it("здоровье: версия и база", async () => {
    const res = await call(env.app, { method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", version: "test", db: "ok" });
  });
});

describe("коды и подписи", () => {
  it("коды без похожих знаков, ввод нормализуется", () => {
    for (let i = 0; i < 200; i += 1) expect(generateCode("invite")).toMatch(/^EVC-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(normalizeCode("invite", " evc-abcd-efgh ")).toBe("EVC-ABCD-EFGH");
    expect(normalizeCode("invite", "abcdefgh")).toBe("EVC-ABCD-EFGH");
    expect(normalizeCode("invite", "RST-ABCD-EFGH")).toBeNull();
    expect(normalizeCode("password_reset", "rst abcd efgh")).toBe("RST-ABCD-EFGH");
    expect(normalizeCode("invite", "EVC-ABCD-EFG0")).toBeNull();
  });

  it("токен с чужим ключом, измененный или просроченный не принимается", () => {
    const keys = deriveKeys(Buffer.alloc(32, 1));
    const other = deriveKeys(Buffer.alloc(32, 2));
    const token = signToken(keys.token, { uid: 1 }, 60);
    expect(verifyToken(keys.token, token)).toMatchObject({ uid: 1 });
    expect(verifyToken(other.token, token)).toBeNull();
    expect(verifyToken(keys.token, `${token.slice(0, -2)}xx`)).toBeNull();
    expect(verifyToken(keys.token, signToken(keys.token, { uid: 1 }, -1))).toBeNull();
    const secret = encrypt(keys.totp, "JBSWY3DPEHPK3PXP");
    expect(secret).toMatch(/^v1:/);
    expect(decrypt(keys.totp, secret)).toBe("JBSWY3DPEHPK3PXP");
    expect(() => decrypt(other.totp, secret)).toThrow();
  });
});
