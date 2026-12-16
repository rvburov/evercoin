import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { AudioError, RATE } from "../src/audio.js";
import { createSpeechServer, AUDIO_LIMIT } from "../src/server.js";
import { needsCheck } from "../src/numbers.js";
import { splitSamples } from "../src/split.js";

describe("длинная запись", () => {
  it("короткая остается целой", () => {
    const samples = new Float32Array(20 * RATE).fill(0.5);
    expect(splitSamples(samples)).toHaveLength(1);
  });

  it("режется в тишине, части не длиннее 28 с, звук не теряется", () => {
    const samples = new Float32Array(70 * RATE).fill(0.5);
    // Паузы на 22-й и 45-й секунде
    for (const at of [22, 45]) samples.fill(0, at * RATE, (at + 0.4) * RATE);
    const parts = splitSamples(samples);
    expect(parts.reduce((sum, part) => sum + part.length, 0)).toBe(samples.length);
    expect(Math.max(...parts.map((part) => part.length))).toBeLessThanOrEqual(28 * RATE);
    const cut = parts[0]!.length / RATE;
    expect(cut).toBeGreaterThan(22);
    expect(cut).toBeLessThan(22.4);
    expect((parts[0]!.length + parts[1]!.length) / RATE).toBeCloseTo(45.1, 0);
  });
});

describe("сервис", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));
  const start = async (options: Parameters<typeof createSpeechServer>[0]) => {
    server = createSpeechServer(options);
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const send = (url: string, body: Uint8Array<ArrayBuffer> = new Uint8Array(1000)) => fetch(`${url}/transcribe`, { method: "POST", body });
  const decode = async () => new Float32Array(RATE);

  it("пока модели загружаются — 503", async () => {
    const url = await start({ decode, recognize: () => null });
    expect((await fetch(`${url}/health`)).status).toBe(503);
    expect((await send(url)).status).toBe(503);
  });

  it("записи идут по одной, лишним — отказ", async () => {
    let running = 0;
    let most = 0;
    const url = await start({
      decode,
      recognize: () => async () => {
        most = Math.max(most, ++running);
        await new Promise((done) => setTimeout(done, 40));
        running -= 1;
        return { text: "Кофе 250", second: "кофе двести пятьдесят" };
      },
    });
    const all = await Promise.all(Array.from({ length: 8 }, () => send(url)));
    expect(most).toBe(1);
    expect(all.filter((res) => res.status === 200)).toHaveLength(6);
    expect(all.filter((res) => res.status === 503)).toHaveLength(2);
    expect(await all.find((res) => res.ok)!.json()).toEqual({ text: "Кофе 250", second: "кофе двести пятьдесят" });
    expect((await send(url)).status).toBe(200);
  });

  it("испорченная и слишком большая запись не останавливают сервис", async () => {
    let broken = true;
    const url = await start({
      decode: async () => {
        if (broken) throw new AudioError("unreadable");
        return new Float32Array(RATE);
      },
      recognize: () => async () => ({ text: "Такси 300" }),
    });
    expect((await send(url)).status).toBe(422);
    expect((await send(url, new Uint8Array(AUDIO_LIMIT + 1))).status).toBe(413);
    broken = false;
    expect(await (await send(url)).json()).toEqual({ text: "Такси 300" });
  });
});

describe("вторая модель", () => {
  it("нужна только русской фразе с числом", () => {
    for (const text of ["Такси 300", "Перевел полторы тысячи", "Кофе двести", "Зарплата сто двадцать тысяч"]) expect(needsCheck(text)).toBe(true);
    for (const text of ["Сколько ушло на семью в пятницу?", "Пятерочка", "Открой дверь", "Coffee 350"]) expect(needsCheck(text)).toBe(false);
  });
});
