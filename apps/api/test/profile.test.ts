// Имя и логин: свои — в профиле (логин с паролем), участника — у администратора
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditLog } from "../src/db/schema.js";
import { totpCode } from "../src/lib/totp.js";
import { PASSWORD, adminSession, call, memberSession, nextIp, sessionCookie, setup, type TestEnv } from "./helpers.js";

let env: TestEnv;
let admin: Awaited<ReturnType<typeof adminSession>>;
beforeAll(async () => {
  env = await setup();
  admin = await adminSession(env);
});
afterAll(() => env.close());

const patch = (url: string, body: unknown, cookie: string) => call(env.app, { method: "PATCH", url, body, cookie });
const me = (cookie: string) => call(env.app, { method: "GET", url: "/api/v1/me", cookie });

describe("свои имя и логин", () => {
  it("имя — без пароля, логин — только с текущим паролем; сессия остается", async () => {
    const maria = await memberSession(env, admin.cookie, "maria");
    const name = await patch("/api/v1/me/profile", { name: "  Мария   Иванова " }, maria.cookie);
    expect(name.statusCode).toBe(200);
    expect(name.json()).toMatchObject({ name: "Мария Иванова", login: "maria" });

    const noPassword = await patch("/api/v1/me/profile", { login: "masha" }, maria.cookie);
    expect(noPassword.statusCode).toBe(400);
    expect(noPassword.json().error).toBe("auth.password_wrong");
    const wrong = await patch("/api/v1/me/profile", { login: "masha", currentPassword: "не тот пароль 1" }, maria.cookie);
    expect(wrong.json().error).toBe("auth.password_wrong");

    const ok = await patch("/api/v1/me/profile", { login: " Masha ", currentPassword: PASSWORD }, maria.cookie);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ login: "masha", name: "Мария Иванова" });
    // Сессия та же: вход держится на номере аккаунта
    expect((await me(maria.cookie)).json()).toMatchObject({ login: "masha" });

    // Старым логином не войти, новым — да
    const ip = nextIp();
    const old = await call(env.app, { url: "/api/v1/auth/login", body: { login: "maria", password: PASSWORD }, ip });
    expect(old.statusCode).toBe(401);
    const fresh = await call(env.app, { url: "/api/v1/auth/login", body: { login: "masha", password: PASSWORD }, ip });
    expect(fresh.json().status).toBe("ok");

    // Тот же логин — ничего не меняется, пароль не нужен
    expect((await patch("/api/v1/me/profile", { login: "masha" }, maria.cookie)).statusCode).toBe(200);
  });

  it("логин не занят ни аккаунтом, ни приглашением, формат прежний", async () => {
    const olga = await memberSession(env, admin.cookie, "olga");
    const invite = await call(env.app, { url: "/api/v1/admin/invites", body: { name: "Петр", login: "petr" }, cookie: admin.cookie });
    expect(invite.statusCode).toBe(201);
    for (const login of ["roman", "masha", "petr"]) {
      const res = await patch("/api/v1/me/profile", { login, currentPassword: PASSWORD }, olga.cookie);
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("admin.login_taken");
    }
    for (const login of ["ol", "o l g a", "-olga", "x".repeat(33)]) {
      expect((await patch("/api/v1/me/profile", { login, currentPassword: PASSWORD }, olga.cookie)).statusCode).toBe(400);
    }
    expect((await patch("/api/v1/me/profile", { name: "   " }, olga.cookie)).statusCode).toBe(400);
  });

  it("администратор меняет свой логин с паролем; код из приложения работает и дальше", async () => {
    const res = await patch("/api/v1/me/profile", { login: "romanb", name: "Роман Б.", currentPassword: PASSWORD }, admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ login: "romanb", name: "Роман Б.", role: "admin", totpEnabled: true });

    const ip = nextIp();
    const first = await call(env.app, { url: "/api/v1/auth/login", body: { login: "romanb", password: PASSWORD }, ip });
    expect(first.json().status).toBe("totp_required");
    const done = await call(env.app, {
      url: "/api/v1/auth/totp",
      body: { loginToken: first.json().loginToken, code: totpCode(admin.secret, Date.now() + 30_000) },
      ip,
    });
    expect(done.json().status).toBe("ok");
    sessionCookie(done);
  });
});

describe("имя и логин участника у администратора", () => {
  it("меняет имя и логин участника; сессии участника остаются; в журнале — кто и что", async () => {
    const ivan = await memberSession(env, admin.cookie, "ivan");
    const res = await patch(`/api/v1/admin/users/${ivan.user.id}`, { name: "Иван Петров", login: "ivanp" }, admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ login: "ivanp", name: "Иван Петров", role: "member" });
    expect((await me(ivan.cookie)).json()).toMatchObject({ login: "ivanp" });

    const people = (await call(env.app, { method: "GET", url: "/api/v1/admin/people", cookie: admin.cookie })).json();
    expect(people.members.map((item: { login: string }) => item.login)).toContain("ivanp");

    const rows = await env.ctx.db
      .select()
      .from(auditLog)
      .where(sql`${auditLog.action} = 'profile' and ${auditLog.targetUserId} = ${ivan.user.id}`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: admin.user.id,
      details: { name: { from: "Мария", to: "Иван Петров" }, login: { from: "ivan", to: "ivanp" } },
    });
  });

  it("занятый логин — отказ; себя и администратора — не здесь; участнику — запрещено", async () => {
    const lena = await memberSession(env, admin.cookie, "lena");
    const taken = await patch(`/api/v1/admin/users/${lena.user.id}`, { login: "ivanp" }, admin.cookie);
    expect(taken.statusCode).toBe(409);
    const self = await patch(`/api/v1/admin/users/${admin.user.id}`, { name: "Другой" }, admin.cookie);
    expect(self.statusCode).toBe(403);
    expect(self.json().error).toBe("admin.not_member");
    const byMember = await patch(`/api/v1/admin/users/${lena.user.id}`, { name: "Лена" }, lena.cookie);
    expect(byMember.statusCode).toBe(403);
    expect((await patch("/api/v1/admin/users/999999", { name: "Кто-то" }, admin.cookie)).statusCode).toBe(404);
  });
});
