// Числа, даты и строки объектов в ответах помощника — одни на все карточки
// (docs/ASSISTANT.md, «Стандарт ответа»): сумма с валютой счета, дата
// «3 декабря», счет — тип, ставка и остаток, статья — потрачено из плана,
// повтор — как часто и когда следующий
import { altRound, type LoanView } from "@evercoin/domain";
import type { Item, RepeatRule } from "../../db/schema.js";
import type { Lang } from "../push/format.js";
import type { CardRow } from "./card.js";

const SYMBOLS: Record<string, string> = { RUB: "₽", USD: "$", EUR: "€", GBP: "£", CNY: "¥" };

// 500000 → «5 000 ₽», 35050 → «350,50 ₽»; по-английски «₽5,000», «$350.50»
export function cash(cents: number, currency = "RUB", lang: Lang = "ru"): string {
  const abs = Math.abs(cents);
  const whole = new Intl.NumberFormat(lang === "en" ? "en-GB" : "ru-RU").format(Math.floor(abs / 100));
  const rest = abs % 100;
  const number = `${whole}${rest ? `${lang === "en" ? "." : ","}${String(rest).padStart(2, "0")}` : ""}`;
  const symbol = SYMBOLS[currency];
  if (lang === "en") return symbol ? `${symbol}${number}` : `${number} ${currency}`;
  // Знак валюты не отрывается от числа: неразрывный пробел
  return `${number} ${symbol ?? currency}`;
}

// Остаток или итог со знаком: «−48 000 ₽»
export const signed = (cents: number, currency: string, lang: Lang) => `${cents < 0 ? "−" : ""}${cash(cents, currency, lang)}`;

export function plural(count: number, forms: [string, string, string]): string {
  const tens = count % 100;
  const ones = count % 10;
  return tens >= 11 && tens <= 14 ? forms[2] : ones === 1 ? forms[0] : ones >= 2 && ones <= 4 ? forms[1] : forms[2];
}

// Что нужно для дат: язык и сегодня книги
export interface Fmt {
  lang: Lang;
  today: string;
}

// Дата на карточке: «3 декабря», другого года — «3 декабря 2025»
export const dayText = (fmt: Fmt, date: string) =>
  new Intl.DateTimeFormat(fmt.lang === "en" ? "en-GB" : "ru-RU", {
    day: "numeric",
    month: "long",
    ...(date.slice(0, 4) !== fmt.today.slice(0, 4) ? { year: "numeric" as const } : {}),
    timeZone: "UTC",
  })
    .format(new Date(`${date}T00:00:00Z`))
    .replace(" г.", "");

// Ставка в сотых долях процента: 2590 → «25,9%»
export const rateText = (lang: Lang, rate: number) =>
  `${new Intl.NumberFormat(lang === "en" ? "en-GB" : "ru-RU", { maximumFractionDigits: 2 }).format(rate / 100)}%`;

const SAY = {
  ru: {
    types: { cash: "Наличные", current: "Текущий счет", deposit: "Депозитный", investment: "Вложения", loan: "Кредит" },
    typeNames: {
      cash: "Наличные",
      current: "Текущий счет",
      deposit: "Депозитный счет",
      investment: "Финансовые вложения",
      loan: "Кредиты и займы",
    },
    views: {
      "bank-loan": "Кредит в банке", "credit-card": "Кредитная карта", "org-loan": "Займ у организации", "person-loan": "Займ у человека",
      "org-lent": "Займ организации", "person-lent": "Займ человеку", debts: "Долги",
    },
    limit: (sum: string) => `лимит ${sum}`,
    day: (day: number) => `${day}-го`,
    until: (date: string) => `до ${date}`,
    archived: "в архиве",
    outside: "вне баланса",
    of: (spent: string, plan: string) => `${spent} из ${plan}`,
    next: (date: string) => `след. ${date}`,
    ended: "закончился",
    weekdays: ["пн", "вт", "ср", "чт", "пт", "сб", "вс"],
    remind: "напоминание",
    every: (unit: RepeatRule["unit"], n: number) =>
      unit === "once"
        ? "один раз"
        : n === 1
        ? { day: "каждый день", week: "каждую неделю", month: "каждый месяц", year: "каждый год" }[unit]
        : `${plural(n, ["каждый", "каждые", "каждые"])} ${n} ${
            {
              day: plural(n, ["день", "дня", "дней"]),
              week: plural(n, ["неделю", "недели", "недель"]),
              month: plural(n, ["месяц", "месяца", "месяцев"]),
              year: plural(n, ["год", "года", "лет"]),
            }[unit]
          }`,
  },
  en: {
    types: { cash: "Cash", current: "Current account", deposit: "Deposit", investment: "Investments", loan: "Loan" },
    typeNames: {
      cash: "Cash",
      current: "Current account",
      deposit: "Deposit account",
      investment: "Investments",
      loan: "Loans",
    },
    views: {
      "bank-loan": "Bank loan", "credit-card": "Credit card", "org-loan": "Loan from a company", "person-loan": "Loan from a person",
      "org-lent": "Lent to a company", "person-lent": "Lent to a person", debts: "Debts",
    },
    limit: (sum: string) => `limit ${sum}`,
    day: (day: number) => `on the ${day}${day % 10 === 1 && day !== 11 ? "st" : day % 10 === 2 && day !== 12 ? "nd" : day % 10 === 3 && day !== 13 ? "rd" : "th"}`,
    until: (date: string) => `until ${date}`,
    archived: "archived",
    outside: "not in balance",
    of: (spent: string, plan: string) => `${spent} of ${plan}`,
    next: (date: string) => `next ${date}`,
    ended: "ended",
    weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    remind: "reminder",
    every: (unit: RepeatRule["unit"], n: number) => unit === "once" ? "once" : (n === 1 ? `every ${unit}` : `every ${n} ${unit}s`),
  },
};

export type AccountType = NonNullable<Item["accountType"]>;
export const ACCOUNT_TYPES: AccountType[] = ["cash", "current", "deposit", "investment", "loan"];
// Значок типа счета — как в карточке счета (apps/web/src/data.ts ACCOUNT_TYPES)
export const TYPE_ICONS: Record<AccountType, string> = { cash: "wallet", current: "card", deposit: "piggy", investment: "chart", loan: "bank" };
export const typeName = (lang: Lang, type: AccountType, short = false) => (short ? SAY[lang].types : SAY[lang].typeNames)[type];

// Виды кредитов и займов — как в карточке счета (shared/strings, acc.view)
export const VIEW_ICONS: Record<LoanView, string> = {
  "bank-loan": "bank", "credit-card": "card", "org-loan": "building", "person-loan": "person", "org-lent": "building", "person-lent": "person", debts: "notebook",
};
export const viewName = (lang: Lang, view: LoanView) => SAY[lang].views[view];

// Счет мелко: «Кредит · 25,9% · 25-го», «Депозитный · 16% · до 1 марта»,
// другая валюта — ее код, «вне баланса», архив
export function accountSub(fmt: Fmt, item: Item, main: string): string {
  const say = SAY[fmt.lang];
  if (item.archived) return say.archived;
  const type = item.accountType ?? "current";
  const { view, limit, who } = item.terms ?? {};
  const parts: string[] = [view && type === "loan" ? (view === "bank-loan" ? say.types.loan : say.views[view]) : say.types[type]];
  if (who) parts.push(who);
  if (limit) parts.push(say.limit(cash(limit, item.currency ?? "RUB", fmt.lang)));
  if (item.interestRate) {
    parts.push(rateText(fmt.lang, item.interestRate));
    if (type === "loan" && item.interestDay) parts.push(say.day(item.interestDay));
    else if (item.interestUntil) parts.push(say.until(dayText(fmt, item.interestUntil)));
  }
  if (item.currency && item.currency !== main) parts.push(item.currency);
  if (!item.included) parts.push(say.outside);
  return parts.join(" · ");
}

// Счет строкой: круг, название, что это, справа остаток (долг — минусом)
// Счет в другой валюте: под остатком серым — он же в основной (inMain)
export function accountRow(fmt: Fmt, item: Item, balance: number, main: string, inMain?: number): CardRow {
  const own = item.currency ?? "RUB";
  return {
    item: item.id,
    name: item.name,
    sub: accountSub(fmt, item, main),
    sum: signed(balance, own, fmt.lang),
    ...(own !== main && inMain !== undefined ? { alt: signed(altRound(inMain), main, fmt.lang) } : {}),
    ...(balance < 0 ? { tone: "minus" as const } : {}),
    ...(item.archived ? { muted: true } : {}),
  };
}

// Статья с планом: «21 400 из 25 000 ₽», справа процент, полоса — доля плана
export function planRow(fmt: Fmt, item: Item, spent: number, plan: number): CardRow {
  const share = plan ? spent / plan : 0;
  const over = item.kind === "expense" && spent > plan;
  return {
    item: item.id,
    name: item.name,
    sub: SAY[fmt.lang].of(cash(spent, "RUB", fmt.lang).replace(/\s₽$/, ""), cash(plan, "RUB", fmt.lang)),
    sum: `${Math.round(share * 100)}%`,
    ...(over ? { tone: "minus" as const, over: true } : {}),
    bar: Math.min(1, Math.round(share * 1000) / 1000),
  };
}

// Как часто: «каждый месяц, 5-го», «каждую неделю, пн, ср», «каждый год, 5 марта»
export function everyText(fmt: Fmt, rule: Pick<RepeatRule, "unit" | "every" | "days" | "anchor" | "startDate">): string {
  const say = SAY[fmt.lang];
  const base = say.every(rule.unit, rule.every);
  const anchor = rule.anchor ?? rule.startDate;
  if (rule.unit === "week" && rule.days?.length) return `${base}, ${rule.days.map((day) => say.weekdays[day - 1]).join(", ")}`;
  if (rule.unit === "month") return `${base}, ${say.day(Number(anchor.slice(8, 10)))}`;
  if (rule.unit === "year") return `${base}, ${dayText({ ...fmt, today: anchor }, anchor)}`;
  return base;
}

// Повтор мелко: как часто и когда следующий
export const repeatSub = (fmt: Fmt, rule: RepeatRule) =>
  `${rule.mode === "reminder" ? `${SAY[fmt.lang].remind} · ` : ""}${everyText(fmt, rule)} · ${rule.nextDate ? SAY[fmt.lang].next(dayText(fmt, rule.nextDate)) : SAY[fmt.lang].ended}`;
