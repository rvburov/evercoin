import { describe, expect, it } from "vitest";
import { periodParts, splitRange, type Span } from "./period";

const custom = (start: string, end: string): Span => ({
  step: "month",
  anchor: start,
  custom: [start, end],
});
const step = (s: Span["step"], anchor = "2026-11-25"): Span => ({
  step: s,
  anchor,
  custom: null,
});

describe("части периода для статистики", () => {
  it("шаги: год — месяцы, месяц — недели с понедельника, неделя — дни, у дня частей нет", () => {
    expect(periodParts(step("year"))?.unit).toBe("month");
    expect(periodParts(step("year"))?.ranges).toHaveLength(12);
    expect(periodParts(step("month"))).toEqual({
      unit: "week",
      ranges: [
        ["2026-11-01", "2026-11-01"],
        ["2026-11-02", "2026-11-08"],
        ["2026-11-09", "2026-11-15"],
        ["2026-11-16", "2026-11-22"],
        ["2026-11-23", "2026-11-29"],
        ["2026-11-30", "2026-11-30"],
      ],
    });
    const week = periodParts(step("week"));
    expect(week?.unit).toBe("day");
    expect(week?.ranges[0]).toEqual(["2026-11-23", "2026-11-23"]);
    expect(week?.ranges).toHaveLength(7);
    expect(periodParts(step("day"))).toBeNull();
  });

  it("свой период — самые мелкие части, которых не больше 14", () => {
    const days = periodParts(custom("2026-11-10", "2026-11-17"));
    expect(days?.unit).toBe("day");
    expect(days?.ranges).toHaveLength(8);

    // 91 день: 14 недель, крайние обрезаны по краям периода
    const weeks = periodParts(custom("2026-09-01", "2026-11-30"));
    expect(weeks?.unit).toBe("week");
    expect(weeks?.ranges).toHaveLength(14);
    expect(weeks?.ranges[0]).toEqual(["2026-09-01", "2026-09-06"]);
    expect(weeks?.ranges.at(-1)).toEqual(["2026-11-30", "2026-11-30"]);

    const months = periodParts(custom("2025-12-15", "2026-11-30"));
    expect(months?.unit).toBe("month");
    expect(months?.ranges).toHaveLength(12);
    expect(months?.ranges[0]).toEqual(["2025-12-15", "2025-12-31"]);

    const years = periodParts(custom("2020-03-01", "2026-11-30"));
    expect(years?.unit).toBe("year");
    expect(years?.ranges).toHaveLength(7);
    expect(years?.ranges[0]).toEqual(["2020-03-01", "2020-12-31"]);
    expect(years?.ranges.at(-1)).toEqual(["2026-01-01", "2026-11-30"]);
  });

  it("части идут подряд, без пропусков и наложений", () => {
    const parts = splitRange(["2025-12-29", "2026-03-03"], "week")!;
    for (let i = 1; i < parts.length; i++)
      expect(Date.parse(parts[i][0]) - Date.parse(parts[i - 1][1])).toBe(86_400_000);
    expect(parts[0][0]).toBe("2025-12-29");
    expect(parts.at(-1)![1]).toBe("2026-03-03");
    expect(splitRange(["2026-01-01", "2026-12-31"], "day", 14)).toBeNull();
  });
});
