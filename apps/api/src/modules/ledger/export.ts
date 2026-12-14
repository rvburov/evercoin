// Экспорт книги: CSV для Excel (точка с запятой, BOM, суммы с запятой) и полный JSON.
import { and, asc, eq, isNull } from "drizzle-orm";
import type { Ctx } from "../../context.js";
import { items, operations, repeatRules, tags } from "../../db/schema.js";
import { publicBook, type BookAccess } from "./books.js";
import { budgetsFor, currentMonth, publicItem } from "./items.js";
import { listMemories, publicMemory } from "./memories.js";
import { operationsOut } from "./operations.js";
import { publicRepeat } from "./repeats.js";
import { publicTag } from "./tags.js";

// Русский CSV — для Excel с запятой в числах: «;» между полями, дата дд.мм.гггг.
// Английский — запятая между полями, точка в суммах, дата ГГГГ-ММ-ДД
const CSV = {
  ru: {
    kind: { income: "Доход", expense: "Расход", transfer: "Перевод" },
    head: ["Дата", "Тип", "Откуда", "Куда", "Сумма", "Валюта", "Зачислено", "Валюта зачисления", "Заметка", "Метки"],
    sep: ";",
    point: ",",
  },
  en: {
    kind: { income: "Income", expense: "Expense", transfer: "Transfer" },
    head: ["Date", "Type", "From", "To", "Amount", "Currency", "Credited", "Credited currency", "Note", "Tags"],
    sep: ",",
    point: ".",
  },
} as const;

const cell = (value: string) => (/[";,\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
// Формулы в ячейках не исполняются: начало с = + - @ экранируется апострофом
const text = (value: string) => cell(/^[=+\-@]/.test(value) ? `'${value}` : value);
const amount = (kopeks: number, point: string) => {
  const sign = kopeks < 0 ? "-" : "";
  const abs = Math.abs(kopeks);
  return `${sign}${Math.floor(abs / 100)}${point}${String(abs % 100).padStart(2, "0")}`;
};

export async function exportJson(ctx: Ctx, book: BookAccess) {
  const allItems = await ctx.db.select().from(items).where(and(eq(items.bookId, book.id), isNull(items.deletedAt)));
  const history = await budgetsFor(ctx.db, allItems.map((item) => item.id));
  const allTags = await ctx.db.select().from(tags).where(and(eq(tags.bookId, book.id), isNull(tags.deletedAt)));
  const ops = await ctx.db
    .select()
    .from(operations)
    .where(and(eq(operations.bookId, book.id), isNull(operations.deletedAt)))
    .orderBy(asc(operations.date), asc(operations.createdAt));
  const rules = await ctx.db
    .select()
    .from(repeatRules)
    .where(and(eq(repeatRules.bookId, book.id), isNull(repeatRules.deletedAt)));
  const kinds = new Map(allItems.map((item) => [item.id, item.kind]));
  const month = currentMonth(book.timezone);
  return {
    format: "evercoin-export",
    version: 1,
    exportedAt: new Date().toISOString(),
    book: publicBook(book),
    items: allItems.map((item) => publicItem(item, history, month)),
    tags: allTags.map(publicTag),
    operations: await operationsOut(ctx.db, ops),
    repeats: rules.map((rule) =>
      publicRepeat(rule, kinds.get(rule.sourceId) === "income" ? "income" : kinds.get(rule.targetId) === "expense" ? "expense" : "transfer"),
    ),
    memories: (await listMemories(ctx.db, book.id)).map(publicMemory),
  };
}

// only — только эти операции (выгрузка помощника по условию)
export async function exportCsv(ctx: Ctx, book: BookAccess, lang: "ru" | "en" = "ru", only?: Set<string>): Promise<string> {
  const csv = CSV[lang];
  const data = await exportJson(ctx, book);
  const names = new Map(data.items.map((item) => [item.id, item.name]));
  const currencies = new Map(data.items.map((item) => [item.id, item.currency]));
  const tagNames = new Map(data.tags.map((tag) => [tag.id, tag.name]));
  const lines = [csv.head.join(csv.sep)];
  for (const op of data.operations) {
    if (only && !only.has(op.id)) continue;
    const accountCurrency = currencies.get(op.kind === "income" ? op.targetId : op.sourceId) ?? "";
    const date = lang === "en" ? op.date : `${op.date.slice(8, 10)}.${op.date.slice(5, 7)}.${op.date.slice(0, 4)}`;
    lines.push(
      [
        date,
        csv.kind[op.kind],
        text(names.get(op.sourceId) ?? ""),
        text(names.get(op.targetId) ?? ""),
        amount(op.amount, csv.point),
        accountCurrency,
        op.targetAmount === null ? "" : amount(op.targetAmount, csv.point),
        op.targetAmount === null ? "" : (currencies.get(op.targetId) ?? ""),
        text(op.note),
        text(op.tagIds.map((id) => tagNames.get(id) ?? "").filter(Boolean).join(", ")),
      ].join(csv.sep),
    );
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}
