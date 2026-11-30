// Администратор: создание командой, первый вход с QR-кодом, код при каждом входе,
// повтор кода, сброс пароля и кода командой на сервере.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { runCli, type Io } from "../src/cli.js";
import { totpCode } from "../src/lib/totp.js";
import { PASSWORD, call, nextIp, sessionCookie, setup, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeAll(async () => {
  env = await setup();
});
afterAll(() => env.close());
afterEach(() => {
  vi.useRealTimers();
});

function fakeIo(stdin = ""): Io & { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    lines,
    errors,
    readPassword: async () => PASSWORD,
    readStdin: async () => stdin,
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
  };
}

// Время стоит на начале 30-секундного шага: коды предсказуемы
function freezeAtStep(offsetSteps = 0) {
  const start = (Math.floor(Date.now() / 30_000) + 1 + offsetSteps) * 30_000 + 1_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  return (steps: number) => vi.setSystemTime(start + steps * 30_000);
}

describe("администратор", () => {
  const login = (ip: string, password = PASSWORD) =>
    call(env.app, { url: "/api/v1/auth/login", body: { login: "Roman", password }, ip });

  it("создается командой на сервере", async () => {
    const io = fakeIo(`${PASSWORD}\n`);
    const code = await runCli(env.ctx, ["create-admin", "--login", "roman", "--name", "Роман", "--password-stdin"], io);
    expect(io.errors).toEqual([]);
    expect(code).toBe(0);
    expect(io.lines.join("\n")).toContain("Администратор roman создан");

    const again = fakeIo(`${PASSWORD}\n`);
    expect(await runCli(env.ctx, ["create-admin", "--login", "roman", "--name", "Еще", "--password-stdin"], again)).toBe(1);
    expect(again.errors.join()).toContain("Такой логин уже есть");
  });

  it("слабый пароль из терминала не принимается", async () => {
    const io = fakeIo("short1\n");
    expect(await runCli(env.ctx, ["create-admin", "--login", "boss", "--name", "Б", "--password-stdin"], io)).toBe(1);
    expect(io.errors.join()).toContain("короче 12");
  });

  let secret = "";

  it("первый вход: пароль, QR-код, первый код включает защиту", async () => {
    const setTime = freezeAtStep();
    const ip = nextIp();
    const first = await login(ip);
    expect(first.statusCode).toBe(200);
    const body = first.json();
    expect(body.status).toBe("totp_setup_required");
    expect(body.user).toBeUndefined();
    expect(first.cookies).toHaveLength(0);

    const qr = await call(env.app, { url: "/api/v1/auth/totp/setup", body: { loginToken: body.loginToken }, ip });
    expect(qr.statusCode).toBe(200);
    const setupBody = qr.json();
    secret = setupBody.secret;
    expect(setupBody.uri).toMatch(/^otpauth:\/\/totp\/Evercoin:roman\?/);
    expect(setupBody.qrSvg).toContain("<svg");

    const wrong = await call(env.app, {
      url: "/api/v1/auth/totp/enable",
      body: { loginToken: body.loginToken, code: "000000" === totpCode(secret) ? "111111" : "000000" },
      ip,
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error).toBe("auth.totp_invalid");

    const ok = await call(env.app, {
      url: "/api/v1/auth/totp/enable",
      body: { loginToken: body.loginToken, code: totpCode(secret) },
      ip,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user).toMatchObject({ login: "roman", role: "admin", totpEnabled: true });
    const cookie = sessionCookie(ok);
    const me = await call(env.app, { method: "GET", url: "/api/v1/me", cookie });
    expect(me.json()).toMatchObject({ login: "roman", name: "Роман" });

    // Старый токен настройки больше не меняет секрет
    const stale = await call(env.app, { url: "/api/v1/auth/totp/setup", body: { loginToken: body.loginToken }, ip });
    expect(stale.statusCode).toBe(401);

    // Следующий вход: код нужен каждый раз, один и тот же код второй раз не проходит
    setTime(1);
    const second = await login(ip);
    expect(second.json().status).toBe("totp_required");
    const { loginToken } = second.json();
    const code = totpCode(secret);
    const confirmed = await call(env.app, { url: "/api/v1/auth/totp", body: { loginToken, code }, ip });
    expect(confirmed.statusCode).toBe(200);
    const replay = await call(env.app, { url: "/api/v1/auth/totp", body: { loginToken, code }, ip });
    expect(replay.statusCode).toBe(401);

    setTime(2);
    const third = await call(env.app, { url: "/api/v1/auth/totp", body: { loginToken, code: totpCode(secret) }, ip });
    expect(third.statusCode).toBe(200);
  });

  it("токен шага 2 живет 5 минут", async () => {
    const setTime = freezeAtStep(10);
    const ip = nextIp();
    const { loginToken } = (await login(ip)).json();
    setTime(11);
    const late = await call(env.app, { url: "/api/v1/auth/totp", body: { loginToken, code: totpCode(secret) }, ip });
    expect(late.statusCode).toBe(401);
    expect(late.json().error).toBe("auth.login_token_invalid");
  });

  it("без кода из приложения сессии нет", async () => {
    const ip = nextIp();
    const res = await login(ip);
    expect(res.cookies).toHaveLength(0);
    const me = await call(env.app, { method: "GET", url: "/api/v1/me", ip });
    expect(me.statusCode).toBe(401);
  });

  it("reset-2fa: при следующем входе снова QR-код, сессии завершены", async () => {
    const setTime = freezeAtStep(20);
    const ip = nextIp();
    const { loginToken } = (await login(ip)).json();
    const cookie = sessionCookie(
      await call(env.app, { url: "/api/v1/auth/totp", body: { loginToken, code: totpCode(secret) }, ip }),
    );
    const io = fakeIo();
    expect(await runCli(env.ctx, ["reset-2fa", "--login", "roman"], io)).toBe(0);
    expect((await call(env.app, { method: "GET", url: "/api/v1/me", cookie })).statusCode).toBe(401);

    setTime(21);
    const res = await login(ip);
    expect(res.json().status).toBe("totp_setup_required");
    // Прежний токен шага 2 после сброса не подходит
    const old = await call(env.app, { url: "/api/v1/auth/totp", body: { loginToken, code: totpCode(secret) }, ip });
    expect(old.statusCode).toBe(401);
  });

  it("reset-password: новый пароль, прежний и прежние сессии не работают", async () => {
    const io = fakeIo("new password 2027\n");
    expect(await runCli(env.ctx, ["reset-password", "--login", "roman", "--password-stdin"], io)).toBe(0);
    const ip = nextIp();
    expect((await login(ip)).statusCode).toBe(401);
    const fresh = await login(ip, "new password 2027");
    expect(fresh.statusCode).toBe(200);
  });

  it("users: список аккаунтов", async () => {
    const io = fakeIo();
    expect(await runCli(env.ctx, ["users"], io)).toBe(0);
    expect(io.lines.join("\n")).toMatch(/roman\s+Роман\s+\(администратор, QR-код еще не отсканирован\)/);
    const unknown = fakeIo();
    expect(await runCli(env.ctx, ["drop-all"], unknown)).toBe(1);
    expect(await runCli(env.ctx, ["reset-2fa", "--login", "nobody"], fakeIo())).toBe(1);
  });
});
