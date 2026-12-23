// Изолированный приемник релизов. У этого процесса нет подключения к базе,
// сессий пользователей и закрытых ключей. Только API раздает APK участникам.
import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { release, validateManifest } from "./modules/me/updates.js";

type Channel = "stable" | "beta";
const channelOf = (version: string): Channel => version.includes("-beta.") ? "beta" : "stable";
const versionPattern = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d?)\.(0|[1-9]\d?)(-beta\.[1-9]\d?)?$/;
const hash = (data: string) => createHash("sha256").update(data).digest();

async function published(version: string, manifest: Buffer) {
  const url = "https://github.com/rvburov/evercoin/releases/download/mobile-v" + version + "/update.json";
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404) return false;
    throw new Error("Release check failed");
  }
  const bytes = await response.bytes();
  return manifest.equals(bytes);
}

export async function distribution(root: string, trust: string, isPublished = published) {
  const pem = await readFile(join(trust, "public.pem"));
  const token = Buffer.from((await readFile(join(trust, "publisher.sha256"), "utf8")).trim(), "hex");
  if (token.length !== 32) throw new Error("Invalid publisher fingerprint");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "public.pem.new"), pem);
  await rename(join(root, "public.pem.new"), join(root, "public.pem"));
  // Старые версии остаются для проверки предыдущей подписи при следующей сборке.
  const folder = (version: string) => join(root, "v" + version);
  async function metadata(dir: string, channel: Channel) {
    const manifest = await readFile(join(dir, "update.json"));
    const signature = await readFile(join(dir, "update.json.sig"));
    return { ...validateManifest(manifest, signature, pem, channel), manifest };
  }

  async function stage(req: IncomingMessage, version: string) {
    const manifest = Buffer.from(String(req.headers["x-manifest"] ?? ""), "base64");
    const signature = Buffer.from(String(req.headers["x-signature"] ?? ""), "base64");
    const { item } = validateManifest(manifest, signature, pem, channelOf(version));
    if (item.version !== version || manifest.length > 65536 || signature.length > 1024 ||
        req.headers["content-length"] !== String(item.size)) return 400;
    const dir = await mkdtemp(join(root, ".stage-"));
    try {
      const checksum = createHash("sha256");
      await pipeline(req, async function* (source) {
        for await (const chunk of source) {
          checksum.update(chunk);
          yield chunk;
        }
      }, createWriteStream(join(dir, item.file), { flags: "wx" }));
      if (checksum.digest("hex") !== item.sha256) return 422;
      await writeFile(join(dir, "update.json"), manifest);
      await writeFile(join(dir, "update.json.sig"), signature);
      try {
        await rename(dir, folder(version));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw error;
        const old = await metadata(folder(version), item.channel);
        if (old.item.sha256 !== item.sha256 || !old.manifest.equals(manifest)) return 409;
      }
      return 201;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  let polling = false;
  async function refresh() {
    if (polling) return;
    polling = true;
    try {
      const versions = (await readdir(root)).filter(n => n.startsWith("v") && versionPattern.test(n.slice(1)));
      for (const channel of ["stable", "beta"] as const) {
        const active = await stat(join(root, channel)).then(() => release(root, channel), (err) => {
          if (err.code !== "ENOENT") throw err;
          return undefined;
        });
        const candidates = [];
        for (const name of versions) {
          const version = name.slice(1);
          if (channelOf(version) !== channel) continue;
          const next = await metadata(folder(version), channel);
          if (next.item.version === version && next.item.code > (active?.item.code ?? 0)) candidates.push(next);
        }
        for (const { item, manifest } of candidates.sort((a, b) => b.item.code - a.item.code)) {
          // Черновик недоступен без токена GitHub. Сравниваем именно подписанные байты.
          if (!await isPublished(item.version, manifest)) continue;
          const file = join(folder(item.version), item.file);
          const checksum = createHash("sha256");
          for await (const chunk of createReadStream(file)) checksum.update(chunk);
          if (checksum.digest("hex") !== item.sha256) throw new Error("Corrupt APK");
          const pointer = join(root, "." + channel + ".new");
          await rm(pointer, { force: true });
          await symlink("v" + item.version, pointer);
          await rename(pointer, join(root, channel));
          console.info("Activated", channel, item.version);
          break;
        }
      }
    } finally {
      polling = false;
    }
  }

  let writing = false;
  const server = createServer({ requestTimeout: 180000 }, async (req, res) => {
    res.setHeader("cache-control", "no-store");
    const end = (code: number) => { res.writeHead(code); res.end(); };
    if (req.url === "/health" && req.method === "GET") return end(200);
    const prefix = "/publish/android/";
    const version = req.url?.slice(prefix.length) ?? "";
    const bearer = req.headers.authorization ?? "";
    if (!req.url?.startsWith(prefix) || !versionPattern.test(version) ||
        !/^Bearer [a-f0-9]{64}$/.test(bearer) || !timingSafeEqual(hash(bearer.slice(7)), token)) return end(403);
    try {
      if (req.method === "PUT") {
        if (writing) return end(409);
        writing = true;
        try { return end(await stage(req, version)); } finally { writing = false; }
      }
      if (req.method === "GET") {
        const { item } = await metadata(folder(version), channelOf(version));
        res.setHeader("content-type", "application/octet-stream");
        res.setHeader("content-length", item.size);
        await pipeline(createReadStream(join(folder(version), item.file)), res);
        return;
      }
      if (req.method === "POST") {
        await refresh();
        const current = await release(root, channelOf(version));
        return end(current.item.version === version ? 200 : 409);
      }
      end(405);
    } catch {
      if (!res.headersSent) end(422);
      else res.destroy();
    }
  });
  return { server, refresh };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { server, refresh } = await distribution("/app/releases", "/app/trust");
  const poll = () => { void refresh().catch(() => console.error("Android release check failed, keeping previous release")); };
  server.listen(3101, "0.0.0.0", poll);
  setInterval(poll, 300000).unref();
}
