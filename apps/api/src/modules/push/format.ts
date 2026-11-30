// Тексты уведомлений: суммы до рубля, даты по-русски.
const SYMBOLS: Record<string, string> = { RUB: "₽", USD: "$", EUR: "€", GBP: "£", CNY: "¥" };

const GENITIVE = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const NOMINATIVE = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];

// 1234567 копеек → «12 346 ₽»; со знаком — «+12 346 ₽» и «−12 346 ₽»
export function money(cents: number, currency: string, signed = false): string {
  const whole = new Intl.NumberFormat("ru-RU").format(Math.round(Math.abs(cents) / 100));
  const sign = signed && cents !== 0 ? (cents > 0 ? "+" : "−") : "";
  return `${sign}${whole} ${SYMBOLS[currency] ?? currency}`;
}

const parts = (date: string) => ({ day: Number(date.slice(8, 10)), month: Number(date.slice(5, 7)) - 1 });

// «30 ноября»
export function dayLabel(date: string): string {
  const { day, month } = parts(date);
  return `${day} ${GENITIVE[month]}`;
}

// «24–30 ноября» или «28 ноября – 4 декабря»
export function rangeLabel(from: string, to: string): string {
  const start = parts(from);
  const end = parts(to);
  if (start.month === end.month) return `${start.day}–${end.day} ${GENITIVE[end.month]}`;
  return `${dayLabel(from)} – ${dayLabel(to)}`;
}

// «ноябрь», «ноября»
export const monthName = (date: string) => NOMINATIVE[parts(date).month] ?? "";
export const monthOf = (date: string) => GENITIVE[parts(date).month] ?? "";

// 1 операция, 2 операции, 5 операций
export function plural(count: number, forms: [string, string, string]): string {
  const tens = count % 100;
  const ones = count % 10;
  const form = tens >= 11 && tens <= 14 ? forms[2] : ones === 1 ? forms[0] : ones >= 2 && ones <= 4 ? forms[1] : forms[2];
  return `${count} ${form}`;
}
