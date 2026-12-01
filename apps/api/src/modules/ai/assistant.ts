// Помощник: фраза → ИИ → JSON с намерением → запись операции или ответ по данным.
// ИИ только понимает фразу. Суммы в ответах и проверки — из базы на сервере,
// идентификаторы строк ИИ не видит: вместо UUID — короткие метки i1, a1, e1
import { and, desc, eq, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { budgets, items, type Item, type User } from "../../db/schema.js";
import { addDays, daysIn, isDate, localNow, monthStart } from "../../domain/dates.js";
import { dayLabel, monthName, rangeLabel, type Lang } from "../push/format.js";
import { getSettings } from "../me/settings.js";
import type { BookAccess } from "../ledger/books.js";
import { createOperation } from "../ledger/operations.js";
import { summary } from "../ledger/summary.js";
import { chat, type ChatMessage } from "./providers.js";
import { recordUsage, resolveKey } from "./service.js";

export const AssistantIn = z.object({
  text: z.string().trim().min(1).max(500),
  // Последние сообщения переписки — чтобы понять ответ на уточнение
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(600) }))
    .max(8)
    .default([]),
});

type Tone = "plus" | "minus";
export type Fact = [string, string] | [string, string, Tone];

export interface AssistantReply {
  kind: "record" | "ask" | "answer" | "text";
  title?: string;
  text?: string;
  facts?: Fact[];
  operationId?: string;
}

const SYMBOLS: Record<string, string> = { RUB: "₽", USD: "$", EUR: "€", GBP: "£", CNY: "¥" };

// 500000 → «5 000 ₽», 35050 → «350,50 ₽»; по-английски «₽5,000», «$350.50»
export function cash(cents: number, currency = "RUB", lang: Lang = "ru"): string {
  const abs = Math.abs(cents);
  const whole = new Intl.NumberFormat(lang === "en" ? "en-GB" : "ru-RU").format(Math.floor(abs / 100));
  const rest = abs % 100;
  const number = `${whole}${rest ? `${lang === "en" ? "." : ","}${String(rest).padStart(2, "0")}` : ""}`;
  const symbol = SYMBOLS[currency];
  if (lang === "en") return symbol ? `${symbol}${number}` : `${number}\u00a0${currency}`;
  // Знак валюты не отрывается от числа: неразрывный пробел
  return `${number}\u00a0${symbol ?? currency}`;
}

// Тексты ответов на языке человека
const SAY = {
  ru: {
    today: "Сегодня",
    yesterday: "Вчера",
    notUnderstood: "Не понял. Напишите, например: «Кофе 350 со Сбера» или «Сколько ушло на кафе в ноябре?»",
    howMuchIn: "Сколько пришло?",
    howMuchTransfer: "Сколько перевели?",
    howMuchSpent: "Сколько потратили?",
    whichExpense: (sum: string) => `На какой расход записать ${sum}?`,
    whichIncome: "Какой это доход?",
    fromTransfer: (sum: string) => `С какого счета перевести ${sum}?`,
    fromExpense: (sum: string) => `С какого счета списать ${sum}?`,
    toTransfer: (sum: string) => `На какой счет перевести ${sum}?`,
    toIncome: (sum: string) => `На какой счет зачислить ${sum}?`,
    otherAccount: (sum: string) => `На какой другой счет перевести ${sum}?`,
    currencies: "Перевод между счетами в разных валютах запишите в окне операции: там есть поле «Зачислено».",
    date: "Дата",
    amount: "Сумма",
    income: "Доход",
    expense: "Расход",
    toAccount: "На счет",
    fromAccount: "Со счета",
    note: "Заметка",
    recorded: { income: "Записал доход", transfer: "Записал перевод", expense: "Записал расход" },
    balance: "Остаток",
    balanceOn: (date: string) => `Остаток на ${date.toLowerCase()}`,
    allAccounts: "Все счета",
    accountsBalance: "Баланс счетов",
    received: "Получено",
    spent: "Потрачено",
    plan: "План",
    overPlan: "Больше плана",
    left: "Осталось",
    operations: "Операций",
    incomes: "Доходы",
    expenses: "Расходы",
    net: "Итог",
  },
  en: {
    today: "Today",
    yesterday: "Yesterday",
    notUnderstood: "I didn't get that. Try, for example: “Coffee 350 from Sber” or “How much went on cafes in November?”",
    howMuchIn: "How much came in?",
    howMuchTransfer: "How much was transferred?",
    howMuchSpent: "How much did you spend?",
    whichExpense: (sum: string) => `Which expense should ${sum} go to?`,
    whichIncome: "What income is this?",
    fromTransfer: (sum: string) => `Which account should ${sum} be transferred from?`,
    fromExpense: (sum: string) => `Which account should ${sum} come from?`,
    toTransfer: (sum: string) => `Which account should ${sum} be transferred to?`,
    toIncome: (sum: string) => `Which account should ${sum} go to?`,
    otherAccount: (sum: string) => `Which other account should ${sum} be transferred to?`,
    currencies: "Record a transfer between accounts in different currencies in the operation window: it has a “Credited” field.",
    date: "Date",
    amount: "Amount",
    income: "Income",
    expense: "Expense",
    toAccount: "To account",
    fromAccount: "From account",
    note: "Note",
    recorded: { income: "Recorded income", transfer: "Recorded transfer", expense: "Recorded expense" },
    balance: "Balance",
    balanceOn: (date: string) => `Balance on ${date}`,
    allAccounts: "All accounts",
    accountsBalance: "Account balances",
    received: "Received",
    spent: "Spent",
    plan: "Plan",
    overPlan: "Over plan",
    left: "Left",
    operations: "Operations",
    incomes: "Income",
    expenses: "Expenses",
    net: "Net",
  },
} as const;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function dateText(date: string, today: string, lang: Lang): string {
  if (date === today) return SAY[lang].today;
  if (date === addDays(today, -1)) return SAY[lang].yesterday;
  return date.slice(0, 4) === today.slice(0, 4) ? dayLabel(date, lang) : `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`;
}

const monthEndOf = (date: string) => {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return `${date.slice(0, 7)}-${String(daysIn(year, month)).padStart(2, "0")}`;
};

function periodText(from: string, to: string, today: string, lang: Lang): string {
  if (from === to) {
    const text = dateText(from, today, lang);
    return lang === "en" ? text : text.toLowerCase();
  }
  if (from === monthStart(from) && to === monthEndOf(from)) {
    const name = monthName(from, lang);
    return from.slice(0, 4) === today.slice(0, 4) ? name : `${name} ${from.slice(0, 4)}`;
  }
  return rangeLabel(from, to, lang);
}

// ---------- разговор с ИИ ----------

interface Book {
  aliases: Map<string, Item>;
  lines: string;
  accounts: Item[];
  today: string;
  lang: Lang;
}

async function bookContext(ctx: Ctx, book: BookAccess, lang: Lang): Promise<Book> {
  const rows = await ctx.db
    .select()
    .from(items)
    .where(and(eq(items.bookId, book.id), isNull(items.deletedAt), eq(items.archived, false)))
    .orderBy(items.position, items.createdAt);
  const aliases = new Map<string, Item>();
  const counters = { income: 0, account: 0, expense: 0 };
  const prefix = { income: "i", account: "a", expense: "e" } as const;
  const groups: Record<Item["kind"], string[]> = { income: [], account: [], expense: [] };
  for (const item of rows) {
    const alias = `${prefix[item.kind]}${++counters[item.kind]}`;
    aliases.set(alias, item);
    groups[item.kind].push(`${alias}: ${item.name}${item.currency && item.currency !== "RUB" ? ` (${item.currency})` : ""}`);
  }
  const list = (values: string[]) => (values.length ? values.join("; ") : "нет");
  return {
    aliases,
    accounts: rows.filter((item) => item.kind === "account"),
    today: localNow(book.timezone).date,
    lang,
    lines: [
      `Источники дохода: ${list(groups.income)}`,
      `Счета: ${list(groups.account)}`,
      `Расходы (категории): ${list(groups.expense)}`,
    ].join("\n"),
  };
}

const WEEKDAYS = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];

function systemPrompt(book: Book): string {
  const weekday = WEEKDAYS[new Date(`${book.today}T12:00:00Z`).getUTCDay()];
  return `Ты — помощник приложения личных финансов Evercoin. Понимаешь фразы по-русски и по-английски и отвечаешь только JSON-объектом.
Язык интерфейса — ${book.lang === "en" ? "английский: text и note пиши по-английски" : "русский: text и note пиши по-русски"}.
Сегодня ${book.today}, ${weekday}. Деньги: доход идет из источника дохода на счет, расход — со счета в категорию расхода, перевод — со счета на другой счет.

${book.lines}

Ответь одним JSON-объектом одного из видов:
1) Записать операцию: {"action":"operation","kind":"expense"|"income"|"transfer","amount":число в рублях или null,"source":"метка или null","target":"метка или null","date":"ГГГГ-ММ-ДД","note":"короткая заметка или пустая строка"}
   expense: source — счет (a…), target — расход (e…). income: source — источник (i…), target — счет (a…). transfer: оба счета.
   Подбирай метку по смыслу: «продукты в Пятерочке» — расход про продукты, «Сбер» — счет со словом Сбер. Магазин или подробность — в note.
   Чего во фразе нет и по смыслу не угадать — ставь null, не выдумывай. «Вчера», «в пятницу» переводи в дату; без даты — сегодня.
   Если это ответ на уточнение из прошлых сообщений — верни ту же операцию целиком, дополнив недостающее.
2) Вопрос о деньгах: {"action":"query","metric":"expense"|"income"|"total"|"balance","item":"метка или null","from":"ГГГГ-ММ-ДД","to":"ГГГГ-ММ-ДД"}
   expense/income — сколько потрачено или получено (item — категория или источник, если назван), total — доходы, расходы и итог, balance — остаток (item — счет или null для всех).
   Период по умолчанию — текущий месяц; «в прошлом месяце» — прошлый; для balance from и to — сегодня.
3) Другое: {"action":"reply","text":"короткий ответ"} — без чисел о деньгах пользователя: их считает приложение.
Используй только метки из списков выше.`;
}

const Intent = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("operation"),
    kind: z.enum(["expense", "income", "transfer"]),
    amount: z.union([z.number(), z.string(), z.null()]).optional(),
    source: z.string().nullish(),
    target: z.string().nullish(),
    date: z.string().nullish(),
    note: z.string().nullish(),
  }),
  z.object({
    action: z.literal("query"),
    metric: z.enum(["expense", "income", "total", "balance"]),
    item: z.string().nullish(),
    from: z.string().nullish(),
    to: z.string().nullish(),
  }),
  z.object({ action: z.literal("reply"), text: z.string() }),
]);
type Intent = z.infer<typeof Intent>;

// Первый JSON-объект из ответа: модели иногда оборачивают его в ```json
export function parseIntent(content: string): Intent | null {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = Intent.safeParse(JSON.parse(content.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// «5 000,50» и 5000.5 → 500050 копеек; null — суммы нет
export function toCents(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(String(value).replace(/\s/g, "").replace(",", "."));
  if (!Number.isFinite(number) || number <= 0) return null;
  const cents = Math.round(number * 100);
  return Number.isSafeInteger(cents) && cents <= 1_000_000_000_000 ? cents : null;
}

const notUnderstood = (lang: Lang): AssistantReply => ({ kind: "text", text: SAY[lang].notUnderstood });

export async function ask(ctx: Ctx, user: User, book: BookAccess, input: z.infer<typeof AssistantIn>): Promise<AssistantReply> {
  const used = await resolveKey(ctx, user, "chat");
  const context = await bookContext(ctx, book, (await getSettings(ctx, user.id)).language);
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(context) },
    ...input.history.map((message) => ({ role: message.role, content: message.text })),
    { role: "user", content: input.text },
  ];
  const result = await chat(ctx.fetch, used.provider, used.key, used.model, messages);
  await recordUsage(ctx, user, used, {
    kind: "chat",
    input: result.inputTokens,
    cached: result.cachedTokens,
    output: result.outputTokens,
  });
  const intent = parseIntent(result.content);
  if (!intent) return notUnderstood(context.lang);
  if (intent.action === "reply")
    return { kind: "text", text: intent.text.slice(0, 400) || SAY[context.lang].notUnderstood };
  if (intent.action === "query") return answer(ctx, book, context, intent);
  return record(ctx, user, book, context, intent);
}

// ---------- запись операции ----------

async function record(
  ctx: Ctx,
  user: User,
  book: BookAccess,
  context: Book,
  intent: Extract<Intent, { action: "operation" }>,
): Promise<AssistantReply> {
  const { kind, today, lang } = { kind: intent.kind, today: context.today, lang: context.lang };
  const say = SAY[lang];
  const pickItem = (alias: string | null | undefined, want: Item["kind"]) => {
    const item = alias ? context.aliases.get(alias.trim()) : undefined;
    return item?.kind === want ? item : undefined;
  };
  const amount = toCents(intent.amount);
  let source = pickItem(intent.source, kind === "income" ? "income" : "account");
  let target = pickItem(intent.target, kind === "expense" ? "expense" : "account");
  // Счет один — спрашивать не о чем
  const only = context.accounts.length === 1 ? context.accounts[0] : undefined;
  if (only && kind === "expense" && !source) source = only;
  if (only && kind === "income" && !target) target = only;
  const sum = amount ? cash(amount, "RUB", lang) : "";
  const question = (text: string): AssistantReply => ({ kind: "ask", text });

  if (!amount)
    return question(kind === "income" ? say.howMuchIn : kind === "transfer" ? say.howMuchTransfer : say.howMuchSpent);
  if (kind === "expense" && !target) return question(say.whichExpense(sum));
  if (kind === "income" && !source) return question(say.whichIncome);
  if (!source) return question(kind === "transfer" ? say.fromTransfer(sum) : say.fromExpense(sum));
  if (!target) return question(kind === "transfer" ? say.toTransfer(sum) : say.toIncome(sum));
  if (kind === "transfer" && source.id === target.id) return question(say.otherAccount(sum));
  if (kind === "transfer" && source.currency !== target.currency) return { kind: "text", text: say.currencies };

  // Дата — не позже чем через год и не раньше десяти лет назад
  const date =
    intent.date && isDate(intent.date) && intent.date <= addDays(today, 366) && intent.date >= addDays(today, -3660)
      ? intent.date
      : today;
  const note = (intent.note ?? "").trim().slice(0, 200);
  const { operation } = await createOperation(ctx, book, user.id, {
    sourceId: source.id,
    targetId: target.id,
    amount,
    date,
    note,
    origin: "assistant",
  });
  const currency = (kind === "income" ? target.currency : source.currency) ?? "RUB";
  const money = cash(amount, currency, lang);
  const when: Fact = [say.date, dateText(date, today, lang)];
  const facts: Fact[] =
    kind === "income"
      ? [[say.amount, `+${money}`, "plus"], [say.income, source.name], [say.toAccount, target.name], when]
      : kind === "transfer"
        ? [[say.amount, money], [say.fromAccount, source.name], [say.toAccount, target.name], when]
        : [[say.amount, `−${money}`, "minus"], [say.expense, target.name], [say.fromAccount, source.name], when];
  if (note) facts.push([say.note, note]);
  return { kind: "record", title: say.recorded[kind], facts, operationId: operation.id };
}

// ---------- ответы по данным ----------

async function planFor(ctx: Ctx, itemId: string, month: string): Promise<number> {
  const [row] = await ctx.db
    .select({ amount: budgets.amount })
    .from(budgets)
    .where(and(eq(budgets.itemId, itemId), lte(budgets.month, month)))
    .orderBy(desc(budgets.month))
    .limit(1);
  return row?.amount ?? 0;
}

async function answer(
  ctx: Ctx,
  book: BookAccess,
  context: Book,
  intent: Extract<Intent, { action: "query" }>,
): Promise<AssistantReply> {
  const { today, lang } = context;
  const say = SAY[lang];
  const money = (cents: number, currency?: string) => cash(cents, currency, lang);
  const valid = (value: string | null | undefined) => (value && isDate(value) ? value : null);
  let from = valid(intent.from) ?? monthStart(today);
  let to = valid(intent.to) ?? (intent.metric === "balance" ? today : monthEndOf(today));
  if (from > to) [from, to] = [to, from];
  const item = intent.item ? context.aliases.get(intent.item.trim()) : undefined;

  if (intent.metric === "balance") {
    const data = await summary(ctx, book, to, to);
    const label = to === today ? say.balance : say.balanceOn(dateText(to, today, lang));
    if (item?.kind === "account") {
      const row = data.accounts.find((account) => account.itemId === item.id);
      return { kind: "answer", title: item.name, facts: [[label, money(row?.balance ?? 0, row?.currency)]] };
    }
    const facts: Fact[] = data.totals
      .filter((row) => row.balance !== 0 || data.totals.length === 1)
      .map((row) => [data.totals.length > 1 ? `${say.allAccounts}, ${row.currency}` : say.allAccounts, money(row.balance, row.currency)]);
    return { kind: "answer", title: say.accountsBalance, facts: facts.length ? facts : [[say.allAccounts, money(0)]] };
  }

  // Длинные периоды не считаем: больше 5 лет — скорее ошибка разбора
  if (to > addDays(from, 1830)) to = addDays(from, 1830);
  const data = await summary(ctx, book, from, to);
  const period = periodText(from, to, today, lang);
  if (item && item.kind !== "account") {
    const rows = data.categories.filter((row) => row.itemId === item.id);
    const spent = rows.reduce((total, row) => total + row.amount, 0);
    const count = rows.reduce((total, row) => total + row.count, 0);
    const currency = rows[0]?.currency ?? "RUB";
    const facts: Fact[] = [[item.kind === "income" ? say.received : say.spent, money(spent, currency)]];
    // План — только за целый месяц: так он задается
    if (from === monthStart(from) && to === monthEndOf(from)) {
      const plan = await planFor(ctx, item.id, from);
      if (plan) {
        facts.push([say.plan, money(plan, currency)]);
        if (item.kind === "expense")
          facts.push(
            spent > plan ? [say.overPlan, money(spent - plan, currency), "minus"] : [say.left, money(plan - spent, currency), "plus"],
          );
      }
    }
    facts.push([say.operations, String(count)]);
    return { kind: "answer", title: `${item.name}, ${period}`, facts };
  }
  const facts: Fact[] = [];
  const many = data.totals.length > 1;
  for (const row of data.totals.length ? data.totals : [{ currency: "RUB", income: 0, expense: 0, net: 0 }]) {
    const tail = many ? `, ${row.currency}` : "";
    if (intent.metric !== "expense") facts.push([`${say.incomes}${tail}`, `+${money(row.income, row.currency)}`, "plus"]);
    if (intent.metric !== "income") facts.push([`${say.expenses}${tail}`, `−${money(row.expense, row.currency)}`, "minus"]);
    if (intent.metric === "total")
      facts.push([`${say.net}${tail}`, `${row.net < 0 ? "−" : "+"}${money(row.net, row.currency)}`, row.net < 0 ? "minus" : "plus"]);
  }
  return { kind: "answer", title: capital(period), facts };
}

