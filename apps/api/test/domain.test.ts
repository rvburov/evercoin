// Расчеты дат: следующие даты повтора и «сегодня» в поясе книги.
import { describe, expect, it } from "vitest";
import { addDays, isDate, localNow, weekdayOf } from "../src/domain/dates.js";
import { nextDates } from "../src/domain/repeat.js";

describe("даты", () => {
  it("проверка и арифметика", () => {
    expect(isDate("2028-02-29")).toBe(true);
    expect(isDate("2026-02-29")).toBe(false);
    expect(isDate("2026-13-01")).toBe(false);
    expect(isDate("26-01-01")).toBe(false);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(weekdayOf("2026-11-30")).toBe(1);
    expect(weekdayOf("2026-11-29")).toBe(7);
  });

  it("сегодня в поясе книги", () => {
    const now = new Date("2026-11-30T22:30:00Z");
    expect(localNow("Europe/Moscow", now)).toEqual({ date: "2026-12-01", time: "01:30" });
    expect(localNow("America/New_York", now)).toEqual({ date: "2026-11-30", time: "17:30" });
  });
});

describe("следующие даты повтора — как в макете", () => {
  it("каждый месяц: 31-е в коротком месяце — последний день", () => {
    expect(nextDates("2026-01-31", { unit: "month", every: 1, anchor: "2026-01-31" }, 4)).toEqual([
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
      "2026-05-31",
    ]);
  });

  it("каждые 2 дня после даты, до «Повторять до»", () => {
    expect(nextDates("2026-11-25", { unit: "day", every: 2, until: "2026-12-01" }, 10, "2026-11-26")).toEqual([
      "2026-11-27",
      "2026-11-29",
      "2026-12-01",
    ]);
    // Давний повтор: сразу к нужному шагу
    expect(nextDates("2000-01-01", { unit: "day", every: 1 }, 2, "2026-11-30")).toEqual(["2026-12-01", "2026-12-02"]);
  });

  it("по неделям: дни недели, раз в 2 недели", () => {
    // 2026-11-30 — понедельник
    expect(nextDates("2026-11-30", { unit: "week", every: 1, days: [1, 5] }, 4)).toEqual([
      "2026-12-04",
      "2026-12-07",
      "2026-12-11",
      "2026-12-14",
    ]);
    expect(nextDates("2026-11-30", { unit: "week", every: 2, days: [1] }, 2)).toEqual(["2026-12-14", "2026-12-28"]);
  });

  it("раз в год от даты отсчета, 29 февраля", () => {
    expect(nextDates("2028-02-29", { unit: "year", every: 1, anchor: "2028-02-29" }, 2)).toEqual([
      "2029-02-28",
      "2030-02-28",
    ]);
  });
});
