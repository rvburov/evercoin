import { shiftMonth } from "./period.js";

// План статьи: с какого месяца (ГГГГ-ММ) сколько в месяц, месяцы по порядку.
// Действует, пока не начнется следующий. Первый план — и на все месяцы
// до него: статью завели в декабре, а год считается целиком
export interface MonthPlan {
  month: string;
  amount: number;
}

// Первый план больше нуля: нули перед ним — статья, заведенная без плана
const firstPlan = (plans: readonly MonthPlan[]) => plans.find((plan) => plan.amount > 0);

export function planAt(plans: readonly MonthPlan[], month: string): number {
  const first = firstPlan(plans);
  if (!first || month <= first.month) return first?.amount ?? 0;
  for (let index = plans.length - 1; index >= 0; index--) if (plans[index]!.month <= month) return plans[index]!.amount;
  return 0;
}

// План меняется с первого месяца или раньше него: прошлые месяцы держатся
// за первый план, поэтому прежняя сумма остается у месяца перед правкой
export function pastPlan(plans: readonly MonthPlan[], month: string, amount: number): MonthPlan | undefined {
  const first = firstPlan(plans);
  return first && month <= first.month && amount !== first.amount ? { month: shiftMonth(month, -1), amount: first.amount } : undefined;
}

const yearMonths = (year: string) => Array.from({ length: 12 }, (_, index) => shiftMonth(`${year}-01`, index));

// План на год — сумма планов его месяцев, до рубля: год, деленный на 12
// с копейками, складывается обратно в ту же сумму
export function yearPlan(plans: readonly MonthPlan[], year: string): number {
  return Math.round(yearMonths(year).reduce((sum, month) => sum + planAt(plans, month), 0) / 100) * 100;
}

// Одинаков ли план у всех месяцев года
export function evenYear(plans: readonly MonthPlan[], year: string): boolean {
  return new Set(yearMonths(year).map((month) => planAt(plans, month))).size === 1;
}

// Новые планы вместо прежних тех же месяцев, по порядку
const merged = (plans: readonly MonthPlan[], added: (MonthPlan | undefined)[]): MonthPlan[] => {
  const fresh = added.filter((plan) => plan !== undefined);
  const months = new Set(fresh.map((plan) => plan.month));
  return [...plans.filter((plan) => !months.has(plan.month)), ...fresh].sort((a, b) => a.month.localeCompare(b.month));
};

// План на месяц и дальше — до месяца, у которого план уже свой
export function withMonthPlan(plans: readonly MonthPlan[], month: string, amount: number): MonthPlan[] {
  return merged(plans, [pastPlan(plans, month, amount), { month, amount }]);
}

// План на год: поровну на 12 месяцев вместо прежних планов этого года
export function withYearPlan(plans: readonly MonthPlan[], year: string, amount: number): MonthPlan[] {
  const january = { month: `${year}-01`, amount: Math.round(amount / 12) };
  return merged(plans.filter((plan) => plan.month.slice(0, 4) !== year), [pastPlan(plans, january.month, january.amount), january]);
}

// Что изменилось — для сервера: план с месяца, а through — до какого месяца
// включительно убрать прежние планы
export function planSteps(before: readonly MonthPlan[], after: readonly MonthPlan[]): (MonthPlan & { through?: string })[] {
  const kept = new Set(after.map((plan) => plan.month));
  const gone = before.filter((plan) => !kept.has(plan.month)).map((plan) => plan.month);
  const was = new Map(before.map((plan) => [plan.month, plan.amount]));
  return after.flatMap((plan, index) => {
    const next = after[index + 1]?.month;
    const through = gone.filter((month) => month > plan.month && (!next || month < next)).at(-1);
    return was.get(plan.month) === plan.amount && !through ? [] : [{ ...plan, ...(through ? { through } : {}) }];
  });
}
