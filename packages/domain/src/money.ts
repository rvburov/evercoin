// Деньги — целые копейки (центы). Больше 999 999 999,99 экраны не вводят
// и не показывают; сервер принимает до Number.MAX_SAFE_INTEGER.
export const MAX_AMOUNT = 99_999_999_999;

// Сумма операции: целая, больше нуля, не больше MAX_AMOUNT
export const isAmount = (cents: number) => Number.isSafeInteger(cents) && cents > 0 && cents <= MAX_AMOUNT;

// Остаток и план: могут быть нулем и меньше нуля
export const isBalance = (cents: number) => Number.isSafeInteger(cents) && Math.abs(cents) <= MAX_AMOUNT;

// Рубли (доллары) в копейки (центы) до копейки; null — сумма неверная
export function toCents(major: number): number | null {
  if (!Number.isFinite(major)) return null;
  const cents = Math.round(major * 100);
  return isAmount(cents) ? cents : null;
}
