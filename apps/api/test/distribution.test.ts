import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { distribution } from "../src/distribution.js";
import { release } from "../src/modules/me/updates.js";

test("only intact signed releases become visible after publication, independently of the publisher session", async () => {
  const root = await mkdtemp(join(tmpdir(), "evercoin-dist-"));
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const hash = (data: string) => createHash("sha256").update(data).digest("hex");
  const token = randomBytes(32).toString("hex");
  await writeFile(join(root, "public.pem"), key.publicKey.export({ type: "spki", format: "pem" }));
  await writeFile(join(root, "publisher.sha256"), hash(token));
  const storage = join(root, "storage");
  const visible = new Set<string>();
  const { server, refresh } = await distribution(storage, root, async version => visible.has(version));
  try {
    await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Missing port");
    const url = "http://127.0.0.1:" + addr.port + "/publish/android/";
    const authorization = "Bearer " + token;
    const put = async (patch: number, data = "apk", wrongKey = false) => {
      const version = "0.3." + patch;
      const manifest = Buffer.from(JSON.stringify({
        version, code: 30099 + patch * 100, channel: "stable", package: "org.evercoin.mobile", platform: "android",
        revision: 1, rollout: 100, file: "Evercoin-" + version + "-android.apk", size: 3, sha256: hash("apk"),
      }));
      const signature = sign("sha256", manifest, key.privateKey);
      if (wrongKey) signature[0] ^= 1;
      return (await fetch(url + version, { method: "PUT", body: data, headers: {
        authorization, "x-manifest": manifest.toString("base64"), "x-signature": signature.toString("base64"),
      } })).status;
    };
    expect((await fetch(url + "0.3.0")).status).toBe(403);
    expect((await fetch(url + "0.3.0", { method: "PUT", body: "apk" })).status).toBe(403);
    expect(await put(0, "bad")).toBe(422);
    expect(await put(0, "apk", true)).toBe(422);
    expect(await put(0)).toBe(201);
    expect(await put(0)).toBe(201);
    await refresh();
    await expect(release(storage, "stable")).rejects.toMatchObject({ status: 404 });
    visible.add("0.3.0");
    await refresh();
    const first = await release(storage, "stable");
    expect(first.item.version).toBe("0.3.0");
    expect((await fetch(url + "0.3.0")).status).toBe(403);
    expect(await (await fetch(url + "0.3.0", { headers: { authorization } })).text()).toBe("apk");
    expect(await put(1)).toBe(201);
    await refresh();
    expect((await release(storage, "stable")).item.version).toBe("0.3.0");
    visible.add("0.3.1");
    expect((await fetch(url + "0.3.1", { method: "POST", headers: { authorization } })).status).toBe(200);
    expect((await release(storage, "stable")).item.version).toBe("0.3.1");
    expect(await readFile(first.path, "utf8")).toBe("apk");
    visible.delete("0.3.1");
    await refresh();
    expect((await release(storage, "stable")).item.version).toBe("0.3.1");
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
