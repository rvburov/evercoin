// Шаблоны ответов на вопросы (docs/ASSISTANT.md, «Стандарт ответа»).
// Инструменты чтения запоминают, что нашли (View), а карточку из этого
// собирает сервер: заголовок, «Как понял», строки, итог. Модель только
// выбирает шаблон и пишет одну фразу. Названия — ровно как в учете,
// числа — из базы
import { and, eq, inArray, isNull } from "drizzle-orm";
import { operations, repeatRules, type Item, type Operation } from "../../db/schema.js";
import { addDays, daysBetween, monthStart } from "@evercoin/domain";
import type { Lang } from "../push/format.js";
import { summary } from "../ledger/summary.js";
import {
  Filter,
  condOf,
  findOps,
  currencyOf,
  inMain,
  altSum,
  dayText,
  itemById,
  monthEndOf,
  monthYear,
  nameOf,
  opCardRow,
  periodChip,
  planOf,
  sumOf,
  type Agent,
  type CountRange,
  type Totals,
} from "./agent.js";
import { REPORT_NAMES, type CardOption, type CardRow, type ReportName } from "./card.js";
import type { ViewCard } from "./reports.js";
import { accountRow, cash, plural, planRow, repeatSub, signed } from "./rows.js";
import { plansAt } from "../ledger/plans.js";

// Что нашли инструменты: list — операции, total — итог по условию (без
// статей и меток — итог за период четырьмя суммами), top — по группам,
// timeline — по месяцам, неделям или дням, balances — остатки, plans —
// планы месяца, repeats — повторы, report — готовая карточка (reports.ts).
// compare и last собирает сервер
export type View =
  | { t: "list"; filter: unknown; ids: string[] }
  | { t: "total"; filter: unknown; ids: string[]; cents: number; currency: string; sums: string; count: number }
  | { t: "top"; totals: Totals }
  // Метки, статьи или счета по числу операций: «метки, у которых до 10»
  | { t: "groups"; filter: unknown; group: string; range: CountRange; rows: { id: string; name: string; count: number; sum: string }[] }
  | { t: "timeline"; filter: unknown; group: string; rows: { key: string; cents: number; currency: string; count: number }[] }
  | { t: "compare"; subject: string; rows: CompareRow[] }
  | { t: "balances"; date: string }
  | { t: "plans"; month: string }
  | { t: "repeats" }
  // Когда последний раз: самая новая из найденных операций
  | { t: "last"; filter: unknown; ids: string[] }
  | { t: "report"; what: ReportName; view: ViewCard };
// Шаблоны, которые называет модель
export const VIEW_NAMES = ["list", "total", "period", "top", "groups", "compare", "balances", "plans", "repeats", "last", ...REPORT_NAMES] as const;
export type ViewName = (typeof VIEW_NAMES)[number];
export const nameOfView = (view: View): ViewName =>
  view.t === "total" ? (isPeriodOnly(view.filter) ? "period" : "total") : view.t === "timeline" ? "compare" : view.t === "report" ? view.what : view.t;

interface CompareRow {
  label: string;
  cents: number;
  currency: string;
  count: number;
  item?: string;
}

// Строк операций в карточке — до пяти, остальное «Показать все N в ленте»
const LIST_ROWS = 5;

const SAY = {
  ru: {
    found: (n: number, kind?: string) =>
      `${n} ${plural(
        n,
        kind === "expense"
          ? ["расход", "расхода", "расходов"]
          : kind === "income"
            ? ["доход", "дохода", "доходов"]
            : kind === "transfer"
              ? ["перевод", "перевода", "переводов"]
              : ["операция", "операции", "операций"],
      )}`,
    nothing: "Ничего не нашлось",
    subjects: { expense: "Расходы", income: "Доходы", transfer: "Переводы" } as Record<string, string>,
    operations: "Операции",
    opsCount: (n: number) => `${n} ${plural(n, ["операция", "операции", "операций"])}`,
    plan: (sum: string) => `план ${sum}`,
    balance: "Баланс",
    income: "Доход",
    expense: "Расход",
    net: "Итог",
    balanceToday: "Баланс · сегодня",
    balanceOn: (date: string) => `Баланс · на ${date}`,
    noConvert: (list: string) => `Без пересчета: ${list}`,
    ahead: "День еще не наступил: считаю по операциям до сегодня",
    zeros: (n: number) => `с нулем еще ${n} ${plural(n, ["счет", "счета", "счетов"])}`,
    inArchive: (n: number, sum: string) => `в архиве ${n} ${plural(n, ["счет", "счета", "счетов"])}, ${sum}`,
    allOfTime: "За все время",
    anySum: "Без суммы",
    whole: (period: string, month: boolean) => (month ? `Весь ${period}` : `Все за ${period}`),
    last: (what: string) => `${what} · последний раз`,
    ago: (n: number) => (n === 0 ? "сегодня" : n === 1 ? "вчера" : `${n} ${plural(n, ["день", "дня", "дней"])} назад`),
    plans: (month: string) => `Планы · ${month}`,
    spentOf: (spent: string, plan: string, n: number) => `Потрачено ${spent} из ${plan} · ${n} ${plural(n, ["статья", "статьи", "статей"])}`,
    noPlans: (month: string) => `Планов на ${month} нет`,
    repeats: (n: number) => `Запланировано · ${n}`,
    noRepeats: "Ничего не запланировано",
    noAmount: "Без суммы",
    transfer: "Перевод между счетами",
    and: (a: string, b: string) => `${a} и ${b}`,
    byParts: { month: "по месяцам", week: "по неделям", day: "по дням" } as Record<string, string>,
    diff: "Разница",
    allTime: "за все время",
    moreRows: (n: number) => `И еще ${n}`,
    basis: {
      list: (cond: string) => (cond ? `операции: ${cond}` : "операции"),
      total: (cond: string) => (cond ? `суммы: ${cond}` : "суммы"),
      period: (period: string) => `итоги: ${period}`,
      top: (period: string) => (period ? `по статьям: ${period}` : "по статьям"),
      compare: "сравнение",
      balances: (date: string) => `остатки на ${date}`,
      plans: (month: string) => `планы: ${month}`,
      repeats: "повторы",
      last: (cond: string) => (cond ? `последняя операция: ${cond}` : "последняя операция"),
    },
    today: "сегодня",
  },
  en: {
    found: (n: number, kind?: string) =>
      `${n} ${
        kind === "expense"
          ? n === 1 ? "expense" : "expenses"
          : kind === "income"
            ? n === 1 ? "income" : "incomes"
            : kind === "transfer"
              ? n === 1 ? "transfer" : "transfers"
              : n === 1 ? "operation" : "operations"
      }`,
    nothing: "Nothing found",
    subjects: { expense: "Expenses", income: "Income", transfer: "Transfers" } as Record<string, string>,
    operations: "Operations",
    opsCount: (n: number) => `${n} ${n === 1 ? "operation" : "operations"}`,
    plan: (sum: string) => `plan ${sum}`,
    balance: "Balance",
    income: "Income",
    expense: "Expenses",
    net: "Net",
    balanceToday: "Balance · today",
    balanceOn: (date: string) => `Balance · on ${date}`,
    noConvert: (list: string) => `Not converted: ${list}`,
    ahead: "That day is still ahead: counting operations up to today",
    zeros: (n: number) => `${n} more at zero`,
    inArchive: (n: number, sum: string) => `${n} ${n === 1 ? "account" : "accounts"} in the archive, ${sum}`,
    allOfTime: "All time",
    anySum: "Any amount",
    whole: (period: string, _month: boolean) => `All of ${period}`,
    last: (what: string) => `${what} · last time`,
    ago: (n: number) => (n === 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`),
    plans: (month: string) => `Plans · ${month}`,
    spentOf: (spent: string, plan: string, n: number) => `Spent ${spent} of ${plan} · ${n} ${n === 1 ? "item" : "items"}`,
    noPlans: (month: string) => `No plans for ${month}`,
    repeats: (n: number) => `Planned · ${n}`,
    noRepeats: "Nothing planned",
    noAmount: "No amount",
    transfer: "Transfer between accounts",
    and: (a: string, b: string) => `${a} and ${b}`,
    byParts: { month: "by month", week: "by week", day: "by day" } as Record<string, string>,
    diff: "Difference",
    allTime: "all time",
    moreRows: (n: number) => `And ${n} more`,
    basis: {
      list: (cond: string) => (cond ? `operations: ${cond}` : "operations"),
      total: (cond: string) => (cond ? `sums: ${cond}` : "sums"),
      period: (period: string) => `totals: ${period}`,
      top: (period: string) => (period ? `by item: ${period}` : "by item"),
      compare: "comparison",
      balances: (date: string) => `balances on ${date}`,
      plans: (month: string) => `plans: ${month}`,
      repeats: "repeats",
      last: (cond: string) => (cond ? `last operation: ${cond}` : "last operation"),
    },
    today: "today",
  },
};

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// Период из условия: «декабрь», «3 – 9 ноября»; месяц текущего года — без года
export function periodLabel(agent: Agent, from?: string, to?: string): string {
  if (from && to && from === monthStart(from) && to === monthEndOf(from))
    return monthYear(agent, from, from.slice(0, 4) !== agent.today.slice(0, 4));
  return periodChip(agent, from, to) ?? "";
}

// О чем итог: статьи и метки из условия, иначе вид операций
function subjectOf(agent: Agent, raw: unknown): { subject: string; item?: Item; kind?: string; from?: string; to?: string } {
  const filter = Filter.safeParse(raw ?? {}).data ?? {};
  const say = SAY[agent.lang];
  const picked = (filter.items ?? []).map((ref) => agent.aliases.get(ref.trim())).filter((item): item is Item => !!item);
  const tags = (filter.tags ?? []).map((ref) => agent.tagAliases.get(ref.trim())?.name).filter((name): name is string => !!name);
  const names = [...picked.map((item) => item.name), ...tags.map((name) => `#${name}`)];
  const subject = names.length
    ? names.length > 2
      ? `${names.slice(0, 2).join(", ")} +${names.length - 2}`
      : names.join(", ")
    : filter.text?.trim()
      ? `«${filter.text.trim().slice(0, 30)}»`
      : filter.kind
        ? say.subjects[filter.kind]!
        : say.operations;
  let from = filter.from ?? undefined;
  let to = filter.to ?? undefined;
  if (from && to && from > to) [from, to] = [to, from];
  return {
    subject,
    ...(picked.length === 1 && !tags.length && picked[0]!.kind !== "account" ? { item: picked[0] } : {}),
    ...(filter.kind ? { kind: filter.kind } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

// Итог по условию без отбора по статьям, меткам, тексту и суммам — итог периода
export function isPeriodOnly(raw: unknown): boolean {
  const filter = Filter.safeParse(raw ?? {}).data;
  if (!filter?.from || !filter.to) return false;
  return !filter.items?.length && !filter.tags?.length && !filter.text?.trim() && !filter.min && !filter.max && !filter.ops?.length && !filter.repeat && !filter.no_tags;
}

// Подпись «Как посчитал» для свободного ответа
export function basisOf(agent: Agent, view: View): string {
  const say = SAY[agent.lang];
  switch (view.t) {
    case "list":
      return say.basis.list(condOf(agent, view.filter).join(", "));
    case "total": {
      const filter = Filter.safeParse(view.filter ?? {}).data;
      return isPeriodOnly(view.filter)
        ? say.basis.period(periodLabel(agent, filter?.from ?? undefined, filter?.to ?? undefined))
        : say.basis.total(condOf(agent, view.filter).join(", "));
    }
    case "timeline":
      return say.basis.total(condOf(agent, view.filter).join(", "));
    case "top":
      return say.basis.top(periodLabel(agent, view.totals.from, view.totals.to));
    case "groups":
      return `${groupTitle(agent, view)}: ${rangeText(agent, view.range)}`;
    case "compare":
      return say.basis.compare;
    case "balances":
      return say.basis.balances(view.date === agent.today ? say.today : dayText(agent, view.date));
    case "plans":
      return say.basis.plans(monthYear(agent, view.month, view.month.slice(0, 4) !== agent.today.slice(0, 4)));
    case "repeats":
      return say.basis.repeats;
    case "last":
      return say.basis.last(condOf(agent, view.filter).join(", "));
    case "report":
      return view.view.title;
  }
}

async function opsByIds(agent: Agent, ids: string[]): Promise<Operation[]> {
  if (!ids.length) return [];
  const rows = await agent.ctx.db
    .select()
    .from(operations)
    .where(and(eq(operations.bookId, agent.book.id), inArray(operations.id, ids), isNull(operations.deletedAt)));
  const byId = new Map(rows.map((op) => [op.id, op]));
  return ids.map((id) => byId.get(id)).filter((op): op is Operation => !!op);
}

// Ничего не нашлось — чем ослабить условие: без периода, без суммы, без
// остального. Предлагаем только то, где операции есть
async function widerOptions(agent: Agent, raw: unknown): Promise<CardOption[]> {
  const say = SAY[agent.lang];
  const filter = Filter.safeParse(raw ?? {}).data;
  if (!filter || filter.ops?.length) return [];
  const { from, to, min, max, ...other } = filter;
  const dated = Boolean(from || to);
  const summed = Boolean(min || max);
  const rest = Boolean(other.kind || other.items?.length || other.tags?.length || other.no_tags || other.text?.trim() || other.repeat);
  const wholeMonth = Boolean(from && to && from === monthStart(from) && to === monthEndOf(from));
  const tries: [string, Record<string, unknown>][] = [
    ...(dated && (rest || summed) ? [[say.allOfTime, { ...other, min, max }] as [string, Record<string, unknown>]] : []),
    ...(summed && (rest || dated) ? [[say.anySum, { ...other, from, to }] as [string, Record<string, unknown>]] : []),
    ...(dated && (rest || summed)
      ? [[say.whole(periodLabel(agent, from ?? undefined, to ?? undefined), wholeMonth), { from, to }] as [string, Record<string, unknown>]]
      : []),
  ];
  const found = await Promise.all(tries.map(([, wide]) => findOps(agent, wide, 1).then((result) => result.rows.length > 0, () => false)));
  return tries.filter((_, index) => found[index]).map(([label]) => ({ label }));
}

// Когда последний раз: дата крупно, сколько дней прошло, сама операция
async function lastCard(agent: Agent, view: Extract<View, { t: "last" }>): Promise<ViewCard> {
  const all = await opsByIds(agent, view.ids.slice(0, 5000));
  const past = all.filter((op) => op.date <= agent.today);
  const newest = past.reduce<Operation | undefined>((best, op) => (!best || op.date > best.date ? op : best), undefined);
  if (!newest) return listCard(agent, { t: "list", filter: view.filter, ids: [] });
  const say = SAY[agent.lang];
  const label = say.last(subjectOf(agent, view.filter).subject);
  const date = dayText(agent, newest.date);
  return {
    card: {
      total: { label, value: date },
      note: say.ago(daysBetween(newest.date, agent.today)),
      rows: [opCardRow(agent, newest)],
      feed: view.ids.length,
    },
    title: `${label}: ${date}`,
    feed: view.ids,
  };
}

// Операции: «2 перевода · 10 800 ₽», «Как понял», до пяти строк, как
// в ленте, и «Показать все N в ленте»
async function listCard(agent: Agent, view: Extract<View, { t: "list" }>): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const cond = condOf(agent, view.filter);
  if (!view.ids.length) {
    const options = await widerOptions(agent, view.filter);
    return { card: { title: say.nothing, ...(cond.length ? { cond } : {}), ...(options.length ? { options } : {}) }, title: say.nothing };
  }
  // Сумма и вид — по всем найденным, строки — первые пять
  const all = await opsByIds(agent, view.ids.slice(0, 5000));
  const kinds = new Set(all.map((op) => op.kind));
  const kind = kinds.size === 1 ? all[0]!.kind : undefined;
  const title = say.found(view.ids.length, kind);
  return {
    card: {
      title,
      ...(kind ? sumOf(agent, all) : {}),
      ...(cond.length ? { cond } : {}),
      rows: all.slice(0, LIST_ROWS).map((op) => opCardRow(agent, op)),
      feed: view.ids.length,
    },
    title,
    feed: view.ids,
  };
}

// Итог по статье, счету или метке: сумма крупно, число операций, план
// полосой — у целого месяца
async function totalCard(agent: Agent, view: Extract<View, { t: "total" }>): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const what = subjectOf(agent, view.filter);
  const period = periodLabel(agent, what.from, what.to);
  const label = [what.subject, period].filter(Boolean).join(" · ");
  const month = what.from && what.to && what.from === monthStart(what.from) && what.to === monthEndOf(what.from) ? what.from : undefined;
  const item = what.item;
  const plan = item && month ? await planOf(agent, item.id, month) : 0;
  const note = [say.opsCount(view.count), ...(plan ? [say.plan(cash(plan, "RUB", agent.lang))] : [])].join(" · ");
  const kind = item ? item.kind : what.kind;
  return {
    card: {
      total: { label, value: view.sums || cash(0, "RUB", agent.lang) },
      note,
      ...(item && month && plan ? { bar: { item: item.id, month: month.slice(0, 7) } } : {}),
      ...(view.count ? { feed: view.count } : {}),
      ...(what.from && what.to
        ? { stats: { from: what.from, to: what.to, ...(kind === "income" || kind === "expense" ? { kind } : {}) } }
        : {}),
    },
    title: `${label}: ${view.sums}`,
    ...(view.count ? { feed: view.ids } : {}),
  };
}

// Итог за период — четыре суммы, как на плашке: Баланс | Доход | Расход | Итог
async function periodCard(agent: Agent, view: { from: string; to: string }): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const data = await summary(agent.ctx, agent.book, view.from, view.to, agent.currency);
  const main = agent.currency;
  const row = data.totals.find((line) => line.currency === main) ?? { currency: main, balance: 0, income: 0, expense: 0, net: 0 };
  const others = data.totals.filter((line) => line.currency !== main && (line.balance || line.income || line.expense));
  const title = capital(periodLabel(agent, view.from, view.to));
  const lang = agent.lang;
  return {
    card: {
      title,
      plate: [
        { label: say.balance, value: signed(row.balance, main, lang), ...(row.balance < 0 ? { tone: "minus" as const } : {}) },
        { label: say.income, value: `+${cash(row.income, main, lang)}`, tone: "plus" },
        { label: say.expense, value: `−${cash(row.expense, main, lang)}`, tone: "minus" },
        { label: say.net, value: `${row.net < 0 ? "−" : "+"}${cash(row.net, main, lang)}`, tone: row.net < 0 ? "minus" : "plus" },
      ],
      ...(others.length
        ? { rest: say.noConvert(others.map((line) => `${line.net < 0 ? "−" : "+"}${cash(line.net, line.currency, lang)}`).join(" · ")) }
        : {}),
      stats: { from: view.from, to: view.to },
    },
    title,
  };
}

// Больше всего: итог крупно, пять крупных с долей, остальное строкой
function topCard(agent: Agent, view: Extract<View, { t: "top" }>): ViewCard | null {
  const totals = view.totals;
  if (!totals.rows.length || totals.currencies !== 1) return null;
  const lang = agent.lang;
  const say = TOP[lang];
  // Доли — без копеек: сумма целиком помещается в строку
  const money = (cents: number) => cash(Math.round(cents / 100) * 100, totals.currency, lang);
  const all = totals.cents || 1;
  const rest = totals.rows.slice(5);
  const base = totals.kind === "income" ? say.incomes : totals.kind === "expense" ? say.expenses : say.total;
  const period = totals.from && totals.to ? periodLabel(agent, totals.from, totals.to) : "";
  const label = period ? say.over(base, period) : base;
  return {
    card: {
      rank: {
        label,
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
    },
    title: `${label}: ${money(totals.cents)}`,
  };
}

// «20 меток», «3 статьи»: сколько подошло
function groupTitle(agent: Agent, view: Extract<View, { t: "groups" }>): string {
  const n = view.rows.length;
  if (agent.lang === "en") return `${n} ${view.group === "tag" ? "tag" : view.group === "account" ? "account" : "item"}${n === 1 ? "" : "s"}`;
  return `${n} ${plural(n, view.group === "tag" ? ["метка", "метки", "меток"] : view.group === "account" ? ["счет", "счета", "счетов"] : ["статья", "статьи", "статей"])}`;
}

// «до 10 операций», «от 100 операций», «без операций»
function rangeText(agent: Agent, { min, max }: CountRange): string {
  const en = agent.lang === "en";
  const ops = (n: number) => (en ? `${n} ${n === 1 ? "operation" : "operations"}` : `${n} ${n % 10 === 1 && n % 100 !== 11 ? "операции" : "операций"}`);
  if (max === 0) return en ? "no operations" : "без операций";
  if (min && max) return en ? `${min}–${ops(max)}` : `${min}–${max} ${plural(max, ["операция", "операции", "операций"])}`;
  if (max !== undefined) return en ? `up to ${ops(max)}` : `до ${ops(max)}`;
  return en ? `from ${ops(min ?? 0)}` : `от ${ops(min ?? 0)}`;
}

// Метки, статьи или счета по числу операций: справа число, мелко —
// статья метки и сумма
const GROUP_ROWS = 60;
function groupsCard(agent: Agent, view: Extract<View, { t: "groups" }>): ViewCard {
  const say = SAY[agent.lang];
  const chips = condOf(agent, view.filter);
  const filter = Filter.safeParse(view.filter ?? {}).data ?? {};
  const cond = [rangeText(agent, view.range), ...(filter.from || filter.to ? [] : [say.allTime]), ...chips];
  const title = view.rows.length ? groupTitle(agent, view) : say.nothing;
  const rows: CardRow[] = view.rows.slice(0, GROUP_ROWS).map((row) => {
    const parent = view.group === "tag" ? agent.tags.find((tag) => tag.id === row.id)?.itemId : undefined;
    const sub = [parent ? itemById(agent, parent)?.name : undefined, row.sum].filter(Boolean).join(" · ");
    return {
      ...(view.group === "tag" ? { glyph: "tag" as const } : { item: row.id }),
      name: row.name,
      ...(sub ? { sub } : {}),
      sum: say.opsCount(row.count),
    };
  });
  return {
    card: { title, cond, ...(rows.length ? { rows } : {}), ...(view.rows.length > rows.length ? { rest: say.moreRows(view.rows.length - rows.length) } : {}) },
    title,
  };
}

const TOP = {
  ru: {
    incomes: "Доходы",
    expenses: "Расходы",
    total: "Всего",
    over: (what: string, period: string) => `${what} за ${period}`,
    more: (n: number, sum: string, group: string) =>
      `Еще ${n} ${plural(
        n,
        group === "account" ? ["счет", "счета", "счетов"] : group === "tag" ? ["метка", "метки", "меток"] : ["статья", "статьи", "статей"],
      )} — ${sum}`,
  },
  en: {
    incomes: "Income",
    expenses: "Expenses",
    total: "Total",
    over: (what: string, period: string) => `${what}, ${period}`,
    more: (n: number, sum: string, group: string) =>
      `${n} more ${group === "account" ? (n === 1 ? "account" : "accounts") : group === "tag" ? (n === 1 ? "tag" : "tags") : n === 1 ? "item" : "items"} — ${sum}`,
  },
};

// Сравнение: строки с полосой от большего, у двух — разница суммой и процентом
function compareCard(agent: Agent, view: Extract<View, { t: "compare" }>): ViewCard {
  const say = SAY[agent.lang];
  const lang = agent.lang;
  const top = Math.max(1, ...view.rows.map((row) => row.cents));
  const rows: CardRow[] = view.rows.map((row) => ({
    ...(row.item ? { item: row.item } : {}),
    name: row.label,
    sub: say.opsCount(row.count),
    sum: cash(row.cents, row.currency, lang),
    bar: Math.round((row.cents / top) * 1000) / 1000,
  }));
  const [a, b] = view.rows;
  const diff =
    view.rows.length === 2 && a && b && a.currency === b.currency
      ? (() => {
          const delta = b.cents - a.cents;
          const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
          const percent = a.cents ? ` · ${sign}${Math.round(Math.abs(delta / a.cents) * 100)}%` : "";
          return [{ label: say.diff, now: `${sign}${cash(Math.abs(delta), a.currency, lang)}${percent}` }];
        })()
      : undefined;
  return { card: { title: view.subject, rows, ...(diff ? { diff } : {}) }, title: view.subject };
}

// Сравнение из двух и больше итогов: подписи — чем они отличаются
export function compareOf(agent: Agent, list: Extract<View, { t: "total" }>[]): Extract<View, { t: "compare" }> | null {
  if (list.length < 2) return null;
  const say = SAY[agent.lang];
  const parts = list.slice(-4).map((view) => ({ view, what: subjectOf(agent, view.filter) }));
  const periods = parts.map(({ what }) => periodLabel(agent, what.from, what.to));
  const subjects = parts.map(({ what }) => what.subject);
  const samePeriod = new Set(periods).size === 1;
  const sameSubject = new Set(subjects).size === 1;
  const labels = parts.map((_, index) => (samePeriod || !sameSubject ? subjects[index]! : capital(periods[index]!)));
  const join = (values: string[]) => (values.length === 2 ? say.and(values[0]!, values[1]!) : values.join(", "));
  const subject = sameSubject
    ? `${subjects[0]} · ${join(periods)}`
    : samePeriod
      ? [join(subjects), periods[0]].filter(Boolean).join(" · ")
      : join(subjects);
  return {
    t: "compare",
    subject,
    rows: parts.map(({ view, what }, index) => ({
      label: labels[index]!,
      cents: view.cents,
      currency: view.currency,
      count: view.count,
      ...(what.item ? { item: what.item.id } : {}),
    })),
  };
}

// По месяцам, неделям или дням — тоже сравнение
export function timelineOf(
  agent: Agent,
  raw: unknown,
  group: string,
  list: { key: string; cents: number; currency: string; count: number }[],
): Extract<View, { t: "compare" }> {
  const say = SAY[agent.lang];
  const what = subjectOf(agent, raw);
  const label = (key: string) =>
    group === "month"
      ? capital(monthYear(agent, `${key}-01`, key.slice(0, 4) !== agent.today.slice(0, 4)))
      : group === "week"
        ? `${dayText(agent, key)} – ${dayText(agent, addDays(key, 6))}`
        : dayText(agent, key);
  return {
    t: "compare",
    subject: [what.subject, say.byParts[group]].filter(Boolean).join(" · "),
    rows: list.slice(-12).map((row) => ({ label: label(row.key), cents: row.cents, currency: row.currency, count: row.count, ...(what.item ? { item: what.item.id } : {}) })),
  };
}

// Остатки: баланс крупно, как на главной, счета с деньгами — от большего
// в основной валюте, долги в конце. Пустые и архивные — одной строкой
async function balancesCard(agent: Agent, view: Extract<View, { t: "balances" }>): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const data = await summary(agent.ctx, agent.book, view.date, view.date, agent.currency);
  const main = agent.currency;
  // Счета в других валютах — по курсу на дату, серым под остатком; без курса — строкой «Без пересчета»
  const list = data.accounts
    .map((row) => ({ item: itemById(agent, row.itemId), balance: row.balance, currency: row.currency, inMain: row.mainBalance }))
    .filter((row): row is { item: Item; balance: number; currency: string; inMain: number | undefined } => !!row.item)
    .sort((a, b) => (b.inMain ?? b.balance) - (a.inMain ?? a.balance));
  const full = list.filter((row) => row.balance !== 0);
  const own = full.filter((row) => row.inMain !== undefined && !row.item.archived);
  // Архивный счет с остатком входит в баланс, если его учитывают
  const archived = full.filter((row) => row.inMain !== undefined && row.item.archived && row.item.included);
  const others = full.filter((row) => row.inMain === undefined && (!row.item.archived || row.item.included));
  const zeros = list.filter((row) => row.balance === 0 && !row.item.archived).length;
  const total = data.totals.find((line) => line.currency === main)?.balance ?? 0;
  const label = view.date === agent.today ? say.balanceToday : say.balanceOn(dayText(agent, view.date));
  const tail = [
    ...(zeros ? [say.zeros(zeros)] : []),
    ...(archived.length ? [say.inArchive(archived.length, signed(archived.reduce((sum, row) => sum + row.inMain!, 0), main, agent.lang))] : []),
  ].join(" · ");
  const rest = [
    ...(others.length ? [say.noConvert(others.map((row) => `${signed(row.balance, row.currency, agent.lang)} · ${row.item.name}`).join("; "))] : []),
    ...(tail ? [capital(tail)] : []),
  ].join(". ");
  return {
    card: {
      total: { label, value: signed(total, main, agent.lang), ...(total < 0 ? { tone: "minus" as const } : {}) },
      ...(view.date > agent.today ? { note: say.ahead } : {}),
      rows: own.map((row) => accountRow(agent, row.item, row.balance, main, row.inMain)),
      ...(rest ? { rest } : {}),
    },
    title: `${label}: ${signed(total, main, agent.lang)}`,
  };
}

// Планы месяца: потрачено из плана, сначала перерасход
async function plansCard(agent: Agent, view: Extract<View, { t: "plans" }>): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const month = view.month;
  const data = await summary(agent.ctx, agent.book, month, monthEndOf(month), agent.currency);
  const planOfItem = await plansAt(agent.ctx.db, agent.items.map((item) => item.id), month);
  const rows = agent.items
    .filter((item) => item.kind === "expense" && !item.archived && (planOfItem.get(item.id) ?? 0) > 0)
    .map((item) => ({
      item,
      plan: planOfItem.get(item.id)!,
      spent: data.categories.filter((row) => row.itemId === item.id).reduce((total, row) => total + row.amount, 0),
    }))
    .sort((a, b) => b.spent / b.plan - a.spent / a.plan);
  const name = monthYear(agent, month, month.slice(0, 4) !== agent.today.slice(0, 4));
  if (!rows.length) return { card: { title: capital(say.noPlans(name)) }, title: capital(say.noPlans(name)) };
  const spent = rows.reduce((total, row) => total + row.spent, 0);
  const plan = rows.reduce((total, row) => total + row.plan, 0);
  const title = say.plans(name);
  return {
    card: {
      title,
      note: say.spentOf(cash(spent, "RUB", agent.lang).replace(/\s₽$/, ""), cash(plan, "RUB", agent.lang), rows.length),
      rows: rows.map((row) => planRow(agent, row.item, row.spent, row.plan)),
    },
    title,
  };
}

// Повторы: ближайшие сверху, мелко — как часто и когда следующий
async function repeatsCard(agent: Agent): Promise<ViewCard> {
  const say = SAY[agent.lang];
  const rules = await agent.ctx.db
    .select()
    .from(repeatRules)
    .where(and(eq(repeatRules.bookId, agent.book.id), isNull(repeatRules.deletedAt)));
  const live = rules.filter((rule) => rule.nextDate).sort((a, b) => a.nextDate!.localeCompare(b.nextDate!));
  if (!live.length) return { card: { title: say.noRepeats }, title: say.noRepeats };
  const rows: CardRow[] = live.map((rule) => {
    const source = itemById(agent, rule.sourceId);
    const target = itemById(agent, rule.targetId);
    const kind = source?.kind === "income" ? "income" : target?.kind === "expense" ? "expense" : "transfer";
    const main = kind === "income" ? rule.sourceId : kind === "expense" ? rule.targetId : rule.sourceId;
    const currency = currencyOf(agent, { kind, sourceId: rule.sourceId, targetId: rule.targetId });
    // Напоминание деньги не меняет — сумма без знака и цвета; без суммы — словами
    const quiet = rule.mode === "reminder" || !rule.amount;
    const sum = rule.amount ? cash(rule.amount, currency, agent.lang) : say.noAmount;
    return {
      item: main,
      name: kind === "transfer" ? say.transfer : nameOf(agent, main),
      sub: repeatSub(agent, rule),
      sum: quiet || kind === "transfer" ? sum : kind === "income" ? `+${sum}` : `−${sum}`,
      ...(quiet || kind === "transfer" ? {} : { tone: kind === "income" ? ("plus" as const) : ("minus" as const) }),
      // Повтор в другой валюте: серым — по курсу дня следующей операции
      ...(() => {
        const alt = kind === "transfer" || !rule.amount ? undefined : altSum(agent, rule.amount, currency, rule.nextDate ?? undefined);
        return alt ? { alt } : {};
      })(),
    };
  });
  const title = say.repeats(live.length);
  return { card: { title, rows }, title };
}

export async function viewCard(agent: Agent, view: View): Promise<ViewCard | null> {
  switch (view.t) {
    case "list":
      return listCard(agent, view);
    case "total": {
      const filter = Filter.safeParse(view.filter ?? {}).data;
      return isPeriodOnly(view.filter) && filter?.from && filter.to
        ? periodCard(agent, { from: filter.from, to: filter.to })
        : totalCard(agent, view);
    }
    case "top":
      return topCard(agent, view);
    case "groups":
      return groupsCard(agent, view);
    case "timeline":
      return compareCard(agent, timelineOf(agent, view.filter, view.group, view.rows));
    case "compare":
      return compareCard(agent, view);
    case "balances":
      return balancesCard(agent, view);
    case "plans":
      return plansCard(agent, view);
    case "repeats":
      return repeatsCard(agent);
    case "last":
      return lastCard(agent, view);
    case "report":
      return view.view;
  }
}

// Какой шаблон показать: названный моделью — последний такой, сравнение —
// из двух и больше итогов; не назван — единственный найденный или итоги подряд
export function pickView(agent: Agent, name: string | null | undefined): View | null {
  const views = agent.views;
  const totals = views.filter((view): view is Extract<View, { t: "total" }> => view.t === "total");
  const last = (want: ViewName) => [...views].reverse().find((view) => nameOfView(view) === want) ?? null;
  if (name === "compare") return last("compare") ?? compareOf(agent, totals);
  if (name === "total") return last("total") ?? last("period");
  if (name === "last") {
    const list = [...views].reverse().find((view): view is Extract<View, { t: "list" }> => view.t === "list");
    return list ? { t: "last", filter: list.filter, ids: list.ids } : null;
  }
  if (name && (VIEW_NAMES as readonly string[]).includes(name)) return last(name as ViewName);
  if (views.length === 1) return views[0]!;
  if (totals.length >= 2 && totals.length === views.length) return compareOf(agent, totals);
  return null;
}

// Итог по условию — для быстрых вопросов без инструментов
export async function totalView(agent: Agent, filter: Record<string, unknown>): Promise<Extract<View, { t: "total" }>> {
  const found = await findOps(agent, filter);
  return totalOf(agent, filter, found.rows);
}

export function totalOf(agent: Agent, filter: unknown, rows: Operation[]): Extract<View, { t: "total" }> {
  // В основной валюте по курсу дня операции; без курса — в своей
  const sums = new Map<string, number>();
  for (const op of rows) {
    const { currency, cents } = inMain(agent, op);
    sums.set(currency, (sums.get(currency) ?? 0) + cents);
  }
  const [first] = [...sums].sort((a, b) => b[1] - a[1]);
  return {
    t: "total",
    filter,
    ids: rows.map((op) => op.id),
    cents: first?.[1] ?? 0,
    currency: first?.[0] ?? agent.currency,
    sums: [...sums].map(([currency, cents]) => cash(cents, currency, agent.lang)).join(" · "),
    count: rows.length,
  };
}

export type { Lang };
