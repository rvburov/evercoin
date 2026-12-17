// Тексты уведомлений и ответов помощника: суммы до рубля, даты на языке
// человека из его настроек (ru по умолчанию).
export type Lang = "ru" | "en";

const SYMBOLS: Record<string, string> = { RUB: "₽", USD: "$", EUR: "€", GBP: "£", CNY: "¥" };

const GENITIVE = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const NOMINATIVE = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
const ENGLISH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// 1234567 копеек → «12 346 ₽»; со знаком — «+12 346 ₽» и «−12 346 ₽».
// По-английски знак валюты впереди: «$12,346», «−₽500»
export function money(cents: number, currency: string, signed = false, lang: Lang = "ru"): string {
  const whole = new Intl.NumberFormat(lang === "en" ? "en-GB" : "ru-RU").format(Math.round(Math.abs(cents) / 100));
  const sign = signed && cents !== 0 ? (cents > 0 ? "+" : "−") : "";
  const symbol = SYMBOLS[currency];
  if (lang === "en") return symbol ? `${sign}${symbol}${whole}` : `${sign}${whole} ${currency}`;
  return `${sign}${whole} ${symbol ?? currency}`;
}

const parts = (date: string) => ({ day: Number(date.slice(8, 10)), month: Number(date.slice(5, 7)) - 1 });

// «30 ноября», «30 November»
export function dayLabel(date: string, lang: Lang = "ru"): string {
  const { day, month } = parts(date);
  return `${day} ${(lang === "en" ? ENGLISH : GENITIVE)[month]}`;
}

// «24–30 ноября» или «28 ноября – 4 декабря»
export function rangeLabel(from: string, to: string, lang: Lang = "ru"): string {
  const start = parts(from);
  const end = parts(to);
  if (start.month === end.month) return `${start.day}–${end.day} ${(lang === "en" ? ENGLISH : GENITIVE)[end.month]}`;
  return `${dayLabel(from, lang)} – ${dayLabel(to, lang)}`;
}

// «ноябрь» и «ноября»; по-английски оба — «November»
export const monthName = (date: string, lang: Lang = "ru") => (lang === "en" ? ENGLISH : NOMINATIVE)[parts(date).month] ?? "";
export const monthOf = (date: string, lang: Lang = "ru") => (lang === "en" ? ENGLISH : GENITIVE)[parts(date).month] ?? "";

// 1 операция, 2 операции, 5 операций
export function plural(count: number, forms: [string, string, string]): string {
  const tens = count % 100;
  const ones = count % 10;
  const form = tens >= 11 && tens <= 14 ? forms[2] : ones === 1 ? forms[0] : ones >= 2 && ones <= 4 ? forms[1] : forms[2];
  return `${count} ${form}`;
}
// Число со словом на языке: русские три формы, английские две
export const countOf = (count: number, ru: [string, string, string], en: [string, string], lang: Lang) =>
  lang === "en" ? `${count} ${count === 1 ? en[0] : en[1]}` : plural(count, ru);

// Тексты уведомлений
export const PUSH = {
  ru: {
    test: "Уведомления работают",
    totals: (expense: string, income: string, net?: string) =>
      [`расход ${expense}`, `доход ${income}`, ...(net ? [`итог ${net}`] : [])].join(", "),
    remindTitle: "Запишите расходы за сегодня",
    smsTitle: (sender: string) => (sender ? `SMS · ${sender}` : "SMS банка"),
    smsAsked: "Помощник спрашивает: ответьте в переписке",
    smsWaiting: "SMS ждет разбора в переписке помощника",
    remindBody: "Сегодня операций еще не было. Пара минут — и учет точный",
    dayTitle: (day: string) => `Итоги дня, ${day}`,
    weekTitle: (range: string) => `Итоги недели, ${range}`,
    monthTitle: (month: string) => `Итоги ${month}`,
    empty: "Доходов и расходов не было",
    overTitle: (name: string) => `Перерасход: ${name}`,
    overBody: (spent: string, plan: string, month: string) => `Потрачено ${spent} из ${plan} за ${month}`,
    repeatTitle: (name: string) => `Повтор: ${name}`,
    toAccount: (sum: string, name: string) => `${sum} на счет «${name}»`,
    fromAccount: (sum: string, name: string) => `${sum} со счета «${name}»`,
    plannedTitle: (name: string) => `Записано: ${name}`,
    plannedTransfer: "Записано: перевод",
    reminderTitle: (name: string) => `Напоминание: ${name}`,
    today: "сегодня",
    payment: (sum: string) => `платеж ${sum}`,
    depositEnd: (when: string) => `Вклад закончится: ${when}. Откройте вклад и выберите, что сделать с деньгами`,
    askValue: (name: string, sum: string) => `Пора обновить стоимость счета «${name}». Сейчас записано ${sum}. Сколько он стоит?`,
    valueSame: "Не изменилась",
    valueLater: "Напомнить завтра",
    updateValue: "Пора обновить стоимость: впишите, сколько стоят вложения сейчас",
    interestAbout: (sum: string) => `проценты ${sum}`,
    transferTitle: "Повтор: перевод",
    transfer: (sum: string, from: string, to: string) => `${sum}: «${from}» → «${to}»`,
  },
  en: {
    test: "Notifications work",
    totals: (expense: string, income: string, net?: string) =>
      [`spent ${expense}`, `income ${income}`, ...(net ? [`net ${net}`] : [])].join(", "),
    remindTitle: "Record today's expenses",
    smsTitle: (sender: string) => (sender ? `SMS · ${sender}` : "Bank SMS"),
    smsAsked: "The assistant has a question: reply in the chat",
    smsWaiting: "The SMS is waiting in the assistant chat",
    remindBody: "No operations today yet. A couple of minutes keeps your records accurate",
    dayTitle: (day: string) => `Daily summary, ${day}`,
    weekTitle: (range: string) => `Weekly summary, ${range}`,
    monthTitle: (month: string) => `${month} summary`,
    empty: "No income or expenses",
    overTitle: (name: string) => `Over budget: ${name}`,
    overBody: (spent: string, plan: string, month: string) => `Spent ${spent} of ${plan} in ${month}`,
    repeatTitle: (name: string) => `Repeat: ${name}`,
    toAccount: (sum: string, name: string) => `${sum} to “${name}”`,
    fromAccount: (sum: string, name: string) => `${sum} from “${name}”`,
    plannedTitle: (name: string) => `Recorded: ${name}`,
    plannedTransfer: "Recorded: transfer",
    reminderTitle: (name: string) => `Reminder: ${name}`,
    today: "today",
    payment: (sum: string) => `payment ${sum}`,
    depositEnd: (when: string) => `The deposit ends ${when}. Open it and choose what to do with the money`,
    askValue: (name: string, sum: string) => `Time to update the value of “${name}”. It is recorded as ${sum}. What is it worth now?`,
    valueSame: "Not changed",
    valueLater: "Remind me tomorrow",
    updateValue: "Time to update the value: enter what your investments are worth now",
    interestAbout: (sum: string) => `interest ${sum}`,
    transferTitle: "Repeat: transfer",
    transfer: (sum: string, from: string, to: string) => `${sum}: “${from}” → “${to}”`,
  },
} satisfies Record<Lang, unknown>;
