// Шаблоны главного экрана — те же пять наборов, что в макете (apps/web/src/Settings.tsx).
// Клиенты берут их отсюда: GET /api/v1/templates.
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import { items, type Item } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { getSettings } from "../me/settings.js";
import { bumpRev, type BookAccess } from "./books.js";
import { hasInterest, listItems, systemOf, usedItemIds } from "./items.js";

export type TemplateItem = [name: string, icon: string];

export interface Template {
  id: string;
  name: string;
  hint: string;
  income: TemplateItem[];
  account: TemplateItem[];
  expense: TemplateItem[];
}

export const TEMPLATES: Template[] = [
  {
    id: "base",
    name: "Базовый",
    hint: "Самое нужное, чтобы начать",
    income: [
      ["Зарплата", "money"],
      ["Другие доходы", "coins"],
    ],
    account: [
      ["Карта", "card"],
      ["Наличные", "wallet"],
    ],
    expense: [
      ["Продукты", "cart"],
      ["Кафе", "cafe"],
      ["Транспорт", "transit"],
      ["Дом и ЖКХ", "home"],
      ["Связь", "phone"],
      ["Другое", "star"],
    ],
  },
  {
    id: "family",
    name: "Семья",
    hint: "Дети, дом, машина и общие покупки",
    income: [
      ["Зарплата", "money"],
      ["Вторая зарплата", "work"],
      ["Пособия", "baby"],
    ],
    account: [
      ["Общая карта", "card"],
      ["Своя карта", "card"],
      ["Наличные", "wallet"],
      ["Накопления", "piggy"],
    ],
    expense: [
      ["Продукты", "cart"],
      ["Дети", "baby"],
      ["ЖКХ", "home"],
      ["Машина", "car"],
      ["Здоровье", "health"],
      ["Одежда", "shirt"],
      ["Кафе", "cafe"],
      ["Подарки", "gift"],
      ["Отдых", "plane"],
      ["Связь", "phone"],
      ["Кредит", "calculator"],
      ["Другое", "star"],
    ],
  },
  {
    id: "student",
    name: "Студент",
    hint: "Стипендия, подработка и учеба",
    income: [
      ["Стипендия", "study"],
      ["Подработка", "work"],
      ["От родителей", "heart"],
    ],
    account: [
      ["Карта", "card"],
      ["Наличные", "wallet"],
    ],
    expense: [
      ["Еда", "food"],
      ["Транспорт", "transit"],
      ["Учеба", "book"],
      ["Связь", "phone"],
      ["Развлечения", "game"],
      ["Одежда", "shirt"],
      ["Подписки", "monitor"],
    ],
  },
  {
    id: "business",
    name: "Свое дело",
    hint: "Заказы, налоги и рабочие траты",
    income: [
      ["Заказы", "work"],
      ["Проценты", "percent"],
      ["Другие доходы", "coins"],
    ],
    account: [
      ["Карта", "card"],
      ["Счет ИП", "bank"],
      ["Наличные", "wallet"],
      ["На налоги", "piggy"],
    ],
    expense: [
      ["Налоги", "percent"],
      ["Сервисы", "monitor"],
      ["Техника", "speaker"],
      ["Реклама", "presentation"],
      ["Коворкинг", "building"],
      ["Продукты", "cart"],
      ["Транспорт", "transit"],
      ["Кафе", "cafe"],
      ["Здоровье", "health"],
      ["Другое", "star"],
    ],
  },
  {
    id: "full",
    name: "Подробный",
    hint: "Все виды трат, как в демоданных",
    income: [
      ["Зарплата", "money"],
      ["Премия", "money"],
      ["Подработка", "work"],
      ["Проценты", "percent"],
    ],
    account: [
      ["Основная карта", "card"],
      ["Кредитка", "card"],
      ["Наличные", "wallet"],
      ["Накопления", "piggy"],
      ["Долги", "person"],
    ],
    expense: [
      ["Продукты", "cart"],
      ["Кафе и рестораны", "cafe"],
      ["Связь", "radio"],
      ["ЖКХ", "home"],
      ["Топливо", "fuel"],
      ["Обслуживание", "car"],
      ["Транспорт", "transit"],
      ["Развлечения", "film"],
      ["Путешествия", "globe"],
      ["Обучение", "study"],
      ["Программы", "monitor"],
      ["Дом. хозяйство", "hammer"],
      ["Техника", "speaker"],
      ["Одежда", "shirt"],
      ["Здоровье", "health"],
      ["Подарки", "gift"],
    ],
  },
];

// Названия на английском: шаблон — на языке человека из его настроек
const ENGLISH: Record<string, string> = {
  "Вторая зарплата": "Second salary",
  "Дети": "Kids",
  "Долги": "Debts",
  "Дом и ЖКХ": "Home and utilities",
  "Дом. хозяйство": "Household",
  "Другие доходы": "Other income",
  "Другое": "Other",
  "Еда": "Food",
  "ЖКХ": "Utilities",
  "Заказы": "Orders",
  "Зарплата": "Salary",
  "Здоровье": "Health",
  "Карта": "Card",
  "Кафе": "Cafes",
  "Кафе и рестораны": "Cafes and restaurants",
  "Коворкинг": "Coworking",
  "Кредит": "Loan",
  "Кредитка": "Credit card",
  "Машина": "Car",
  "На налоги": "For taxes",
  "Накопления": "Savings",
  "Наличные": "Cash",
  "Налоги": "Taxes",
  "Обслуживание": "Car service",
  "Обучение": "Education",
  "Общая карта": "Shared card",
  "Одежда": "Clothes",
  "Основная карта": "Main card",
  "От родителей": "From parents",
  "Отдых": "Vacation",
  "Подарки": "Gifts",
  "Подписки": "Subscriptions",
  "Подработка": "Side job",
  "Пособия": "Benefits",
  "Премия": "Bonus",
  "Программы": "Software",
  "Продукты": "Groceries",
  "Проценты": "Interest",
  "Путешествия": "Travel",
  "Развлечения": "Entertainment",
  "Реклама": "Advertising",
  "Своя карта": "Own card",
  "Связь": "Phone and internet",
  "Сервисы": "Services",
  "Стипендия": "Scholarship",
  "Счет ИП": "Business account",
  "Техника": "Electronics",
  "Топливо": "Fuel",
  "Транспорт": "Transport",
  "Учеба": "Study",
  "Базовый": "Basic",
  "Самое нужное, чтобы начать": "The essentials to get started",
  "Семья": "Family",
  "Дети, дом, машина и общие покупки": "Kids, home, car and shared purchases",
  "Студент": "Student",
  "Стипендия, подработка и учеба": "Scholarship, side jobs and study",
  "Свое дело": "Own business",
  "Заказы, налоги и рабочие траты": "Orders, taxes and work expenses",
  "Подробный": "Detailed",
  "Все виды трат, как в демоданных": "All kinds of spending, as in the demo",
};
const translate = (text: string) => ENGLISH[text] ?? text;
export function templatesIn(lang: "ru" | "en"): Template[] {
  if (lang === "ru") return TEMPLATES;
  const names = (list: TemplateItem[]) => list.map(([name, icon]): TemplateItem => [translate(name), icon]);
  return TEMPLATES.map((template) => ({
    ...template,
    name: translate(template.name),
    hint: translate(template.hint),
    income: names(template.income),
    account: names(template.account),
    expense: names(template.expense),
  }));
}

// ---------- применение ----------
// Как applyTemplate в макете: остается все, у чего есть операции, повтор или остаток,
// и архив; пустые удаляются; из шаблона добавляется то, чего нет по названию.


// Цвета новых строк — как defaultColor в макете
const EXPENSE_COLORS = ["s3", "s2", "s7", "s1", "sky", "s6", "s8", "s4", "brown", "graphite"];
export const colorFor = (kind: "income" | "account" | "expense", index: number) =>
  kind === "income" ? "s1" : kind === "account" ? "s4" : (EXPENSE_COLORS[index % EXPENSE_COLORS.length] ?? "s3");

export function templateItems(all: Item[], used: Set<string>) {
  const kept = all.filter((item) => item.archived || used.has(item.id) || item.opening !== 0);
  // Статья процентов остается, пока у оставшегося счета есть ставка
  const needed = new Set<string>(
    kept
      .filter((item) => !item.archived && (item.interestRate ?? 0) > 0 && hasInterest(item.accountType))
      .map((item) => systemOf(item.accountType, item.terms)),
  );
  const keep = all.filter((item) => kept.includes(item) || (item.system !== null && needed.has(item.system)));
  const drop = all.filter((item) => !keep.includes(item));
  return { keep, drop };
}

export async function applyTemplate(ctx: Ctx, book: BookAccess, userId: number, templateId: string) {
  const { currency, language } = await getSettings(ctx, userId);
  const template = templatesIn(language).find((entry) => entry.id === templateId);
  if (!template) throw new AppError(404, "common.not_found");
  await ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const all = await tx.select().from(items).where(and(eq(items.bookId, book.id), isNull(items.deletedAt)));
    const used = await usedItemIds(tx, book.id);
    const { keep, drop } = templateItems(all, used);
    if (drop.length > 0) {
      await tx
        .update(items)
        .set({ deletedAt: new Date(), rev, updatedAt: new Date() })
        .where(inArray(items.id, drop.map((item) => item.id)));
    }
    const names = new Set(keep.filter((item) => !item.archived).map((item) => `${item.kind}:${item.name.toLowerCase()}`));
    for (const kind of ["income", "account", "expense"] as const) {
      let index = keep.filter((item) => item.kind === kind).length;
      const position = Math.max(-1, ...keep.filter((item) => item.kind === kind).map((item) => item.position)) + 1;
      const rows = template[kind]
        .filter(([name]) => !names.has(`${kind}:${name.toLowerCase()}`))
        .map(([name, icon], offset) => ({
          id: randomUUID(),
          bookId: book.id,
          kind,
          name,
          icon,
          color: colorFor(kind, index++),
          currency: kind === "account" ? currency : null,
          position: position + offset,
          rev,
        }));
      if (rows.length > 0) await tx.insert(items).values(rows);
    }
  });
  return listItems(ctx, book);
}
