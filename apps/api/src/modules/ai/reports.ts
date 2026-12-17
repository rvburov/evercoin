// Ответы помощника, для которых нужен свой расчет (docs/ASSISTANT.md,
// «Шаблоны»): архив, один счет, долги, сколько можно тратить, среднее
// за месяц, список статей, курсы, что запомнил. Инструмент report собирает
// карточку сразу: модель видит то же, что и человек, и пишет одну фразу.
// Порядок у всех один: главное число → как понял → строки → остальное
// одной строкой → одна кнопка
import { and, desc, eq, isNull, lte, or, sql } from "drizzle-orm";
import { addDays, altRound, cardDue, cardFree, convert, daysBetween, graceEnd, investedIn, isLent, monthStart, ratesOn, shiftMonths } from "@evercoin/domain";
import { operations, type Item, type Operation } from "../../db/schema.js";
import { nextPayment } from "../ledger/interest.js";
import { summary } from "../ledger/summary.js";
import { plansOf } from "../ledger/plans.js";
import { dayText, findOps, inMain, itemById, monthEndOf, monthYear, nameOf, planOf, type Agent } from "./agent.js";
import type { Card, CardRow, ReportName } from "./card.js";
import { isDebtsItem, openDebts, type OpenDebt } from "./debts.js";
import { accountSub, cash, plural, rateText, signed } from "./rows.js";

export interface ViewCard {
  card: Card;
  // Заголовок сообщения — для поиска и прежних версий
  title: string;
  // Операции для «Показать в ленте»
  feed?: string[];
}

export interface ReportInput {
  item?: Item;
  tag?: { ref: string; name: string };
  kind?: "expense" | "income" | "account";
}

// Строк в карточке: экран показывает пять и «Показать все», длиннее — обрезаем
const ROWS_MAX = 60;
const TOP_ROWS = 5;
// «В среднем» — за столько последних полных месяцев
const AVERAGE_MONTHS = 6;
// Операций в «Показать все N в ленте»
const FEED_MAX = 5000;

const COUNT_GEN = ["", "одного", "двух", "трех", "четырех", "пяти"];
const items = (n: number, forms: [string, string, string]) => `${n} ${plural(n, forms)}`;

const SAY = {
  ru: {
    accounts: (n: number) => items(n, ["счет", "счета", "счетов"]),
    articles: (n: number) => items(n, ["статья", "статьи", "статей"]),
    ops: (n: number) => (n ? items(n, ["операция", "операции", "операций"]) : "без операций"),
    archive: (what: string) => `В архиве · ${what}`,
    archiveKind: {
      account: (n: number) => items(n, ["счет", "счета", "счетов"]),
      expense: (n: number) => items(n, ["расход", "расхода", "расходов"]),
      income: (n: number) => items(n, ["доход", "дохода", "доходов"]),
    },
    archiveEmpty: "В архиве пусто",
    left: (n: number, sum: string) => `У ${COUNT_GEN[n] ?? n} остаток не ноль${sum ? (n > 1 ? `: вместе ${sum}` : `: ${sum}`) : ""}`,
    lastOp: (date: string) => `последняя операция ${date}`,
    today: (name: string) => `${name} · сегодня`,
    moreRows: (n: number) => `И еще ${n}`,
    free: (name: string) => `${name} · доступно`,
    busy: "Занято",
    limit: (sum: string) => `лимит ${sum}`,
    noFees: (sum: string, date: string) => `Чтобы не платить проценты, внесите ${sum} до ${date}`,
    owesYou: "вам должны",
    youOwe: "вы должны",
    people: (n: number) => items(n, ["имя", "имени", "имен"]),
    put: "Вложено",
    won: "Прибыль",
    lost: "Убыток",
    nextPay: (sum: string, date: string) => `Ближайший платеж — ${sum}, ${date}`,
    nextGet: (sum: string, date: string) => `Ближайшее поступление — ${sum}, ${date}`,
    owed: "Вам должны · сегодня",
    noOwed: "Вам никто не должен",
    came: (month: string) => `Пришло за ${month}`,
    went: (month: string) => `Ушло за ${month}`,
    transfer: "перевод",
    debts: "Долги · сегодня",
    noDebts: "Долгов нет",
    loans: (n: number) => items(n, ["кредит", "кредита", "кредитов"]),
    debtsCount: (n: number) => items(n, ["долг", "долга", "долгов"]),
    noRate: "без ставки",
    payment: (sum: string) => `платеж ${sum}`,
    payments: (month: string, sum: string) => (month ? `Платежи в ${month} — ${sum}` : `Ближайшие платежи — ${sum}`),
    noConvert: (list: string) => `Без пересчета: ${list}`,
    spendable: (month: string) => `Осталось по планам · ${month}`,
    daysLeft: (n: number, sum: string) => `${items(n, ["день", "дня", "дней"])} с сегодня · по ${sum} в день`,
    allSpent: "Планы месяца уже потрачены",
    noPlans: (month: string) => `Планов на ${month} нет`,
    of: (spent: string, plan: string) => `${spent} из ${plan}`,
    moreItems: (n: number, sum: string) => `Еще ${items(n, ["статья", "статьи", "статей"])} — ${sum}`,
    average: (what: string) => `${what} · в среднем за месяц`,
    fullMonths: (n: number) => items(n, ["полный месяц", "полных месяца", "полных месяцев"]),
    noMonths: "Полных месяцев в учете еще нет",
    plan: (sum: string) => `план ${sum}`,
    all: { expense: "Расходы", income: "Доходы" },
    rates: (date: string) => `Курсы · ${date}`,
    noRates: "Курсов пока нет",
    monthAgo: (sum: string) => `месяц назад ${sum}`,
    currencies: { RUB: "Рубль", USD: "Доллар", EUR: "Евро", GBP: "Фунт", CNY: "Юань" } as Record<string, string>,
    per100: (name: string) => `${name}, за 100`,
    shops: (n: number) => `Запомнил · ${items(n, ["магазин", "магазина", "магазинов"])}`,
    names: (n: number) => `Запомнил · ${items(n, ["название", "названия", "названий"])}`,
    noNames: "Пока ничего не запомнил",
    namesMore: (list: string, n: number) => `${list} и еще ${n}`,
    askEvery: "Спрашиваю каждый раз",
  },
  en: {
    accounts: (n: number) => `${n} ${n === 1 ? "account" : "accounts"}`,
    articles: (n: number) => `${n} ${n === 1 ? "item" : "items"}`,
    ops: (n: number) => (n ? `${n} ${n === 1 ? "operation" : "operations"}` : "no operations"),
    archive: (what: string) => `Archive · ${what}`,
    archiveKind: {
      account: (n: number) => `${n} ${n === 1 ? "account" : "accounts"}`,
      expense: (n: number) => `${n} ${n === 1 ? "expense" : "expenses"}`,
      income: (n: number) => `${n} ${n === 1 ? "income" : "incomes"}`,
    },
    archiveEmpty: "The archive is empty",
    left: (n: number, sum: string) => `${n} not at zero${sum ? `: ${sum}${n > 1 ? " in total" : ""}` : ""}`,
    lastOp: (date: string) => `last operation ${date}`,
    today: (name: string) => `${name} · today`,
    moreRows: (n: number) => `And ${n} more`,
    free: (name: string) => `${name} · available`,
    busy: "Used",
    limit: (sum: string) => `limit ${sum}`,
    noFees: (sum: string, date: string) => `To pay no interest, pay ${sum} by ${date}`,
    owesYou: "owed to you",
    youOwe: "you owe",
    people: (n: number) => `${n} ${n === 1 ? "name" : "names"}`,
    put: "Invested",
    won: "Profit",
    lost: "Loss",
    nextPay: (sum: string, date: string) => `Next payment — ${sum}, ${date}`,
    nextGet: (sum: string, date: string) => `Next repayment — ${sum}, ${date}`,
    owed: "Owed to you · today",
    noOwed: "Nobody owes you",
    came: (month: string) => `In, ${month}`,
    went: (month: string) => `Out, ${month}`,
    transfer: "transfer",
    debts: "Debts · today",
    noDebts: "No debts",
    loans: (n: number) => `${n} ${n === 1 ? "loan" : "loans"}`,
    debtsCount: (n: number) => `${n} ${n === 1 ? "debt" : "debts"}`,
    noRate: "no interest",
    payment: (sum: string) => `payment ${sum}`,
    payments: (month: string, sum: string) => (month ? `Payments in ${month} — ${sum}` : `Next payments — ${sum}`),
    noConvert: (list: string) => `Not converted: ${list}`,
    spendable: (month: string) => `Left in plans · ${month}`,
    daysLeft: (n: number, sum: string) => `${n} ${n === 1 ? "day" : "days"} from today · ${sum} a day`,
    allSpent: "This month's plans are already spent",
    noPlans: (month: string) => `No plans for ${month}`,
    of: (spent: string, plan: string) => `${spent} of ${plan}`,
    moreItems: (n: number, sum: string) => `${n} more ${n === 1 ? "item" : "items"} — ${sum}`,
    average: (what: string) => `${what} · monthly average`,
    fullMonths: (n: number) => `${n} full ${n === 1 ? "month" : "months"}`,
    noMonths: "No full months yet",
    plan: (sum: string) => `plan ${sum}`,
    all: { expense: "Expenses", income: "Income" },
    rates: (date: string) => `Rates · ${date}`,
    noRates: "No rates yet",
    monthAgo: (sum: string) => `a month ago ${sum}`,
    currencies: { RUB: "Ruble", USD: "Dollar", EUR: "Euro", GBP: "Pound", CNY: "Yuan" } as Record<string, string>,
    per100: (name: string) => `${name}, per 100`,
    shops: (n: number) => `Remembered · ${n} ${n === 1 ? "shop" : "shops"}`,
    names: (n: number) => `Remembered · ${n} ${n === 1 ? "name" : "names"}`,
    noNames: "Nothing remembered yet",
    namesMore: (list: string, n: number) => `${list} and ${n} more`,
    askEvery: "I ask every time",
  },
};

const MONTHS_IN = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
// Месяц этого года — без года
const monthOf = (agent: Agent, date: string) => monthYear(agent, date, date.slice(0, 4) !== agent.today.slice(0, 4));
// Сумма без знака валюты: «9 800 из 8 000 ₽»
const bare = (agent: Agent, cents: number) => (agent.lang === "en" ? cash(cents, agent.currency, "en") : cash(cents, agent.currency, "ru").replace(/\s[^\s\d]+$/, ""));
const whole = (cents: number) => Math.round(cents / 100) * 100;
const simple = (title: string): ViewCard => ({ card: { title }, title });

// Сколько операций у статей и счетов и когда была последняя; будущие не в счет
export async function usageOf(agent: Agent): Promise<Map<string, { count: number; last: string }>> {
  const rows = await agent.ctx.db.execute<{ id: string; n: number; last: string }>(sql`
    select id, count(*)::int as n, max(date)::text as last from (
      select ${operations.sourceId} as id, ${operations.date} as date from ${operations}
        where ${operations.bookId} = ${agent.book.id} and ${operations.deletedAt} is null and ${operations.date} <= ${agent.today}
      union all
      select ${operations.targetId}, ${operations.date} from ${operations}
        where ${operations.bookId} = ${agent.book.id} and ${operations.deletedAt} is null and ${operations.date} <= ${agent.today}
    ) used group by id`);
  return new Map(rows.rows.map((row) => [row.id, { count: Number(row.n), last: row.last }]));
}

interface Rest {
  item: Item;
  balance: number;
  // Он же в основной валюте; курса нет — нет и его
  main?: number;
}
async function restsOf(agent: Agent): Promise<Rest[]> {
  const data = await summary(agent.ctx, agent.book, agent.today, agent.today, agent.currency);
  return data.accounts.flatMap((row) => {
    const item = itemById(agent, row.itemId);
    return item ? [{ item, balance: row.balance, ...(row.mainBalance === undefined ? {} : { main: row.mainBalance }) }] : [];
  });
}
// Сумма остатков в основной валюте; без курса хоть у одного — нет суммы
const sumMain = (list: Rest[]) =>
  list.every((row) => row.main !== undefined) ? list.reduce((total, row) => total + row.main!, 0) : undefined;

// Остаток строкой: в своей валюте, серым — в основной
function restRow(agent: Agent, row: Rest, sub: string): CardRow {
  const own = row.item.currency ?? "RUB";
  return {
    item: row.item.id,
    name: row.item.name,
    ...(sub ? { sub } : {}),
    sum: signed(row.balance, own, agent.lang),
    ...(own !== agent.currency && row.main !== undefined && row.balance ? { alt: signed(altRound(row.main), agent.currency, agent.lang) } : {}),
    ...(row.balance < 0 ? { tone: "minus" as const } : {}),
  };
}

// Архив: счета, где остались деньги, — сверху, остальные — новые первыми
async function archiveCard(agent: Agent, kind: Item["kind"]): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const used = await usageOf(agent);
  const list = agent.items.filter((item) => item.kind === kind && item.archived);
  if (!list.length) return simple(say.archiveEmpty);
  const rests = kind === "account" ? new Map((await restsOf(agent)).map((row) => [row.item.id, row])) : new Map<string, Rest>();
  const full = (item: Item) => ((rests.get(item.id)?.balance ?? 0) !== 0 ? 1 : 0);
  const last = (item: Item) => used.get(item.id)?.last ?? "";
  list.sort((a, b) => full(b) - full(a) || last(b).localeCompare(last(a)) || a.name.localeCompare(b.name, agent.lang));
  const left = [...rests.values()].filter((row) => row.item.archived && row.balance !== 0);
  const together = sumMain(left);
  const rows = list.slice(0, ROWS_MAX).map((item): CardRow => {
    const sub = last(item) ? say.lastOp(dayText(agent, last(item))) : say.ops(0);
    const rest = rests.get(item.id);
    return rest ? restRow(agent, rest, sub) : { item: item.id, name: item.name, sub, sum: say.ops(used.get(item.id)?.count ?? 0) };
  });
  const title = say.archive(say.archiveKind[kind](list.length));
  return {
    card: {
      title,
      ...(left.length ? { note: say.left(left.length, together === undefined ? "" : signed(together, agent.currency, agent.lang)) } : {}),
      rows,
      ...(list.length > rows.length ? { rest: say.moreRows(list.length - rows.length) } : {}),
      open: { to: "archive", kind },
    },
    title,
  };
}

// Один счет: остаток крупно, что пришло и ушло за месяц, последние операции
async function accountCard(agent: Agent, item: Item): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const rest = (await restsOf(agent)).find((row) => row.item.id === item.id) ?? { item, balance: 0 };
  const own = item.currency ?? "RUB";
  const ops = await agent.ctx.db
    .select()
    .from(operations)
    .where(
      and(
        eq(operations.bookId, agent.book.id),
        isNull(operations.deletedAt),
        lte(operations.date, agent.today),
        or(eq(operations.sourceId, item.id), eq(operations.targetId, item.id)),
      ),
    )
    .orderBy(desc(operations.date), desc(operations.createdAt));
  // Со стороны счета: зачислено — плюсом, списано — минусом
  const flow = (op: Operation) => (op.targetId === item.id ? (op.targetAmount ?? op.amount) : -op.amount);
  const since = monthStart(agent.today);
  const month = ops.filter((op) => op.date >= since).map(flow);
  const came = month.filter((sum) => sum > 0).reduce((total, sum) => total + sum, 0);
  const went = month.filter((sum) => sum < 0).reduce((total, sum) => total - sum, 0);
  const entries = ops.map(({ sourceId, targetId, amount, targetAmount, date }) => ({ sourceId, targetId, amount, date, ...(targetAmount === null ? {} : { targetAmount }) }));
  const feed = ops.length ? { feed: ops.slice(0, FEED_MAX).map((op) => op.id) } : {};
  const { limit, put } = item.terms ?? {};
  if (limit !== undefined && !item.archived) return { ...(await limitCard(agent, item, rest.balance, entries)), ...feed };
  if (isDebtsItem(item) && !item.archived) return { ...(await namesCard(agent, item, rest)), ...feed };
  const name = monthOf(agent, agent.today);
  const label = say.today(item.name);
  const value = signed(rest.balance, own, agent.lang);
  const alt = own !== agent.currency && rest.main !== undefined && rest.balance ? [signed(altRound(rest.main), agent.currency, agent.lang)] : [];
  // Вложения: сколько вложили и сколько заработали
  const won = put === undefined ? 0 : rest.balance - investedIn(item, entries, put, (id) => itemById(agent, id)?.kind === "account");
  const next = await nextPayment(agent.ctx.db, item, agent.today);
  const pay = next && item.accountType === "loan" ? next.interest + next.principal : 0;
  return {
    card: {
      total: { label, value, ...(rest.balance < 0 ? { tone: "minus" as const } : {}) },
      ...(pay ? { rest: (isLent(item.terms) ? say.nextGet : say.nextPay)(cash(pay, own, agent.lang), dayText(agent, next!.date)) } : {}),
      note: [accountSub(agent, item, agent.currency), ...alt, say.ops(ops.length)].join(" · "),
      ...(put === undefined || ops.length ? {} : { plate: profitPlate(agent, own, rest.balance - won, won) }),
      ...(ops.length
        ? {
            plate: put !== undefined ? profitPlate(agent, own, rest.balance - won, won) : [
              { label: say.came(name), value: `${came ? "+" : ""}${cash(came, own, agent.lang)}`, ...(came ? { tone: "plus" as const } : {}) },
              { label: say.went(name), value: `${went ? "−" : ""}${cash(went, own, agent.lang)}`, ...(went ? { tone: "minus" as const } : {}) },
            ],
            rows: ops.slice(0, 3).map((op): CardRow => {
              const other = op.sourceId === item.id ? op.targetId : op.sourceId;
              const sum = flow(op);
              const date = dayText(agent, op.date);
              return {
                op: op.id,
                item: other,
                name: nameOf(agent, other),
                sub: op.kind === "transfer" ? `${say.transfer} · ${date}` : date,
                sum: `${sum > 0 ? "+" : "−"}${cash(sum, own, agent.lang)}`,
                // Перевод деньги не тратит — без цвета
                ...(op.kind === "transfer" ? {} : { tone: sum > 0 ? ("plus" as const) : ("minus" as const) }),
              };
            }),
            feed: ops.length,
          }
        : {}),
    },
    title: `${label}: ${value}`,
    ...feed,
  };
}

const profitPlate = (agent: Agent, own: string, put: number, won: number) => {
  const say = SAY[agent.lang];
  return [
    { label: say.put, value: cash(put, own, agent.lang) },
    { label: won < 0 ? say.lost : say.won, value: `${won > 0 ? "+" : won < 0 ? "−" : ""}${cash(won, own, agent.lang)}`, ...(won ? { tone: won > 0 ? ("plus" as const) : ("minus" as const) } : {}) },
  ];
};

// Кредитка с лимитом: доступно крупно, занятая часть лимита полосой и сколько
// внести, чтобы не было процентов
async function limitCard(agent: Agent, item: Item, balance: number, entries: Parameters<typeof cardDue>[1]): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const own = item.currency ?? "RUB";
  const terms = item.terms!;
  const limit = terms.limit!;
  const debt = Math.max(-balance, 0);
  const free = cardFree(limit, balance);
  // Как на экране карты: день платежа из напоминаний, нет его — конец льготного
  const until = (await nextPayment(agent.ctx.db, item, agent.today))?.date ?? graceEnd(terms, agent.today);
  const due = until && terms.grace ? cardDue(item, entries, terms, until, agent.today) : 0;
  const label = say.free(item.name);
  const value = signed(free, own, agent.lang);
  return {
    card: {
      total: { label, value, ...(free < 0 ? { tone: "minus" as const } : {}) },
      rows: [{ item: item.id, name: say.busy, sub: say.limit(cash(limit, own, agent.lang)), sum: cash(debt, own, agent.lang), bar: limit ? Math.min(1, Math.round((debt / limit) * 1000) / 1000) : 1, limit: true }],
      ...(due && until ? { rest: say.noFees(cash(due, own, agent.lang), dayText(agent, until)) } : {}),
      ...(entries.length ? { feed: entries.length } : {}),
    },
    title: `${label}: ${value}`,
  };
}

const debtRow = (agent: Agent, one: OpenDebt, sub: string): CardRow => ({
  item: one.accountId,
  name: one.name,
  sub,
  sum: signed(one.sum, one.currency, agent.lang),
  ...(one.sum < 0 ? { tone: "minus" as const } : {}),
});

// Счет «Долги»: остаток и имена
async function namesCard(agent: Agent, item: Item, rest: Rest): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const list = (await openDebts(agent.ctx.db, [item], agent.today)).sort((a, b) => Math.abs(b.sum) - Math.abs(a.sum));
  const label = say.today(item.name);
  const value = signed(rest.balance, item.currency ?? "RUB", agent.lang);
  return {
    card: {
      total: { label, value, ...(rest.balance < 0 ? { tone: "minus" as const } : {}) },
      note: list.length ? say.people(list.length) : say.noDebts,
      ...(list.length ? { rows: list.slice(0, ROWS_MAX).map((one) => debtRow(agent, one, one.sum > 0 ? say.owesYou : say.youOwe)) } : {}),
    },
    title: `${label}: ${value}`,
  };
}

// Кто должен вам: выданные займы и имена из «Долгов»
async function owedCard(agent: Agent): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const rests = (await restsOf(agent)).filter((row) => !row.item.archived && isLent(row.item.terms) && row.balance > 0);
  const names = (await openDebts(agent.ctx.db, agent.items.filter(isDebtsItem), agent.today)).filter((one) => one.sum > 0);
  const list = [
    ...(await Promise.all(
      rests.map(async (row) => {
        const next = await nextPayment(agent.ctx.db, row.item, agent.today);
        const sub = [...(row.item.terms?.who ? [row.item.terms.who] : []), ...(row.item.interestRate ? [rateText(agent.lang, row.item.interestRate)] : []), ...(next ? [dayText(agent, next.date)] : [])].join(" · ");
        return { main: row.main, own: signed(row.balance, row.item.currency ?? "RUB", agent.lang), row: restRow(agent, row, sub) };
      }),
    )),
    ...names.map((one) => ({ main: convert(one.sum, one.currency, agent.currency, agent.rates), own: signed(one.sum, one.currency, agent.lang), row: debtRow(agent, one, itemById(agent, one.accountId)?.name ?? "") })),
  ].sort((a, b) => (b.main ?? 0) - (a.main ?? 0));
  if (!list.length) return simple(say.noOwed);
  const lost = list.filter((one) => one.main === undefined);
  const value = signed(list.reduce((sum, one) => sum + (one.main ?? 0), 0), agent.currency, agent.lang);
  return {
    card: {
      total: { label: say.owed, value },
      rows: list.slice(0, ROWS_MAX).map((one) => one.row),
      ...(lost.length ? { rest: say.noConvert(lost.map((one) => `${one.own} · ${one.row.name}`).join("; ")) } : {}),
    },
    title: `${say.owed}: ${value}`,
  };
}

// Долги: счета с минусом и имена из «Долгов», которым должны вы.
// У кредита — ставка и ближайший платеж
async function debtsCard(agent: Agent): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const boxes = agent.items.filter((item) => isDebtsItem(item) && !item.archived);
  const names = (await openDebts(agent.ctx.db, boxes, agent.today)).filter((one) => one.sum < 0);
  // «Долги» раскладываем по именам; минус без имен остается строкой счета
  const named = new Set(boxes.filter((item) => names.some((one) => one.accountId === item.id)).map((item) => item.id));
  const payments: { date: string; cents: number }[] = [];
  const rests = (await restsOf(agent)).filter((row) => row.balance < 0 && !named.has(row.item.id));
  const list: { main: number | undefined; loan: boolean; own: string; row: CardRow }[] = names.map((one) => ({
    main: convert(one.sum, one.currency, agent.currency, agent.rates),
    loan: false,
    own: signed(one.sum, one.currency, agent.lang),
    row: debtRow(agent, one, itemById(agent, one.accountId)?.name ?? ""),
  }));
  for (const row of rests) {
    const { item } = row;
    const own = item.currency ?? "RUB";
    const { view, limit } = item.terms ?? {};
    let sub = accountSub(agent, item, agent.currency);
    if (!item.archived && item.accountType === "loan" && view !== "debts" && limit === undefined) {
      const next = await nextPayment(agent.ctx.db, item, agent.today);
      // Прежний кредит без платежа: дата начисления, а не сумма
      const pay = next && (item.terms || item.interestPayment) ? next.interest + next.principal : 0;
      const cents = pay && next!.date <= addDays(agent.today, 40) ? convert(pay, own, agent.currency, agent.rates) : undefined;
      if (cents !== undefined) payments.push({ date: next!.date, cents });
      const parts = [
        ...(item.terms?.who ? [item.terms.who] : []),
        ...(item.interestRate ? [rateText(agent.lang, item.interestRate)] : view === "credit-card" ? [] : [say.noRate]),
        ...(pay ? [say.payment(cash(pay, own, agent.lang))] : []),
        ...(next ? [dayText(agent, next.date)] : []),
      ];
      if (parts.length) sub = parts.join(" · ");
    }
    list.push({ main: row.main, loan: item.accountType === "loan" && !item.archived, own: signed(row.balance, own, agent.lang), row: restRow(agent, row, sub) });
  }
  if (!list.length) return simple(say.noDebts);
  list.sort((a, b) => (a.main ?? 0) - (b.main ?? 0));
  const lost = list.filter((one) => one.main === undefined);
  const total = list.reduce((sum, one) => sum + (one.main ?? 0), 0);
  const months = [...new Set(payments.map((row) => row.date.slice(0, 7)))];
  const month = months.length === 1 ? (agent.lang === "en" ? monthYear(agent, `${months[0]}-01`, false) : MONTHS_IN[Number(months[0]!.slice(5, 7)) - 1]!) : "";
  const rest = [
    ...(payments.length ? [say.payments(month, cash(payments.reduce((sum, row) => sum + row.cents, 0), agent.currency, agent.lang))] : []),
    ...(lost.length ? [say.noConvert(lost.map((one) => `${one.own} · ${one.row.name}`).join("; "))] : []),
  ].join(". ");
  const value = signed(total, agent.currency, agent.lang);
  return {
    card: {
      total: { label: say.debts, value, tone: "minus" },
      note: names.length ? say.debtsCount(list.length) : list.every((one) => one.loan) ? say.loans(list.length) : say.accounts(list.length),
      rows: list.slice(0, ROWS_MAX).map((one) => one.row),
      ...(rest ? { rest } : {}),
    },
    title: `${say.debts}: ${value}`,
  };
}

// Сколько можно тратить: остаток планов расходов до конца месяца и по сколько
// в день. Перерасход одной статьи уменьшает остаток остальных: строки
// в сумме дают итог
async function spendableCard(agent: Agent): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const month = monthStart(agent.today);
  const end = monthEndOf(month);
  const name = monthOf(agent, month);
  const data = await summary(agent.ctx, agent.book, month, end, agent.currency);
  const plans = await plansOf(agent.ctx.db, agent.items.map((item) => item.id));
  const list = agent.items
    .filter((item) => item.kind === "expense" && !item.archived && (plans.get(item.id) ?? 0) > 0)
    .map((item) => {
      const plan = plans.get(item.id)!;
      const spent = data.categories
        .filter((row) => row.itemId === item.id && row.currency === agent.currency)
        .reduce((total, row) => total + row.amount, 0);
      return { item, plan, spent, left: plan - spent };
    })
    .sort((a, b) => b.spent / b.plan - a.spent / a.plan);
  if (!list.length) return simple(capital(say.noPlans(name)));
  const left = list.reduce((total, row) => total + row.left, 0);
  const days = daysBetween(agent.today, end) + 1;
  const shown = list.slice(0, TOP_ROWS);
  const more = list.slice(TOP_ROWS);
  const label = say.spendable(name);
  const value = signed(left, agent.currency, agent.lang);
  return {
    card: {
      total: { label, value, ...(left < 0 ? { tone: "minus" as const } : {}) },
      // В день — до целых вниз: столько точно можно
      note: left > 0 ? say.daysLeft(days, cash(Math.floor(left / days / 100) * 100, agent.currency, agent.lang)) : say.allSpent,
      rows: shown.map((row) => ({
        item: row.item.id,
        name: row.item.name,
        sub: say.of(bare(agent, row.spent), cash(row.plan, agent.currency, agent.lang)),
        sum: signed(row.left, agent.currency, agent.lang),
        bar: Math.min(1, Math.round((row.spent / row.plan) * 1000) / 1000),
        ...(row.left < 0 ? { tone: "minus" as const, over: true } : {}),
      })),
      ...(more.length ? { rest: say.moreItems(more.length, signed(more.reduce((total, row) => total + row.left, 0), agent.currency, agent.lang)) } : {}),
    },
    title: `${label}: ${value}`,
  };
}

// В среднем за месяц: последние полные месяцы, пустые тоже считаются.
// Учет моложе — столько полных месяцев, сколько есть
async function averageCard(agent: Agent, input: ReportInput): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const item = input.item;
  const kind = item?.kind === "income" || item?.kind === "expense" ? item.kind : input.kind === "income" ? "income" : "expense";
  const end = monthStart(agent.today);
  const [first] = await agent.ctx.db
    .select({ date: sql<string | null>`min(${operations.date})::text` })
    .from(operations)
    .where(and(eq(operations.bookId, agent.book.id), isNull(operations.deletedAt)));
  let from = shiftMonths(end, -AVERAGE_MONTHS);
  // Учет начат посреди месяца — этот месяц неполный
  if (first?.date) {
    const begun = first.date === monthStart(first.date) ? first.date : shiftMonths(monthStart(first.date), 1);
    if (begun > from) from = begun;
  }
  const months: string[] = [];
  if (first?.date) for (let month = from; month < end; month = shiftMonths(month, 1)) months.push(month);
  if (!months.length) return simple(say.noMonths);
  const to = addDays(end, -1);
  const found = await findOps(agent, {
    from,
    to,
    kind,
    ...(item ? { items: [agent.itemAlias.get(item.id)!] } : {}),
    ...(input.tag ? { tags: [input.tag.ref] } : {}),
  });
  const sums = new Map(months.map((month) => [month, 0]));
  for (const op of found.rows) {
    const { currency, cents } = inMain(agent, op);
    const month = monthStart(op.date);
    if (currency === agent.currency) sums.set(month, (sums.get(month) ?? 0) + cents);
  }
  const total = [...sums.values()].reduce((sum, cents) => sum + cents, 0);
  const top = Math.max(1, ...sums.values());
  const plan = item && item.kind !== "account" ? await planOf(agent, item.id) : 0;
  const subject = [...(item ? [item.name] : []), ...(input.tag ? [`#${input.tag.name}`] : [])].join(", ") || say.all[kind];
  const label = say.average(subject);
  const value = cash(whole(total / months.length), agent.currency, agent.lang);
  return {
    card: {
      total: { label, value },
      note: [say.fullMonths(months.length), ...(plan ? [say.plan(cash(plan, agent.currency, agent.lang))] : [])].join(" · "),
      rows: months.map((month) => ({
        ...(item ? { item: item.id } : input.tag ? { glyph: "tag" as const } : {}),
        name: capital(monthOf(agent, month)),
        sum: cash(whole(sums.get(month)!), agent.currency, agent.lang),
        bar: Math.round((sums.get(month)! / top) * 1000) / 1000,
      })),
      stats: { from, to, kind },
    },
    title: `${label}: ${value}`,
  };
}

// Список расходов или доходов: сумма и операции за этот месяц, план
async function itemsCard(agent: Agent, kind: "expense" | "income"): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const month = monthStart(agent.today);
  const data = await summary(agent.ctx, agent.book, month, agent.today, agent.currency);
  const plans = await plansOf(agent.ctx.db, agent.items.map((item) => item.id));
  const list = agent.items
    .filter((item) => item.kind === kind && !item.archived)
    .map((item) => {
      const lines = data.categories.filter((row) => row.itemId === item.id && row.kind === kind);
      return {
        item,
        sum: lines.filter((row) => row.currency === agent.currency).reduce((total, row) => total + row.amount, 0),
        count: lines.reduce((total, row) => total + row.count, 0),
        plan: plans.get(item.id) ?? 0,
      };
    })
    .sort((a, b) => b.sum - a.sum || b.count - a.count);
  const rows = list.slice(0, ROWS_MAX).map((row) => ({
    item: row.item.id,
    name: row.item.name,
    sub: [say.ops(row.count), ...(row.plan ? [say.plan(cash(row.plan, agent.currency, agent.lang))] : [])].join(" · "),
    sum: cash(row.sum, agent.currency, agent.lang),
  }));
  const title = `${say.all[kind]} · ${say.articles(list.length)}`;
  return {
    card: {
      title,
      cond: [monthOf(agent, month)],
      rows,
      ...(list.length > rows.length ? { rest: say.moreRows(list.length - rows.length) } : {}),
      open: { to: "home", kind },
    },
    title,
  };
}

// Курсы: сколько основной валюты за единицу, сейчас и месяц назад
const RATE_ROWS = ["USD", "EUR", "CNY", "GBP", "RUB"];
function ratesCard(agent: Agent): ViewCard {
  const say = SAY[agent.lang];
  const date = [...agent.rates.dates].reverse().find((day) => day <= agent.today);
  if (!date || !ratesOn(agent.rates, date)) return simple(say.noRates);
  const used = new Set(agent.items.filter((item) => !item.archived).map((item) => item.currency));
  const before = shiftMonths(agent.today, -1);
  // Всегда с копейками: «82,50 ₽»
  const text = (cents: number) => {
    const number = new Intl.NumberFormat(agent.lang === "en" ? "en-GB" : "ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
    const sign = cash(0, agent.currency, agent.lang);
    return sign.replace("0", number);
  };
  const rows = RATE_ROWS.filter((code) => code !== agent.currency && (["USD", "EUR", "CNY"].includes(code) || used.has(code) || agent.currency !== "RUB")).flatMap((code): CardRow[] => {
    // Дешевая валюта — за 100 единиц: иначе «0,01 $»
    const one = convert(100, code, agent.currency, agent.rates, date);
    if (one === undefined) return [];
    const units = one < 10 ? 100 : 1;
    const now = convert(100 * units, code, agent.currency, agent.rates, date)!;
    // Курсы начинаются позже — старый не показываем
    const old = agent.rates.dates[0]! <= before ? convert(100 * units, code, agent.currency, agent.rates, before) : undefined;
    const name = say.currencies[code] ?? code;
    return [{ glyph: "fx", name: units === 100 ? say.per100(name) : name, ...(old === undefined ? {} : { sub: say.monthAgo(text(old)) }), sum: text(now) }];
  });
  const title = say.rates(dayText(agent, date));
  return { card: { title, rows }, title };
}

// Что запомнил: названия по статьям и счетам, частые статьи сверху
function memoryCard(agent: Agent, kind?: Item["kind"], item?: Item): ViewCard {
  const say = SAY[agent.lang];
  const list = agent.memory.filter((row) => (!kind || row.kind === kind) && (!item || row.itemId === item.id));
  if (!list.length) return simple(say.noNames);
  const groups = new Map<string, string[]>();
  for (const row of list) {
    const key = row.ask ? "ask" : (row.itemId ?? "ask");
    groups.set(key, [...(groups.get(key) ?? []), row.name]);
  }
  const rows = [...groups]
    .sort(([a, x], [b, y]) => Number(a === "ask") - Number(b === "ask") || y.length - x.length)
    .slice(0, ROWS_MAX)
    .map(([key, names]): CardRow => ({
      ...(key === "ask" ? { glyph: "ask" as const } : { item: key }),
      name: key === "ask" ? say.askEvery : nameOf(agent, key),
      sub: names.length > 3 ? say.namesMore(names.slice(0, 3).join(", "), names.length - 3) : names.join(", "),
      sum: String(names.length),
    }));
  const title = list.every((row) => row.kind === "expense") ? say.shops(list.length) : say.names(list.length);
  return { card: { title, rows, open: { to: "memory" } }, title };
}

export async function reportCard(agent: Agent, what: ReportName, input: ReportInput): Promise<ViewCard> {
  switch (what) {
    case "archive":
      return archiveCard(agent, input.kind ?? "account");
    case "account":
      return accountCard(agent, input.item!);
    case "debts":
      return debtsCard(agent);
    case "owed":
      return owedCard(agent);
    case "spendable":
      return spendableCard(agent);
    case "average":
      return averageCard(agent, input);
    case "items":
      return itemsCard(agent, input.kind === "income" ? "income" : "expense");
    case "rates":
      return ratesCard(agent);
    case "memory":
      return memoryCard(agent, input.kind, input.item);
  }
}

// Карточка словами — чтобы модель написала вывод по тем же числам
export function reportText(view: ViewCard) {
  const { card } = view;
  return {
    title: view.title,
    ...(card.note ? { note: card.note } : {}),
    ...(card.plate ? { sums: card.plate.map((cell) => `${cell.label}: ${cell.value}`) } : {}),
    ...(card.rows
      ? { rows: card.rows.slice(0, 15).map((row) => [row.name, row.sub, row.sum].filter(Boolean).join(" · ")), ...(card.rows.length > 15 ? { more_rows: card.rows.length - 15 } : {}) }
      : {}),
    ...(card.rest ? { rest: card.rest } : {}),
  };
}
