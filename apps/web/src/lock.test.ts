// Код-пароль: хеш на устройстве, свой у каждого, пауза после неверных кодов.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkPin, clearPin, hasPin, pauseLeft, savePin } from "./lock";

const memory = new Map<string, string>();
beforeEach(() => {
  memory.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  });
});

describe("код-пароль", () => {
  it("хранится хеш, а не цифры; у каждого свой", async () => {
    await savePin("u1", "2468");
    expect(hasPin("u1")).toBe(true);
    expect(hasPin("u2")).toBe(false);
    expect([...memory.values()].join()).not.toContain("2468");
    expect(await checkPin("u1", "2468")).toEqual({ ok: true });
    clearPin("u1");
    expect(hasPin("u1")).toBe(false);
  });

  it("после 5 неверных — пауза 30 с, верный код в паузе не принимается", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T10:00:00Z") });
    await savePin("demo", "1357");
    for (let index = 1; index <= 4; index++)
      expect(await checkPin("demo", "0000")).toEqual({ ok: false, left: 5 - index, pause: 0 });
    expect(await checkPin("demo", "0000")).toMatchObject({ ok: false, pause: 30_000 });
    expect(pauseLeft("demo")).toBe(30_000);
    expect((await checkPin("demo", "1357")).ok).toBe(false);
    vi.advanceTimersByTime(30_001);
    expect(await checkPin("demo", "1357")).toEqual({ ok: true });
    // Счет попыток после верного кода — заново
    expect(await checkPin("demo", "0000")).toMatchObject({ left: 4 });
    vi.useRealTimers();
  });
});
