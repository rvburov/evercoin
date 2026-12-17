import { describe, expect, it } from "vitest";
import { currentSpan, isCurrent, withStep, type Span } from "../src/index.js";

const today = "2026-12-17";
const month = (anchor: string): Span => ({ step: "month", anchor, custom: null });
const custom = (start: string, end: string): Span => ({ step: "week", anchor: start, custom: [start, end] });

describe("возврат на сегодня", () => {
  it("шаг после своего периода — на сегодня, если оно внутри, иначе в начало", () => {
    expect(withStep(custom("2019-01-01", "2026-12-31"), "month", today)).toEqual(month(today));
    expect(withStep(custom("2019-01-01", "2020-12-31"), "month", today)).toEqual(month("2019-01-01"));
    expect(withStep(month("2026-08-15"), "year", today).anchor).toBe("2026-08-15");
  });

  it("«Сегодня» нужно, когда открыт не текущий период: шаг тот же, после своего — месяц", () => {
    expect(isCurrent(month("2026-12-01"), today)).toBe(true);
    expect(isCurrent({ ...month("2026-01-01"), step: "year" }, today)).toBe(true);
    expect(isCurrent(month("2026-11-17"), today)).toBe(false);
    expect(isCurrent(custom("2019-01-01", "2026-12-31"), today)).toBe(false);
    expect(currentSpan({ ...month("2025-03-01"), step: "year" }, today)).toEqual({ step: "year", anchor: today, custom: null });
    expect(currentSpan(custom("2019-01-01", "2026-12-31"), today)).toEqual(month(today));
  });
});
