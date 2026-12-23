import { createHash, createPublicKey, hkdfSync, verify } from "node:crypto";
import { open, readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { signToken, verifyToken } from "../../lib/crypto.js";
import { AppError } from "../../lib/errors.js";
import { errors } from "../schemas.js";
import { currentUser } from "../session.js";

const Channel = z.enum(["stable", "beta"]);
const Params = z.object({ channel: Channel });
const Manifest = z.strictObject({
  platform: z.literal("android"),
  package: z.literal("org.evercoin.mobile"),
  version: z.string().regex(/^(0|[1-9]\d{0,3})\.(0|[1-9]\d?)\.(0|[1-9]\d?)(?:-beta\.([1-9]\d?))?$/),
  code: z.number().int().positive().max(2100000000),
  channel: Channel,
  revision: z.number().int().positive().max(999999999),
  rollout: z.number().int().min(0).max(100),
  file: z.string(),
  size: z.number().int().positive().max(256 * 1024 * 1024),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const disabled = () => new AppError(404, "common.not_found");
const invalid = () => new AppError(503, "common.internal");

async function bounded(path: string, limit: number) {
  const info = await stat(path);
  if (info.size > limit || !info.isFile()) throw invalid();
  return readFile(path);
}

export function validateManifest(manifest: Buffer, signature: Buffer, pem: Buffer, channel: z.infer<typeof Channel>) {
  const publicKey = createPublicKey(pem);
  if (publicKey.asymmetricKeyType !== "rsa" || (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
    !verify("sha256", manifest, publicKey, signature)) throw invalid();
  const item = Manifest.parse(JSON.parse(manifest.toString("utf8")));
  const [version, stage] = item.version.split("-beta.");
  const [major, minor, patch] = version.split(".").map(Number);
  const code = major * 1000000 + minor * 10000 + patch * 100 + Number(stage ?? 99);
  if (code !== item.code || (stage && Number(stage) >= 99)) throw invalid();
  if (channel !== item.channel || (item.version.includes("-beta.") !== (channel === "beta")) ||
    item.file !== "Evercoin-" + item.version + "-android.apk") throw invalid();
  const digest = createHash("sha256").update(manifest).digest("hex");
  return { item, digest };
}

// The signing key never reaches the server. Android verifies the same original bytes.
export async function release(root: string | undefined, channel: z.infer<typeof Channel>) {
  if (!root || !Channel.safeParse(channel).success) throw disabled();
  try {
    const folder = await realpath(join(root, channel));
    const manifest = await bounded(join(folder, "update.json"), 65536);
    const signature = await bounded(join(folder, "update.json.sig"), 1024);
    const { item, digest } = validateManifest(manifest, signature, await bounded(join(root, "public.pem"), 16384), channel);
    return { manifest: manifest.toString("base64"), signature: signature.toString("base64"), item, digest, path: join(folder, item.file) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw disabled();
    throw invalid();
  }
}

export function offset(range: string | undefined, size: number) {
  if (range === undefined) return 0;
  const match = /^bytes=(\d{1,10})-$/.exec(range);
  if (!match || Number(match[1]) >= size) throw new AppError(416, "common.validation");
  return Number(match[1]);
}

// Mounted under /me, whose preHandler authenticates every request including retries.
export const updateRoutes: FastifyPluginAsyncZod = async (app) => {
  const { config } = app.ctx;
  // Reuse a verified immutable file across range requests, at most one per channel.
  const verified = new Map<string, string>();
  const key = Buffer.from(hkdfSync("sha256", config.secretKey, Buffer.alloc(0), "evercoin:android-download", 32));
  app.get("/updates/android/:channel", {
    schema: {
      tags: ["me"], params: Params, summary: "Подписанное обновление Android и билет на 30 минут",
      response: { 200: z.object({ manifest: z.string(), signature: z.string(), ticket: z.string().nullable() }), ...errors },
    },
  }, async (req, reply) => {
    reply.header("cache-control", "private, no-store");
    const { user, sessionId } = currentUser(req);
    const { item, manifest, signature, digest } = await release(config.androidReleases, req.params.channel);
    const ticket = item.rollout ? signToken(key, { uid: user.id, sid: sessionId, digest }, 1800) : null;
    return { manifest, signature, ticket };
  });

  app.get("/updates/android/:channel/package", {
    schema: { tags: ["me"], params: Params, summary: "APK по билету текущей сессии, поддерживает Range с указанного байта",
      headers: z.object({ "x-evercoin-ticket": z.string().min(1).max(1024), range: z.string().optional() }) },
  }, async (req, reply) => {
    const { user, sessionId } = currentUser(req);
    const ticket = verifyToken(key, req.headers["x-evercoin-ticket"]);
    if (ticket?.uid !== user.id || ticket.sid !== sessionId) throw new AppError(403, "auth.forbidden");
    const { item, path, digest } = await release(config.androidReleases, req.params.channel);
    if (!item.rollout || ticket.digest !== digest) throw disabled();
    const range = req.headers.range;
    const start = offset(range, item.size);
    const file = await open(path, "r").catch(() => { throw disabled(); });
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile() || info.size !== BigInt(item.size)) throw invalid();
      const identity = [digest, info.dev, info.ino, info.mtimeNs, info.ctimeNs].join(":");
      if (verified.get(item.channel) !== identity) {
        const hash = createHash("sha256");
        const buffer = Buffer.alloc(128 * 1024);
        for (let position = 0; position < item.size;) {
          const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, item.size - position), position);
          if (!bytesRead) throw invalid();
          hash.update(buffer.subarray(0, bytesRead));
          position += bytesRead;
        }
        if (hash.digest("hex") !== item.sha256) throw invalid();
        verified.set(item.channel, identity);
      }
      reply.header("accept-ranges", "bytes").header("content-length", String(item.size - start))
        .header("cache-control", "private, no-store").header("content-encoding", "identity")
        .header("content-disposition", 'attachment; filename="' + item.file + '"')
        .header("etag", '"' + item.sha256 + '"')
        .type("application/vnd.android.package-archive");
      if (range) reply.code(206).header("content-range", "bytes " + start + "-" + (item.size - 1) + "/" + item.size);
      return reply.send(file.createReadStream({ start, end: item.size - 1 }));
    } catch (error) {
      await file.close();
      throw error;
    }
  });
};
