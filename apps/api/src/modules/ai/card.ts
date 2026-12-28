// Карточка ответа помощника — блоки вместо строк «ключ: значение»
// (вариант В, стандарт — docs/ASSISTANT.md). Сервер собирает ее из того,
// что нашли и сделали инструменты: модель только вызывает их и пишет одну
// фразу. Блоки: статус, итог, «Как понял», строки на объект или шаги,
// «Что мешает» с выбором, кнопки. Названия статусов и меток строк —
// в shared/strings (assistant.card), остальное сервер пишет сам на языке
// из настроек.
import { z } from "zod";
import type { Lang } from "../push/format.js";

// Ответы инструмента report (reports.ts)
export const REPORT_NAMES = ["archive", "account", "debts", "owed", "spendable", "average", "items", "rates", "memory"] as const;
export type ReportName = (typeof REPORT_NAMES)[number];

const Tone = z.enum(["plus", "minus"]);

// ask — уточняю, idea — предлагаю, wait — ждет подтверждения, recorded —
// записано, edited — изменено, deleted — удалено, done — сделано,
// cancelled — отменено до выполнения, undone — отменено после, refused —
// не сделаю
export const CardStatus = z.enum(["ask", "idea", "wait", "recorded", "edited", "deleted", "done", "cancelled", "undone", "refused"]);
export type CardStatus = z.infer<typeof CardStatus>;

// Строка на объект: операция (op — ее UUID, нажатие открывает ее), статья
// (item — круг статьи) или группа операций. Справа одно из: было → стало,
// метка действия или сумма
export const CardRow = z.object({
  op: z.string().optional(),
  item: z.string().optional(),
  name: z.string(),
  sub: z.string().optional(),
  was: z.string().optional(),
  now: z.string().optional(),
  tag: z.enum(["delete", "archive", "choose"]).optional(),
  sum: z.string().optional(),
  // Сумма в другой валюте: та же в основной по курсу, серым под sum
  alt: z.string().optional(),
  tone: Tone.optional(),
  // Полоса под строкой во всю ширину: доля плана или от большего (0–1), over — перерасход
  bar: z.number().optional(),
  over: z.boolean().optional(),
  // Полоса — занятая часть лимита карты
  limit: z.boolean().optional(),
  // Счет в архиве — серым
  muted: z.boolean().optional(),
  // Строка — метка: вместо круга статьи значок #; ask — магазин, о котором
  // спрашивать каждый раз: знак вопроса; fx — курс валюты: значок валют
  glyph: z.enum(["tag", "ask", "fx"]).optional(),
});
export type CardRow = z.infer<typeof CardRow>;

// Вариант ответа: нажатие отправляет label; «…» в конце — подставляет
// в поле ввода. В выборе «Что мешает» value — UUID выбранной статьи
// icon — значок приложения в круге счета: тип счета в вопросе «Какой это счет?»
export const CardOption = z.object({ label: z.string(), item: z.string().optional(), value: z.string().optional(), icon: z.string().optional(),
  // «Другая статья…» — весь список с поиском: расходы, доходы, счета или
  // откуда пришли деньги (счета и доходы)
  pick: z.enum(["income", "account", "expense", "source"]).optional(),
});
export type CardOption = z.infer<typeof CardOption>;

// Что мешает: объект, с которым так нельзя, и выбор, как с ним быть
export const CardChoose = z.object({
  key: z.string(),
  text: z.string(),
  groups: z.array(z.object({ title: z.string().optional(), options: z.array(CardOption) })),
});
export type CardChoose = z.infer<typeof CardChoose>;

export const CardStep = z.object({
  title: z.string(),
  sum: z.string().optional(),
  tone: Tone.optional(),
  sub: z.string().optional(),
  // Перенос операций: из статьи в статью (UUID)
  move: z.tuple([z.string(), z.string()]).optional(),
});
export type CardStep = z.infer<typeof CardStep>;

export const CardDiff = z.object({ label: z.string(), was: z.string().optional(), now: z.string() });
export type CardDiff = z.infer<typeof CardDiff>;

// Ответ по группам: итог крупно, строки с долей от самой крупной
export const CardRank = z.object({
  label: z.string(),
  total: z.string(),
  rows: z.array(z.object({ item: z.string().optional(), name: z.string(), sum: z.string(), share: z.number(), count: z.number().optional() })),
  rest: z.string().optional(),
});
export type CardRank = z.infer<typeof CardRank>;

// Сумма с подписью: итог крупно и ячейка плашки периода
export const CardValue = z.object({ label: z.string(), value: z.string(), tone: Tone.optional() });
export type CardValue = z.infer<typeof CardValue>;

export const Card = z.object({
  status: CardStatus.optional(),
  title: z.string().optional(),
  sum: z.string().optional(),
  tone: Tone.optional(),
  // Пояснение под итогом: «Не получилось у 2», «Отменил, но …»
  note: z.string().optional(),
  // Как понял: условие отбора
  cond: z.array(z.string()).optional(),
  // Как посчитал: на чем основан свободный ответ
  basis: z.array(z.string()).optional(),
  // Итог крупно: «Кафе · ноябрь 14 950 ₽», «Баланс · сегодня»
  total: CardValue.optional(),
  // Четыре суммы, как на плашке периода: Баланс | Доход | Расход | Итог
  plate: z.array(CardValue).optional(),
  // Строка под строками: «Без пересчета: $1 200 · Доллары»
  rest: z.string().optional(),
  // Статья или счет карточки: «Изменить» открывает его карточку
  item: z.string().optional(),
  rows: z.array(CardRow).optional(),
  // «Показать все N в ленте»: сколько операций, их UUID — по действию
  feed: z.number().optional(),
  diff: z.array(CardDiff).optional(),
  steps: z.array(CardStep).optional(),
  choose: z.array(CardChoose).optional(),
  options: z.array(CardOption).optional(),
  rank: CardRank.optional(),
  // Записанная операция: строка, как в ленте, и план ее статьи — из книги
  op: z.string().optional(),
  // План статьи за месяц полосой
  bar: z.object({ item: z.string(), month: z.string() }).optional(),
  // «Открыть статистику» за период
  stats: z.object({ from: z.string(), to: z.string(), kind: z.enum(["expense", "income"]).optional() }).optional(),
  // Одна кнопка на экран приложения: «Открыть архив», папка на главной,
  // «Что запомнил»
  open: z.object({ to: z.enum(["archive", "home", "memory"]), kind: z.enum(["income", "account", "expense"]).optional() }).optional(),
  // Глагол и число на кнопке: «Удалить 23», «Поставить 7», «Выполнить»
  button: z.string().optional(),
  danger: z.boolean().optional(),
  // Запись с фото или из файла: вторая кнопка — «Не записывать»
  skip: z.boolean().optional(),
  // Запомнил из ответа: записи памяти (UUID) — строка «Запомнил: …»
  learned: z.array(z.string()).optional(),
});
export type Card = z.infer<typeof Card>;

// Часть карточки — одно действие: что сделаю (title) и что сделано
// (doneTitle). Несколько действий одного вида склеиваются строками,
// разные — шагами
export const PartKind = z.enum(["ops.change", "ops.delete", "op.new", "ops.new", "item.new", "item.rename", "item.plan", "item.edit", "item.delete", "plans", "other"]);
export const Part = z.object({
  kind: PartKind,
  title: z.string(),
  doneTitle: z.string(),
  status: z.enum(["recorded", "edited", "deleted", "done"]),
  sum: z.string().optional(),
  tone: Tone.optional(),
  cond: z.array(z.string()).optional(),
  rows: z.array(CardRow).optional(),
  feed: z.number().optional(),
  diff: z.array(CardDiff).optional(),
  sub: z.string().optional(),
  move: z.tuple([z.string(), z.string()]).optional(),
  choose: CardChoose.optional(),
  // Несколько вопросов одной части: счет файла, статья незнакомых магазинов
  chooses: z.array(CardChoose).optional(),
  button: z.string(),
  danger: z.boolean().optional(),
  // Сколько объектов и операций трогает
  count: z.number(),
  ops: z.number().optional(),
  // Счета: в заголовке «счета», а не «статьи»
  accounts: z.boolean().optional(),
  // План, одинаковый у всех: «План 5 000 ₽ · 4 статьи»
  plan: z.string().optional(),
  // Новая статья или счет: «Изменить» открывает его карточку
  item: z.string().optional(),
});
export type Part = z.infer<typeof Part>;

function plural(count: number, forms: [string, string, string]): string {
  const tens = count % 100;
  const ones = count % 10;
  return tens >= 11 && tens <= 14 ? forms[2] : ones === 1 ? forms[0] : ones >= 2 && ones <= 4 ? forms[1] : forms[2];
}

const SAY = {
  ru: {
    // Винительный: «удалить 3 статьи», «изменить 5 операций»
    items: (n: number, accounts?: boolean) => `${n} ${plural(n, accounts ? ["счет", "счета", "счетов"] : ["статью", "статьи", "статей"])}`,
    itemsNom: (n: number, accounts?: boolean) => `${n} ${plural(n, accounts ? ["счет", "счета", "счетов"] : ["статья", "статьи", "статей"])}`,
    ops: (n: number) => `${n} ${plural(n, ["операция", "операции", "операций"])}`,
    steps: (n: number) => `${n} ${plural(n, ["шаг", "шага", "шагов"])}`,
    remove: (what: string) => `Убрать ${what}`,
    removed: (what: string) => `Убрал ${what}`,
    rename: (what: string) => `Переименовать ${what}`,
    renamed: (what: string) => `Переименовал ${what}`,
    planFor: (plan: string, what: string) => `План ${plan} · ${what}`,
    plans: (what: string) => `Планы · ${what}`,
    add: (what: string) => `Добавить ${what}`,
    added: (what: string) => `Добавил ${what}`,
    change: (what: string) => `Изменить ${what}`,
    changed: (what: string) => `Изменил ${what}`,
    btnRemove: (n: number) => `Убрать ${n}`,
    btnRename: (n: number) => `Переименовать ${n}`,
    btnPlan: (n: number) => `Поставить ${n}`,
    btnAdd: (n: number) => `Добавить ${n}`,
    btnChange: (n: number) => `Изменить ${n}`,
    recordOps: (n: number) => `Записать ${n} ${plural(n, ["операцию", "операции", "операций"])}`,
    recordedOps: (n: number) => `Записал ${n} ${plural(n, ["операцию", "операции", "операций"])}`,
    btnRecord: (n: number) => `Записать ${n}`,
    run: "Выполнить",
  },
  en: {
    items: (n: number, accounts?: boolean) => `${n} ${accounts ? (n === 1 ? "account" : "accounts") : n === 1 ? "item" : "items"}`,
    itemsNom: (n: number, accounts?: boolean) => `${n} ${accounts ? (n === 1 ? "account" : "accounts") : n === 1 ? "item" : "items"}`,
    ops: (n: number) => `${n} ${n === 1 ? "operation" : "operations"}`,
    steps: (n: number) => `${n} ${n === 1 ? "step" : "steps"}`,
    remove: (what: string) => `Remove ${what}`,
    removed: (what: string) => `Removed ${what}`,
    rename: (what: string) => `Rename ${what}`,
    renamed: (what: string) => `Renamed ${what}`,
    planFor: (plan: string, what: string) => `Plan ${plan} · ${what}`,
    plans: (what: string) => `Plans · ${what}`,
    add: (what: string) => `Add ${what}`,
    added: (what: string) => `Added ${what}`,
    change: (what: string) => `Change ${what}`,
    changed: (what: string) => `Changed ${what}`,
    btnRemove: (n: number) => `Remove ${n}`,
    btnRename: (n: number) => `Rename ${n}`,
    btnPlan: (n: number) => `Set ${n}`,
    btnAdd: (n: number) => `Add ${n}`,
    btnChange: (n: number) => `Change ${n}`,
    recordOps: (n: number) => `Record ${n} operations`,
    recordedOps: (n: number) => `Recorded ${n} operations`,
    btnRecord: (n: number) => `Record ${n}`,
    run: "Run",
  },
};

// Строк на объект в карточке не больше 30: остальное — «Показать в ленте»
const ROWS_MAX = 30;

// Склейка одинаковых действий: «Убрать 3 счета», «Переименовал 3 счета»,
// «План 5 000 ₽ · 4 статьи»
function merged(parts: Part[], lang: Lang): Part | null {
  if (parts.length < 2) return parts[0] ?? null;
  const kind = parts[0]!.kind;
  // Несколько операций с одного фото: «Записать 3 операции»
  if (parts.every((part) => part.kind === "op.new")) {
    const say = SAY[lang];
    const { doneTitle: _done, title: _title, button: _button, rows: _rows, ...base } = parts[0]!;
    return {
      ...base,
      title: say.recordOps(parts.length),
      doneTitle: say.recordedOps(parts.length),
      rows: parts.flatMap((part) => part.rows ?? []).slice(0, ROWS_MAX),
      button: say.btnRecord(parts.length),
      count: parts.length,
      ops: parts.length,
    };
  }
  if (!parts.every((part) => part.kind === kind) || !["item.new", "item.rename", "item.plan", "item.edit", "item.delete"].includes(kind))
    return null;
  const say = SAY[lang];
  const count = parts.reduce((total, part) => total + part.count, 0);
  const accounts = parts.every((part) => part.accounts);
  const what = say.items(count, accounts);
  const plan = parts.every((part) => part.plan && part.plan === parts[0]!.plan) ? parts[0]!.plan : undefined;
  const [title, doneTitle, button] =
    kind === "item.delete"
      ? [say.remove(what), say.removed(what), say.btnRemove(count)]
      : kind === "item.rename"
        ? [say.rename(what), say.renamed(what), say.btnRename(count)]
        : kind === "item.plan"
          ? [
              plan ? say.planFor(plan, say.itemsNom(count, accounts)) : say.plans(say.itemsNom(count, accounts)),
              plan ? say.planFor(plan, say.itemsNom(count, accounts)) : say.plans(say.itemsNom(count, accounts)),
              say.btnPlan(count),
            ]
          : kind === "item.new"
            ? [say.add(what), say.added(what), say.btnAdd(count)]
            : [say.change(what), say.changed(what), say.btnChange(count)];
  const choose = parts.flatMap((part) => (part.choose ? [part.choose] : []));
  return {
    kind,
    title,
    doneTitle,
    status: parts[0]!.status,
    rows: parts.flatMap((part) => part.rows ?? []).slice(0, ROWS_MAX),
    ...(parts.some((part) => part.cond) ? { cond: [...new Set(parts.flatMap((part) => part.cond ?? []))].slice(0, 6) } : {}),
    // Выбор у каждого объекта свой: в склеенной части — первый, остальные — в карточке
    ...(choose[0] ? { choose: choose[0] } : {}),
    button,
    danger: parts.every((part) => part.danger),
    count,
    accounts,
  };
}

// Что выбрать в карточке до «Подтвердить»
export const choicesOf = (parts: Part[]): CardChoose[] => parts.flatMap((part) => [...(part.choose ? [part.choose] : []), ...(part.chooses ?? [])]);

// Карточка из частей. wait и idea — до «Подтвердить»: глагол и кнопка;
// done — сделано сразу: строки остаются; after — сделано после
// «Подтвердить»: та же карточка сжимается до статуса и итога
export function cardOf(parts: Part[], mode: "wait" | "idea" | "done" | "after", lang: Lang): Card {
  const before = mode === "wait" || mode === "idea";
  const one = merged(parts, lang);
  const choose = choicesOf(parts);
  if (one) {
    const status = before ? mode : one.status;
    return {
      status,
      title: before ? one.title : one.doneTitle,
      ...(one.sum ? { sum: one.sum, ...(one.tone ? { tone: one.tone } : {}) } : {}),
      ...(mode === "after"
        ? {}
        : {
            ...(one.cond?.length ? { cond: one.cond } : {}),
            ...(one.rows?.length ? { rows: one.rows } : {}),
            ...(one.feed && status !== "deleted" ? { feed: one.feed } : {}),
            ...(one.diff?.length ? { diff: one.diff } : {}),
            ...(one.sub && !one.rows?.length ? { note: one.sub } : {}),
            ...(one.item && mode === "done" ? { item: one.item } : {}),
          }),
      ...(before && choose.length ? { choose } : {}),
      ...(before ? { button: one.button, ...(one.danger ? { danger: true } : {}) } : {}),
    };
  }
  const say = SAY[lang];
  const ops = parts.reduce((total, part) => total + (part.ops ?? 0), 0);
  const statuses = new Set(parts.map((part) => part.status));
  return {
    status: before ? mode : statuses.size === 1 ? parts[0]!.status : "done",
    title: `${say.steps(parts.length)}${ops ? ` · ${say.ops(ops)}` : ""}`,
    ...(mode === "after"
      ? {}
      : {
          steps: parts.map((part) => ({
            title: before ? part.title : part.doneTitle,
            ...(part.sum ? { sum: part.sum, ...(part.tone ? { tone: part.tone } : {}) } : {}),
            ...(part.sub ? { sub: part.sub } : {}),
            ...(part.move ? { move: part.move } : {}),
          })),
        }),
    ...(before && choose.length ? { choose } : {}),
    ...(before ? { button: say.run, ...(parts.some((part) => part.danger) ? { danger: true } : {}) } : {}),
  };
}
