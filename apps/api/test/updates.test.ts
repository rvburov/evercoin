import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { expect, test, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createDb } from "../src/db/client.js";
import { AppError } from "../src/lib/errors.js";
import { updateRoutes } from "../src/modules/me/updates.js";

test("both update endpoints inherit the real session check before accessing files", async () => {
  const config = loadConfig({ DATABASE_URL: "postgres://test@127.0.0.1:1/unused",
    EVERCOIN_SECRET_KEY: "0".repeat(64), LOG_LEVEL: "silent" });
  const { db, pool } = createDb(config.databaseUrl);
  const app = await buildApp({ config, db });
  try {
    const url = "/api/v1/me/updates/android/stable";
    expect((await app.inject(url)).statusCode).toBe(401);
    const denied = await app.inject({ url: url + "/package", headers: { "x-evercoin-ticket": "test" } });
    expect(denied.statusCode).toBe(401);
    expect(pool.totalCount).toBe(0);
  } finally {
    await app.close();
    await pool.end();
  }
});

test("the file is bound to the signed rollout and the requesting session", async () => {
  const root = await mkdtemp(join(tmpdir(), "evercoin-updates-"));
  const dir = join(root, "stable");
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate("ctx", { config: { secretKey: Buffer.alloc(32), androidReleases: root } } as typeof app.ctx);
  app.setErrorHandler((error, _, reply) => reply.code(error instanceof AppError ? error.status : 400).send());
  let sessionId = 7;
  app.addHook("preHandler", async (req) => {
    req.auth = sessionId ? { user: { id: 1 }, sessionId } as typeof req.auth : null;
  });
  app.register(updateRoutes);
  const url = "/updates/android/stable";
  const file = "Evercoin-0.3.0-android.apk";
  const body = Buffer.from("test package");
  async function publish(revision: number, rollout: number, code = 30099) {
    const data = Buffer.from(JSON.stringify({ platform: "android", package: "org.evercoin.mobile",
      version: "0.3.0", code, channel: "stable", revision, rollout, file, size: body.length,
      sha256: createHash("sha256").update(body).digest("hex") }));
    await writeFile(join(dir, "update.json"), data);
    await writeFile(join(dir, "update.json.sig"), sign("sha256", data, keys.privateKey));
  }
  try {
    expect((await app.inject(url)).statusCode).toBe(404);
    await mkdir(dir);
    await writeFile(join(root, "public.pem"), keys.publicKey.export({ type: "spki", format: "pem" }));
    await writeFile(join(dir, file), body);
    await publish(1, 100);
    const proof = await app.inject(url);
    expect(proof.statusCode).toBe(200);
    const ticket: string = proof.json().ticket;
    const get = (range?: string) => app.inject({ url: url + "/package",
      headers: { "x-evercoin-ticket": ticket, ...(range && { range }) } });
    expect((await get()).rawPayload).toEqual(body);
    const partial = await get("bytes=5-");
    expect(partial.statusCode).toBe(206);
    expect(partial.headers["content-range"]).toBe("bytes 5-11/12");
    expect(partial.rawPayload).toEqual(body.subarray(5));
    expect((await get("bytes=12-")).statusCode).toBe(416);
    expect((await get("bytes=-5")).statusCode).toBe(416);
    sessionId = 8;
    expect((await get()).statusCode).toBe(403);
    sessionId = 0;
    expect((await app.inject(url)).statusCode).toBe(401);
    sessionId = 7;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.advanceTimersByTime(1801000);
    expect((await get()).statusCode).toBe(403);
    vi.useRealTimers();
    await writeFile(join(dir, file), Buffer.alloc(body.length));
    expect((await get()).statusCode).toBe(503);
    await writeFile(join(dir, file), "bad");
    expect((await get()).statusCode).toBe(503);
    await publish(2, 50);
    expect((await get()).statusCode).toBe(404);
    await publish(3, 0);
    expect((await app.inject(url)).json().ticket).toBeNull();
    expect((await get()).statusCode).toBe(404);
    await publish(4, 100, 30098);
    expect((await app.inject(url)).statusCode).toBe(503);
    await writeFile(join(dir, "update.json"), "{}");
    expect((await app.inject(url)).statusCode).toBe(503);
  } finally {
    vi.useRealTimers();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
