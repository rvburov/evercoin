// Удаление аккаунта: участник — сам по паролю, администратор — участника. Учет уходит целиком
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditLog, books, users } from "../src/db/schema.js";
import { PASSWORD, adminSession, call, memberSession, nextIp, setup, type TestEnv } from "./helpers.js";

let env: TestEnv;
let admin: Awaited<ReturnType<typeof adminSession>>;
beforeAll(async () => {
  env = await setup();
  admin = await adminSession(env);
});
afterAll(() => env.close());

async function withBook(login: string) {
  const member = await memberSession(env, admin.cookie, login);
  const list = await call(env.app, { method: "GET", url: "/api/v1/books", cookie: member.cookie });
  expect(list.statusCode).toBe(200);
  return member;
}

const left = async (userId: number) => ({
  user: (await env.ctx.db.select().from(users).where(eq(users.id, userId))).length,
  books: (await env.ctx.db.select().from(books).where(eq(books.ownerId, userId))).length,
});

describe("удаление аккаунта", () => {
  it("участник удаляет себя: неверный пароль — 400, верный — учет и вход исчезают", async () => {
    const member = await withBook("delete.self");
    expect((await left(member.user.id)).books).toBeGreaterThan(0);

    const wrong = await call(env.app, { method: "DELETE", url: "/api/v1/me", body: { password: "not my password 1" }, cookie: member.cookie, ip: nextIp() });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe("auth.password_wrong");

    const ok = await call(env.app, { method: "DELETE", url: "/api/v1/me", body: { password: PASSWORD }, cookie: member.cookie, ip: nextIp() });
    expect(ok.statusCode).toBe(204);
    expect(String(ok.headers["set-cookie"])).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(await left(member.user.id)).toEqual({ user: 0, books: 0 });
    expect((await call(env.app, { method: "GET", url: "/api/v1/me", cookie: member.cookie })).statusCode).toBe(401);
    const login = await call(env.app, { url: "/api/v1/auth/login", body: { login: "delete.self", password: PASSWORD }, ip: nextIp() });
    expect(login.statusCode).toBe(401);

    const [entry] = await env.ctx.db
      .select()
      .from(auditLog)
      .where(sql`${auditLog.action} = 'account_delete'`);
    expect(entry?.details).toEqual({ login: "delete.self" });
  });

  it("администратор удаляет участника; себя и других администраторов — нет", async () => {
    const member = await withBook("delete.member");
    const asAdmin = (url: string, body?: unknown) => call(env.app, { method: "DELETE", url, body, cookie: admin.cookie });

    expect((await asAdmin(`/api/v1/admin/users/${member.user.id}`)).statusCode).toBe(204);
    expect(await left(member.user.id)).toEqual({ user: 0, books: 0 });
    expect((await call(env.app, { method: "GET", url: "/api/v1/me", cookie: member.cookie })).statusCode).toBe(401);
    expect((await asAdmin(`/api/v1/admin/users/${member.user.id}`)).statusCode).toBe(404);

    const self = await asAdmin(`/api/v1/admin/users/${admin.user.id}`);
    expect(self.statusCode).toBe(403);
    const me = await asAdmin("/api/v1/me", { password: PASSWORD });
    expect(me.statusCode).toBe(403);
    expect(me.json().error).toBe("admin.delete_terminal");
    expect((await left(admin.user.id)).user).toBe(1);
  });

  it("участнику удалять других нельзя", async () => {
    const one = await withBook("delete.one");
    const two = await withBook("delete.two");
    const res = await call(env.app, { method: "DELETE", url: `/api/v1/admin/users/${two.user.id}`, cookie: one.cookie });
    expect(res.statusCode).toBe(403);
    expect((await left(two.user.id)).user).toBe(1);
  });
});
