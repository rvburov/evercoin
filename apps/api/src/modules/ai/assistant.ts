// Помощник-агент: фраза → ИИ с инструментами (agent.ts) → ответ карточкой.
// Модель ищет и считает через инструменты, записывает и меняет учет теми же
// функциями, что экраны. Простые фразы — сразу JSON с намерением: запись
// операции или вопрос о сумме. Суммы в ответах — из базы на сервере,
// идентификаторы строк ИИ не видит: вместо UUID — метки i1, a1, e1, t1, o1
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { budgets, operations, type Item, type User } from "../../db/schema.js";
import { addDays, daysIn, isDate, localNow, monthStart } from "@evercoin/domain";
import { dayLabel, monthName, rangeLabel, type Lang } from "../push/format.js";
import { getSettings } from "../me/settings.js";
import type { BookAccess } from "../ledger/books.js";
import { createOperation } from "../ledger/operations.js";
import { summary } from "../ledger/summary.js";
import { AGENT_RULES, TOOL_SPECS, bookLines, cash, listRows, loadAgent, runTool, toCents, type Agent, type Fact } from "./agent.js";
import { saveAction } from "./actions.js";
import { cardOf, type Card, type CardOption } from "./card.js";
import { chat, type ChatMessage } from "./providers.js";
import { recordUsage, resolveKey } from "./service.js";

export { cash, toCents };

export const AssistantIn = z.object({
  text: z.string().trim().min(1).max(500),
  // Последние сообщения переписки — чтобы понять ответ на уточнение
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(600) }))
    .max(8)
    .default([]),
});

export type { Fact };

export interface ReplyRow {
  id: string;
  date: string;
  title: string;
  sub: string;
  amount: string;
  tone?: "plus" | "minus";
}

// record — записал операцию, ask — уточняет, answer — ответ по данным,
// list — найденные операции, confirm — ждет «Подтвердить», done — изменил
// (можно «Отменить»), file — выгрузка, text — просто текст
export interface AssistantReply {
  kind: "record" | "ask" | "answer" | "text" | "confirm" | "done" | "list" | "file";
  title?: string;
  text?: string;
  facts?: Fact[];
  operationId?: string;
  // Действие для кнопок: «Подтвердить» и «Отмена», «Отменить» или «Скачать»
  actionId?: string;
  undo?: boolean;
  rows?: ReplyRow[];
  // Изменились настройки: приложению перечитать их
  settings?: boolean;
  // Карточка с блоками (card.ts); facts и title остаются для поиска
  // и прежних версий приложения
  card?: Card;
}

// Тексты ответов на языке человека
const SAY = {
  ru: {
    today: "Сегодня",
    yesterday: "Вчера",
    notUnderstood: "Не понял. Напишите, например: «Кофе 350 с карты» или «Сколько ушло на кафе в ноябре?»",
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
    done: "Готово",
    tooLong: "Не успел разобраться: спросите проще или по частям.",
    file: (n: number) => `Выгрузка: ${n} ${n % 10 === 1 && n % 100 !== 11 ? "операция" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "операции" : "операций"}`,
    nothing: "Ничего не нашлось.",
    other: "Другое…",
    total: "Всего",
    over: (what: string, period: string) => `${what} за ${period}`,
    more: (n: number, sum: string, group: string) =>
      `Еще ${n} ${
        group === "account"
          ? n % 10 === 1 && n % 100 !== 11 ? "счет" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "счета" : "счетов"
          : group === "tag"
            ? n % 10 === 1 && n % 100 !== 11 ? "метка" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "метки" : "меток"
            : n % 10 === 1 && n % 100 !== 11 ? "статья" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "статьи" : "статей"
      } — ${sum}`,
  },
  en: {
    today: "Today",
    yesterday: "Yesterday",
    notUnderstood: "I didn't get that. Try, for example: “Coffee 350 from my card” or “How much went on cafes in November?”",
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
    done: "Done",
    tooLong: "I couldn't finish: please ask in simpler steps.",
    file: (n: number) => `Export: ${n} ${n === 1 ? "operation" : "operations"}`,
    nothing: "Nothing found.",
    other: "Other…",
    total: "Total",
    over: (what: string, period: string) => `${what}, ${period}`,
    more: (n: number, sum: string, group: string) =>
      `${n} more ${group === "account" ? (n === 1 ? "account" : "accounts") : group === "tag" ? (n === 1 ? "tag" : "tags") : n === 1 ? "item" : "items"} — ${sum}`,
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

const WEEKDAYS = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
// Сколько раз модель может вызвать инструменты, прежде чем ответить
const MAX_ROUNDS = 6;

function systemPrompt(agent: Agent): string {
  const weekday = WEEKDAYS[new Date(`${agent.today}T12:00:00Z`).getUTCDay()];
  return `Ты — помощник приложения личных финансов Evercoin. Понимаешь фразы по-русски и по-английски, отвечаешь JSON-объектом.
Язык интерфейса — ${agent.lang === "en" ? "английский: тексты для человека пиши по-английски" : "русский: тексты для человека пиши по-русски"}.
Сегодня ${agent.today}, ${weekday}. Деньги: доход идет из источника дохода на счет, расход — со счета в категорию расхода, перевод — со счета на другой счет.

${bookLines(agent)}

${AGENT_RULES}

Простые фразы можно без инструментов, сразу ответом:
{"action":"operation","kind":"expense"|"income"|"transfer","amount":число в рублях или null,"source":"метка или null","target":"метка или null","date":"ГГГГ-ММ-ДД","note":"короткая заметка или пустая строка"}
   expense: source — счет (a…), target — расход (e…). income: source — источник (i…), target — счет (a…). transfer: оба счета.
   Подбирай метку по смыслу: «продукты в супермаркете» — расход про продукты, «с кредитки» — счет со словом кредитная. Магазин или подробность — в note.
   Чего во фразе нет и по смыслу не угадать — ставь null, не выдумывай. «Вчера», «в пятницу» переводи в дату; без даты — сегодня.
   Если это ответ на уточнение из прошлых сообщений — верни ту же операцию целиком, дополнив недостающее.
{"action":"query","metric":"expense"|"income"|"total"|"balance","item":"метка или null","from":"ГГГГ-ММ-ДД","to":"ГГГГ-ММ-ДД"} — сколько потрачено или получено (item — категория или источник), total — доходы, расходы и итог, balance — остаток (item — счет или null). Период по умолчанию — текущий месяц.
Используй только метки из списков выше.`;
}

const Facts = z.array(z.tuple([z.string(), z.string()]).or(z.tuple([z.string(), z.string(), z.enum(["plus", "minus"])]))).max(16);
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
  z.object({ action: z.literal("answer"), title: z.string().nullish(), facts: Facts.nullish(), text: z.string().nullish() }),
  z.object({ action: z.literal("list"), title: z.string().nullish(), ops: z.array(z.string()).max(60) }),
  z.object({ action: z.literal("ask"), text: z.string(), options: z.array(z.string()).max(12).nullish() }),
  z.object({ action: z.literal("refuse"), text: z.string(), options: z.array(z.string()).max(12).nullish() }),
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

const notUnderstood = (lang: Lang): AssistantReply => ({ kind: "text", text: SAY[lang].notUnderstood });

// tools — только эти инструменты агента: SMS из импорта разбираются без
// права менять что-то, кроме новой операции (текст SMS приходит снаружи)
export async function ask(
  ctx: Ctx,
  user: User,
  book: BookAccess,
  input: z.infer<typeof AssistantIn>,
  options: { tools?: readonly string[] } = {},
): Promise<AssistantReply> {
  const allowed = options.tools;
  const specs = allowed ? TOOL_SPECS.filter((spec) => allowed.includes(spec.name)) : TOOL_SPECS;
  const used = await resolveKey(ctx, user, "chat");
  const lang = (await getSettings(ctx, user.id)).language;
  const agent = await loadAgent(ctx, user, book, lang, localNow(book.timezone).date);
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(agent) },
    ...input.history.map((message) => ({ role: message.role, content: message.text })),
    { role: "user", content: input.text },
  ];
  let final: string | null = null;
  for (let round = 0; round < MAX_ROUNDS && final === null; round++) {
    const result = await chat(ctx.fetch, used.provider, used.key, used.model, messages, specs);
    await recordUsage(ctx, user, used, {
      kind: "chat",
      input: result.inputTokens,
      cached: result.cachedTokens,
      written: result.writtenTokens,
      output: result.outputTokens,
      ...(result.model ? { model: result.model } : {}),
    });
    if (!result.toolCalls.length) {
      final = result.content;
      break;
    }
    messages.push({ role: "assistant", content: result.content, toolCalls: result.toolCalls, raw: result.raw });
    for (const call of result.toolCalls) {
      const output = specs.some((spec) => spec.name === call.name)
        ? await runTool(agent, call.name, call.arguments)
        : { error: `нет инструмента ${call.name}` };
      messages.push({ role: "tool", toolCallId: call.id, content: JSON.stringify(output).slice(0, 12_000) });
    }
  }
  return finish(agent, final ?? "");
}

// Варианты ответа: названия статей и счетов — с кругом статьи. «Другое…»
// подставляет пустое поле ввода
function optionsOf(agent: Agent, labels: readonly string[] | null | undefined, other: boolean): CardOption[] {
  const clean = [...new Set((labels ?? []).map((label) => label.trim().slice(0, 40)).filter(Boolean))].slice(0, 6);
  const options = clean.map((label): CardOption => {
    const item = agent.items.find((row) => !row.archived && row.name.toLowerCase() === label.toLowerCase());
    return { label, ...(item ? { item: item.id } : {}) };
  });
  return other && options.length ? [...options, { label: SAY[agent.lang].other }] : options;
}

// Варианты из книги: статьи или счета, которыми пользуются чаще за 90 дней
async function bookOptions(agent: Agent, kind: Item["kind"]): Promise<CardOption[]> {
  const live = agent.items.filter((item) => item.kind === kind && !item.archived);
  if (!live.length) return [];
  const since = addDays(agent.today, -90);
  const used = await agent.ctx.db.execute<{ id: string; n: number }>(sql`
    select id, count(*)::int as n from (
      select ${operations.sourceId} as id from ${operations}
        where ${operations.bookId} = ${agent.book.id} and ${operations.deletedAt} is null and ${operations.date} >= ${since}
      union all
      select ${operations.targetId} from ${operations}
        where ${operations.bookId} = ${agent.book.id} and ${operations.deletedAt} is null and ${operations.date} >= ${since}
    ) used group by id`);
  const count = new Map(used.rows.map((row) => [row.id, Number(row.n)]));
  const top = [...live].sort((a, b) => (count.get(b.id) ?? 0) - (count.get(a.id) ?? 0)).slice(0, 6);
  return [...top.map((item) => ({ label: item.name, item: item.id })), ...(live.length > top.length ? [{ label: SAY[agent.lang].other }] : [])];
}

// Список с долями из последнего подсчета по группам: пять крупных,
// остальное строкой
function rankCard(agent: Agent): Card | null {
  const totals = agent.lastTotals;
  if (!totals || totals.rows.length < 2 || totals.currencies !== 1) return null;
  const say = SAY[agent.lang];
  const money = (cents: number) => cash(cents, totals.currency, agent.lang);
  const all = totals.cents || 1;
  const rest = totals.rows.slice(5);
  const base = totals.kind === "income" ? say.incomes : totals.kind === "expense" ? say.expenses : say.total;
  const period = totals.from && totals.to ? periodText(totals.from, totals.to, agent.today, agent.lang) : "";
  return {
    rank: {
      label: period ? say.over(base, period) : base,
      total: money(totals.cents),
      rows: totals.rows.slice(0, 5).map((row) => ({
        ...(row.item ? { item: row.item } : {}),
        name: row.name,
        sum: money(row.cents),
        // Доля от итога: полоса — от самой крупной, процент — от всех
        share: Math.round((row.cents / all) * 100_000) / 100_000,
        count: row.count,
      })),
      ...(rest.length ? { rest: say.more(rest.length, money(rest.reduce((total, row) => total + row.cents, 0)), totals.group) } : {}),
    },
    ...(totals.group === "item" && totals.from && totals.to
      ? { stats: { from: totals.from, to: totals.to, ...(totals.kind === "income" || totals.kind === "expense" ? { kind: totals.kind } : {}) } }
      : {}),
  };
}

// Ответ из того, что сделали инструменты, и последнего сообщения модели
async function finish(agent: Agent, content: string): Promise<AssistantReply> {
  const { ctx, lang } = agent;
  const say = SAY[lang];
  const intent = parseIntent(content);
  // Одна фраза модели под карточкой
  const phrase = intent && "text" in intent && typeof intent.text === "string" ? intent.text.trim().slice(0, 300) : "";
  if (agent.pending.length) {
    const parts = agent.pending.map((entry) => entry.part);
    const card = cardOf(parts, parts.every((part) => part.kind === "plans") ? "idea" : "wait", lang);
    const actionId = await saveAction(ctx, agent, "confirm", "pending", {
      plans: agent.pending.map((entry) => entry.plan),
      parts,
      title: card.title ?? "",
      // Сделанное сразу до карточки: «Отменить» после «Подтвердить» вернет и его
      ...(agent.steps.length ? { before: agent.steps } : {}),
    });
    return {
      kind: "confirm",
      title: card.title ?? "",
      facts: agent.pending.flatMap((entry) => entry.facts).slice(0, 16),
      ...(phrase && (intent?.action === "reply" || intent?.action === "answer") ? { text: phrase } : {}),
      card,
      actionId,
    };
  }
  let reply: AssistantReply;
  if (intent?.action === "operation") reply = await record(agent, intent);
  else if (intent?.action === "query") reply = await answer(agent, intent);
  else if (intent?.action === "answer") {
    const rank = rankCard(agent);
    reply = {
      kind: "answer",
      ...(intent.title ? { title: intent.title.slice(0, 120) } : {}),
      // Список с долями заменяет строки «ключ: значение»
      ...(intent.facts?.length && !rank ? { facts: intent.facts.map((fact) => fact.map((part) => part.slice(0, 120)) as Fact) } : {}),
      ...(intent.text ? { text: intent.text.slice(0, 600) } : {}),
      ...(rank ? { card: rank } : {}),
    };
  } else if (intent?.action === "list") {
    const rows = await listRows(agent, intent.ops);
    reply = rows.length ? { kind: "list", title: (intent.title ?? "").slice(0, 120), rows } : { kind: "text", text: say.nothing };
  } else if (intent?.action === "ask")
  {
    const options = optionsOf(agent, intent.options, true);
    reply = { kind: "ask", text: intent.text.slice(0, 400), card: { status: "ask", ...(options.length ? { options } : {}) } };
  }
  else if (intent?.action === "refuse")
  {
    const options = optionsOf(agent, intent.options, false);
    reply = { kind: "text", text: intent.text.slice(0, 400) || say.notUnderstood, card: { status: "refused", ...(options.length ? { options } : {}) } };
  }
  else if (intent?.action === "reply") reply = { kind: "text", text: intent.text.slice(0, 600) || (agent.steps.length ? "" : say.notUnderstood) };
  // Модель ответила словами, а не JSON — показываем как есть
  else if (content.trim() && !content.trim().startsWith("{")) reply = { kind: "text", text: content.trim().slice(0, 600) };
  else reply = agent.steps.length || agent.exportIds ? { kind: "text" } : content.trim() ? notUnderstood(lang) : { kind: "text", text: say.tooLong };

  if (agent.exportIds) {
    const count = agent.exportIds.length;
    const actionId = await saveAction(ctx, agent, "export", "done", { ids: agent.exportIds, name: `evercoin-${agent.today}.csv` });
    return { kind: "file", title: say.file(count), ...(reply.text ? { text: reply.text } : {}), actionId };
  }
  if (!agent.steps.length) return reply;
  const actionId = await saveAction(ctx, agent, "change", "done", { steps: agent.steps });
  const extra = { actionId, undo: true, ...(agent.settingsChanged ? { settings: true } : {}) };
  if (reply.kind === "record") return { ...reply, ...extra };
  // Записана одна операция и больше ничего — карточка «Записал …»
  const created = agent.steps.filter((step) => step.t === "op.created");
  if (agent.recorded.length === 1 && created.length === 1 && !agent.done.length) {
    const card = await recordCard(agent, agent.recorded[0]!);
    if (card) return { ...card, ...(reply.text ? { text: reply.text } : {}), ...extra };
  }
  const cards = await Promise.all(agent.recorded.map((id) => recordCard(agent, id)));
  return {
    kind: "done",
    title: say.done,
    facts: [...agent.done, ...cards.flatMap((card) => (card ? [[card.title ?? "", card.facts?.[0]?.[1] ?? ""] as Fact] : []))],
    ...(reply.text ? { text: reply.text } : {}),
    ...(agent.recorded.length === 1 ? { operationId: agent.recorded[0] } : {}),
    ...(agent.parts.length ? { card: cardOf(agent.parts, "done", lang) } : {}),
    ...extra,
  };
}

// Карточка записанной операции: строка, как в ленте, и план статьи — по op;
// facts — для поиска и прежних версий
async function recordCard(agent: Agent, opId: string): Promise<AssistantReply | null> {
  const [op] = await agent.ctx.db.select().from(operations).where(eq(operations.id, opId)).limit(1);
  if (!op) return null;
  const source = agent.items.find((item) => item.id === op.sourceId);
  const target = agent.items.find((item) => item.id === op.targetId);
  if (!source || !target) return null;
  return {
    kind: "record",
    title: SAY[agent.lang].recorded[op.kind],
    facts: opFacts(agent, op.kind, op.amount, source, target, op.date, op.note),
    operationId: op.id,
    card: { status: "recorded", op: op.id },
  };
}

function opFacts(agent: Agent, kind: "income" | "expense" | "transfer", amount: number, source: Item, target: Item, date: string, note: string): Fact[] {
  const say = SAY[agent.lang];
  const currency = (kind === "income" ? target.currency : source.currency) ?? "RUB";
  const money = cash(amount, currency, agent.lang);
  const when: Fact = [say.date, dateText(date, agent.today, agent.lang)];
  const facts: Fact[] =
    kind === "income"
      ? [[say.amount, `+${money}`, "plus"], [say.income, source.name], [say.toAccount, target.name], when]
      : kind === "transfer"
        ? [[say.amount, money], [say.fromAccount, source.name], [say.toAccount, target.name], when]
        : [[say.amount, `−${money}`, "minus"], [say.expense, target.name], [say.fromAccount, source.name], when];
  if (note) facts.push([say.note, note]);
  return facts;
}

// ---------- запись операции ----------

async function record(agent: Agent, intent: Extract<Intent, { action: "operation" }>): Promise<AssistantReply> {
  const { kind, today, lang } = { kind: intent.kind, today: agent.today, lang: agent.lang };
  const say = SAY[lang];
  const pickItem = (alias: string | null | undefined, want: Item["kind"]) => {
    const item = alias ? agent.aliases.get(alias.trim()) : undefined;
    return item?.kind === want && !item.archived ? item : undefined;
  };
  const amount = toCents(intent.amount);
  let source = pickItem(intent.source, kind === "income" ? "income" : "account");
  let target = pickItem(intent.target, kind === "expense" ? "expense" : "account");
  // Счет один — спрашивать не о чем
  const accounts = agent.items.filter((item) => item.kind === "account" && !item.archived);
  const only = accounts.length === 1 ? accounts[0] : undefined;
  if (only && kind === "expense" && !source) source = only;
  if (only && kind === "income" && !target) target = only;
  const sum = amount ? cash(amount, "RUB", lang) : "";
  // Вопрос с вариантами ответа из книги
  const question = async (text: string, pick?: Item["kind"]): Promise<AssistantReply> => {
    const options = pick ? await bookOptions(agent, pick) : [];
    return { kind: "ask", text, card: { status: "ask", ...(options.length ? { options } : {}) } };
  };

  if (!amount)
    return question(kind === "income" ? say.howMuchIn : kind === "transfer" ? say.howMuchTransfer : say.howMuchSpent);
  if (kind === "expense" && !target) return question(say.whichExpense(sum), "expense");
  if (kind === "income" && !source) return question(say.whichIncome, "income");
  if (!source) return question(kind === "transfer" ? say.fromTransfer(sum) : say.fromExpense(sum), "account");
  if (!target) return question(kind === "transfer" ? say.toTransfer(sum) : say.toIncome(sum), "account");
  if (kind === "transfer" && source.id === target.id) return question(say.otherAccount(sum), "account");
  if (kind === "transfer" && source.currency !== target.currency) return { kind: "text", text: say.currencies };

  // Дата — не позже чем через год и не раньше десяти лет назад
  const date =
    intent.date && isDate(intent.date) && intent.date <= addDays(today, 366) && intent.date >= addDays(today, -3660)
      ? intent.date
      : today;
  const note = (intent.note ?? "").trim().slice(0, 200);
  const { operation } = await createOperation(agent.ctx, agent.book, agent.user.id, {
    sourceId: source.id,
    targetId: target.id,
    amount,
    date,
    note,
    origin: "assistant",
  });
  agent.steps.push({ t: "op.created", id: operation.id });
  return {
    kind: "record",
    title: say.recorded[kind],
    facts: opFacts(agent, kind, amount, source, target, date, note),
    operationId: operation.id,
    card: { status: "recorded", op: operation.id },
  };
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

async function answer(agent: Agent, intent: Extract<Intent, { action: "query" }>): Promise<AssistantReply> {
  const { ctx, book, today, lang } = agent;
  const say = SAY[lang];
  const money = (cents: number, currency?: string) => cash(cents, currency, lang);
  const valid = (value: string | null | undefined) => (value && isDate(value) ? value : null);
  let from = valid(intent.from) ?? monthStart(today);
  let to = valid(intent.to) ?? (intent.metric === "balance" ? today : monthEndOf(today));
  if (from > to) [from, to] = [to, from];
  const item = intent.item ? agent.aliases.get(intent.item.trim()) : undefined;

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
    const month = from === monthStart(from) && to === monthEndOf(from);
    return {
      kind: "answer",
      title: `${item.name}, ${period}`,
      facts,
      card: {
        ...(month ? { bar: { item: item.id, month: from.slice(0, 7) } } : {}),
        stats: { from, to, kind: item.kind === "income" ? "income" : "expense" },
      },
    };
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
  return {
    kind: "answer",
    title: capital(period),
    facts,
    card: { stats: { from, to, ...(intent.metric === "income" ? { kind: "income" as const } : intent.metric === "expense" ? { kind: "expense" as const } : {}) } },
  };
}

