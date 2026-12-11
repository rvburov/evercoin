// Курсы валют: итоги, баланс и планы считаются в основной валюте, суммы
// в других валютах переводятся по курсу. Доход и расход — по курсу дня
// операции, остаток — по курсу дня, на который он посчитан.
// Курс на день — сколько единиц валюты стоит 1 доллар США: так их отдает
// источник, и через доллар считается любая пара.

export interface Rates {
  // Дни по возрастанию; values[i] — курсы дня dates[i]
  dates: readonly string[];
  values: readonly Readonly<Record<string, number>>[];
}

export const NO_RATES: Rates = { dates: [], values: [] };

// Курсы на день: последний известный день не позже date. День раньше
// первого — первый известный курс, без даты — последний
export function ratesOn(rates: Rates, date?: string): Readonly<Record<string, number>> | undefined {
  const { dates, values } = rates;
  if (!dates.length) return undefined;
  if (date === undefined) return values[values.length - 1];
  let low = 0;
  let high = dates.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (dates[middle]! <= date) low = middle + 1;
    else high = middle;
  }
  return values[Math.max(0, low - 1)];
}

// Сумма в другой валюте по курсу дня, до копейки. Курса нет — undefined:
// такую сумму не складываем с остальными
export function convert(amount: number, from: string, to: string, rates: Rates, date?: string): number | undefined {
  if (from === to) return amount;
  const day = ratesOn(rates, date);
  const source = day?.[from];
  const target = day?.[to];
  if (!source || !target) return undefined;
  return Math.round((amount * target) / source);
}

// Сумма в основной валюте серым под суммой в другой: от 100 единиц —
// до целых, как плитки и итоги, меньше — с копейками («6,25 $»)
export function altRound(cents: number): number {
  if (Math.abs(cents) < 10_000) return cents;
  const whole = Math.round(Math.abs(cents) / 100) * 100;
  return cents < 0 ? -whole : whole;
}

// Курсы из строк «день → курсы», в любом порядке
export function ratesFrom(rows: readonly { date: string; values: Readonly<Record<string, number>> }[]): Rates {
  const sorted = [...rows].sort((left, right) => (left.date < right.date ? -1 : left.date > right.date ? 1 : 0));
  return { dates: sorted.map((row) => row.date), values: sorted.map((row) => row.values) };
}
