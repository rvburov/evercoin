// Раздел «Доступ»: приглашения, регистрация, коды сброса, блокировка, роли.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PASSWORD, adminSession, call, memberSession, nextIp, sessionCookie, setup, type TestEnv } from "./helpers.js";

let env: TestEnv;
let admin: Awaited<ReturnType<typeof adminSession>>;
beforeAll(async () => {
  env = await setup();
  admin = await adminSession(env);
});
afterAll(() => env.close());

const asAdmin = (url: string, body?: unknown, method: "GET" | "POST" | "DELETE" = "POST") =>
  call(env.app, { method, url, body, cookie: admin.cookie });

describe("приглашения и регистрация", () => {
  it("код EVC-XXXX-XXXX показывается один раз и работает один раз", async () => {
    const res = await asAdmin("/api/v1/admin/invites", { name: " Дмитрий  Петров ", login: "Dmitry" });
    expect(res.statusCode).toBe(201);
    const { code, invite } = res.json();
    expect(code).toMatch(/^EVC-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(invite).toMatchObject({ login: "dmitry", name: "Дмитрий Петров" });
    expect(new Date(invite.expiresAt).getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);

    const people = (await asAdmin("/api/v1/admin/people", undefined, "GET")).json();
    expect(people.invites.map((item: { login: string }) => item.login)).toContain("dmitry");
    expect(JSON.stringify(people)).not.toContain(code);

    const ip = nextIp();
    const wrongLogin = await call(env.app, { url: "/api/v1/auth/register", body: { code, login: "olga", password: PASSWORD }, ip });
    expect(wrongLogin.statusCode).toBe(400);
    expect(wrongLogin.json().error).toBe("auth.invite_invalid");

    // Регистр, пробелы и приставка не важны
    const loose = code.toLowerCase().replace("evc-", "").replace("-", " ");
    const ok = await call(env.app, { url: "/api/v1/auth/register", body: { code: loose, login: "dmitry", password: PASSWORD }, ip });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().user).toMatchObject({ login: "dmitry", name: "Дмитрий Петров", role: "member", totpEnabled: false });
    sessionCookie(ok);

    const again = await call(env.app, { url: "/api/v1/auth/register", body: { code, login: "dmitry", password: PASSWORD }, ip });
    expect(again.json().error).toBe("auth.invite_invalid");

    // Участник входит без кода из приложения
    const login = await call(env.app, { url: "/api/v1/auth/login", body: { login: "dmitry", password: PASSWORD }, ip });
    expect(login.json().status).toBe("ok");
    sessionCookie(login);
  });

  it("логин не повторяется: ни у аккаунта, ни у действующего приглашения", async () => {
    expect((await asAdmin("/api/v1/admin/invites", { name: "Р", login: "roman" })).statusCode).toBe(409);
    expect((await asAdmin("/api/v1/admin/invites", { name: "А", login: "anna" })).statusCode).toBe(201);
    const twice = await asAdmin("/api/v1/admin/invites", { name: "А", login: "anna" });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error).toBe("admin.login_taken");
    const bad = await asAdmin("/api/v1/admin/invites", { name: "Х", login: "a b" });
    expect(bad.statusCode).toBe(400);
  });

  it("новый код взамен прежнего, отзыв приглашения", async () => {
    const first = (await asAdmin("/api/v1/admin/invites", { name: "Ольга", login: "olga" })).json();
    const renewed = await asAdmin(`/api/v1/admin/invites/${first.invite.id}/renew`);
    expect(renewed.statusCode).toBe(201);
    const second = renewed.json();
    expect(second.code).not.toBe(first.code);

    const ip = nextIp();
    const old = await call(env.app, { url: "/api/v1/auth/register", body: { code: first.code, login: "olga", password: PASSWORD }, ip });
    expect(old.statusCode).toBe(400);

    expect((await asAdmin(`/api/v1/admin/invites/${second.invite.id}`, undefined, "DELETE")).statusCode).toBe(204);
    const revoked = await call(env.app, { url: "/api/v1/auth/register", body: { code: second.code, login: "olga", password: PASSWORD }, ip });
    expect(revoked.statusCode).toBe(400);
    expect((await asAdmin(`/api/v1/admin/invites/${second.invite.id}`, undefined, "DELETE")).statusCode).toBe(404);
  });
});

describe("роли", () => {
  it("участнику раздел «Доступ» закрыт, без входа — 401", async () => {
    const member = await memberSession(env, admin.cookie, "pavel");
    const res = await call(env.app, { method: "GET", url: "/api/v1/admin/people", cookie: member.cookie });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: "auth.forbidden", message: "Только для администратора" });
    expect((await call(env.app, { method: "GET", url: "/api/v1/admin/people" })).statusCode).toBe(401);
    expect((await call(env.app, { method: "GET", url: "/api/v1/admin/people", cookie: "fake" })).statusCode).toBe(401);
  });

  it("пароль и код администратора из приложения не сбросить", async () => {
    const res = await asAdmin(`/api/v1/admin/users/${admin.user.id}/reset-code`);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("admin.terminal_only");
    expect((await asAdmin(`/api/v1/admin/users/${admin.user.id}/block`)).statusCode).toBe(403);
    expect((await asAdmin("/api/v1/admin/users/99999/reset-code")).statusCode).toBe(404);
  });
});

describe("сброс пароля и блокировка", () => {
  it("код RST-XXXX-XXXX от администратора: новый пароль, сессии завершены", async () => {
    const member = await memberSession(env, admin.cookie, "maria");
    const first = (await asAdmin(`/api/v1/admin/users/${member.user.id}/reset-code`)).json();
    const issued = await asAdmin(`/api/v1/admin/users/${member.user.id}/reset-code`);
    expect(issued.statusCode).toBe(201);
    const { code, expiresAt } = issued.json();
    expect(code).toMatch(/^RST-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(new Date(expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(24 * 3_600_000);

    const ip = nextIp();
    const newPassword = "maria new pass 7";
    // Прежний код перестал работать, чужой логин не подходит
    const stale = await call(env.app, { url: "/api/v1/auth/reset", body: { login: "maria", code: first.code, password: newPassword }, ip });
    expect(stale.json().error).toBe("auth.reset_invalid");
    const other = await call(env.app, { url: "/api/v1/auth/reset", body: { login: "roman", code, password: newPassword }, ip });
    expect(other.statusCode).toBe(400);

    const done = await call(env.app, { url: "/api/v1/auth/reset", body: { login: "maria", code, password: newPassword }, ip });
    expect(done.statusCode).toBe(204);
    expect((await call(env.app, { method: "GET", url: "/api/v1/me", cookie: member.cookie })).statusCode).toBe(401);
    const login = await call(env.app, { url: "/api/v1/auth/login", body: { login: "maria", password: newPassword }, ip });
    expect(login.json().status).toBe("ok");
    const reuse = await call(env.app, { url: "/api/v1/auth/reset", body: { login: "maria", code, password: PASSWORD }, ip: nextIp() });
    expect(reuse.statusCode).toBe(400);
  });

  it("закрытый доступ: сессии завершены, вход запрещен; открытый — снова можно", async () => {
    const member = await memberSession(env, admin.cookie, "igor");
    const blocked = await asAdmin(`/api/v1/admin/users/${member.user.id}/block`);
    expect(blocked.json().status).toBe("blocked");
    expect((await call(env.app, { method: "GET", url: "/api/v1/me", cookie: member.cookie })).statusCode).toBe(401);
    const ip = nextIp();
    const denied = await call(env.app, { url: "/api/v1/auth/login", body: { login: "igor", password: PASSWORD }, ip });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe("auth.blocked");

    expect((await asAdmin(`/api/v1/admin/users/${member.user.id}/unblock`)).json().status).toBe("active");
    const ok = await call(env.app, { url: "/api/v1/auth/login", body: { login: "igor", password: PASSWORD }, ip });
    expect(ok.statusCode).toBe(200);
  });
});
