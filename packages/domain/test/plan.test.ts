import { describe, expect, it } from "vitest";
import { monthOfYear, yearPlan } from "../src/index.js";

describe("план в месяц и на год", () => {
  it("год — двенадцать месяцев", () => {
    expect(yearPlan(2_000_000)).toBe(24_000_000);
    expect(yearPlan(0)).toBe(0);
  });

  it("год делится на 12 и складывается обратно в ту же сумму", () => {
    expect(monthOfYear(10_000_000)).toBe(833_333);
    expect(yearPlan(monthOfYear(10_000_000))).toBe(10_000_000);
  });
});
