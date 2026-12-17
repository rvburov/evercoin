// Схемы запросов и ответов учета. Суммы — целые копейки (центы) в пределах
// безопасного целого JavaScript, даты — «ГГГГ-ММ-ДД».
import { z } from "zod";
import { HINT_MAX, isDate, LOAN_VIEWS, MAX_RATE, MEMORY_NAME_MAX, MEMORY_NAMES_MAX, METHODS, PAYOUTS, TERM_UNITS } from "@evercoin/domain";
import { TIME_RE } from "../me/settings.js";

const MAX = Number.MAX_SAFE_INTEGER;
export const Uuid = z.uuid();
export const Day = z.string().refine(isDate, "ожидается дата ГГГГ-ММ-ДД");
export const Month = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "ожидается месяц ГГГГ-ММ")
  .transform((value) => `${value}-01`);
export const Amount = z.number().int().positive().max(MAX);
const Balance = z.number().int().min(-MAX).max(MAX);
const Name = z.string().max(60);
const Icon = z.string().regex(/^[a-z0-9-]{1,40}$/);
const Color = z.string().regex(/^[a-z0-9-]{1,20}$/);
const Currency = z.string().regex(/^[A-Z]{3}$/);
const Note = z.string().max(200);
const TagIds = z.array(Uuid).max(20);
export const ACCOUNT_TYPES = ["cash", "current", "deposit", "investment", "loan"] as const;
const AccountType = z.enum(ACCOUNT_TYPES);
const System = z.enum(["interest", "loan-interest", "growth", "loss"]);
const DayOfMonth = z.number().int().min(1).max(31);
const Sum = z.number().int().min(0).max(MAX);
export const WHO_MAX = 60;
const Who = z.string().trim().min(1).max(WHO_MAX);

// Условия счета (packages/domain, terms.ts): вид кредита или займа, срок и способ
// расчета, лимит карты, порядок процентов вклада, бумаги вложений
export const TermsIn = z.strictObject({
  view: z.enum(LOAN_VIEWS).optional(),
  who: Who.optional(),
  sum: Sum.optional(),
  start: Day.optional(),
  term: z.strictObject({ count: z.number().int().min(1).max(20_000), unit: z.enum(TERM_UNITS) }).optional(),
  rateUnit: z.enum(["month", "day"]).optional(),
  method: z.enum(METHODS).optional(),
  basis: z.literal("month").optional(),
  base: z.literal("min").optional(),
  fromStart: z.boolean().optional(),
  accrualDay: DayOfMonth.optional(),
  every: z.enum(PAYOUTS).optional(),
  before: z.number().int().min(0).max(30).optional(),
  limit: Amount.optional(),
  grace: z.number().int().min(1).max(400).optional(),
  cardRate: z.number().int().min(0).max(MAX_RATE).optional(),
  monthStart: DayOfMonth.optional(),
  minShare: z.number().int().min(1).max(10_000).optional(),
  // Меньше нуля, если со счета уже вывели больше, чем вложили
  put: Balance.optional(),
  papers: z.array(z.strictObject({ id: Uuid, name: z.string().trim().min(1).max(60), icon: Icon, put: Sum, now: Sum })).max(50).optional(),
  remindDay: DayOfMonth.optional(),
  valued: Day.optional(),
  dividendsId: Uuid.optional(),
});

export const BookOut = z.object({
  id: Uuid,
  name: z.string(),
  timezone: z.string(),
  role: z.enum(["owner", "editor"]),
  // Номер последнего изменения книги
  rev: z.number().int(),
});
z.globalRegistry.add(BookOut, { id: "Book" });

export const ItemOut = z.object({
  id: Uuid,
  kind: z.enum(["income", "account", "expense"]),
  name: z.string(),
  icon: z.string(),
  color: z.string().nullable(),
  currency: z.string().nullable(),
  opening: z.number().int(),
  included: z.boolean(),
  archived: z.boolean(),
  position: z.number().int(),
  budget: z.number().int(),
  // Только у счета; null — текущий
  accountType: AccountType.nullable(),
  // Проценты счета: since — с какого дня, last — последнее начисление
  interest: z
    .object({
      rate: z.number().int(),
      day: z.number().int(),
      payoutId: Uuid.nullable(),
      until: z.string().nullable(),
      since: z.string(),
      last: z.string().nullable(),
      // operation — приложение запишет само, reminder — только напомнит
      mode: z.enum(["operation", "reminder"]),
      // Кредит: с какого счета платят, платеж в месяц; itemId — своя статья процентов
      payFromId: Uuid.nullable(),
      payment: z.number().int().nullable(),
      itemId: Uuid.nullable(),
    })
    .nullable(),
  terms: TermsIn.nullable(),
  // Статья процентов или «Вложения», которую завело приложение
  system: System.nullable(),
  // Подсказка помощнику своими словами
  hint: z.string(),
  rev: z.number().int(),
  deleted: z.boolean(),
});
z.globalRegistry.add(ItemOut, { id: "Item" });

export const TagOut = z.object({
  id: Uuid,
  name: z.string(),
  itemId: Uuid.nullable(),
  rev: z.number().int(),
  deleted: z.boolean(),
});
z.globalRegistry.add(TagOut, { id: "Tag" });

// Память помощника: магазин → расход, отправитель → доход, карта → счет.
// ask — спрашивать каждый раз, itemId тогда null
const MemoryKind = z.enum(["income", "account", "expense"]);
export const MemoryOut = z.object({
  id: Uuid,
  kind: MemoryKind,
  name: z.string(),
  names: z.array(z.string()),
  itemId: Uuid.nullable(),
  ask: z.boolean(),
  manual: z.boolean(),
  createdAt: z.string(),
  rev: z.number().int(),
  deleted: z.boolean(),
});
z.globalRegistry.add(MemoryOut, { id: "Memory" });

export const MemorySave = z.object({
  save: z
    .array(
      z.object({
        id: Uuid,
        kind: MemoryKind,
        name: z.string().min(1).max(MEMORY_NAME_MAX),
        names: z.array(z.string().min(1).max(MEMORY_NAME_MAX)).max(MEMORY_NAMES_MAX).default([]),
        itemId: Uuid.nullable(),
        ask: z.boolean().default(false),
        manual: z.boolean().default(false),
      }),
    )
    .max(500)
    .default([]),
  forget: z.array(Uuid).max(10_000).default([]),
});

export const RepeatOut = z.object({
  id: Uuid,
  kind: z.enum(["income", "expense", "transfer"]),
  sourceId: Uuid,
  targetId: Uuid,
  amount: z.number().int(),
  targetAmount: z.number().int().nullable(),
  note: z.string(),
  tagIds: z.array(Uuid),
  // operation — в nextDate запишется операция, reminder — только напоминание
  // за before дней: nextDate ждет, пока ее запишут или пропустят
  mode: z.enum(["operation", "reminder"]),
  before: z.number().int(),
  unit: z.enum(["once", "day", "week", "month", "year"]),
  every: z.number().int(),
  days: z.array(z.number().int()).nullable(),
  anchor: z.string().nullable(),
  startDate: z.string(),
  until: z.string().nullable(),
  time: z.string(),
  nextDate: z.string().nullable(),
  next: z.array(z.string()),
  who: z.string().nullable(),
  whoKind: z.enum(["org"]).nullable(),
  rev: z.number().int(),
  deleted: z.boolean(),
});
z.globalRegistry.add(RepeatOut, { id: "Repeat" });

export const OperationOut = z.object({
  id: Uuid,
  kind: z.enum(["income", "expense", "transfer"]),
  sourceId: Uuid,
  targetId: Uuid,
  amount: z.number().int(),
  targetAmount: z.number().int().nullable(),
  date: z.string(),
  note: z.string(),
  tagIds: z.array(Uuid),
  origin: z.enum(["manual", "assistant", "repeat", "interest"]),
  repeatRuleId: Uuid.nullable(),
  // Магазин или отправитель и карта из SMS или фразы
  place: z.string().nullable(),
  card: z.string().nullable(),
  // Счет «Долги»: имя; forId — за какой счет проценты или дивиденды
  who: z.string().nullable(),
  whoKind: z.enum(["org"]).nullable(),
  forId: Uuid.nullable(),
  createdAt: z.string(),
  rev: z.number().int(),
  deleted: z.boolean(),
});
z.globalRegistry.add(OperationOut, { id: "Operation" });

// Операция с повтором, который она начала
export const OperationFull = OperationOut.extend({ repeat: RepeatOut.nullable() });

export const ItemCreate = z.object({
  id: Uuid.optional(),
  kind: z.enum(["income", "account", "expense"]),
  name: Name,
  icon: Icon,
  color: Color.nullable().optional(),
  currency: Currency.optional(),
  opening: Balance.optional(),
  included: z.boolean().optional(),
  position: z.number().int().min(0).max(10_000).optional(),
  budget: z.number().int().min(0).max(MAX).optional(),
  accountType: AccountType.optional(),
  // Ставка годовых в сотых долях процента (16,5 % = 1650); null — без процентов.
  // payoutId — только у вклада и вложений
  interest: z
    .object({
      // 0 — расписание без процентов: рассрочка, день возврата, платеж по карте
      rate: z.number().int().min(0).max(MAX_RATE),
      day: z.number().int().min(1).max(31),
      payoutId: Uuid.nullable().optional(),
      until: Day.nullable().optional(),
      mode: z.enum(["operation", "reminder"]).optional(),
      payFromId: Uuid.nullable().optional(),
      payment: Amount.nullable().optional(),
      itemId: Uuid.nullable().optional(),
    })
    .nullable()
    .optional(),
  // Прислали — заменяет прежние целиком
  terms: TermsIn.nullable().optional(),
  // Статья приложения: «interest», «growth» — доход, «loan-interest», «loss» — расход
  system: System.optional(),
  hint: z.string().max(HINT_MAX).optional(),
});

export const ItemPatch = ItemCreate.omit({ id: true, kind: true, budget: true, system: true })
  .partial()
  .extend({ archived: z.boolean().optional() });

export const RepeatIn = z.object({
  unit: z.enum(["day", "week", "month", "year"]),
  every: z.number().int().min(1).max(999),
  days: z.array(z.number().int().min(1).max(7)).max(7).nullable().optional(),
  anchor: Day.nullable().optional(),
  until: Day.nullable().optional(),
  time: z.string().regex(TIME_RE).optional(),
  mode: z.enum(["operation", "reminder"]).optional(),
  before: z.number().int().min(0).max(30).optional(),
});

export const OperationCreate = z.object({
  id: Uuid.optional(),
  sourceId: Uuid,
  targetId: Uuid,
  amount: Amount,
  targetAmount: Amount.nullable().optional(),
  date: Day,
  note: Note.optional(),
  tagIds: TagIds.optional(),
  origin: z.enum(["manual", "assistant"]).optional(),
  place: z.string().max(MEMORY_NAME_MAX).nullable().optional(),
  card: z.string().max(MEMORY_NAME_MAX).nullable().optional(),
  who: Who.nullable().optional(),
  whoKind: z.enum(["org"]).nullable().optional(),
  forId: Uuid.nullable().optional(),
  repeat: RepeatIn.nullable().optional(),
  // Записана по напоминанию: его дату отметит запрос done, сервер сам ничего не закрывает
  keepReminders: z.boolean().optional(),
});

export const OperationPatch = OperationCreate.omit({ id: true, origin: true, place: true, card: true, keepReminders: true })
  .partial()
  .extend({
    // Операция повтора: one — только эта, following — эта и следующие (шаблон повтора).
    // Без scope: начальная операция меняет повтор, созданная повтором — только себя
    scope: z.enum(["one", "following"]).optional(),
  });

// «Запланировано»: unit = once — один раз, amount = 0 — напоминание без суммы
const PlanUnit = z.enum(["once", "day", "week", "month", "year"]);
const PlanAmount = z.number().int().min(0).max(MAX);
export const RepeatCreate = RepeatIn.extend({
  id: Uuid.optional(),
  unit: PlanUnit,
  sourceId: Uuid,
  targetId: Uuid,
  amount: PlanAmount,
  targetAmount: Amount.nullable().optional(),
  note: Note.optional(),
  tagIds: TagIds.optional(),
  who: Who.nullable().optional(),
  whoKind: z.enum(["org"]).nullable().optional(),
  date: Day,
});

export const RepeatPatch = RepeatCreate.omit({ id: true }).partial();
export const DoneDate = z.object({ date: Day });

export const OperationQuery = z.object({
  from: Day.optional(),
  to: Day.optional(),
  itemId: Uuid.optional(),
  tagId: Uuid.optional(),
  kind: z.enum(["income", "expense", "transfer"]).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

export const SummaryOut = z.object({
  from: z.string(),
  to: z.string(),
  categories: z.array(
    z.object({
      itemId: Uuid,
      kind: z.enum(["income", "expense"]),
      currency: z.string(),
      amount: z.number().int(),
      count: z.number().int(),
    }),
  ),
  // mainBalance — остаток в основной валюте по курсу на конец периода
  accounts: z.array(z.object({ itemId: Uuid, currency: z.string(), balance: z.number().int(), mainBalance: z.number().int().optional() })),
  totals: z.array(
    z.object({
      currency: z.string(),
      balance: z.number().int(),
      income: z.number().int(),
      expense: z.number().int(),
      net: z.number().int(),
    }),
  ),
});
z.globalRegistry.add(SummaryOut, { id: "Summary" });

export const ChangesOut = z.object({
  book: BookOut,
  rev: z.number().int(),
  items: z.array(ItemOut),
  tags: z.array(TagOut),
  operations: z.array(OperationOut),
  repeats: z.array(RepeatOut),
  memories: z.array(MemoryOut),
});
z.globalRegistry.add(ChangesOut, { id: "Changes" });

export const TemplateOut = z.object({
  id: z.string(),
  name: z.string(),
  hint: z.string(),
  income: z.array(z.tuple([z.string(), z.string()])),
  account: z.array(z.tuple([z.string(), z.string()])),
  expense: z.array(z.tuple([z.string(), z.string()])),
});
z.globalRegistry.add(TemplateOut, { id: "Template" });
