import { describe, expect, it } from "vitest";
import { evenYear, planAt, planSteps, withMonthPlan, withYearPlan, yearPlan } from "../src/index.js";

const plans = [
  { month: "2026-03", amount: 2_500_000 },
  { month: "2027-04", amount: 833_333 },
];

describe("план по месяцам и на год", () => {
  it("месяц действует до следующего своего, первый — и на месяцы до него", () => {
    expect(planAt(plans, "2026-02")).toBe(2_500_000);
    expect(yearPlan(plans, "2020")).toBe(12 * 2_500_000);
    expect(planAt([], "2026-02")).toBe(0);
    expect(planAt(plans, "2026-12")).toBe(2_500_000);
    expect(planAt(plans, "2028-01")).toBe(833_333);
    const next = withMonthPlan(plans, "2026-11", 3_000_000);
    expect(planAt(next, "2026-10")).toBe(2_500_000);
    expect(planAt(next, "2027-03")).toBe(3_000_000);
    expect(planAt(next, "2027-04")).toBe(833_333);
    expect(yearPlan(next, "2026")).toBe(10 * 2_500_000 + 2 * 3_000_000);
    expect(evenYear(next, "2026")).toBe(false);
  });

  it("год делится на 12 и складывается обратно, соседние годы не меняются", () => {
    const next = withYearPlan(plans, "2026", 10_000_000);
    expect(next).toEqual([
      { month: "2025-12", amount: 2_500_000 },
      { month: "2026-01", amount: 833_333 },
      { month: "2027-04", amount: 833_333 },
    ]);
    expect(planAt(next, "2026-10")).toBe(833_333);
    expect(yearPlan(next, "2026")).toBe(10_000_000);
    expect(evenYear(next, "2026")).toBe(true);
    expect(planAt(next, "2025-12")).toBe(2_500_000);
  });

  it("правка первого месяца и раньше него не меняет прошлые; ноль при создании — еще не план", () => {
    const only = [{ month: "2026-12", amount: 2_000 }];
    expect(withMonthPlan(only, "2026-12", 3_000)).toEqual([{ month: "2026-11", amount: 2_000 }, { month: "2026-12", amount: 3_000 }]);
    const before = withMonthPlan(only, "2026-10", 0);
    expect([planAt(before, "2026-09"), planAt(before, "2026-10"), planAt(before, "2026-11"), planAt(before, "2026-12")]).toEqual([2_000, 0, 0, 2_000]);
    expect(withMonthPlan(only, "2026-12", 2_000)).toEqual(only);
    const late = withMonthPlan([{ month: "2026-12", amount: 0 }], "2027-02", 5_000);
    expect(planAt(late, "2026-06")).toBe(5_000);
  });

  it("шаги для сервера: измененный месяц, у года — до какого месяца убрать прежние", () => {
    expect(planSteps(plans, plans)).toEqual([]);
    expect(planSteps(plans, withMonthPlan(plans, "2026-11", 1))).toEqual([{ month: "2026-11", amount: 1 }]);
    expect(planSteps(plans, withYearPlan(plans, "2026", 1200))).toEqual([
      { month: "2025-12", amount: 2_500_000 },
      { month: "2026-01", amount: 100, through: "2026-03" },
    ]);
    // Январь уже с той же суммой: прежние планы года все равно убираются
    const year = [{ month: "2026-01", amount: 100 }, { month: "2026-05", amount: 700 }];
    expect(planSteps(year, withYearPlan(year, "2026", 1200))).toEqual([{ month: "2026-01", amount: 100, through: "2026-05" }]);
  });
});
