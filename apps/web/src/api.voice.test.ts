import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ai, bindAccountSession } from "./api";

beforeEach(() => {
  vi.useFakeTimers();
  bindAccountSession({ userId: 1, active: () => true, ended: vi.fn() });
});

afterEach(() => {
  bindAccountSession(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const audio = () => new Blob(["voice"], { type: "audio/webm" });

describe("распознавание голоса", () => {
  it("ограничивает ожидание ответа вместе с чтением тела", async () => {
    let aborted = false;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options: RequestInit) => ({
      ok: true,
      status: 200,
      json: () => new Promise((_resolve, reject) => {
        options.signal!.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("Cancelled", "AbortError"));
        });
      }),
    })));
    const pending = ai.transcribe(audio(), 5);
    const assertion = expect(pending).rejects.toMatchObject({ status: 408, code: "ai.audio_timeout" });
    await vi.advanceTimersByTimeAsync(90_000);
    await assertion;
    expect(aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("отменяет загрузку записи по сигналу экрана", async () => {
    vi.stubGlobal("fetch", vi.fn((_url: string, options: RequestInit) => new Promise((_resolve, reject) => {
      options.signal!.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
    })));
    const stop = new AbortController();
    const pending = ai.transcribe(audio(), 5, stop.signal);
    const assertion = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    stop.abort();
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("после успешного распознавания убирает таймер и обработчик отмены", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ text: "Кофе 250", second: "кофе двести пятьдесят" }));
    vi.stubGlobal("fetch", fetch);
    const stop = new AbortController();
    expect(await ai.transcribe(audio(), 5, stop.signal)).toEqual({ text: "Кофе 250", second: "кофе двести пятьдесят" });
    stop.abort();
    expect(fetch.mock.calls[0]![1].signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
