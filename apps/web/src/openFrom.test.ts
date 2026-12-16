// Нажатие на уведомление: какой экран и до каких пор оно действует
import { describe, expect, it } from "vitest";
import { savedTarget, targetOf } from "./openFrom";

describe("переход из уведомления", () => {
  it("открывает только известный экран", () => {
    expect(targetOf("assistant")).toBe("assistant");
    for (const value of ["settings", "", null, undefined, 1]) expect(targetOf(value)).toBeNull();
  });

  it("запись service worker действует две минуты", () => {
    const now = 1_000_000;
    expect(savedTarget({ open: "assistant", at: now - 5_000 }, now)).toBe("assistant");
    expect(savedTarget({ open: "assistant", at: now - 3 * 60_000 }, now)).toBeNull();
    // Часы перевели назад или запись чужая
    expect(savedTarget({ open: "assistant", at: now + 60_000 }, now)).toBeNull();
    for (const raw of [null, "assistant", { open: "assistant" }, { open: "feed", at: now }]) expect(savedTarget(raw, now)).toBeNull();
  });
});
