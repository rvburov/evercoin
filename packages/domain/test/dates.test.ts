// Расчеты дат: следующие даты повтора и «сегодня» в поясе книги.
import { describe, expect, it } from "vitest";
import { addDays, isDate, localNow, weekdayOf } from "../src/dates.js";
import { splitPayment } from "../src/interest.js";
import { dateAfter, nextDates, scheduleAt } from "../src/repeat.js";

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

describe("запланировано", () => {
  const monthly = { unit: "month", every: 1, anchor: "2026-01-31" } as const;

  it("дату отметили — следующая после нее, пропущенные не догоняются; один раз — все", () => {
    expect(dateAfter("2026-01-31", monthly, "2026-02-28", "2026-02-27")).toBe("2026-03-31");
    expect(dateAfter("2026-01-31", monthly, "2026-02-28", "2026-06-10")).toBe("2026-06-30");
    expect(dateAfter("2026-01-31", { ...monthly, until: "2026-03-15" }, "2026-02-28", "2026-03-01")).toBeNull();
    expect(dateAfter("2026-01-31", { unit: "once", every: 1 }, "2026-01-31", "2026-01-01")).toBeNull();
  });

  it("новая дата — новое расписание, «31-го» остается 31-м", () => {
    expect(scheduleAt(monthly, "2026-02-28").anchor).toBe("2026-01-31");
    expect(scheduleAt(monthly, "2026-02-24").anchor).toBe("2026-02-24");
    expect(scheduleAt({ ...monthly, every: 2 }, "2026-02-28").anchor).toBe("2026-02-28");
    expect(scheduleAt({ unit: "week", every: 1, days: [1, 5] }, "2026-11-27").days).toEqual([1, 5]);
    expect(scheduleAt({ unit: "week", every: 1, days: [1, 5] }, "2026-11-28").days).toEqual([6]);
  });

  it("платеж делится на проценты и долг", () => {
    expect(splitPayment(1_200_000, 411_900, 25_000_000)).toEqual({ interest: 411_900, principal: 788_100 });
    expect(splitPayment(100_000, 411_900, 25_000_000)).toEqual({ interest: 100_000, principal: 0 });
    // Последний платеж: долга меньше, чем осталось от платежа
    expect(splitPayment(1_200_000, 10_000, 500_000)).toEqual({ interest: 10_000, principal: 500_000 });
  });
});
