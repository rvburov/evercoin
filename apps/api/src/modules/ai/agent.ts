// Помощник-агент: инструменты поверх тех же функций учета, что у экранов.
// Модель решает, что вызвать; сервер проверяет аргументы, ищет и считает.
// Чтение и одиночные записи выполняются сразу, удаления, слияния и правки
// пачкой — после «Подтвердить». Каждое изменение можно отменить: перед ним
// снимается прежнее состояние (шаги Step), «Отменить» возвращает его.
// Модель не видит UUID: статьи — i1/a1/e1, метки — t1, операции — o1.
// Пароль, вход, доступ участников, коды, ключи ИИ и удаление аккаунта
// агенту недоступны: таких инструментов нет. Подробно — docs/ASSISTANT.md
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import {
  books,
  items,
  memories,
  operationTags,
  operations,
  repeatRules,
  smsMessages,
  tags,
  type Item,
  type Memory,
  type Operation,
  type Tag,
  type User,
} from "../../db/schema.js";
import {
  HINT_MAX, MAX_RATE, addDays, altRound, cardIn, cleanMemoryName, cleanName, convert, exactMemory, findMemory, learnMemory, matchMemories, memoryKey,
  cardFree, investedIn, daysIn, isDate, LOAN_VIEWS, monthStart, monthlyPayment, dueDates, nameIssue, shiftMonths, termEnd, toCents as centsOf, type MemoryEntry, type Rates, type Terms,
} from "@evercoin/domain";
import { AppError } from "../../lib/errors.js";
import { changeSettings, getSettings, type ConfirmKey, type Settings } from "../me/settings.js";
import type { Lang } from "../push/format.js";
import { bumpRev, type BookAccess } from "../ledger/books.js";
import { knownAround, splitKnown } from "./known.js";
import { accountRest, closeAccount, createItem, currentMonth, hasInterest, removeItem, setPlan, undoCloseAccount, updateItem, usedItemIds } from "../ledger/items.js";
import { plansOf, writePlan } from "../ledger/plans.js";
import { listMemories, writeMemories } from "../ledger/memories.js";
import { createOperation, deleteOperation, tagsOf, updateOperation } from "../ledger/operations.js";
import { type RepeatInput } from "../ledger/repeats.js";
import { systemItem } from "../ledger/interest.js";
import { summary } from "../ledger/summary.js";
import { loadRates } from "../rates/service.js";
import { createTag, deleteTag, restoreTag, updateTag } from "../ledger/tags.js";
import { applyTemplate, templateItems, templatesIn } from "../ledger/templates.js";
import { debtOf, isDebtsItem, isPerson, openDebts, sameWho, type OpenDebt } from "./debts.js";
import { Draft, SmsRecord, fits, isCredit, questionOf, type DebtChoice } from "./draft.js";
import { itemImpact, itemLabel, needsReview, operationScope, restAfterPending, tagImpact, tagLabel } from "./review.js";
import { REPORT_NAMES, type CardChoose, type CardDiff, type CardOption, type CardRow, type Part } from "./card.js";
import { ACCOUNT_TYPES, TYPE_ICONS, VIEW_ICONS, accountRow, cash, dayText as dayOf, plural, rateText, typeName, viewName } from "./rows.js";
import { reportCard, reportText } from "./reports.js";
import type { View } from "./views.js";
import type { ToolSpec } from "./providers.js";

export { cash, SmsRecord };

type Tone = "plus" | "minus";
export type Fact = [string, string] | [string, string, Tone];

// Значки и цвета, которые знает приложение (apps/web/src/data.ts)
export const ICONS = (
  "money work card person wallet cart cafe radio home fuel car transit film globe study monitor hammer speaker shirt " +
  "health paw gift calculator percent plane at bandage bank presentation cocktail spray beer bike book notebook chart " +
  "camera building coffee game scale dice drama dumbbell flower food music phone heart star target baby bath bed tent " +
  "trees truck umbrella watch wrench electricity scissors dog hospital lamp sofa fridge dollar coins headphones piggy " +
  "ticket boat compass croissant cookie pizza gem palette mountain key cloud luggage"
).split(" ");
const COLORS = ["s1", "s2", "s3", "s4", "sky", "s6", "s7", "s8", "brown", "graphite"];
const ICON_HINT = `Значок, одно из: ${ICONS.join(" ")}`;

// Сколько операций трогает одна правка пачкой и сколько попадает в выгрузку
const BULK_LIMIT = 2000;
const EXPORT_LIMIT = 20_000;

// ---------- шаги «Отменить» ----------

const OpRow = z.object({
  id: z.string(),
  kind: z.enum(["income", "expense", "transfer"]),
  sourceId: z.string(),
  targetId: z.string(),
  amount: z.number(),
  targetAmount: z.number().nullable(),
  date: z.string(),
  note: z.string(),
  tagIds: z.array(z.string()),
  rev: z.number().optional(),
});
const CreatedOp = OpRow.omit({ rev: true }).extend({ repeatRuleId: z.string().nullable(), origin: z.string() });
const OpState = CreatedOp.extend({ deleted: z.boolean() });
const TagState = z.object({ name: z.string(), itemId: z.string().nullable() });
const RepeatSnap = z
  .object({
    unit: z.enum(["day", "week", "month", "year"]),
    every: z.number(),
    days: z.array(z.number()).nullable().optional(),
    anchor: z.string().nullable().optional(),
    until: z.string().nullable().optional(),
    time: z.string().optional(),
    mode: z.enum(["operation", "reminder"]).optional(),
    before: z.number().optional(),
  })
  .nullable();
export const Step = z.discriminatedUnion("t", [
  z.object({ t: z.literal("account.closed"), id: z.string(), operationId: z.string(), archivedRev: z.number() }),
  z.object({ t: z.literal("op.created"), id: z.string(), after: CreatedOp.optional() }),
  z.object({ t: z.literal("op.before"), row: OpRow, after: OpState.optional() }),
  z.object({
    t: z.literal("op.repeat"),
    id: z.string(),
    repeat: RepeatSnap,
    afterRule: z.object({ id: z.string(), rev: z.number() }).nullable().optional(),
  }),
  z.object({ t: z.literal("item.created"), id: z.string() }),
  z.object({
    t: z.literal("item.before"),
    row: z.object({
      id: z.string(),
      name: z.string(),
      icon: z.string(),
      color: z.string().nullable(),
      archived: z.boolean(),
      included: z.boolean(),
      hint: z.string().optional(),
      opening: z.number().optional(),
      accountType: z.enum(["cash", "current", "deposit", "investment", "loan"]).nullable().optional(),
      terms: z.custom<Terms | null>().optional(),
    }),
    // План в месяц до правки; null остался в старых записях — плана не было
    budget: z.object({ amount: z.number().nullable() }).optional(),
  }),
  // Память помощника: запись до правки, null — ее не было
  z.object({
    t: z.literal("memory.before"),
    id: z.string(),
    row: z
      .object({ name: z.string(), names: z.array(z.string()), itemId: z.string().nullable(), ask: z.boolean(), manual: z.boolean() })
      .nullable(),
  }),
  z.object({ t: z.literal("tag.created"), id: z.string() }),
  z.object({ t: z.literal("tag.deleted"), id: z.string(), deletedRev: z.number() }),
  z.object({ t: z.literal("tag.before"), row: z.object({ id: z.string(), name: z.string() }), after: TagState.optional() }),
  // Слияние поставило итоговую метку tagId на повтор id
  z.object({ t: z.literal("rule.tag"), id: z.string(), tagId: z.string() }),
  z.object({ t: z.literal("settings.before"), data: z.record(z.string(), z.unknown()), expected: z.record(z.string(), z.unknown()).optional() }),
]).and(z.object({ expectedRev: z.number().optional(), previousRev: z.number().optional() }));
export type Step = z.infer<typeof Step>;

// План действия, которое ждет «Подтвердить»: что именно сделать, уже с UUID
// Строка файла: out — деньги ушли со счета; itemId — статья или другой свой счет
export const FileRow = z.object({
  date: z.string(),
  out: z.boolean(),
  amount: z.number().int().positive(),
  itemId: z.string().nullable(),
  place: z.string().nullable(),
});
export type FileRow = z.infer<typeof FileRow>;

// Ожидаемые связи фиксируются для проверки зависимых шагов одной карточки.
const TagScope = z.object({ operations: z.array(z.string()), repeats: z.array(z.string()), total: z.number() });

export const Plan = z.discriminatedUnion("tool", [
  z.object({
    tool: z.literal("change_operations"),
    ids: z.array(z.string()),
    set: z.object({
      sourceId: z.string().optional(),
      targetId: z.string().optional(),
      amount: z.number().optional(),
      date: z.string().optional(),
      note: z.string().optional(),
      addTags: z.array(z.string()).default([]),
      removeTagIds: z.array(z.string()).default([]),
    }),
  }),
  z.object({ tool: z.literal("delete_operations"), ids: z.array(z.string()) }),
  // rest — куда остаток или долг счета: свой счет или статья для списания;
  // нет — выбор в карточке («Что мешает»), ключ выбора — «rest:UUID»
  z.object({
    tool: z.literal("delete_item"), id: z.string(), rest: z.string().optional(),
    expectedRest: z.number().optional(), archive: z.boolean().optional(),
  }),
  // Планы по средним тратам
  z.object({ tool: z.literal("set_plans"), plans: z.array(z.object({ id: z.string(), amount: z.number() })) }),
  z.object({ tool: z.literal("merge_tags"), ids: z.array(z.string()), into: z.string(), scope: TagScope.optional() }),
  z.object({ tool: z.literal("delete_tag"), id: z.string(), scope: TagScope.optional() }),
  // Операции из файла. Чего не хватает, человек выбирает в карточке:
  // «account» — чей файл, «expense» и «income» — статья незнакомых
  // магазинов или «skip». card — карта файла: ответ о счете запомнится
  z.object({
    tool: z.literal("create_operations"),
    accountId: z.string().nullable(),
    card: z.string().nullable(),
    rows: z.array(FileRow).max(1000),
    // Записи, которые уже закрыли другие строки файла
    closed: z.array(z.string()),
    choices: z.object({ expense: z.string().optional(), income: z.string().optional() }).optional(),
  }),
  z.object({ tool: z.literal("apply_template"), id: z.string(), drop: z.array(z.string()).optional() }),
  // Действие, которое человек просит подтверждать (настройка «Спрашивать
  // подтверждение»): тот же инструмент с теми же аргументами, ссылки — «@UUID»
  z.object({
    tool: z.literal("call"),
    name: z.string(),
    args: z.record(z.string(), z.unknown()),
    done: z.string(),
    facts: z.array(z.array(z.string())),
  }),
]);
export type Plan = z.infer<typeof Plan>;

// ---------- тексты ----------

const T = {
  ru: {
    confirmTitle: "Что сделаю",
    action: "Действие",
    touches: "Затронет",
    sum: "Сумма",
    ops: (n: number) => `${n} ${plural(n, ["операцию", "операции", "операций"])}`,
    opsDone: (n: number) => `${n} ${plural(n, ["операция", "операции", "операций"])}`,
    changeOps: "Изменить операции",
    deleteOps: "Удалить операции",
    deleteItem: (name: string) => `Удалить «${name}»`,
    deleteItemHint: "Если у статьи есть операции, она уйдет в архив, операции останутся.",
    mergeTags: (names: string, into: string) => `Объединить метки ${names} в «${into}»`,
    deleteTag: (name: string) => `Удалить метку «${name}»`,
    applyTemplate: (name: string) => `Применить шаблон «${name}»`,
    adds: "Добавит",
    removes: "Уберет пустые",
    templateHint: "Остается все, у чего есть операции, повтор или остаток.",
    templateApplied: (name: string) => `Применил шаблон «${name}»`,
    set: "Что меняю",
    done: "Готово",
    changed: (n: number) => `Изменил ${n} ${plural(n, ["операцию", "операции", "операций"])}`,
    deleted: (n: number) => `Удалил ${n} ${plural(n, ["операцию", "операции", "операций"])}`,
    itemDeleted: (name: string) => `Удалил «${name}»`,
    itemArchived: (name: string) => `«${name}» — в архиве: у нее есть операции`,
    tagsMerged: (into: string) => `Объединил метки в «${into}»`,
    tagDeleted: (name: string) => `Удалил метку «${name}»`,
    skipped: (n: number) => `Не получилось у ${n}`,
    itemCreated: { income: "Новый доход", account: "Новый счет", expense: "Новый расход" },
    itemChanged: "Изменил",
    tagCreated: "Новая метка",
    tagRenamed: "Переименовал метку",
    repeatSet: "Повтор",
    repeatStopped: "Повтор остановлен",
    settings: "Настройки",
    plan: "План в месяц",
    name: "Название",
    archived: "В архиве",
    yes: "да",
    no: "нет",
    amount: "Сумма",
    date: "Дата",
    note: "Заметка",
    tags: "Метки",
    from: "Откуда",
    to: "Куда",
    every: (unit: string, n: number) =>
      n === 1
        ? (({ day: "каждый день", week: "каждую неделю", month: "каждый месяц", year: "каждый год" }) as Record<string, string>)[unit] ?? unit
        : `раз в ${n} ${(({ day: "дн.", week: "нед.", month: "мес.", year: "г." }) as Record<string, string>)[unit] ?? unit}`,
    doRecord: { income: "Записать доход", transfer: "Записать перевод", expense: "Записать расход" },
    recorded: { income: "Записал доход", transfer: "Записал перевод", expense: "Записал расход" },
    doItemNew: { income: "Добавить доход", account: "Добавить счет", expense: "Добавить расход" },
    doItemEdit: "Изменить статью",
    doTagNew: "Добавить метку",
    doTagRename: "Переименовать метку",
    doRepeat: "Изменить повтор",
    doSettings: "Изменить настройки",
    // Карточка: итоги, строки и кнопки
    opsAcc: (n: number) => `${n} ${plural(n, ["операцию", "операции", "операций"])}`,
    opsCount: (n: number) => `${n} ${plural(n, ["операция", "операции", "операций"])}`,
    changeOne: "Изменить операцию",
    changedOne: "Изменил операцию",
    changeN: (n: number) => `Изменить ${n} ${plural(n, ["операцию", "операции", "операций"])}`,
    moveN: (n: number) => `Перенести ${n} ${plural(n, ["операцию", "операции", "операций"])}`,
    movedN: (n: number) => `Перенес ${n} ${plural(n, ["операцию", "операции", "операций"])}`,
    deleteOne: "Удалить операцию",
    deleteN: (n: number) => `Удалить ${n} ${plural(n, ["операцию", "операции", "операций"])}`,
    btnDelete: (n: number) => (n === 1 ? "Удалить" : `Удалить ${n}`),
    btnChange: (n: number) => (n === 1 ? "Изменить" : `Изменить ${n}`),
    btnPlan: (n: number) => `Поставить ${n}`,
    btnRecord: "Записать",
    btnAdd: "Добавить",
    btnRename: "Переименовать",
    btnApply: "Применить",
    btnMerge: "Объединить",
    btnSet: "Поставить",
    transfer: "Перевод между счетами",
    transfers: "Переводы",
    was: (name: string) => `было: ${name}`,
    none: "нет",
    deleteAccount: (name: string) => `Удалить счет «${name}»`,
    accountArchived: (name: string) => `Счет «${name}» — в архиве`,
    deleteItemNamed: (name: string) => `Удалить статью «${name}»`,
    restLeft: (sum: string) => `остаток ${sum}`,
    debtLeft: (sum: string) => `долг ${sum}`,
    restTo: (sum: string, to: string) => `${sum} → ${to}`,
    hasOps: "есть операции",
    noOps: "нет операций",
    planGoes: (plan: string) => `План ${plan} в месяц уйдет вместе с ней`,
    restAsk: (name: string, sum: string) => `${name}: остаток ${sum} — куда перенести?`,
    debtAsk: (name: string, sum: string) => `${name}: долг ${sum} — чем закрыть?`,
    toOwn: "На свой счет",
    asExpense: "Списать в расход",
    asIncome: "Списать доходом",
    closeNote: (name: string) => `Закрытие счета «${name}»`,
    newItemNamed: { income: "Новый доход", account: "Новый счет", expense: "Новый расход" },
    renameNamed: (name: string) => `Переименовать «${name}»`,
    renamedNamed: (name: string) => `Переименовал «${name}»`,
    planNamed: (plan: string, name: string) => `План ${plan} · ${name}`,
    noPlanNamed: (name: string) => `Без плана · ${name}`,
    editNamed: (name: string) => `Изменить «${name}»`,
    editedNamed: (name: string) => `Изменил «${name}»`,
    plansFor: (n: number) => `Планы в месяц · ${n} ${plural(n, ["статья", "статьи", "статей"])}`,
    averages: (range: string) => `средние траты за ${range}`,
    noTags: "без меток",
    withRepeat: "с повтором",
    picked: (n: number) => `${n} выбранных`,
    from_: (value: string) => `с ${value}`,
    until: (value: string) => `по ${value}`,
    amountFrom: (sum: string) => `от ${sum}`,
    amountTo: (sum: string) => `до ${sum}`,
    kinds: { expense: "расходы", income: "доходы", transfer: "переводы" },
    repeatFor: "Повтор операции",
    tagNew: (name: string) => `Добавить метку «${name}»`,
    tagNewDone: (name: string) => `Новая метка «${name}»`,
    tagRename: (name: string) => `Переименовать метку «${name}»`,
    tagRenamedDone: (name: string) => `Переименовал метку «${name}»`,
    settingsDone: "Изменил настройки",
    settingNames: { currency: "Валюта", language: "Язык", period: "Период", repeatTime: "Время повторов", center: "Кнопка в центре" } as Record<string, string>,
    record: { income: "Записать доход", transfer: "Записать перевод", expense: "Записать расход" },
    fromPhoto: { income: "Доход с фото", transfer: "Перевод с фото", expense: "Расход с чека" },
    fromSms: { income: "Доход из SMS", transfer: "Перевод из SMS", expense: "Расход из SMS" },
    // Новый счет: вопросы по одному и параметры
    askType: "Какой это счет?",
    askBalance: "Сколько сейчас на счете?",
    askDebt: "Какой долг по кредиту?",
    noDebt: "Долга нет",
    askRate: "Какая ставка?",
    noRate: "Без процентов",
    other: "Другое…",
    nameRepeat: (name: string, fixed: string) => `В названии повтор: «${name}». Назвать «${fixed}»?`,
    nameLong: (fixed: string) => `Название длиннее 40 знаков. Назвать «${fixed}»?`,
    pType: "Тип",
    pCurrency: "Валюта",
    pBalance: "Остаток",
    pDebt: "Долг",
    pRate: "Ставка",
    pUntil: "Действует до",
    pIncluded: "В общем балансе",
    rateDay: (rate: string, day: number) => `${rate} · начисление ${day}-го`,
    hint: "Подсказка",
    remembered: (n: number, name: string) => (n === 1 ? `Запомнил: ${name}` : `Запомнил ${n} ${plural(n, ["название", "названия", "названий"])}`),
    forgot: (n: number, name: string) => (n === 1 ? `Забыл: ${name}` : `Забыл ${n} ${plural(n, ["название", "названия", "названий"])}`),
    askEvery: "Спрошу статью каждый раз",
    forgotten: "больше не помню",
    wasItem: (now: string, before: string) => `${now}, было: ${before}`,
    debt: {
      back: "Вернули долг",
      took: "Взяли в долг",
      paid: "Отдали долг",
      gave: "Дали в долг",
      mine: (sum: string) => `Вам теперь должны ${sum}.`,
      theirs: (sum: string) => `Вы теперь должны ${sum}.`,
      even: "Долга больше нет.",
    },
    askView: "Что это?",
    askLimit: "Какой лимит у карты?",
    noLimit: "Без лимита",
    askLent: "Сколько вам должны сейчас?",
    askLoan: "Сколько вы должны сейчас?",
    askCard: "Какой долг по карте сейчас?",
    pView: "Вид",
    pLent: "Вам должны",
    pLimit: "Лимит",
    pWho: { took: "У кого", gave: "Кому" },
    pPayment: "Платеж в месяц",
    pPut: "Вложено",
    valueTitle: (name: string) => `Обновить стоимость «${name}»`,
    valueDone: "Обновил стоимость",
    valueUp: "Доход «Вложения»",
    valueDown: "Расход «Вложения»",
    valueSame: "Стоимость не изменилась",
    valueText: (sum: string, profit: string) => `Теперь ${sum}${profit ? `, ${profit}` : ""}.`,
    profit: (sum: string) => `прибыль ${sum}`,
    lossOf: (sum: string) => `убыток ${sum}`,
    valuePapers: "Суммы по бумагам обновите на экране счета.",
    fixed: (name: string) => `Поправил долг · ${name}`,
    free: (sum: string) => `доступно ${sum}`,
  },
  en: {
    confirmTitle: "What I'll do",
    action: "Action",
    touches: "Affects",
    sum: "Amount",
    ops: (n: number) => `${n} ${n === 1 ? "operation" : "operations"}`,
    opsDone: (n: number) => `${n} ${n === 1 ? "operation" : "operations"}`,
    changeOps: "Change operations",
    deleteOps: "Delete operations",
    deleteItem: (name: string) => `Delete “${name}”`,
    deleteItemHint: "If it has operations, it goes to the archive and the operations stay.",
    mergeTags: (names: string, into: string) => `Merge tags ${names} into “${into}”`,
    deleteTag: (name: string) => `Delete tag “${name}”`,
    applyTemplate: (name: string) => `Apply template “${name}”`,
    adds: "Adds",
    removes: "Removes empty",
    templateHint: "Everything with operations, repeats or a balance stays.",
    templateApplied: (name: string) => `Applied template “${name}”`,
    set: "Changes",
    done: "Done",
    changed: (n: number) => `Changed ${n} ${n === 1 ? "operation" : "operations"}`,
    deleted: (n: number) => `Deleted ${n} ${n === 1 ? "operation" : "operations"}`,
    itemDeleted: (name: string) => `Deleted “${name}”`,
    itemArchived: (name: string) => `“${name}” is archived: it has operations`,
    tagsMerged: (into: string) => `Merged tags into “${into}”`,
    tagDeleted: (name: string) => `Deleted tag “${name}”`,
    skipped: (n: number) => `Failed for ${n}`,
    itemCreated: { income: "New income", account: "New account", expense: "New expense" },
    itemChanged: "Changed",
    tagCreated: "New tag",
    tagRenamed: "Renamed tag",
    repeatSet: "Repeat",
    repeatStopped: "Repeat stopped",
    settings: "Settings",
    plan: "Monthly plan",
    name: "Name",
    archived: "Archived",
    yes: "yes",
    no: "no",
    amount: "Amount",
    date: "Date",
    note: "Note",
    tags: "Tags",
    from: "From",
    to: "To",
    every: (unit: string, n: number) => (n === 1 ? `every ${unit}` : `every ${n} ${unit}s`),
    doRecord: { income: "Record income", transfer: "Record transfer", expense: "Record expense" },
    recorded: { income: "Recorded income", transfer: "Recorded transfer", expense: "Recorded expense" },
    doItemNew: { income: "Add income", account: "Add account", expense: "Add expense" },
    doItemEdit: "Change item",
    doTagNew: "Add tag",
    doTagRename: "Rename tag",
    doRepeat: "Change repeat",
    doSettings: "Change settings",
    opsAcc: (n: number) => `${n} ${n === 1 ? "operation" : "operations"}`,
    opsCount: (n: number) => `${n} ${n === 1 ? "operation" : "operations"}`,
    changeOne: "Change the operation",
    changedOne: "Changed the operation",
    changeN: (n: number) => `Change ${n} ${n === 1 ? "operation" : "operations"}`,
    moveN: (n: number) => `Move ${n} ${n === 1 ? "operation" : "operations"}`,
    movedN: (n: number) => `Moved ${n} ${n === 1 ? "operation" : "operations"}`,
    deleteOne: "Delete the operation",
    deleteN: (n: number) => `Delete ${n} ${n === 1 ? "operation" : "operations"}`,
    btnDelete: (n: number) => (n === 1 ? "Delete" : `Delete ${n}`),
    btnChange: (n: number) => (n === 1 ? "Change" : `Change ${n}`),
    btnPlan: (n: number) => `Set ${n}`,
    btnRecord: "Record",
    btnAdd: "Add",
    btnRename: "Rename",
    btnApply: "Apply",
    btnMerge: "Merge",
    btnSet: "Set",
    transfer: "Transfer between accounts",
    transfers: "Transfers",
    was: (name: string) => `was: ${name}`,
    none: "none",
    deleteAccount: (name: string) => `Delete account “${name}”`,
    accountArchived: (name: string) => `Account “${name}” is archived`,
    deleteItemNamed: (name: string) => `Delete “${name}”`,
    restLeft: (sum: string) => `balance ${sum}`,
    debtLeft: (sum: string) => `debt ${sum}`,
    restTo: (sum: string, to: string) => `${sum} → ${to}`,
    hasOps: "has operations",
    noOps: "no operations",
    planGoes: (plan: string) => `The ${plan} monthly plan goes with it`,
    restAsk: (name: string, sum: string) => `${name}: balance ${sum} — where should it go?`,
    debtAsk: (name: string, sum: string) => `${name}: debt ${sum} — how to close it?`,
    toOwn: "To my account",
    asExpense: "Write off as expense",
    asIncome: "Write off as income",
    closeNote: (name: string) => `Closing account “${name}”`,
    newItemNamed: { income: "New income", account: "New account", expense: "New expense" },
    renameNamed: (name: string) => `Rename “${name}”`,
    renamedNamed: (name: string) => `Renamed “${name}”`,
    planNamed: (plan: string, name: string) => `Plan ${plan} · ${name}`,
    noPlanNamed: (name: string) => `No plan · ${name}`,
    editNamed: (name: string) => `Change “${name}”`,
    editedNamed: (name: string) => `Changed “${name}”`,
    plansFor: (n: number) => `Monthly plans · ${n} ${n === 1 ? "item" : "items"}`,
    averages: (range: string) => `average spending ${range}`,
    noTags: "no tags",
    withRepeat: "repeating",
    picked: (n: number) => `${n} picked`,
    from_: (value: string) => `from ${value}`,
    until: (value: string) => `until ${value}`,
    amountFrom: (sum: string) => `from ${sum}`,
    amountTo: (sum: string) => `up to ${sum}`,
    kinds: { expense: "expenses", income: "income", transfer: "transfers" },
    repeatFor: "Repeat",
    tagNew: (name: string) => `Add tag “${name}”`,
    tagNewDone: (name: string) => `New tag “${name}”`,
    tagRename: (name: string) => `Rename tag “${name}”`,
    tagRenamedDone: (name: string) => `Renamed tag “${name}”`,
    settingsDone: "Changed settings",
    settingNames: { currency: "Currency", language: "Language", period: "Period", repeatTime: "Repeat time", center: "Center button" } as Record<string, string>,
    record: { income: "Record income", transfer: "Record transfer", expense: "Record expense" },
    fromPhoto: { income: "Income from photo", transfer: "Transfer from photo", expense: "Expense from receipt" },
    fromSms: { income: "Income from SMS", transfer: "Transfer from SMS", expense: "Expense from SMS" },
    askType: "What kind of account is it?",
    askBalance: "How much is in the account now?",
    askDebt: "How much is owed on the loan?",
    noDebt: "No debt",
    askRate: "What is the rate?",
    noRate: "No interest",
    other: "Other…",
    nameRepeat: (name: string, fixed: string) => `The name repeats itself: “${name}”. Call it “${fixed}”?`,
    nameLong: (fixed: string) => `The name is longer than 40 characters. Call it “${fixed}”?`,
    pType: "Type",
    pCurrency: "Currency",
    pBalance: "Balance",
    pDebt: "Debt",
    pRate: "Rate",
    pUntil: "Until",
    pIncluded: "In total balance",
    rateDay: (rate: string, day: number) => `${rate} · accrued on day ${day}`,
    hint: "Hint",
    remembered: (n: number, name: string) => (n === 1 ? `Remembered: ${name}` : `Remembered ${n} names`),
    forgot: (n: number, name: string) => (n === 1 ? `Forgot: ${name}` : `Forgot ${n} names`),
    askEvery: "I'll ask for the category every time",
    forgotten: "no longer remembered",
    wasItem: (now: string, before: string) => `${now}, was: ${before}`,
    debt: {
      back: "Debt repaid",
      took: "Borrowed",
      paid: "Debt paid back",
      gave: "Lent",
      mine: (sum: string) => `You are now owed ${sum}.`,
      theirs: (sum: string) => `You owe ${sum}.`,
      even: "No debt left.",
    },
    askView: "What is it?",
    askLimit: "What is the card limit?",
    noLimit: "No limit",
    askLent: "How much are you owed now?",
    askLoan: "How much do you owe now?",
    askCard: "How much is owed on the card now?",
    pView: "Kind",
    pLent: "Owed to you",
    pLimit: "Limit",
    pWho: { took: "From", gave: "To" },
    pPayment: "Monthly payment",
    pPut: "Invested",
    valueTitle: (name: string) => `Update the value of “${name}”`,
    valueDone: "Updated the value",
    valueUp: "Income “Investments”",
    valueDown: "Expense “Investments”",
    valueSame: "The value has not changed",
    valueText: (sum: string, profit: string) => `Now ${sum}${profit ? `, ${profit}` : ""}.`,
    profit: (sum: string) => `profit ${sum}`,
    lossOf: (sum: string) => `loss ${sum}`,
    valuePapers: "Update each holding on the account screen.",
    fixed: (name: string) => `Corrected the debt · ${name}`,
    free: (sum: string) => `${sum} available`,
  },
};


export const monthEndOf = (date: string) =>
  `${date.slice(0, 7)}-${String(daysIn(Number(date.slice(0, 4)), Number(date.slice(5, 7)))).padStart(2, "0")}`;

// ---------- книга для агента ----------

// Подсчет по группам для списка с долями в ответе
// Сколько операций у группы: «до 10», «от 100» — для меток, статей и счетов
export interface CountRange {
  min?: number;
  max?: number;
}

export interface Totals {
  group: string;
  currency: string;
  kind?: "expense" | "income" | "transfer";
  from?: string;
  to?: string;
  currencies: number;
  cents: number;
  rows: { item?: string; name: string; cents: number; count: number }[];
}

export interface Agent {
  ctx: Ctx;
  user: User;
  book: BookAccess;
  // Номер книги, по которому собрана карточка. Свои записи в запросе его
  // сдвигают. Чужое изменение после опасного шага оставляет прежний номер,
  // и такая карточка не выполнится
  rev: number;
  lang: Lang;
  today: string;
  items: Item[];
  aliases: Map<string, Item>;
  itemAlias: Map<string, string>;
  tags: Tag[];
  tagAliases: Map<string, Tag>;
  // o1 → UUID операции: ссылки в пределах одного запроса
  ops: Map<string, string>;
  opAlias: Map<string, string>;
  // Сделанное в этом запросе: шаги для «Отменить», строки «ключ: значение»
  // (поиск и прежние экраны) и части карточки
  steps: Step[];
  done: Fact[];
  parts: Part[];
  recorded: string[];
  sms?: SmsRecord;
  // Операция с фото: записывается только после «Записать»
  file?: "photo" | "pdf";
  // Такая операция уже есть: чек мог прийти и по SMS
  similar?: Operation;
  // Предложено, ждет «Подтвердить»: действия по порядку, одна карточка
  pending: { plan: Plan; part: Part; facts: Fact[] }[];
  // Последний подсчет по группам — список с долями в ответе
  lastTotals?: Totals;
  // Что нашли инструменты чтения: из этого сервер собирает ответ по шаблону
  views: View[];
  // Вопрос, который задал сам сервер: тип счета, имя с повтором
  // draft — операция, которой не хватает только этого ответа
  asking?: { text: string; options: CardOption[]; draft?: Draft };
  // Кто должен человеку и кому должен он — на начало запроса
  debts: OpenDebt[];
  // Память: магазины, отправители и карты, чья статья или счет в деле
  memory: Memory[];
  // Фраза человека или текст SMS: в ней ищем запомненные названия
  text: string;
  // Что запомнил из ответа: строка «Запомнил: …» под карточкой
  learned: string[];
  // Основная валюта: итоги и баланс; другие валюты — по курсам rates
  currency: string;
  rates: Rates;
  // Что человек просит подтверждать; confirmed — вызов после «Подтвердить»
  confirmOn: Settings["confirm"];
  confirmed: boolean;
  // Выгрузка: какие операции
  exportIds?: string[];
  settingsChanged: boolean;
}

export async function loadAgent(ctx: Ctx, user: User, book: BookAccess, lang: Lang, today: string): Promise<Agent> {
  const rows = await ctx.db
    .select()
    .from(items)
    .where(and(eq(items.bookId, book.id), isNull(items.deletedAt)))
    .orderBy(items.archived, items.position, items.createdAt);
  const tagRows = await ctx.db
    .select()
    .from(tags)
    .where(and(eq(tags.bookId, book.id), isNull(tags.deletedAt)))
    .orderBy(asc(tags.name));
  const settings = await getSettings(ctx, user.id);
  const confirmOn = settings.confirm;
  const agent: Agent = {
    views: [],
    debts: await openDebts(ctx.db, rows, today),
    memory: await listMemories(ctx.db, book.id, true),
    text: "",
    learned: [],
    currency: settings.currency,
    rates: await loadRates(ctx.db),
    ctx,
    user,
    book,
    rev: book.rev,
    lang,
    today,
    items: rows,
    aliases: new Map(),
    itemAlias: new Map(),
    tags: tagRows,
    tagAliases: new Map(),
    ops: new Map(),
    opAlias: new Map(),
    steps: [],
    done: [],
    parts: [],
    recorded: [],
    pending: [],
    settingsChanged: false,
    confirmOn,
    confirmed: false,
  };
  const counters = { income: 0, account: 0, expense: 0 };
  const prefix = { income: "i", account: "a", expense: "e" } as const;
  for (const item of rows) addItem(agent, item, `${prefix[item.kind]}${++counters[item.kind]}`);
  tagRows.forEach((tag, index) => addTag(agent, tag, `t${index + 1}`));
  return agent;
}

function addItem(agent: Agent, item: Item, alias?: string) {
  const prefix = { income: "i", account: "a", expense: "e" } as const;
  const name = alias ?? `${prefix[item.kind]}${agent.items.filter((row) => row.kind === item.kind).length + 1}`;
  agent.aliases.set(name, item);
  agent.itemAlias.set(item.id, name);
  if (!agent.items.includes(item)) agent.items.push(item);
}

function addTag(agent: Agent, tag: Tag, alias?: string) {
  const name = alias ?? `t${agent.tagAliases.size + 1}`;
  agent.tagAliases.set(name, tag);
  if (!agent.tags.includes(tag)) agent.tags.push(tag);
}

const opRef = (agent: Agent, id: string) => {
  let ref = agent.opAlias.get(id);
  if (!ref) {
    ref = `o${agent.ops.size + 1}`;
    agent.ops.set(ref, id);
    agent.opAlias.set(id, ref);
  }
  return ref;
};

// Чем счет отличается от обычного: кредитка с лимитом, займ, долги по именам
function termsNote(agent: Agent, item: Item): string {
  const view = item.terms?.view;
  if (item.accountType === "investment") return "вложения";
  if (!view) return "";
  if (view === "debts") {
    const names = agent.debts
      .filter((one) => one.accountId === item.id)
      .slice(0, 30)
      .map((one) => `${one.name} ${one.sum > 0 ? "должен человеку" : "— человек должен"} ${cash(one.sum, one.currency, "ru")}`);
    return `счет для долгов по именам${names.length ? `: ${names.join(", ")}` : ""}`;
  }
  const who = item.terms?.who ? `, ${item.terms.who}` : "";
  if (view === "credit-card") return `кредитная карта${item.terms?.limit ? `, лимит ${cash(item.terms.limit, item.currency ?? "RUB", "ru")}` : ""}`;
  return `${view.endsWith("-lent") ? "человек дал в долг" : "человек взял"}${who}`;
}

// Списки для системной подсказки: метки вместо UUID
// У статьи — подсказка человека, у счета — его карты и названия. SMS не
// записать в архив, поэтому для нее архивных статей в списке нет
export function bookLines(agent: Agent): string {
  const cards = new Map<string, string[]>();
  for (const entry of agent.memory)
    if (entry.kind === "account" && entry.itemId) cards.set(entry.itemId, [...(cards.get(entry.itemId) ?? []), entry.name].slice(0, 10));
  const list = (values: string[]) => (values.length ? values.join("; ") : agent.lang === "en" ? "none" : "нет");
  const line = (kind: Item["kind"]) =>
    list(
      agent.items
        .filter((item) => item.kind === kind && !((agent.sms || agent.file) && item.archived))
        .map((item) => {
          const extra = [
            cards.get(item.id)?.join(", ") ?? "",
            kind === "account" ? termsNote(agent, item) : "",
            item.hint ? `подсказка: ${item.hint}` : "",
            item.currency && item.currency !== "RUB" ? item.currency : "",
            item.archived ? "архив" : "",
          ].filter(Boolean);
          return `${agent.itemAlias.get(item.id)}: ${item.name}${extra.length ? ` (${extra.join("; ")})` : ""}`;
        }),
    );
  return [
    `Источники дохода: ${line("income")}`,
    `Счета: ${line("account")}`,
    `Расходы (категории): ${line("expense")}`,
    `Метки: ${list([...agent.tagAliases].map(([ref, tag]) => {
      const owner = tag.itemId && agent.itemAlias.get(tag.itemId);
      return `${ref}: ${tag.name}${owner ? ` (статья ${owner})` : ""}`;
    }))}`,
  ].join("\n");
}

// Что из памяти есть в этой фразе или SMS: в подсказку идет только подходящее,
// а не все тысячи названий
export function memoryNote(agent: Agent): string {
  const lines = (["expense", "income", "account"] as const)
    .flatMap((kind) => matchMemories(agent.text, kind, agent.memory))
    .slice(0, 12)
    .map((entry) => {
      const item = entry.itemId ? itemById(agent, entry.itemId) : undefined;
      return item ? `${entry.name} — ${agent.itemAlias.get(item.id)}: ${item.name}` : `${entry.name} — статью спрашивать каждый раз`;
    });
  return lines.length ? `Запомнено из ответов человека: ${lines.join("; ")}.` : "";
}

export const money = (agent: Agent, cents: number, currency = "RUB") => cash(cents, currency, agent.lang);
// Дата на карточке: «3 декабря», другого года — «3 декабря 2025»
export const dayText = (agent: Agent, date: string) => dayOf(agent, date);
export const itemById = (agent: Agent, id: string) => agent.items.find((item) => item.id === id);
export const nameOf = (agent: Agent, id: string) => itemById(agent, id)?.name ?? "?";
// Валюта операции — валюта счета: зачисления у дохода, списания у расхода и перевода
export const currencyOf = (agent: Agent, op: Pick<Operation, "kind" | "sourceId" | "targetId">) =>
  itemById(agent, op.kind === "income" ? op.targetId : op.sourceId)?.currency ?? "RUB";
// Сумма операции в основной валюте по курсу дня операции; курса нет — в своей
export function inMain(agent: Agent, op: Pick<Operation, "kind" | "sourceId" | "targetId" | "amount" | "date">) {
  const own = currencyOf(agent, op);
  const cents = convert(op.amount, own, agent.currency, agent.rates, op.date);
  return cents === undefined ? { currency: own, cents: op.amount } : { currency: agent.currency, cents };
}
// Та же сумма в основной валюте — серым под суммой в другой валюте
export function altSum(agent: Agent, cents: number, currency: string, date?: string): string | undefined {
  if (currency === agent.currency) return undefined;
  const converted = convert(cents, currency, agent.currency, agent.rates, date);
  if (converted === undefined) return undefined;
  // От 100 единиц — до целых, как на сайте
  const value = altRound(converted);
  return `${value < 0 ? "−" : ""}${cash(Math.abs(value), agent.currency, agent.lang)}`;
}

// «5 000», 5000.5, «5000,50» → копейки; null — суммы нет или она неверная
export function toCents(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(String(value).replace(/\s/g, "").replace(",", "."));
  if (!Number.isFinite(number) || number <= 0) return null;
  return centsOf(number);
}

// ---------- отбор операций ----------

export const Filter = z
  .object({
    from: z.string().nullish(),
    to: z.string().nullish(),
    kind: z.enum(["expense", "income", "transfer"]).nullish(),
    items: z.array(z.string()).max(50).nullish(),
    tags: z.array(z.string()).max(20).nullish(),
    no_tags: z.boolean().nullish(),
    text: z.string().max(100).nullish(),
    min: z.union([z.number(), z.string()]).nullish(),
    max: z.union([z.number(), z.string()]).nullish(),
    repeat: z.boolean().nullish(),
    ops: z.array(z.string()).max(500).nullish(),
  })
  .partial();
type Filter = z.infer<typeof Filter>;

const FILTER_SCHEMA = {
  type: "object",
  description: "Условие отбора операций. Все поля необязательны и складываются через «и»",
  properties: {
    from: { type: "string", description: "С даты ГГГГ-ММ-ДД" },
    to: { type: "string", description: "По дату ГГГГ-ММ-ДД включительно" },
    kind: { type: "string", enum: ["expense", "income", "transfer"] },
    items: { type: "array", items: { type: "string" }, description: "Метки статей i…/a…/e…: операция идет из или в любую из них" },
    tags: { type: "array", items: { type: "string" }, description: "Метки t…: есть любая из них" },
    no_tags: { type: "boolean", description: "Только операции без меток" },
    text: { type: "string", description: "Поиск по заметке, названиям статей и меток, имени в долгах" },
    min: { type: "number", description: "Сумма от, в рублях (единицах валюты)" },
    max: { type: "number", description: "Сумма до" },
    repeat: { type: "boolean", description: "true — только операции с повтором или созданные повтором" },
    ops: { type: "array", items: { type: "string" }, description: "Конкретные операции o… из прошлых результатов" },
  },
};

interface Found {
  rows: Operation[];
  truncated: boolean;
  from?: string;
  to?: string;
}

class ToolError extends Error {}

export async function findOps(agent: Agent, raw: unknown, limit = EXPORT_LIMIT): Promise<Found> {
  const parsed = Filter.safeParse(raw ?? {});
  if (!parsed.success) throw new ToolError("неверное условие отбора");
  const filter = parsed.data;
  const conds: (SQL | undefined)[] = [eq(operations.bookId, agent.book.id), isNull(operations.deletedAt)];
  let from = filter.from && isDate(filter.from) ? filter.from : undefined;
  let to = filter.to && isDate(filter.to) ? filter.to : undefined;
  if (from && to && from > to) [from, to] = [to, from];
  // Запланированное на потом — не расходы и не доходы: только если спросили про будущее
  if (!filter.ops?.length && !(from && from > agent.today)) conds.push(lte(operations.date, agent.today));
  if (from) conds.push(gte(operations.date, from));
  if (to) conds.push(lte(operations.date, to));
  if (filter.kind) conds.push(eq(operations.kind, filter.kind));
  if (filter.items?.length) {
    const ids = filter.items.map((ref) => agent.aliases.get(ref.trim())?.id).filter((id): id is string => !!id);
    if (!ids.length) throw new ToolError(`нет таких статей: ${filter.items.join(", ")}`);
    conds.push(or(inArray(operations.sourceId, ids), inArray(operations.targetId, ids)));
  }
  if (filter.tags?.length) {
    const ids = filter.tags.map((ref) => agent.tagAliases.get(ref.trim())?.id).filter((id): id is string => !!id);
    if (!ids.length) throw new ToolError(`нет таких меток: ${filter.tags.join(", ")}`);
    conds.push(
      sql`exists (select 1 from operation_tags ot where ot.operation_id = ${operations.id} and ot.tag_id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}))`,
    );
  }
  if (filter.no_tags) conds.push(sql`not exists (select 1 from operation_tags ot where ot.operation_id = ${operations.id})`);
  const min = toCents(filter.min);
  const max = toCents(filter.max);
  if (min) conds.push(gte(operations.amount, min));
  if (max) conds.push(lte(operations.amount, max));
  if (filter.repeat) conds.push(sql`${operations.repeatRuleId} is not null`);
  if (filter.ops?.length) {
    const ids = filter.ops.map((ref) => agent.ops.get(ref.trim())).filter((id): id is string => !!id);
    if (!ids.length) throw new ToolError("эти o… из прошлого разговора — найдите операции заново по условию");
    conds.push(inArray(operations.id, ids));
  }
  const source = alias(items, "source");
  const target = alias(items, "target");
  if (filter.text?.trim()) {
    const pattern = `%${filter.text.trim().replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    conds.push(
      sql`(${operations.note} ilike ${pattern} or ${operations.who} ilike ${pattern} or ${source.name} ilike ${pattern} or ${target.name} ilike ${pattern}
        or exists (select 1 from operation_tags ot join tags t on t.id = ot.tag_id
                   where ot.operation_id = ${operations.id} and t.deleted_at is null and t.name ilike ${pattern}))`,
    );
  }
  const rows = await agent.ctx.db
    .select({ op: operations })
    .from(operations)
    .innerJoin(source, eq(source.id, operations.sourceId))
    .innerJoin(target, eq(target.id, operations.targetId))
    .where(and(...conds))
    .orderBy(desc(operations.date), desc(operations.createdAt))
    .limit(limit + 1);
  return { rows: rows.slice(0, limit).map((row) => row.op), truncated: rows.length > limit, from, to };
}

// Есть ли в условии хоть что-то: «все операции» без условия не трогаем
const hasCondition = (raw: unknown) => {
  const parsed = Filter.safeParse(raw ?? {});
  return (
    parsed.success &&
    Object.values(parsed.data).some(
      (value) => value !== undefined && value !== null && value !== "" && value !== false && !(Array.isArray(value) && !value.length),
    )
  );
};

export function sumsByCurrency(agent: Agent, rows: Operation[], signed = true) {
  const sums = new Map<string, number>();
  for (const op of rows) {
    const { currency, cents } = inMain(agent, op);
    const sign = !signed || op.kind === "transfer" ? 1 : op.kind === "income" ? 1 : -1;
    sums.set(currency, (sums.get(currency) ?? 0) + sign * cents);
  }
  return [...sums].map(([currency, cents]) => `${cents < 0 ? "−" : signed && cents > 0 ? "+" : ""}${money(agent, Math.abs(cents), currency)}`);
}

async function opLines(agent: Agent, rows: Operation[]) {
  const tagMap = await tagsOf(agent.ctx.db, rows.map((op) => op.id));
  const tagName = new Map(agent.tags.map((tag) => [tag.id, tag.name]));
  return rows.map((op) => ({
    ref: opRef(agent, op.id),
    date: op.date,
    kind: op.kind,
    amount: `${op.kind === "income" ? "+" : op.kind === "expense" ? "−" : ""}${money(agent, op.amount, currencyOf(agent, op))}`,
    from: nameOf(agent, op.sourceId),
    to: nameOf(agent, op.targetId),
    ...(op.who ? { who: op.who } : {}),
    ...(op.note ? { note: op.note } : {}),
    ...(tagMap.get(op.id)?.length ? { tags: tagMap.get(op.id)!.map((id) => tagName.get(id) ?? "") } : {}),
    ...(op.repeatRuleId ? { repeat: true } : {}),
  }));
}

// Строки для карточки-списка в переписке
export async function listRows(agent: Agent, refs: string[]) {
  const ids = refs.map((ref) => agent.ops.get(ref.trim())).filter((id): id is string => !!id).slice(0, 30);
  if (!ids.length) return [];
  const rows = await agent.ctx.db
    .select()
    .from(operations)
    .where(and(eq(operations.bookId, agent.book.id), inArray(operations.id, ids), isNull(operations.deletedAt)));
  const byId = new Map(rows.map((op) => [op.id, op]));
  return ids
    .map((id) => byId.get(id))
    .filter((op): op is Operation => !!op)
    .map((op) => {
      const main = op.kind === "income" ? op.sourceId : op.targetId;
      const via = op.kind === "income" ? op.targetId : op.sourceId;
      return {
        id: op.id,
        date: op.date,
        title: nameOf(agent, main),
        sub: [nameOf(agent, via), op.note].filter(Boolean).join(" · "),
        amount: `${op.kind === "income" ? "+" : op.kind === "expense" ? "−" : ""}${money(agent, op.amount, currencyOf(agent, op))}`,
        ...(op.kind === "income" ? { tone: "plus" as const } : op.kind === "expense" ? { tone: "minus" as const } : {}),
      };
    });
}

// ---------- части карточки ----------

// Сумма операций со знаком, по валютам: «−1 480 ₽» или «−1 480 ₽ · +$20»
export function sumOf(agent: Agent, rows: Operation[]): Pick<Part, "sum" | "tone"> {
  // Переводы — без знака: деньги остались свои
  const sums = sumsByCurrency(agent, rows, !rows.every((op) => op.kind === "transfer"));
  if (!sums.length) return {};
  const sum = sums.join(" · ");
  return { sum, ...(sum.startsWith("−") ? { tone: "minus" as const } : sum.startsWith("+") ? { tone: "plus" as const } : {}) };
}

// Операция строкой, как в ленте: круг статьи, статья, «счет · дата», сумма
export function opCardRow(agent: Agent, op: Operation): CardRow {
  const say = T[agent.lang];
  const main = op.kind === "income" ? op.sourceId : op.targetId;
  const via = op.kind === "income" ? op.targetId : op.sourceId;
  const transfer = op.kind === "transfer";
  return {
    op: op.id,
    item: transfer ? via : main,
    name: transfer ? (op.who ?? say.transfer) : nameOf(agent, main),
    sub: [transfer ? `${nameOf(agent, via)} → ${nameOf(agent, main)}` : nameOf(agent, via), dayText(agent, op.date)].join(" · "),
    sum: `${op.kind === "income" ? "+" : op.kind === "expense" ? "−" : ""}${money(agent, op.amount, currencyOf(agent, op))}`,
    ...(op.kind === "income" ? { tone: "plus" as const } : op.kind === "expense" ? { tone: "minus" as const } : {}),
    ...(() => {
      const alt = transfer ? undefined : altSum(agent, op.amount, currencyOf(agent, op), op.date);
      return alt ? { alt } : {};
    })(),
  };
}

// До трех операций — строками, больше — группами по статьям (крупные сверху)
function opsRows(agent: Agent, list: Operation[]): CardRow[] {
  if (list.length <= 3) return list.map((op) => opCardRow(agent, op));
  const groups = new Map<string, { item?: string; name: string; ops: Operation[] }>();
  for (const op of list) {
    const key = op.kind === "transfer" ? "transfer" : op.kind === "income" ? op.sourceId : op.targetId;
    const group = groups.get(key) ?? (key === "transfer" ? { name: T[agent.lang].transfers, ops: [] } : { item: key, name: nameOf(agent, key), ops: [] });
    group.ops.push(op);
    groups.set(key, group);
  }
  const weight = (ops: Operation[]) => ops.reduce((total, op) => total + op.amount, 0);
  return [...groups.values()]
    .sort((a, b) => weight(b.ops) - weight(a.ops))
    .slice(0, 30)
    .map((group) => ({
      ...(group.item ? { item: group.item } : {}),
      name: group.name,
      sub: T[agent.lang].opsCount(group.ops.length),
      ...sumOf(agent, group.ops),
    }));
}

export const monthYear = (agent: Agent, date: string, withYear = true) =>
  new Intl.DateTimeFormat(agent.lang === "en" ? "en-GB" : "ru-RU", {
    month: "long",
    ...(withYear ? { year: "numeric" as const } : {}),
    timeZone: "UTC",
  })
    .format(new Date(`${date.slice(0, 7)}-01T00:00:00Z`))
    .replace(" г.", "");

// Период строкой: «октябрь 2026», «2026», «3 – 9 ноября», «с 1 октября»
export function periodChip(agent: Agent, from?: string, to?: string): string | null {
  const say = T[agent.lang];
  if (from && to) {
    if (from === monthStart(from) && to === monthEndOf(from)) return monthYear(agent, from);
    if (from.slice(5) === "01-01" && to === `${from.slice(0, 4)}-12-31`) return from.slice(0, 4);
    return from === to ? dayText(agent, from) : `${dayText(agent, from)} – ${dayText(agent, to)}`;
  }
  if (from) return say.from_(dayText(agent, from));
  if (to) return say.until(dayText(agent, to));
  return null;
}

// Как понял: условие отбора по-человечески, каждое — отдельной меткой
export function condOf(agent: Agent, raw: unknown): string[] {
  const parsed = Filter.safeParse(raw ?? {});
  if (!parsed.success) return [];
  const filter = parsed.data;
  const say = T[agent.lang];
  const chips: string[] = [];
  let from = filter.from && isDate(filter.from) ? filter.from : undefined;
  let to = filter.to && isDate(filter.to) ? filter.to : undefined;
  if (from && to && from > to) [from, to] = [to, from];
  const period = periodChip(agent, from, to);
  if (period) chips.push(period);
  if (filter.kind) chips.push(say.kinds[filter.kind]);
  const names = (filter.items ?? []).map((ref) => agent.aliases.get(ref.trim())?.name).filter((name): name is string => !!name);
  chips.push(...names.slice(0, 3));
  if (names.length > 3) chips.push(`+${names.length - 3}`);
  for (const ref of (filter.tags ?? []).slice(0, 3)) {
    const tag = agent.tagAliases.get(ref.trim());
    if (tag) chips.push(`#${tag.name}`);
  }
  if (filter.no_tags) chips.push(say.noTags);
  if (filter.text?.trim()) chips.push(`«${filter.text.trim().slice(0, 30)}»`);
  const min = toCents(filter.min);
  const max = toCents(filter.max);
  if (min && max) chips.push(`${money(agent, min).replace(/\s₽$/, "")} – ${money(agent, max)}`);
  else if (min) chips.push(say.amountFrom(money(agent, min)));
  else if (max) chips.push(say.amountTo(money(agent, max)));
  if (filter.repeat) chips.push(say.withRepeat);
  if (filter.ops?.length) chips.push(say.picked(filter.ops.length));
  return chips.slice(0, 6);
}

// Было → стало у правки операций: прежнее — если у всех одинаковое
function changeDiff(agent: Agent, set: Extract<Plan, { tool: "change_operations" }>["set"], list: Operation[]): CardDiff[] {
  const say = T[agent.lang];
  const one = (values: string[]) => (values.length && new Set(values).size === 1 ? values[0] : undefined);
  const was = (values: string[]) => {
    const value = one(values);
    return value ? { was: value } : {};
  };
  const diff: CardDiff[] = [];
  if (set.amount !== undefined)
    diff.push({ label: say.amount, ...was(list.map((op) => money(agent, op.amount, currencyOf(agent, op)))), now: money(agent, set.amount) });
  if (set.date !== undefined) diff.push({ label: say.date, ...was(list.map((op) => dayText(agent, op.date))), now: dayText(agent, set.date) });
  if (set.note !== undefined) diff.push({ label: say.note, ...was(list.map((op) => op.note).filter(Boolean)), now: set.note || "—" });
  if (set.sourceId) diff.push({ label: say.from, ...was(list.map((op) => nameOf(agent, op.sourceId))), now: nameOf(agent, set.sourceId) });
  if (set.targetId) diff.push({ label: say.to, ...was(list.map((op) => nameOf(agent, op.targetId))), now: nameOf(agent, set.targetId) });
  if (set.addTags.length) diff.push({ label: say.tags, now: set.addTags.map((name) => `+${name}`).join(", ") });
  if (set.removeTagIds.length)
    diff.push({ label: say.tags, now: set.removeTagIds.map((id) => `−${agent.tags.find((tag) => tag.id === id)?.name ?? "?"}`).join(", ") });
  return diff;
}

// План статьи в месяц, один для всех месяцев
export async function planOf(agent: Agent, itemId: string): Promise<number> {
  return (await plansOf(agent.ctx.db, [itemId])).get(itemId) ?? 0;
}

// Действие ждет «Подтвердить»: что сделать, часть карточки и строки
// «ключ: значение» для поиска и прежних экранов
function hold(agent: Agent, plan: Plan, part: Part, facts: Fact[]) {
  // То же действие еще раз — модель повторила вызов: в карточке один шаг
  if (agent.pending.some((entry) => JSON.stringify(entry.plan) === JSON.stringify(plan))) return;
  agent.pending.push({ plan, part, facts });
}

// Ждать ли «Подтвердить»: так просит человек, или в этом запросе уже
// что-то ждет — тогда и следующие действия встают в ту же карточку
// по порядку. После «Подтвердить» (confirmed) — выполнить
const wants = (agent: Agent, key: ConfirmKey) => !agent.confirmed && (agent.pending.length > 0 || Boolean(agent.file) || agent.confirmOn[key]);

// ---------- снимки ----------

async function snapshotOps(agent: Agent, ids: string[]): Promise<z.infer<typeof OpRow>[]> {
  if (!ids.length) return [];
  const rows = await agent.ctx.db
    .select()
    .from(operations)
    .where(and(eq(operations.bookId, agent.book.id), inArray(operations.id, ids), isNull(operations.deletedAt)));
  const tagMap = await tagsOf(agent.ctx.db, rows.map((op) => op.id));
  return rows.map((op) => ({
    id: op.id,
    kind: op.kind,
    sourceId: op.sourceId,
    targetId: op.targetId,
    amount: op.amount,
    targetAmount: op.targetAmount,
    date: op.date,
    note: op.note,
    tagIds: tagMap.get(op.id) ?? [],
    rev: op.rev,
  }));
}

async function snapshotItem(agent: Agent, item: Item, withBudget: boolean): Promise<Step> {
  const [current] = await agent.ctx.db.select().from(items).where(and(eq(items.id, item.id), eq(items.bookId, agent.book.id)));
  if (!current) throw new AppError(404, "common.not_found");
  return {
    t: "item.before",
    row: { id: current.id, name: current.name, icon: current.icon, color: current.color, archived: current.archived, included: current.included, hint: current.hint, opening: current.opening, accountType: current.accountType, terms: current.terms },
    previousRev: current.rev,
    ...(withBudget ? { budget: { amount: await planOf(agent, item.id) } } : {}),
  };
}

// Метка по имени: есть — она, нет — новая (шаг для «Отменить»)
async function tagIdFor(agent: Agent, name: string): Promise<string> {
  const clean = name.trim().replace(/^#/, "").replace(/\s+/g, " ");
  if (!clean) throw new ToolError("пустое имя метки");
  const ref = agent.tagAliases.get(clean);
  if (ref) return ref.id;
  const found = agent.tags.find((tag) => tag.name.toLowerCase() === clean.toLowerCase());
  if (found) return found.id;
  const { tag } = await createTag(agent.ctx, agent.book, { name: clean.slice(0, 40) });
  agent.steps.push({ t: "tag.created", id: tag.id });
  const [row] = await agent.ctx.db.select().from(tags).where(eq(tags.id, tag.id)).limit(1);
  if (row) addTag(agent, row);
  return tag.id;
}

// ---------- черновик операции ----------

// Счет и статью решает память: карта и магазин, про которые человек уже
// ответил, важнее догадки модели. Незнакомая карта и ненайденная статья —
// вопрос человеку, сначала про карту. named — человек назвал статью сам,
// own — где свой счет, когда другая сторона — долг
function resolveDraft(agent: Agent, draft: Draft, named: boolean, own?: "source" | "target") {
  const accounts = agent.items.filter((item) => item.kind === "account" && !item.archived);
  if (!accounts.length) throw new ToolError("нет ни одного счета: сначала заведите счет");
  const only = (entries: Memory[]) => (new Set(entries.map((entry) => entry.itemId)).size === 1 ? entries[0] : undefined);
  const set = (side: "source" | "target", id: string | null) => {
    if (side === "source") draft.sourceId = id;
    else draft.targetId = id;
  };
  // Карта: у расхода — откуда, у дохода — куда, у перевода — по словам SMS
  const main = own ?? (draft.kind === "expense" ? "source" : draft.kind === "income" ? "target" : isCredit(agent.text) ? "target" : "source");
  const card = draft.card ? findMemory(draft.card, "account", agent.memory) : only(matchMemories(agent.text, "account", agent.memory));
  const digits = draft.card?.match(/\d{4}$/)?.[0];
  // Счет назван по цифрам карты: «Сбер *1234» — вопрос не нужен
  const byName = digits ? accounts.filter((item) => item.name.includes(digits)) : [];
  const cardItem = card?.itemId ?? (byName.length === 1 ? byName[0]!.id : null);
  // Счет человек назвал сам — он важнее карты
  const told = named && Boolean(main === "source" ? draft.sourceId : draft.targetId);
  if (cardItem && !told) {
    draft.card ??= card?.name ?? null;
    if (!(draft.kind === "transfer" && (draft.sourceId === cardItem || draft.targetId === cardItem))) set(main, cardItem);
  } else if (draft.card && accounts.length > 1 && !named) {
    set(main, null);
    draft.asks.push({ side: main, about: "card", learn: true });
  }
  if (draft.kind === "transfer" && draft.sourceId && draft.sourceId === draft.targetId) set(main === "source" ? "target" : "source", null);
  for (const side of ["source", "target"] as const) {
    const own = side === main || draft.kind === "transfer";
    if (!own || (side === "source" ? draft.sourceId : draft.targetId) || draft.asks.some((ask) => ask.side === side)) continue;
    if (accounts.length === 1 && draft.kind !== "transfer") set(side, accounts[0]!.id);
    else draft.asks.push({ side, about: null, learn: false });
  }
  if (draft.kind === "transfer") return;
  // Магазин или отправитель
  const side = draft.kind === "expense" ? "target" : "source";
  if (!named && askDebt(agent, draft, side)) {
    set(side, null);
    draft.asks.push({ side, about: "debt", learn: true });
    return;
  }
  const found = matchMemories(agent.text, draft.kind, agent.memory);
  const place = draft.place ? findMemory(draft.place, draft.kind, agent.memory) : found.length === 1 ? found[0] : undefined;
  if (place) draft.place ??= place.name;
  if (place && !named) {
    set(side, place.itemId);
    if (!place.itemId) draft.asks.push({ side, about: "place", learn: false });
  } else if (!(side === "source" ? draft.sourceId : draft.targetId)) {
    draft.asks.push({ side, about: draft.place ? "place" : null, learn: Boolean(draft.place) });
  }
}

// Деньги от человека, который должен вам, или тому, кому должны вы, — спросить
// про долг. По SMS спрашиваем и про незнакомого человека: дать в долг, вернуть
// за обед или доход — по самой SMS не понять
function askDebt(agent: Agent, draft: Draft, side: "source" | "target"): boolean {
  if (!draft.place || draft.kind === "transfer") return false;
  const known = debtOf(agent.debts, draft.place, side === "source" ? "in" : "out");
  if (known) {
    draft.debt = { accountId: known.accountId, name: known.name, org: known.org, sum: money(agent, known.sum, known.currency), inside: known.inside };
    return true;
  }
  if (!agent.sms || !isPerson(draft.place) || findMemory(draft.place, draft.kind, agent.memory)) return false;
  draft.debt = { accountId: null, name: draft.place, org: false, sum: "", inside: true };
  return true;
}

// Счет «Долги» для нового долга: свой той же валюты, нет — заводим
async function debtsAccount(agent: Agent, currency: string): Promise<Item> {
  const own = agent.items.find((item) => isDebtsItem(item) && !item.archived && (item.currency ?? "RUB") === currency);
  if (own) return own;
  const base = agent.lang === "en" ? "Debts" : "Долги";
  const taken = new Set(agent.items.filter((item) => item.kind === "account").map((item) => item.name.toLowerCase()));
  const name = [base, ...Array.from({ length: 20 }, (_, index) => `${base} ${index + 2}`)].find((one) => !taken.has(one.toLowerCase())) ?? base;
  return newItem(agent, { kind: "account", name, icon: "bank", currency, accountType: "loan", terms: { view: "debts" } });
}
async function newItem(agent: Agent, input: Parameters<typeof createItem>[3]): Promise<Item> {
  const position = agent.items.filter((item) => item.kind === input.kind).length;
  const { item } = await createItem(agent.ctx, agent.book, agent.user.id, { position, ...input });
  agent.steps.push({ t: "item.created", id: item.id });
  const [row] = await agent.ctx.db.select().from(items).where(eq(items.id, item.id)).limit(1);
  addItem(agent, row!);
  return row!;
}

// Ответ на вопрос о долге: куда и откуда на самом деле идут деньги
export async function answerDebt(agent: Agent, draft: Draft, choice: DebtChoice): Promise<void> {
  const ask = draft.asks[0];
  const { debt } = draft;
  if (ask?.about !== "debt" || !debt || draft.kind === "transfer") throw new AppError(400, "common.validation", { field: "choice" });
  const next: Draft = { ...draft, asks: draft.asks.slice(1), question: null };
  delete next.debt;
  const put = (id: string) => {
    if (ask.side === "source") next.sourceId = id;
    else next.targetId = id;
  };
  if (choice === "income" || choice === "expense") {
    next.asks = [{ side: ask.side, about: "place", learn: true }, ...next.asks];
    const known = draft.place ? findMemory(draft.place, draft.kind, agent.memory) : undefined;
    if (!known?.itemId) return askDraft(agent, next);
    next.asks.shift();
    put(known.itemId);
  }
  await tracked(agent, async () => {
    const own = itemById(agent, (ask.side === "source" ? next.targetId : next.sourceId) ?? "");
    if (choice === "refund") {
      const name = agent.lang === "en" ? "Refunds" : "Возвраты";
      const found = agent.items.find((item) => item.kind === "income" && !item.archived && /возврат|refund/i.test(item.name));
      put((found ?? (await newItem(agent, { kind: "income", name, icon: "money" }))).id);
    } else if (choice !== "income" && choice !== "expense") {
      const counter = (choice === "back" || choice === "paid") && debt.accountId ? itemById(agent, debt.accountId) : await debtsAccount(agent, own?.currency ?? "RUB");
      if (!counter) throw new AppError(404, "common.not_found");
      next.kind = "transfer";
      if (isDebtsItem(counter)) next.who = { name: debt.name, org: debt.org };
      put(counter.id);
    }
    if (next.asks.length) askDraft(agent, next);
    else await writeDraft(agent, next);
  }).catch((error: unknown) => {
    throw error instanceof ToolError ? new AppError(400, "ledger.direction") : error;
  });
}

// Что стало с долгом после операции: «Вернули долг · Антон», остаток
export async function debtNote(agent: Agent, op: Pick<Operation, "kind" | "sourceId" | "targetId" | "amount" | "targetAmount" | "who">): Promise<{ title: string; text: string } | null> {
  if (op.kind !== "transfer" || !op.who) return null;
  const say = T[agent.lang].debt;
  const into = isDebtsItem(itemById(agent, op.targetId) ?? ({ kind: "income" } as Item));
  const accountId = into ? op.targetId : op.sourceId;
  const now = (await openDebts(agent.ctx.db, agent.items, agent.today)).find((one) => one.accountId === accountId && one.inside && sameWho(one.name, op.who!))?.sum ?? 0;
  const before = now - (into ? (op.targetAmount ?? op.amount) : -op.amount);
  const way = into ? (before < 0 ? "paid" : "gave") : before > 0 ? "back" : "took";
  const sum = money(agent, now, itemById(agent, accountId)?.currency ?? "RUB");
  return { title: `${say[way]} · ${op.who}`, text: now > 0 ? say.mine(sum) : now < 0 ? say.theirs(sum) : say.even };
}

function askDraft(agent: Agent, draft: Draft) {
  const account = [draft.sourceId, draft.targetId].map((id) => (id ? itemById(agent, id) : undefined)).find((item) => item?.kind === "account");
  agent.asking = { text: questionOf(draft, money(agent, draft.amount, account?.currency ?? "RUB"), agent.lang), options: [], draft };
}

// Такая же операция рядом по дате: банк проводит покупку днем позже чека
async function similarOp(agent: Agent, kind: Draft["kind"], amount: number, date: string): Promise<Operation | undefined> {
  const rows = await agent.ctx.db
    .select()
    .from(operations)
    .where(
      and(
        eq(operations.bookId, agent.book.id),
        isNull(operations.deletedAt),
        eq(operations.kind, kind),
        eq(operations.amount, amount),
        gte(operations.date, addDays(date, -2)),
        lte(operations.date, addDays(date, 2)),
      ),
    )
    .limit(10);
  const far = (op: Operation) => Math.abs(Date.parse(op.date) - Date.parse(date));
  return rows.sort((a, b) => far(a) - far(b))[0];
}

// Записать черновик: все стороны известны
async function writeDraft(agent: Agent, draft: Draft) {
  const { kind, amount, date, note } = draft;
  const source = draft.sourceId ? itemById(agent, draft.sourceId) : undefined;
  const target = draft.targetId ? itemById(agent, draft.targetId) : undefined;
  if (!source || !target) throw new ToolError("нет счета или статьи");
  if (source.id === target.id) throw new ToolError("счета совпадают");
  if (kind === "transfer" && source.currency !== target.currency)
    throw new ToolError("перевод между валютами записывается в окне операции: там поле «Зачислено»");
  const say = T[agent.lang];
  const facts: Fact[] = [
    [say.amount, money(agent, amount, (kind === "income" ? target.currency : source.currency) ?? "RUB")],
    [say.from, source.name],
    [say.to, target.name],
    [say.date, dayText(agent, date)],
    ...(draft.who ? [[say.name, draft.who.name] as Fact] : []),
    ...(note ? [[say.note, note] as Fact] : []),
    ...(draft.tags.length ? [[say.tags, draft.tags.join(", ")] as Fact] : []),
  ];
  const stable = {
    kind, amount: amount / 100, source: `@${source.id}`, target: `@${target.id}`, date, note, tags: draft.tags,
    ...(draft.place ? { place: draft.place } : {}), ...(draft.card ? { card: draft.card } : {}),
    ...(draft.who ? { who: draft.who.name, org: draft.who.org } : {}),
  };
  const sign = kind === "income" ? "+" : kind === "expense" ? "−" : "";
  const row: CardRow = {
    item: kind === "income" ? source.id : target.id,
    name: kind === "transfer" ? (draft.who?.name ?? say.transfer) : kind === "income" ? source.name : target.name,
    sub: [kind === "transfer" ? `${source.name} → ${target.name}` : kind === "income" ? target.name : source.name, dayText(agent, date)].join(" · "),
    sum: `${sign}${facts[0]![1]}`,
    ...(kind === "income" ? { tone: "plus" as const } : kind === "expense" ? { tone: "minus" as const } : {}),
  };
  const part: Part = {
    kind: "op.new",
    title: agent.sms ? say.fromSms[kind] : agent.file ? say.fromPhoto[kind] : say.record[kind],
    doneTitle: say.recorded[kind],
    status: "recorded",
    rows: [row],
    button: say.btnRecord,
    count: 1,
    ops: 1,
  };
  if (agent.file && !agent.confirmed) agent.similar = await similarOp(agent, kind, amount, date);
  if (deferred(agent, "record", "create_operation", stable, part, facts)) return { needs_confirmation: true };
  const tagIds: string[] = [];
  for (const name of draft.tags) tagIds.push(await tagIdFor(agent, name));
  const { operation, created } = await createOperation(agent.ctx, agent.book, agent.user.id, {
    id: agent.sms?.operationId,
    sourceId: source.id,
    targetId: target.id,
    amount,
    date,
    note,
    tagIds,
    origin: "assistant",
    place: draft.place,
    card: draft.card,
    ...(draft.who ? { who: draft.who.name, whoKind: draft.who.org ? "org" as const : null } : {}),
  });
  if (created) agent.steps.push({ t: "op.created", id: operation.id, after: CreatedOp.parse(operation) });
  if (agent.sms?.claimAt) {
    await agent.ctx.db.update(smsMessages).set({ operationId: operation.id }).where(eq(smsMessages.id, agent.sms.id));
  }
  agent.recorded.push(operation.id);
  const debt = await debtNote(agent, { kind, sourceId: source.id, targetId: target.id, amount, targetAmount: null, who: draft.who?.name ?? null });
  agent.parts.push({ ...part, ...(debt ? { doneTitle: debt.title } : {}), rows: [{ ...row, op: operation.id }] });
  return { done: true, op: opRef(agent, operation.id), ...(debt ? { debt: debt.text } : {}) };
}

// Стороны долга из фразы «Дал Антону 5000 в долг»: свой счет — из source или
// target, другой — займ или «Долги» с этим именем, нет его — «Долги»
async function debtSides(agent: Agent, debt: "gave" | "back" | "took" | "paid", who: string, args: Record<string, unknown>) {
  const named = [args.source, args.target]
    .filter((value) => typeof value === "string" && value !== "" && value !== "null")
    .map((value) => itemArg(agent, value))
    .find((item) => item.kind === "account" && !isDebtsItem(item) && !agent.debts.some((one) => one.accountId === item.id));
  const incoming = debt === "back" || debt === "took";
  const known = debt === "back" || debt === "paid" ? debtOf(agent.debts, who, debt === "back" ? "in" : "out", named?.currency ?? undefined) : undefined;
  if (!known && (debt === "back" || debt === "paid"))
    throw new ToolError(`долга с именем «${who}» нет${agent.debts.length ? `; есть: ${agent.debts.map((one) => one.name).slice(0, 20).join(", ")}` : ""}. Спроси, что это за деньги`);
  const same = agent.debts.find((one) => one.inside && sameWho(one.name, who));
  const counter = known ? itemById(agent, known.accountId)! : await debtsAccount(agent, named?.currency ?? agent.currency);
  return {
    sourceId: incoming ? counter.id : (named?.id ?? null),
    targetId: incoming ? (named?.id ?? null) : counter.id,
    ...(isDebtsItem(counter) ? { who: { name: known?.name ?? same?.name ?? who, org: known?.org ?? same?.org ?? args.org === true } } : {}),
  };
}

// Магазин — к расходу, отправитель — к доходу, карта — к счету
async function learnName(agent: Agent, item: Item, name: string) {
  const list: MemoryEntry[] = await listMemories(agent.ctx.db, agent.book.id);
  const entry = learnMemory(list, { kind: item.kind, name, itemId: item.id }, (row) => ({ ...row, id: randomUUID() }));
  if (!entry) return;
  await agent.ctx.db.transaction(async (tx) => writeMemories(tx, agent.book.id, await bumpRev(tx, agent.book.id), [entry]));
  agent.learned.push(entry.id);
}

// Ответ человека на вопрос черновика: запомнить, задать следующий вопрос или
// записать операцию. Ошибка — исключением: вопрос остается открытым
export async function answerDraft(agent: Agent, draft: Draft, item: Item): Promise<void> {
  const ask = draft.asks[0];
  if (!ask || item.archived || !fits(draft, item)) throw new AppError(400, "common.validation", { field: "itemId" });
  const other = ask.side === "source" ? draft.targetId : draft.sourceId;
  if (other === item.id) throw new AppError(400, "ledger.direction");
  // Вид операции — по ответу: «откуда» — счет вместо дохода, значит перевод
  const kind =
    item.kind === "income" ? "income"
    : item.kind === "expense" ? "expense"
    : ask.side === "source" ? (draft.kind === "income" ? "transfer" : draft.kind)
    : draft.kind === "expense" ? "transfer" : draft.kind;
  const next: Draft = {
    ...draft, kind, asks: draft.asks.slice(1), question: null,
    ...(ask.side === "source" ? { sourceId: item.id } : { targetId: item.id }),
  };
  const source = next.sourceId ? itemById(agent, next.sourceId) : undefined;
  const target = next.targetId ? itemById(agent, next.targetId) : undefined;
  if (source?.kind === "income" && target?.kind === "expense") throw new AppError(400, "ledger.direction");
  if (kind === "transfer" && source && target && source.currency !== target.currency) throw new AppError(400, "ledger.target_amount");
  delete next.debt;
  if (isDebtsItem(item) && draft.place) next.who = { name: draft.debt?.name ?? draft.place, org: draft.debt?.org ?? false };
  const name = ask.about === "card" ? draft.card : ask.about === "place" || (ask.about === "debt" && item.kind !== "account") ? draft.place : null;
  if (ask.learn && name && (ask.about === "card") === (item.kind === "account")) await learnName(agent, item, name);
  if (next.asks.length) return askDraft(agent, next);
  await tracked(agent, () => writeDraft(agent, next)).catch((error: unknown) => {
    throw error instanceof ToolError ? new AppError(400, "ledger.direction") : error;
  });
}

// ---------- стоимость вложений и остаток карты ----------

// Разница с записанным — доход или расход «Вложения», как в окне «Обновить
// стоимость». Бумага одна — ее сумма меняется вместе со счетом
async function applyValue(agent: Agent, item: Item, value: number) {
  const say = T[agent.lang];
  const own = item.currency ?? "RUB";
  const rest = await accountRest(agent.ctx.db, item, agent.today);
  const diff = value - rest;
  const signed = `${diff > 0 ? "+" : diff < 0 ? "−" : ""}${money(agent, diff, own)}`;
  const row: CardRow = {
    item: item.id,
    name: item.name,
    sub: diff > 0 ? say.valueUp : diff < 0 ? say.valueDown : say.valueSame,
    sum: diff ? signed : money(agent, value, own),
    ...(diff ? { tone: diff > 0 ? ("plus" as const) : ("minus" as const) } : {}),
  };
  const part: Part = { kind: "other", title: say.valueTitle(item.name), doneTitle: diff ? say.valueDone : say.valueSame, status: "recorded", rows: [row], button: say.btnSet, count: 1 };
  const facts: Fact[] = [[item.name, money(agent, value, own)]];
  if (deferred(agent, "record", "update_value", { item: `@${item.id}`, value: value / 100 }, part, facts)) return { needs_confirmation: true };
  agent.steps.push(await snapshotItem(agent, item, false));
  const papers = item.terms?.papers;
  const terms: Terms = { ...item.terms, valued: agent.today, ...(papers?.length === 1 ? { papers: [{ ...papers[0]!, now: Math.max(papers[0]!.now + diff, 0) }] } : {}) };
  await updateItem(agent.ctx, agent.book, item.id, { terms });
  item.terms = terms;
  if (diff) {
    const system = diff > 0 ? "growth" : "loss";
    const known = agent.items.some((other) => other.system === system);
    const tile = await systemItem(agent.ctx.db, agent.book.id, agent.user.id, system, await bumpRev(agent.ctx.db, agent.book.id));
    if (!known) agent.steps.push({ t: "item.created", id: tile });
    const [tileRow] = await agent.ctx.db.select().from(items).where(eq(items.id, tile)).limit(1);
    if (!known && tileRow) addItem(agent, tileRow);
    const { operation } = await createOperation(agent.ctx, agent.book, agent.user.id, {
      sourceId: diff > 0 ? tile : item.id,
      targetId: diff > 0 ? item.id : tile,
      amount: Math.abs(diff),
      date: agent.today,
      origin: "assistant",
      forId: item.id,
    });
    agent.steps.push({ t: "op.created", id: operation.id, after: CreatedOp.parse(operation) });
    row.op = operation.id;
  }
  agent.done.push([part.doneTitle, item.name]);
  agent.parts.push(part);
  return { done: true, text: await valueText(agent, item, value) };
}
// «Теперь 268 400 ₽, прибыль 28 400 ₽.»
async function valueText(agent: Agent, item: Item, value: number): Promise<string> {
  const say = T[agent.lang];
  const own = item.currency ?? "RUB";
  let profit = "";
  if (item.terms?.put !== undefined) {
    const rows = await agent.ctx.db
      .select()
      .from(operations)
      .where(and(eq(operations.bookId, agent.book.id), eq(operations.kind, "transfer"), isNull(operations.deletedAt), lte(operations.date, agent.today), or(eq(operations.sourceId, item.id), eq(operations.targetId, item.id))));
    const entries = rows.map(({ targetAmount, sourceId, targetId, amount, date }) => ({ sourceId, targetId, amount, date, ...(targetAmount === null ? {} : { targetAmount }) }));
    const won = value - investedIn(item, entries, item.terms.put, () => true);
    if (won) profit = (won > 0 ? say.profit : say.lossOf)(money(agent, won, own));
  }
  return [say.valueText(money(agent, value, own), profit), ...((item.terms?.papers?.length ?? 0) > 1 ? [say.valuePapers] : [])].join(" ");
}
// Ответ на напоминание обновить стоимость: сумма или «Не изменилась»
export async function answerValue(agent: Agent, itemId: string, value: number | null): Promise<string> {
  const item = itemById(agent, itemId);
  if (!item || item.archived || item.accountType !== "investment") throw new AppError(404, "common.not_found");
  // Человек уже ответил — «Подтвердить» не нужно
  agent.confirmed = true;
  let said = "";
  await tracked(agent, async () => {
    const rest = value ?? (await accountRest(agent.ctx.db, item, agent.today));
    said = String((await applyValue(agent, item, rest)).text ?? "");
  });
  return said;
}

// Остаток карты по SMS банка: долг поправляется начальным остатком,
// как поле «Долг сейчас» в карточке счета
export async function fixCard(agent: Agent, itemId: string, free: number): Promise<string> {
  const item = itemById(agent, itemId);
  const limit = item?.terms?.limit;
  if (!item || item.archived || limit === undefined) throw new AppError(404, "common.not_found");
  const say = T[agent.lang];
  const own = item.currency ?? "RUB";
  await tracked(agent, async () => {
    const rest = await accountRest(agent.ctx.db, item, agent.today);
    const next = free - limit;
    agent.steps.push(await snapshotItem(agent, item, false));
    await updateItem(agent.ctx, agent.book, item.id, { opening: item.opening + next - rest });
    item.opening += next - rest;
    const text = (cents: number) => `${cents < 0 ? "−" : ""}${money(agent, cents, own)}`;
    agent.done.push([say.fixed(item.name), text(next)]);
    agent.parts.push({
      kind: "item.edit", title: say.fixed(item.name), doneTitle: say.fixed(item.name), status: "edited",
      rows: [{ item: item.id, name: item.name, sub: say.free(money(agent, cardFree(limit, next), own)), was: text(rest), now: text(next) }],
      button: say.btnChange(1), count: 1, accounts: true,
    });
  });
  return "";
}

// ---------- инструменты ----------

type Handler = (agent: Agent, args: Record<string, unknown>) => Promise<unknown>;

// Ссылки — метки из списка (a1, e2, t1, o1) или «@UUID» из отложенного действия
const byUuid = (value: unknown) => (typeof value === "string" && value.startsWith("@") ? value.slice(1) : null);
const itemArg = (agent: Agent, value: unknown, kinds?: Item["kind"][]) => {
  const uuid = byUuid(value);
  const item = uuid ? itemById(agent, uuid) : typeof value === "string" ? agent.aliases.get(value.trim()) : undefined;
  if (!item) throw new ToolError(`нет статьи ${String(value)}: используйте метки из списка`);
  if (kinds && !kinds.includes(item.kind)) throw new ToolError(`${String(value)} — не ${kinds.join(" или ")}`);
  return item;
};
// Удалить и убрать в архив можно только пустой счет — подсказка, как его обнулить
async function checkEmpty(agent: Agent, item: Item) {
  if (item.kind !== "account") return;
  const rest = await accountRest(agent.ctx.db, item, agent.today);
  if (rest > 0)
    throw new ToolError(
      `на счете остаток ${money(agent, rest, item.currency ?? undefined)}: удалить можно только пустой счет — сначала переведите остаток на свой счет той же валюты или спишите в расход (create_operation)`,
    );
  if (rest < 0)
    throw new ToolError(
      `на счете долг ${money(agent, -rest, item.currency ?? undefined)}: удалить можно только пустой счет — сначала погасите его переводом со своего счета той же валюты или спишите доходом (create_operation)`,
    );
}
const tagArg = (agent: Agent, value: unknown) => {
  const uuid = byUuid(value);
  const tag = uuid ? agent.tags.find((row) => row.id === uuid) : typeof value === "string" ? agent.tagAliases.get(value.trim()) : undefined;
  if (!tag) throw new ToolError(`нет метки ${String(value)}`);
  return tag;
};
const opArg = (agent: Agent, value: unknown) => {
  const id = byUuid(value) ?? (typeof value === "string" ? agent.ops.get(value.trim()) : undefined);
  if (!id) throw new ToolError(`нет операции ${String(value)}: сначала найдите ее через find_operations`);
  return id;
};
const dateArg = (agent: Agent, value: unknown) => {
  if (value === undefined || value === null || value === "") return agent.today;
  if (typeof value !== "string" || !isDate(value)) throw new ToolError("дата — ГГГГ-ММ-ДД");
  if (value > addDays(agent.today, 366) || value < addDays(agent.today, -3660)) throw new ToolError("дата слишком далеко");
  return value;
};
const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

// Куда остаток счета при удалении: свой счет той же валюты (перевод)
// или статья для списания — остаток в расход, долг доходом
function restOk(agent: Agent, account: Item, rest: number, targetId: string): boolean {
  const target = itemById(agent, targetId);
  if (!target || target.archived || target.id === account.id || rest === 0) return false;
  if (target.kind === "account") return (target.currency ?? "RUB") === (account.currency ?? "RUB");
  return target.kind === (rest > 0 ? "expense" : "income");
}

function restChoices(agent: Agent, account: Item, rest: number): CardChoose {
  const say = T[agent.lang];
  const live = agent.items.filter((item) => !item.archived && item.id !== account.id);
  const option = (item: Item) => ({ label: item.name, item: item.id, value: item.id });
  const own = live.filter((item) => item.kind === "account" && (item.currency ?? "RUB") === (account.currency ?? "RUB")).slice(0, 6);
  const off = live.filter((item) => item.kind === (rest > 0 ? "expense" : "income")).slice(0, 6);
  const sum = money(agent, Math.abs(rest), account.currency ?? undefined);
  return {
    key: `rest:${account.id}`,
    text: rest > 0 ? say.restAsk(account.name, sum) : say.debtAsk(account.name, sum),
    groups: [
      ...(own.length ? [{ title: say.toOwn, options: own.map(option) }] : []),
      ...(off.length ? [{ title: rest > 0 ? say.asExpense : say.asIncome, options: off.map(option) }] : []),
    ],
  };
}

// Человек просит подтверждать такие действия (или что-то в этом запросе уже
// ждет): вместо изменения — карточка «Подтвердить». После нажатия тот же
// инструмент запускается снова с теми же аргументами (ссылки — «@UUID»)
// и уже меняет; done и facts — строки «ключ: значение» сделанного
function deferred(agent: Agent, key: ConfirmKey, name: string, args: Record<string, unknown>, part: Part, facts: Fact[]): boolean {
  const plan: Plan = { tool: "call", name, args, done: part.doneTitle, facts };
  if (agent.confirmed || (!needsReview(plan) && !wants(agent, key))) return false;
  hold(agent, plan, part, [[T[agent.lang].action, part.title], ...facts]);
  return true;
}

// Новый счет: тип, остаток (долг кредита — минусом), валюта, проценты
interface AccountParams {
  type: NonNullable<Item["accountType"]>;
  opening: number;
  currency: string;
  included: boolean;
  interest: { rate: number; day: number; until: string | null; payment?: number; mode?: "reminder" } | null;
  terms: Terms | null;
}

// Условия нового счета из слов человека: вид, с кем, лимит, срок. Срок —
// график платежей с напоминанием; остальное поправят в карточке счета
interface MadeTerms {
  terms: Terms | null;
  until?: string;
  payment?: number;
  mode?: "reminder";
  scheduled?: boolean;
  day?: number;
}
function accountTerms(agent: Agent, type: AccountParams["type"], args: Record<string, unknown>, sum: number, rate: number, day: number, until: string | null): MadeTerms {
  const start = agent.today;
  const who = text(args.who, 60) || undefined;
  if (type === "deposit") return { terms: rate ? ({ start, sum, ...(until ? { before: 3 } : {}) } satisfies Terms) : null };
  if (type === "investment") {
    const put = toCents(args.invested) ?? sum;
    return { terms: put ? ({ put } satisfies Terms) : null };
  }
  const view = LOAN_VIEWS.find((value) => value === args.view);
  if (type !== "loan" || !view) return { terms: null };
  if (view === "debts") return { terms: { view } satisfies Terms };
  if (view === "credit-card") {
    const limit = toCents(args.limit) ?? undefined;
    return { terms: { view, ...(limit ? { limit } : {}), ...(rate ? { cardRate: rate } : {}) } satisfies Terms };
  }
  const months = Math.floor(Number(args.term_months));
  const term = months >= 1 && months <= 600 ? { count: months, unit: "month" as const } : undefined;
  const people = view !== "bank-loan" && view !== "org-loan";
  const end = term ? termEnd(start, term, day) : (until ?? undefined);
  const method = !end ? ("free" as const) : people && !rate ? ("end" as const) : ("annuity" as const);
  const terms: Terms = { view, ...(who ? { who } : {}), ...(sum ? { sum } : {}), start, ...(term ? { term } : {}), method, ...(people ? { before: 3 } : {}) };
  if (!end) return { terms, ...(rate && people ? { mode: "reminder" as const } : {}) };
  const payment = method === "annuity" ? monthlyPayment(method, sum, rate, dueDates({ rate, day, since: start, until: end }, terms, start, end).length) : undefined;
  return { terms, until: end, mode: "reminder" as const, ...(payment ? { payment } : {}), scheduled: true, ...(method === "end" ? { day: Number(end.slice(8)) } : {}) };
}

// Счет до записи — для строки карточки «Подтвердить»
function accountDraft(agent: Agent, name: string, account: AccountParams): Item {
  return {
    id: "",
    bookId: agent.book.id,
    kind: "account",
    name,
    icon: TYPE_ICONS[account.type],
    color: null,
    currency: account.currency,
    opening: account.opening,
    included: account.included,
    archived: false,
    position: 0,
    accountType: account.type,
    interestRate: account.interest?.rate ?? null,
    interestDay: account.interest?.day ?? null,
    interestPayoutId: null,
    interestUntil: account.interest?.until ?? null,
    interestSince: null,
    interestLast: null,
    interestMode: account.interest?.mode ?? "operation",
    interestPayFromId: null,
    interestPayment: account.interest?.payment ?? null,
    interestItemId: null,
    interestReminded: null,
    terms: account.terms,
    closeUndo: null,
    system: null,
    hint: "",
    rev: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  };
}

// Все параметры карточки счета списком: тип, валюта, остаток, ставка, срок, баланс
function accountParams(agent: Agent, account: AccountParams): CardDiff[] {
  const say = T[agent.lang];
  const currencyName = (() => {
    try {
      return new Intl.DisplayNames(agent.lang === "en" ? "en" : "ru", { type: "currency" }).of(account.currency) ?? account.currency;
    } catch {
      return account.currency;
    }
  })();
  const view = account.terms?.view;
  const lent = Boolean(view?.endsWith("-lent"));
  const limit = account.terms?.limit;
  const put = account.terms?.put;
  return [
    { label: say.pType, now: typeName(agent.lang, account.type) },
    ...(view ? [{ label: say.pView, now: viewName(agent.lang, view) }] : []),
    ...(account.terms?.who ? [{ label: say.pWho[lent ? "gave" : "took"], now: account.terms.who }] : []),
    { label: say.pCurrency, now: currencyName },
    ...(view === "debts" ? [] : [{
      label: lent ? say.pLent : account.type === "loan" ? say.pDebt : say.pBalance,
      now: account.type === "loan" ? money(agent, Math.abs(account.opening), account.currency) : `${account.opening < 0 ? "−" : ""}${money(agent, account.opening, account.currency)}`,
    }]),
    ...(limit ? [{ label: say.pLimit, now: money(agent, limit, account.currency) }] : []),
    ...(put !== undefined ? [{ label: say.pPut, now: money(agent, put, account.currency) }] : []),
    ...(account.interest?.payment ? [{ label: say.pPayment, now: money(agent, Math.round(account.interest.payment / 100) * 100, account.currency) }] : []),
    ...(account.interest?.rate ? [{ label: say.pRate, now: say.rateDay(rateText(agent.lang, account.interest.rate), account.interest.day) }] : []),
    ...(account.interest?.until ? [{ label: say.pUntil, now: dayText(agent, account.interest.until) }] : []),
    { label: say.pIncluded, now: account.included ? say.yes : say.no },
  ];
}

// Вопрос задает сам сервер — с вариантами кнопками; модели дальше ничего
// не вызывать
function serverAsks(agent: Agent, text: string, options: CardOption[]) {
  agent.asking = { text, options };
  return { asked_user: text, note: "Сервер сам задал человеку этот вопрос. Больше ничего не вызывай, ответь reply с пустым text" };
}

// Имя с повтором подряд или длиннее 40 знаков — «Уточняю» с исправленным
function askName(agent: Agent, issue: "repeat" | "long", name: string, fixed: string) {
  const say = T[agent.lang];
  return serverAsks(agent, issue === "repeat" ? say.nameRepeat(name, fixed) : say.nameLong(fixed), [{ label: fixed }, { label: say.other }]);
}

function countRange(args: Record<string, unknown>): CountRange | undefined {
  const whole = (value: unknown) => {
    const number = value === null || value === undefined || value === "" ? NaN : Math.floor(Number(value));
    return Number.isFinite(number) && number >= 0 ? number : undefined;
  };
  const min = whole(args.min_count);
  const max = whole(args.max_count);
  return min === undefined && max === undefined ? undefined : { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
}

// Метки, статьи или счета по числу операций, частые сверху. Те, у кого
// операций нет, тоже подходят под «до 10» — если условие не уже периода и вида
function countGroups(
  agent: Agent,
  raw: unknown,
  group: string,
  range: CountRange,
  groups: Map<string, { label: string; currency: string; cents: number; count: number }>,
) {
  const filter = Filter.safeParse(raw ?? {}).data ?? {};
  const rows = new Map<string, { name: string; count: number; sums: Map<string, number> }>();
  for (const [key, row] of groups) {
    const id = key.split("|")[0]!;
    if (id === "-") continue;
    const found = rows.get(id) ?? { name: row.label, count: 0, sums: new Map<string, number>() };
    found.count += row.count;
    found.sums.set(row.currency, (found.sums.get(row.currency) ?? 0) + row.cents);
    rows.set(id, found);
  }
  const narrow = filter.items?.length || filter.tags?.length || filter.no_tags || filter.text?.trim() || filter.min || filter.max || filter.repeat || filter.ops?.length;
  if (!range.min && !narrow) {
    const kinds = group === "account" ? ["account"] : filter.kind === "income" ? ["income"] : filter.kind === "expense" ? ["expense"] : ["income", "expense"];
    const all = group === "tag" ? agent.tags : agent.items.filter((item) => kinds.includes(item.kind) && !item.archived);
    for (const row of all) if (!rows.has(row.id)) rows.set(row.id, { name: row.name, count: 0, sums: new Map() });
  }
  const list = [...rows]
    .filter(([, row]) => row.count >= (range.min ?? 0) && row.count <= (range.max ?? Infinity))
    .map(([id, row]) => ({
      id,
      name: row.name,
      count: row.count,
      sum: [...row.sums].map(([currency, cents]) => money(agent, cents, currency)).join(" · "),
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, agent.lang));
  agent.views.push({ t: "groups", filter: raw ?? {}, group, range, rows: list });
  return {
    count: list.length,
    groups: list.slice(0, 40).map((row) => ({ name: row.name, count: row.count, ...(row.sum ? { sum: row.sum } : {}) })),
    ...(list.length > 40 ? { more_groups: list.length - 40 } : {}),
  };
}

const TOOLS: Record<string, { spec: ToolSpec; run: Handler }> = {
  find_operations: {
    spec: {
      name: "find_operations",
      description:
        "Найти операции по условию. Возвращает число, сумму и до limit строк (ссылки o… для следующих инструментов). Для подсчетов по группам — totals",
      parameters: {
        type: "object",
        properties: {
          filter: FILTER_SCHEMA,
          sort: { type: "string", enum: ["new", "old", "big", "small"], description: "Порядок: новые, старые, крупные, мелкие" },
          limit: { type: "integer", description: "Сколько строк вернуть, до 50 (по умолчанию 15)" },
        },
      },
    },
    async run(agent, args) {
      const found = await findOps(agent, args.filter);
      const sort = args.sort;
      const rows = [...found.rows];
      if (sort === "old") rows.reverse();
      if (sort === "big") rows.sort((a, b) => b.amount - a.amount);
      if (sort === "small") rows.sort((a, b) => a.amount - b.amount);
      const limit = Math.min(50, Math.max(1, Number(args.limit) || 15));
      agent.views.push({ t: "list", filter: args.filter ?? {}, ids: rows.map((op) => op.id) });
      return {
        count: found.rows.length,
        total: sumsByCurrency(agent, found.rows),
        shown: Math.min(limit, rows.length),
        operations: await opLines(agent, rows.slice(0, limit)),
        ...(found.truncated ? { truncated: true } : {}),
      };
    },
  },

  totals: {
    spec: {
      name: "totals",
      description:
        "Суммы по условию с разбивкой: по статьям (item), счетам (account), меткам (tag), месяцам, неделям или дням. Сумма, число операций и средняя. Для сравнений, топа и средних. Редкие и частые метки, статьи и счета — min_count и max_count",
      parameters: {
        type: "object",
        properties: {
          filter: FILTER_SCHEMA,
          group: { type: "string", enum: ["none", "item", "account", "tag", "month", "week", "day"] },
          top: { type: "integer", description: "Сколько групп вернуть, до 40 (по умолчанию 12)" },
          min_count: { type: "integer", description: "Только группы, где операций не меньше: «больше 100 операций» — 101" },
          max_count: { type: "integer", description: "Только группы, где операций не больше: «до 10 операций» — 10, «без операций» — 0" },
        },
        required: ["group"],
      },
    },
    async run(agent, args) {
      const found = await findOps(agent, args.filter);
      const group = String(args.group ?? "none");
      const tagMap = group === "tag" ? await tagsOf(agent.ctx.db, found.rows.map((op) => op.id)) : new Map<string, string[]>();
      const tagName = new Map(agent.tags.map((tag) => [tag.id, tag.name]));
      const groups = new Map<string, { label: string; currency: string; cents: number; count: number; order: string }>();
      const put = (key: string, label: string, order: string, op: Operation) => {
        const { currency, cents } = inMain(agent, op);
        const id = `${key}|${currency}`;
        const row = groups.get(id) ?? { label, currency, cents: 0, count: 0, order };
        row.cents += cents;
        row.count += 1;
        groups.set(id, row);
      };
      for (const op of found.rows) {
        if (group === "item") {
          const id = op.kind === "income" ? op.sourceId : op.targetId;
          put(id, nameOf(agent, id), "", op);
        } else if (group === "account") {
          const id = op.kind === "income" ? op.targetId : op.sourceId;
          put(id, nameOf(agent, id), "", op);
        } else if (group === "tag") {
          const ids = tagMap.get(op.id) ?? [];
          if (!ids.length) put("-", agent.lang === "en" ? "no tags" : "без меток", "", op);
          for (const id of ids) put(id, tagName.get(id) ?? "?", "", op);
        } else if (group === "month") put(op.date.slice(0, 7), op.date.slice(0, 7), op.date.slice(0, 7), op);
        else if (group === "week") {
          const weekday = (new Date(`${op.date}T12:00:00Z`).getUTCDay() + 6) % 7;
          const monday = addDays(op.date, -weekday);
          put(monday, `${monday} – ${addDays(monday, 6)}`, monday, op);
        } else if (group === "day") put(op.date, op.date, op.date, op);
        else put("all", agent.lang === "en" ? "total" : "всего", "", op);
      }
      // Отбор по числу операций: ответ — сами метки, статьи или счета
      const range = countRange(args);
      if (range && ["item", "account", "tag"].includes(group)) return countGroups(agent, args.filter, group, range, groups);
      const timeline = ["month", "week", "day"].includes(group);
      const list = [...groups.values()].sort((a, b) => (timeline ? a.order.localeCompare(b.order) : b.cents - a.cents));
      // По статьям, счетам и меткам ответ покажет список с долями
      if (["item", "account", "tag"].includes(group)) {
        const kind = Filter.safeParse(args.filter ?? {}).data?.kind ?? undefined;
        agent.lastTotals = {
          group,
          ...(kind ? { kind } : {}),
          ...(found.from ? { from: found.from } : {}),
          ...(found.to ? { to: found.to } : {}),
          currency: list[0]?.currency ?? "RUB",
          currencies: new Set(list.map((row) => row.currency)).size,
          cents: list.reduce((total, row) => total + row.cents, 0),
          rows: [...groups.entries()]
            .sort(([, a], [, b]) => b.cents - a.cents)
            .map(([key, row]) => {
              const id = key.split("|")[0]!;
              return { ...(group !== "tag" && itemById(agent, id) ? { item: id } : {}), name: row.label, cents: row.cents, count: row.count };
            }),
        };
      }
      if (agent.lastTotals && ["item", "account", "tag"].includes(group)) agent.views.push({ t: "top", totals: agent.lastTotals });
      else if (timeline)
        agent.views.push({
          t: "timeline",
          filter: args.filter ?? {},
          group,
          rows: list.map((row) => ({ key: row.order, cents: row.cents, currency: row.currency, count: row.count })),
        });
      else {
        // Итог по условию: крупная валюта — для сравнения
        const byCurrency = [...groups.values()].sort((a, b) => b.cents - a.cents);
        agent.views.push({
          t: "total",
          filter: args.filter ?? {},
          ids: found.rows.map((op) => op.id),
          cents: byCurrency[0]?.cents ?? 0,
          currency: byCurrency[0]?.currency ?? agent.currency,
          sums: sumsByCurrency(agent, found.rows, false).join(" · "),
          count: found.rows.length,
        });
      }
      const top = Math.min(40, Math.max(1, Number(args.top) || 12));
      const shown = timeline ? list.slice(-top) : list.slice(0, top);
      return {
        count: found.rows.length,
        ...(found.from || found.to ? { period: { from: found.from ?? null, to: found.to ?? null } } : {}),
        total: sumsByCurrency(agent, found.rows, false),
        groups: shown.map((row) => ({
          name: row.label,
          sum: money(agent, row.cents, row.currency),
          count: row.count,
          average: money(agent, Math.round(row.cents / Math.max(1, row.count)), row.currency),
        })),
        ...(list.length > shown.length ? { more_groups: list.length - shown.length } : {}),
      };
    },
  },

  balances: {
    spec: {
      name: "balances",
      description: "Остатки счетов на дату (по умолчанию сегодня) и общий баланс по валютам",
      parameters: { type: "object", properties: { date: { type: "string", description: "ГГГГ-ММ-ДД" } } },
    },
    async run(agent, args) {
      const date = typeof args.date === "string" && isDate(args.date) ? args.date : agent.today;
      const data = await summary(agent.ctx, agent.book, date, date, agent.currency);
      agent.views.push({ t: "balances", date });
      return {
        date,
        accounts: data.accounts.map((row) => {
          const item = itemById(agent, row.itemId);
          return {
            ref: agent.itemAlias.get(row.itemId),
            name: item?.name ?? "?",
            balance: `${row.balance < 0 ? "−" : ""}${money(agent, Math.abs(row.balance), row.currency)}`,
            ...(item && !item.included ? { in_total: false } : {}),
            ...(item?.archived ? { archived: true } : {}),
          };
        }),
        total: data.totals.map((row) => `${row.balance < 0 ? "−" : ""}${money(agent, Math.abs(row.balance), row.currency)}`),
      };
    },
  },

  plans: {
    spec: {
      name: "plans",
      description:
        "Планы месяца по расходам и доходам: план, факт, остаток или перерасход и прогноз на конец текущего месяца по темпу трат",
      parameters: { type: "object", properties: { month: { type: "string", description: "ГГГГ-ММ, по умолчанию текущий" } } },
    },
    async run(agent, args) {
      const month = typeof args.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(args.month) ? `${args.month}-01` : monthStart(agent.today);
      const end = monthEndOf(month);
      const data = await summary(agent.ctx, agent.book, month, end, agent.currency);
      agent.views.push({ t: "plans", month });
      const planOf = await plansOf(agent.ctx.db, agent.items.map((item) => item.id));
      const current = month === monthStart(agent.today);
      const elapsed = current ? Number(agent.today.slice(8, 10)) : 0;
      const days = Number(end.slice(8, 10));
      const rows = agent.items
        .filter((item) => item.kind !== "account" && !item.archived)
        .map((item) => {
          const spent = data.categories.filter((row) => row.itemId === item.id).reduce((total, row) => total + row.amount, 0);
          const plan = planOf.get(item.id) ?? 0;
          if (!plan && !spent) return null;
          const forecast = current && item.kind === "expense" && elapsed > 0 ? Math.round((spent / elapsed) * days) : null;
          return {
            ref: agent.itemAlias.get(item.id),
            name: item.name,
            kind: item.kind,
            fact: money(agent, spent),
            plan: plan ? money(agent, plan) : null,
            ...(plan && item.kind === "expense"
              ? spent > plan
                ? { over: money(agent, spent - plan) }
                : { left: money(agent, plan - spent) }
              : {}),
            ...(forecast !== null && plan ? { forecast: money(agent, forecast), forecast_over: forecast > plan } : {}),
          };
        })
        .filter(Boolean);
      return { month: month.slice(0, 7), current, ...(current ? { day: elapsed, days } : {}), items: rows };
    },
  },

  list_repeats: {
    spec: {
      name: "list_repeats",
      description: "Запланировано: повторы, разовые записи на потом и напоминания (reminder: true — деньги сами не запишутся): с какой операции (o…), что, сколько, как часто и ближайшая дата",
      parameters: { type: "object", properties: {} },
    },
    async run(agent) {
      agent.views.push({ t: "repeats" });
      const rules = await agent.ctx.db
        .select()
        .from(repeatRules)
        .where(and(eq(repeatRules.bookId, agent.book.id), isNull(repeatRules.deletedAt)));
      const starts = rules.length
        ? await agent.ctx.db
            .select()
            .from(operations)
            .where(
              and(
                inArray(operations.repeatRuleId, rules.map((rule) => rule.id)),
                isNull(operations.deletedAt),
                sql`${operations.origin} <> 'repeat'`,
              ),
            )
        : [];
      return {
        repeats: rules.map((rule) => {
          const start = starts.find((op) => op.repeatRuleId === rule.id);
          return {
            ...(start ? { op: opRef(agent, start.id) } : {}),
            from: nameOf(agent, rule.sourceId),
            to: nameOf(agent, rule.targetId),
            ...(rule.amount
              ? { amount: money(agent, rule.amount, itemById(agent, rule.sourceId)?.currency ?? itemById(agent, rule.targetId)?.currency ?? "RUB") }
              : {}),
            every: rule.unit === "once" ? "once" : `${rule.every} ${rule.unit}`,
            ...(rule.mode === "reminder" ? { reminder: true } : {}),
            ...(rule.note ? { note: rule.note } : {}),
            next: rule.nextDate,
            ...(rule.until ? { until: rule.until } : {}),
          };
        }),
      };
    },
  },

  report: {
    spec: {
      name: "report",
      description:
        "Готовые ответы: archive — что в архиве (счета, с kind — расходы или доходы); account — один счет: остаток, у кредитки — сколько доступно, у долгов — по именам, у вложений — прибыль, пришло и ушло за месяц, последние операции (нужен item); debts — сколько должен человек: кредиты, карты, долги людям и платежи; owed — кто должен ему; spendable — сколько можно тратить до конца месяца по планам; average — сколько в среднем за месяц (item, tag или kind); items — какие есть расходы или доходы (kind); rates — курсы валют; memory — какие магазины, карты и слова запомнены (kind или item)",
      parameters: {
        type: "object",
        properties: {
          what: { type: "string", enum: [...REPORT_NAMES] },
          item: { type: "string", description: "Метка счета или статьи: a…, e…, i…" },
          tag: { type: "string", description: "Метка t… — для average" },
          kind: { type: "string", enum: ["expense", "income", "account"] },
        },
        required: ["what"],
      },
    },
    async run(agent, args) {
      const what = REPORT_NAMES.find((name) => name === args.what);
      if (!what) throw new ToolError(`what — одно из: ${REPORT_NAMES.join(", ")}`);
      const item = typeof args.item === "string" && args.item.trim() ? agent.aliases.get(args.item.trim()) : undefined;
      if (typeof args.item === "string" && args.item.trim() && !item) throw new ToolError(`нет такой статьи: ${args.item}`);
      if (what === "account" && item?.kind !== "account") throw new ToolError("нужен счет: item — метка a…");
      const tagRef = typeof args.tag === "string" ? args.tag.trim() : "";
      const tag = tagRef ? agent.tagAliases.get(tagRef) : undefined;
      if (tagRef && !tag) throw new ToolError(`нет такой метки: ${tagRef}`);
      const kind = (["expense", "income", "account"] as const).find((value) => value === args.kind);
      const view = await reportCard(agent, what, {
        ...(item ? { item } : {}),
        ...(tag ? { tag: { ref: tagRef, name: tag.name } } : {}),
        ...(kind ? { kind } : {}),
      });
      agent.views.push({ t: "report", what, view });
      return reportText(view);
    },
  },

  create_operation: {
    spec: {
      name: "create_operation",
      description:
        "Записать одну операцию сразу. expense: source — счет a…, target — расход e…; income: source — доход i…, target — счет a…; transfer: оба счета. Не уверен в статье или счете — не угадывай: не указывай source или target, сервер сам спросит человека и запомнит ответ",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["expense", "income", "transfer"] },
          amount: { type: "number", description: "В рублях (единицах валюты счета)" },
          source: { type: "string" },
          target: { type: "string" },
          date: { type: "string", description: "ГГГГ-ММ-ДД, по умолчанию сегодня" },
          note: { type: "string" },
          tags: { type: "array", items: { type: "string" }, description: "Имена меток: новые создаются" },
          place: {
            type: "string",
            description: "Магазин, заведение или отправитель, если назван, — как в тексте, без номера точки, города и адреса: «LENTA», «KEBAB», «ООО Ромашка»",
          },
          card: { type: "string", description: "Карта или счет, как в тексте: «MIR-0001», «*1234»" },
          options: { type: "array", items: { type: "string" }, description: "Если source или target не указан: до 5 подходящих меток из списков, самая вероятная первой" },
          question: { type: "string", description: "Свой вопрос, если обычный не подходит: «Внесли 5 000 ₽ через банкомат. Откуда деньги?»" },
          debt: {
            type: "string",
            enum: ["gave", "back", "took", "paid"],
            description: "Долг между людьми: gave — человек дал в долг, back — ему вернули долг, took — он взял в долг, paid — он отдал свой долг. Нужен who; из source и target — только свой счет, счет долгов сервер найдет или заведет сам",
          },
          who: { type: "string", description: "Имя человека или организации в долге, в именительном падеже: «Антон»" },
          org: { type: "boolean", description: "true — в who организация" },
          named: { type: "boolean", description: "true — человек сам назвал статью и счет в этой фразе" },
        },
        required: ["kind", "amount"],
      },
    },
    async run(agent, args) {
      const who = text(args.who, 60);
      const debt = (["gave", "back", "took", "paid"] as const).find((value) => value === args.debt);
      if (debt && !who) throw new ToolError("нет имени: передай who, а если человек его не назвал — спроси");
      const kind = debt || args.kind === "transfer" ? "transfer" : args.kind === "income" ? "income" : "expense";
      if (agent.sms && (agent.recorded.length || agent.pending.some(({ part }) => part.kind === "op.new"))) {
        throw new ToolError("по одной SMS записывается одна операция");
      }
      const amount = toCents(args.amount);
      if (!amount) throw new ToolError("нет суммы: спросите ее");
      const side = (value: unknown, want: Item["kind"]) =>
        value === undefined || value === null || value === "" || value === "null" ? null : itemArg(agent, value, [want]).id;
      const name = (value: unknown, as: Item["kind"]) => {
        const clean = cleanMemoryName(text(value, 120));
        return memoryKey(clean, as) ? clean : null;
      };
      const draft: Draft = {
        kind,
        amount,
        ...(debt
          ? await debtSides(agent, debt, who, args)
          : { sourceId: side(args.source, kind === "income" ? "income" : "account"), targetId: side(args.target, kind === "expense" ? "expense" : "account"), ...(who ? { who: { name: who, org: args.org === true } } : {}) }),
        date: agent.sms?.date ?? dateArg(agent, args.date),
        note: text(args.note, 200),
        tags: (!agent.sms && Array.isArray(args.tags) ? args.tags.slice(0, 10) : []).map((tag) => String(tag)),
        place: name(args.place, "expense"),
        // Карту из SMS читаем сами: модель может взять за нее сумму или номер магазина
        card: (agent.confirmed ? null : cardIn(agent.text)) ?? name(args.card, "account"),
        asks: [],
        question: text(args.question, 200) || null,
        labels: (Array.isArray(args.options) ? args.options : []).slice(0, 10).map((ref) => agent.aliases.get(String(ref).trim())?.name ?? String(ref)),
        ...(agent.sms ? { sms: agent.sms } : {}),
        ...(agent.file === "photo" ? { file: agent.file } : {}),
      };
      const box = [draft.sourceId, draft.targetId].some((id) => id && isDebtsItem(itemById(agent, id)!));
      if (!box) delete draft.who;
      else if (!draft.who) throw new ToolError("на счете долгов у операции есть имя: передай who и debt");
      // После «Подтвердить» все уже решено
      if (!agent.confirmed) resolveDraft(agent, draft, args.named === true && !agent.sms && !(agent.file && !agent.text), debt && (debt === "back" || debt === "took" ? "target" : "source"));
      if (draft.asks.length) {
        askDraft(agent, draft);
        return { asked_user: agent.asking!.text, note: "Сервер сам задал человеку этот вопрос. Больше ничего не вызывай, ответь reply с пустым text" };
      }
      return writeDraft(agent, draft);
    },
  },

  update_value: {
    spec: {
      name: "update_value",
      description:
        "Новая стоимость вложений, депозита с акциями, ИИС, металлов: «Инвестиции теперь стоят 268 400». Разницу сервер запишет доходом или расходом «Вложения». Пополнение счета — не сюда, а переводом create_operation",
      parameters: {
        type: "object",
        properties: {
          item: { type: "string", description: "Метка счета a… с вложениями" },
          value: { type: "number", description: "Сколько стоит весь счет сейчас" },
        },
        required: ["item", "value"],
      },
    },
    async run(agent, args) {
      const item = itemArg(agent, args.item, ["account"]);
      if (item.accountType !== "investment" || item.archived) throw new ToolError("стоимость обновляют только у счета вложений");
      const value = args.value === 0 || args.value === "0" ? 0 : toCents(args.value);
      if (value === null) throw new ToolError("нет стоимости: спросите, сколько стоит счет сейчас");
      return applyValue(agent, item, value);
    },
  },

  remember: {
    spec: {
      name: "remember",
      description:
        "Запомнить, к какой статье относить магазин или отправителя и какой это счет по карте, — когда человек сам так сказал («KEBAB — это кафе», «MIR-0001 — кредитка», «LENTA всегда в продукты»). ask: true — в этом магазине покупают разное, спрашивать статью каждый раз. forget — забыть названия. Прошлые операции не меняются",
      parameters: {
        type: "object",
        properties: {
          entries: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string", description: "Название, как говорит человек или пишет банк" },
                item: { type: "string", description: "Метка e…, i… или a…" },
                ask: { type: "boolean" },
              },
              required: ["name"],
            },
          },
          forget: { type: "array", items: { type: "string" } },
        },
      },
    },
    async run(agent, args) {
      const say = T[agent.lang];
      const list: MemoryEntry[] = await listMemories(agent.ctx.db, agent.book.id);
      const before = new Map(list.map((entry) => [entry.id, entry]));
      const raw = (Array.isArray(args.entries) ? args.entries : []).slice(0, 50) as Record<string, unknown>[];
      const save: MemoryEntry[] = [];
      const rows: CardRow[] = [];
      for (const entry of raw) {
        const label = cleanMemoryName(text(entry?.name, 120));
        const item = entry?.item ? itemArg(agent, entry.item) : null;
        const ask = entry?.ask === true || !item;
        if (item?.archived) throw new ToolError(`«${item.name}» в архиве`);
        if (ask && entry?.ask !== true) throw new ToolError(`нужна статья или счет для «${label}»`);
        if (ask && item?.kind === "account") throw new ToolError("у карты один счет: спрашивать каждый раз нельзя");
        const kind = item?.kind ?? "expense";
        const known = exactMemory(label, kind, list);
        const next = learnMemory(list, { kind, name: label, itemId: ask ? null : item!.id, ask, manual: true }, (row) => ({ ...row, id: randomUUID() }));
        if (!next) throw new ToolError("нужно название");
        save.push(next);
        const was = known?.itemId && known.itemId !== next.itemId ? itemById(agent, known.itemId)?.name : undefined;
        const now = ask ? say.askEvery : item!.name;
        rows.push({ ...(ask ? { glyph: "ask" as const } : { item: item!.id }), name: next.name, sub: was && !ask ? say.wasItem(now, was) : now });
      }
      const gone: MemoryEntry[] = [];
      for (const value of (Array.isArray(args.forget) ? args.forget : []).slice(0, 100)) {
        const label = text(value, 120);
        const found = (["expense", "income", "account"] as const).map((kind) => findMemory(label, kind, list)).find(Boolean);
        if (!found) throw new ToolError(`«${label}» не запомнено`);
        gone.push(found);
        rows.push({ ...(found.itemId ? { item: found.itemId } : { glyph: "ask" as const }), name: found.name, sub: say.forgotten, muted: true });
      }
      if (!save.length && !gone.length) throw new ToolError("нечего запоминать");
      const changed = await agent.ctx.db.transaction(async (tx) =>
        writeMemories(tx, agent.book.id, await bumpRev(tx, agent.book.id), save, gone.map((entry) => entry.id)),
      );
      for (const row of changed) {
        const old = before.get(row.id) as Memory | undefined;
        agent.steps.push({
          t: "memory.before",
          id: row.id,
          row: old ? { name: old.name, names: old.names, itemId: old.itemId, ask: old.ask, manual: old.manual } : null,
          ...(old ? { previousRev: old.rev } : {}),
        });
      }
      agent.memory = await listMemories(agent.ctx.db, agent.book.id, true);
      const title = save.length ? say.remembered(save.length, save[0]!.name) : say.forgot(gone.length, gone[0]!.name);
      agent.done.push([title, ""]);
      agent.parts.push({ kind: "other", title, doneTitle: title, status: "done", rows, button: say.btnAdd, count: rows.length });
      return { done: true };
    },
  },

  change_operations: {
    spec: {
      name: "change_operations",
      description:
        "Изменить операции: сумму, дату, заметку, счет или статью, добавить или снять метки. Всегда требуется подтверждение",
      parameters: {
        type: "object",
        properties: {
          filter: FILTER_SCHEMA,
          set: {
            type: "object",
            properties: {
              amount: { type: "number" },
              date: { type: "string" },
              note: { type: "string" },
              source: { type: "string", description: "Новый источник: счет a… или доход i…" },
              target: { type: "string", description: "Новое назначение: расход e… или счет a…" },
              add_tags: { type: "array", items: { type: "string" }, description: "Имена меток" },
              remove_tags: { type: "array", items: { type: "string" }, description: "Метки t…" },
            },
          },
        },
        required: ["filter", "set"],
      },
    },
    async run(agent, args) {
      if (!hasCondition(args.filter)) throw new ToolError("нужно условие отбора: какие операции менять");
      const found = await findOps(agent, args.filter, BULK_LIMIT);
      if (found.truncated) throw new ToolError(`больше ${BULK_LIMIT} операций — сузьте условие`);
      const raw = (args.set ?? {}) as Record<string, unknown>;
      const set: Extract<Plan, { tool: "change_operations" }>["set"] = { addTags: [], removeTagIds: [] };
      if (raw.amount !== undefined) {
        const cents = toCents(raw.amount);
        if (!cents) throw new ToolError("неверная сумма");
        set.amount = cents;
      }
      if (raw.date !== undefined) set.date = dateArg(agent, raw.date);
      if (typeof raw.note === "string") set.note = text(raw.note, 200);
      if (raw.source) set.sourceId = itemArg(agent, raw.source, ["account", "income"]).id;
      if (raw.target) set.targetId = itemArg(agent, raw.target, ["account", "expense"]).id;
      if (Array.isArray(raw.add_tags)) set.addTags = raw.add_tags.slice(0, 10).map((name) => {
        const clean = text(name, 40).replace(/^#/, "").trim().replace(/\s+/g, " ");
        if (!clean) throw new ToolError("пустое имя метки");
        return agent.tagAliases.get(clean)?.name ?? clean;
      });
      if (Array.isArray(raw.remove_tags)) set.removeTagIds = raw.remove_tags.map((ref) => tagArg(agent, ref).id);
      if (Object.keys(set).length === 2 && !set.addTags.length && !set.removeTagIds.length) throw new ToolError("нечего менять");
      const ids = found.rows.map((op) => op.id);
      if (!ids.length) return { count: 0 };
      const plan: Plan = { tool: "change_operations", ids, set };
      const say = T[agent.lang];
      const n = ids.length;
      // Только перенос в другую статью или счет: «Перенести 34 операции», Кафе → Рестораны
      const moveOnly =
        Boolean(set.sourceId || set.targetId) &&
        set.amount === undefined &&
        set.date === undefined &&
        set.note === undefined &&
        !set.addTags.length &&
        !set.removeTagIds.length;
      const single = (values: string[]) => (new Set(values).size === 1 ? values[0] : undefined);
      const fromId = set.targetId ? single(found.rows.map((op) => op.targetId)) : set.sourceId ? single(found.rows.map((op) => op.sourceId)) : undefined;
      const toId = set.targetId ?? set.sourceId;
      const part: Part = {
        kind: "ops.change",
        title: n === 1 ? say.changeOne : moveOnly ? say.moveN(n) : say.changeN(n),
        doneTitle: n === 1 ? say.changedOne : moveOnly ? say.movedN(n) : say.changed(n),
        status: "edited",
        ...sumOf(agent, found.rows),
        cond: condOf(agent, args.filter),
        rows: opsRows(agent, found.rows),
        ...(n > 3 ? { feed: n } : {}),
        diff: changeDiff(agent, set, found.rows),
        sub: operationScope(agent, found.rows, set),
        danger: set.removeTagIds.length > 0,
        ...(moveOnly && fromId && toId ? { move: [fromId, toId] as [string, string] } : {}),
        button: say.btnChange(n),
        count: n,
        ops: n,
      };
      const facts: Fact[] = [[say.action, say.changeOps], [say.touches, say.ops(n)], ...changeFacts(agent, set)];
      hold(agent, plan, part, facts);
      return { needs_confirmation: true, count: n };
    },
  },

  delete_operations: {
    spec: {
      name: "delete_operations",
      description: "Удалить операции по условию. Всегда требуется подтверждение",
      parameters: { type: "object", properties: { filter: FILTER_SCHEMA }, required: ["filter"] },
    },
    async run(agent, args) {
      if (!hasCondition(args.filter)) throw new ToolError("нужно условие отбора: какие операции удалить");
      const found = await findOps(agent, args.filter, BULK_LIMIT);
      if (found.truncated) throw new ToolError(`больше ${BULK_LIMIT} операций — сузьте условие`);
      if (!found.rows.length) return { count: 0 };
      // Уже ждут удаления в этой карточке — второй раз не предлагаем
      const held = new Set(agent.pending.flatMap((entry) => (entry.plan.tool === "delete_operations" ? entry.plan.ids : [])));
      found.rows = found.rows.filter((op) => !held.has(op.id));
      if (!found.rows.length) return { needs_confirmation: true, note: "эти операции уже в карточке на удаление" };
      const say = T[agent.lang];
      const n = found.rows.length;
      const plan: Plan = { tool: "delete_operations", ids: found.rows.map((op) => op.id) };
      const part: Part = {
        kind: "ops.delete",
        title: n === 1 ? say.deleteOne : say.deleteN(n),
        doneTitle: say.opsCount(n),
        status: "deleted",
        ...sumOf(agent, found.rows),
        cond: condOf(agent, args.filter),
        rows: opsRows(agent, found.rows),
        ...(n > 3 ? { feed: n } : {}),
        sub: [operationScope(agent, found.rows), agent.lang === "en" ? "Delete without moving. Repeats stay." :
          "Удалить без переноса. Повторы сохранятся."].join("\n"),
        button: say.btnDelete(n),
        danger: true,
        count: n,
        ops: n,
      };
      const facts: Fact[] = [
        [say.action, say.deleteOps],
        [say.touches, say.ops(n)],
        ...sumsByCurrency(agent, found.rows).map((sum): Fact => [say.sum, sum]),
      ];
      hold(agent, plan, part, facts);
      return { needs_confirmation: true, count: n };
    },
  },

  create_item: {
    spec: {
      name: "create_item",
      description:
        "Новый источник дохода, счет или категория расхода. У счета — тип, остаток или долг, валюта, у вклада, вложений и кредита — ставка. Чего человек не сказал — не выдумывай: сервер сам спросит по одному",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["income", "account", "expense"] },
          name: { type: "string", description: "Название, как сказал человек" },
          plan: { type: "number", description: "План в месяц для дохода или расхода" },
          account_type: {
            type: "string",
            enum: ACCOUNT_TYPES,
            description: "Тип счета: cash — наличные, current — карта или текущий, deposit — вклад или накопительный, investment — вложения, loan — кредит, кредитка, заем",
          },
          balance: { type: "number", description: "Сколько на счете сейчас; у кредита — долг положительным числом. Не сказали — не указывай" },
          currency: { type: "string", description: "Валюта счета ISO: USD, EUR…; не сказали — основная" },
          view: {
            type: "string",
            enum: [...LOAN_VIEWS],
            description:
              "Вид счета loan: bank-loan — кредит в банке, credit-card — кредитка, org-loan — займ у организации, person-loan — взял у человека, org-lent — дал организации, person-lent — дал человеку, debts — один счет для мелких долгов по именам",
          },
          who: { type: "string", description: "У кого взял или кому дал: имя или организация" },
          limit: { type: "number", description: "Лимит кредитной карты; 0 — без лимита" },
          term_months: { type: "integer", description: "Срок кредита или займа в месяцах" },
          invested: { type: "number", description: "Сколько вложил в эти вложения; balance — сколько они стоят сейчас" },
          rate: { type: "number", description: "Ставка годовых в процентах, 25.9; 0 — без процентов. Только вклад, вложения и кредит" },
          interest_day: { type: "integer", description: "День начисления процентов 1–31, по умолчанию сегодняшнее число" },
          until: { type: "string", description: "Проценты до даты ГГГГ-ММ-ДД: срок вклада" },
          in_total: { type: "boolean", description: "Учитывать в общем балансе, по умолчанию да" },
          icon: { type: "string", description: ICON_HINT },
          color: { type: "string", enum: COLORS },
        },
        required: ["kind", "name"],
      },
    },
    async run(agent, args) {
      const kind = args.kind === "income" || args.kind === "account" ? args.kind : "expense";
      const say = T[agent.lang];
      const name = cleanName(text(args.name, 120));
      if (agent.sms) {
        if (kind !== "income" || name !== agent.sms.refundName) throw new ToolError("по SMS можно создать только источник возвратов");
        args = { kind, name };
      }
      if (!name) throw new ToolError("нужно название");
      const accounts = agent.items.filter((item) => item.kind === "account" && !item.archived).map((item) => item.name);
      const issue = nameIssue(name, kind === "account" ? accounts : []);
      if (issue?.issue === "repeat" || issue?.issue === "long") return askName(agent, issue.issue, name, issue.fixed);
      if (issue?.issue === "taken" || agent.items.some((item) => item.kind === kind && !item.archived && item.name.toLowerCase() === name.toLowerCase()))
        throw new ToolError(`«${name}» уже есть`);
      const color = typeof args.color === "string" && COLORS.includes(args.color) ? args.color : null;
      const plan = kind === "account" ? null : toCents(args.plan);
      const position = agent.items.filter((item) => item.kind === kind).length;
      let account: AccountParams | null = null;
      if (kind === "account") {
        // Чего нет — вопрос по одному: тип, остаток или долг, у вклада и кредита ставка
        const type = ACCOUNT_TYPES.find((value) => value === args.account_type);
        if (!type) return serverAsks(agent, say.askType, ACCOUNT_TYPES.map((value) => ({ label: typeName(agent.lang, value), icon: TYPE_ICONS[value] })));
        const view = LOAN_VIEWS.find((value) => value === args.view);
        if (type === "loan" && !view) return serverAsks(agent, say.askView, LOAN_VIEWS.map((value) => ({ label: viewName(agent.lang, value), icon: VIEW_ICONS[value] })));
        if (type === "loan" && view === "debts") args = { ...args, balance: 0, rate: 0 };
        const lent = Boolean(view?.endsWith("-lent"));
        const balance = args.balance === undefined || args.balance === null || args.balance === "" ? null : Number(String(args.balance).replace(",", "."));
        if (balance === null || !Number.isFinite(balance))
          return serverAsks(agent, lent ? say.askLent : view === "credit-card" ? say.askCard : view === "bank-loan" ? say.askDebt : type === "loan" ? say.askLoan : say.askBalance, [{ label: type === "loan" ? say.noDebt : money(agent, 0) }, { label: say.other }]);
        if (view === "credit-card" && (args.limit === undefined || args.limit === null || args.limit === ""))
          return serverAsks(agent, say.askLimit, [{ label: say.noLimit }, { label: say.other }]);
        const rate = args.rate === undefined || args.rate === null || args.rate === "" ? null : Number(String(args.rate).replace(",", "."));
        if (hasInterest(type) && view !== "credit-card" && (rate === null || !Number.isFinite(rate))) return serverAsks(agent, say.askRate, [{ label: say.noRate }, { label: say.other }]);
        const opening = Math.round((type === "loan" ? (lent ? Math.abs(balance) : -Math.abs(balance)) : balance) * 100);
        if (!Number.isSafeInteger(opening)) throw new ToolError("неверный остаток");
        const currency = typeof args.currency === "string" && /^[A-Z]{3}$/.test(args.currency.trim().toUpperCase()) ? args.currency.trim().toUpperCase() : agent.currency;
        const hundredths = hasInterest(type) && rate ? Math.round(Math.abs(rate) * 100) : 0;
        if (hundredths > MAX_RATE) throw new ToolError("слишком большая ставка");
        const day = Number(args.interest_day);
        const until = typeof args.until === "string" && isDate(args.until) && args.until > agent.today ? args.until : null;
        const own = Number.isInteger(day) && day >= 1 && day <= 31 ? day : Number(agent.today.slice(8, 10));
        const made = accountTerms(agent, type, args, Math.abs(opening), hundredths, own, until);
        account = {
          type,
          terms: made.terms,
          opening,
          currency,
          included: args.in_total !== false,
          interest:
            (hundredths && view !== "credit-card") || made.scheduled
              ? { rate: hundredths, day: made.day ?? own, until: made.until ?? until, ...(made.payment ? { payment: made.payment } : {}), ...(made.mode ? { mode: made.mode } : {}) }
              : null,
        };
      }
      const icon =
        typeof args.icon === "string" && ICONS.includes(args.icon)
          ? args.icon
          : kind === "income"
            ? "money"
            : account
              ? TYPE_ICONS[account.type]
              : "cart";
      const facts: Fact[] = [[say.name, name], ...(plan ? [[say.plan, money(agent, plan)] as Fact] : [])];
      const draft = account ? accountDraft(agent, name, account) : null;
      const part: Part = {
        kind: "item.new",
        title: `${say.doItemNew[kind]} «${name}»`,
        doneTitle: `${say.newItemNamed[kind]} «${name}»`,
        status: "done",
        rows: draft
          ? [accountRow(agent, draft, account!.opening, agent.currency)]
          : [{ name, sub: say.itemCreated[kind], ...(plan ? { now: money(agent, plan) } : {}) }],
        ...(account ? { diff: accountParams(agent, account) } : {}),
        button: say.btnAdd,
        count: 1,
        ...(kind === "account" ? { accounts: true } : {}),
      };
      if (deferred(agent, "itemNew", "create_item", args, part, facts)) return { needs_confirmation: true };
      const { item } = await createItem(agent.ctx, agent.book, agent.user.id, {
        kind,
        name,
        icon,
        color,
        position,
        ...(account
          ? {
              opening: account.opening,
              currency: account.currency,
              included: account.included,
              accountType: account.type,
              ...(account.terms ? { terms: account.terms } : {}),
              ...(account.interest ? { interest: account.interest } : {}),
            }
          : {}),
        ...(plan ? { budget: plan } : {}),
      });
      agent.steps.push({ t: "item.created", id: item.id });
      const [row] = await agent.ctx.db.select().from(items).where(eq(items.id, item.id)).limit(1);
      if (row) addItem(agent, row);
      agent.done.push([say.itemCreated[kind], name]);
      if (plan) agent.done.push([say.plan, money(agent, plan)]);
      agent.parts.push({
        ...part,
        rows: row && account ? [accountRow(agent, row, account.opening, agent.currency)] : part.rows!.map((line) => ({ ...line, item: item.id })),
        item: item.id,
      });
      return { done: true, ref: agent.itemAlias.get(item.id) };
    },
  },

  change_item: {
    spec: {
      name: "change_item",
      description: "Переименовать статью, поменять план в месяц, значок, цвет; archived: true — в архив, false — вернуть",
      parameters: {
        type: "object",
        properties: {
          item: { type: "string", description: "Метка i…/a…/e…" },
          name: { type: "string" },
          plan: { type: "number", description: "План в месяц, один для всех месяцев, прошлых и будущих; сумму на год подели на 12; 0 — без плана" },
          icon: { type: "string", description: ICON_HINT },
          color: { type: "string", enum: COLORS },
          archived: { type: "boolean" },
          limit: { type: "number", description: "Лимит кредитной карты; счет станет кредитной картой" },
          hint: { type: "string", description: "Подсказка тебе своими словами человека, что сюда записывать, до 200 знаков; пустая строка — убрать" },
        },
        required: ["item"],
      },
    },
    async run(agent, args) {
      const item = itemArg(agent, args.item);
      const say = T[agent.lang];
      const plan = args.plan === undefined || args.plan === null ? null : args.plan === 0 ? 0 : toCents(args.plan);
      if (args.plan !== undefined && args.plan !== null && plan === null) throw new ToolError("неверный план");
      if (plan !== null && item.kind === "account") throw new ToolError("у счета нет плана");
      const patch: Parameters<typeof updateItem>[3] = {};
      if (typeof args.name === "string" && args.name.trim()) {
        const name = cleanName(text(args.name, 120));
        if (name !== item.name) {
          const others = item.kind === "account" ? agent.items.filter((row) => row.kind === "account" && !row.archived && row.id !== item.id).map((row) => row.name) : [];
          const issue = nameIssue(name, others);
          if (issue?.issue === "repeat" || issue?.issue === "long") return askName(agent, issue.issue, name, issue.fixed);
          if (issue?.issue === "taken") throw new ToolError(`счет «${name}» уже есть`);
        }
        patch.name = name;
      }
      if (typeof args.icon === "string" && ICONS.includes(args.icon)) patch.icon = args.icon;
      if (typeof args.color === "string" && COLORS.includes(args.color)) patch.color = args.color;
      if (typeof args.archived === "boolean") patch.archived = args.archived;
      if (typeof args.hint === "string") patch.hint = text(args.hint, HINT_MAX);
      const limit = args.limit === undefined || args.limit === null ? null : toCents(args.limit);
      if (limit !== null) {
        if (item.kind !== "account" || !limit || (item.terms?.view !== undefined && item.terms.view !== "credit-card") || !["current", "loan"].includes(item.accountType ?? "current"))
          throw new ToolError("лимит бывает только у кредитной карты");
        patch.accountType = "loan";
        patch.terms = { ...item.terms, view: "credit-card", limit };
      }
      if (patch.archived && !item.archived) await checkEmpty(agent, item);
      const facts: Fact[] = [[say.itemChanged, patch.name && patch.name !== item.name ? `${item.name} → ${patch.name}` : item.name]];
      if (plan !== null) facts.push([say.plan, plan ? money(agent, plan) : "—"]);
      if (patch.archived !== undefined) facts.push([say.archived, patch.archived ? say.yes : say.no]);
      if (patch.hint !== undefined) facts.push([say.hint, patch.hint || say.none]);
      if (limit) facts.push([say.pLimit, money(agent, limit, item.currency ?? "RUB")]);
      // Карточка: переименование — новое имя крупно, прежнее мелко; план — было → стало
      const renamed = patch.name && patch.name !== item.name ? patch.name : undefined;
      const other = Boolean(patch.icon || patch.color || patch.archived !== undefined || patch.hint !== undefined || limit);
      const planText = (cents: number) => (cents ? money(agent, cents) : say.none);
      const before = plan !== null ? await planOf(agent, item.id) : 0;
      // Счет — его строкой (тип, ставка, остаток), имя — «было → стало»
      const row: CardRow =
        item.kind === "account" && plan === null
          ? accountRow(agent, { ...item, ...(patch.terms ? { terms: patch.terms, accountType: "loan" as const } : {}), name: renamed ?? item.name }, await accountRest(agent.ctx.db, item, agent.today), agent.currency)
          : {
              item: item.id,
              name: renamed ?? item.name,
              ...(renamed ? { sub: say.was(item.name) } : {}),
              ...(plan !== null ? { was: planText(before), now: planText(plan) } : {}),
            };
      const accounts = item.kind === "account" ? { accounts: true } : {};
      const nameDiff = renamed ? [{ label: say.name, was: item.name, now: renamed }] : [];
      const part: Part =
        renamed && plan === null && !other
          ? {
              kind: "item.rename",
              title: say.renameNamed(item.name),
              doneTitle: say.renamedNamed(item.name),
              status: "edited",
              rows: [row],
              diff: nameDiff,
              button: say.btnRename,
              count: 1,
              ...accounts,
            }
          : plan !== null && !renamed && !other
            ? {
                kind: "item.plan",
                title: plan ? say.planNamed(money(agent, plan), item.name) : say.noPlanNamed(item.name),
                doneTitle: plan ? say.planNamed(money(agent, plan), item.name) : say.noPlanNamed(item.name),
                status: "edited",
                rows: [row],
                plan: planText(plan),
                button: say.btnSet,
                count: 1,
              }
            : {
                kind: "item.edit",
                title: say.editNamed(item.name),
                doneTitle: say.editedNamed(item.name),
                status: "edited",
                rows: [row],
                diff: [
                  ...nameDiff,
                  ...(patch.hint !== undefined ? [{ label: say.hint, ...(item.hint ? { was: item.hint } : {}), now: patch.hint || say.none }] : []),
                  ...(limit
                    ? [{ label: say.pLimit, ...(item.terms?.limit ? { was: money(agent, item.terms.limit, item.currency ?? "RUB") } : {}), now: money(agent, limit, item.currency ?? "RUB") }]
                    : []),
                  ...(patch.archived !== undefined ? [{ label: say.archived, now: patch.archived ? say.yes : say.no }] : []),
                ],
                button: say.btnChange(1),
                count: 1,
                ...accounts,
              };
      if (!agent.confirmed && (renamed || patch.archived || limit)) {
        const impact = await itemImpact(agent, item);
        // Лимит делает счет кредитной картой: меняется тип счета
        const card = limit && item.terms?.view !== "credit-card"
          ? (agent.lang === "en" ? "The account becomes a credit card." : "Счет станет кредитной картой.")
          : "";
        part.sub = [impact.summary, card].filter(Boolean).join("\n");
        if (patch.archived) part.danger = true;
      }
      if (deferred(agent, "itemEdit", "change_item", { ...args, item: `@${item.id}` }, part, facts)) return { needs_confirmation: true };
      agent.steps.push(await snapshotItem(agent, item, plan !== null));
      if (Object.keys(patch).length) await updateItem(agent.ctx, agent.book, item.id, patch);
      if (plan !== null) await setPlan(agent.ctx, agent.book, item.id, plan);
      agent.done.push(...facts);
      agent.parts.push(part);
      if (patch.name) item.name = patch.name;
      if (patch.terms) Object.assign(item, { terms: patch.terms, accountType: "loan" });
      return { done: true };
    },
  },

  delete_item: {
    spec: {
      name: "delete_item",
      description:
        "Удалить статью; если у нее есть операции, она уйдет в архив. У счета с остатком или долгом rest_to — куда его: свой счет той же валюты или статья для списания (остаток — расход e…, долг — доход i…). Человек не сказал куда — не указывайте: карточка спросит сама. Всегда требуется подтверждение",
      parameters: {
        type: "object",
        properties: { item: { type: "string" }, rest_to: { type: "string", description: "Счет a…, расход e… или доход i…" } },
        required: ["item"],
      },
    },
    async run(agent, args) {
      const item = itemArg(agent, args.item);
      const say = T[agent.lang];
      // Остаток — после переносов, которые уже стоят в карточке
      const rest = await restAfterPending(agent, item);
      let restTo: string | undefined;
      if (rest && args.rest_to) {
        restTo = itemArg(agent, args.rest_to).id;
        if (!restOk(agent, item, rest, restTo))
          throw new ToolError(
            rest > 0
              ? "остаток — на свой счет той же валюты или в расход e…"
              : "долг — переводом со своего счета той же валюты или доходом i…",
          );
      }
      const impact = await itemImpact(agent, item);
      const count = impact.count;
      const archive = count > 0 || impact.rules > 0 || item.opening !== 0 || rest !== 0;
      const sum = money(agent, Math.abs(rest), item.currency ?? undefined);
      const plan = item.kind === "account" ? 0 : await planOf(agent, item.id);
      const sub =
        item.kind === "account"
          ? rest
            ? restTo
              ? say.restTo(sum, nameOf(agent, restTo))
              : rest > 0
                ? say.restLeft(sum)
                : say.debtLeft(sum)
            : [money(agent, 0, item.currency ?? undefined), count ? say.hasOps : ""].filter(Boolean).join(" · ")
          : plan && !archive
            ? say.planGoes(money(agent, plan))
            : count
              ? say.opsCount(count)
              : say.noOps;
      const choose = rest && !restTo ? restChoices(agent, item, rest) : undefined;
      const part: Part = {
        kind: "item.delete",
        title: item.kind === "account" ? say.deleteAccount(item.name) : say.deleteItemNamed(item.name),
        doneTitle: archive ? (item.kind === "account" ? say.accountArchived(item.name) : say.itemArchived(item.name)) : say.itemDeleted(item.name),
        status: "deleted",
        rows: [{ item: item.id, name: item.name, sub, tag: choose ? "choose" : archive ? "archive" : "delete" }],
        sub: [
          impact.summary,
          archive
            ? (agent.lang === "en" ? "Move to archive. History stays." : "Уйдет в архив. История сохранится.")
            : (agent.lang === "en" ? "Delete the empty item." : "Пустая статья будет удалена."),
          rest || (plan && !archive) ? sub : "",
        ].filter(Boolean).join("\n"),
        ...(choose ? { choose } : {}),
        button: say.btnDelete(1),
        danger: true,
        count: 1,
        ...(item.kind === "account" ? { accounts: true } : {}),
      };
      const target: Plan = { tool: "delete_item", id: item.id, expectedRest: rest, archive, ...(restTo ? { rest: restTo } : {}) };
      const facts: Fact[] = [[say.action, say.deleteItem(item.name)], ...(count ? [[say.touches, say.ops(count)] as Fact] : [])];
      hold(agent, target, part, facts);
      return { needs_confirmation: true, ...(choose ? { asks_where_rest_goes: true } : {}) };
    },
  },

  create_tag: {
    spec: {
      name: "create_tag",
      description: "Новая метка",
      parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    },
    async run(agent, args) {
      const name = text(args.name, 40).replace(/^#/, "");
      if (agent.tags.some((tag) => tag.name.toLowerCase() === name.toLowerCase())) throw new ToolError("такая метка уже есть");
      const say = T[agent.lang];
      const part: Part = { kind: "other", title: say.tagNew(name), doneTitle: say.tagNewDone(name), status: "done", button: say.btnAdd, count: 1 };
      if (deferred(agent, "tagEdit", "create_tag", args, part, [[say.tagCreated, name]])) return { needs_confirmation: true };
      await tagIdFor(agent, name);
      agent.done.push([T[agent.lang].tagCreated, name]);
      agent.parts.push(part);
      return { done: true };
    },
  },

  rename_tag: {
    spec: {
      name: "rename_tag",
      description: "Переименовать метку",
      parameters: { type: "object", properties: { tag: { type: "string" }, name: { type: "string" } }, required: ["tag", "name"] },
    },
    async run(agent, args) {
      const tag = tagArg(agent, args.tag);
      const name = text(args.name, 40).replace(/^#/, "");
      if (!name) throw new ToolError("нужно новое имя");
      const say = T[agent.lang];
      const part: Part = {
        kind: "other",
        title: say.tagRename(tag.name),
        doneTitle: say.tagRenamedDone(tag.name),
        status: "edited",
        diff: [{ label: say.name, was: tag.name, now: name }],
        sub: agent.confirmed ? undefined : (await tagImpact(agent, [tag])).summary,
        button: say.btnRename,
        count: 1,
      };
      if (deferred(agent, "tagEdit", "rename_tag", { ...args, tag: `@${tag.id}` }, part, [[say.tagRenamed, `${tag.name} → ${name}`]]))
        return { needs_confirmation: true };
      const [before] = await agent.ctx.db.select().from(tags).where(eq(tags.id, tag.id));
      if (!before) throw new AppError(404, "common.not_found");
      try {
        const updated = await updateTag(agent.ctx, agent.book, tag.id, { name });
        agent.steps.push({ t: "tag.before", row: { id: tag.id, name: before.name }, previousRev: before.rev, after: TagState.parse(updated) });
      } catch (error) {
        if (error instanceof AppError && error.code === "ledger.tag_taken") throw new ToolError("такая метка уже есть: объедините их через merge_tags");
        throw error;
      }
      agent.done.push([T[agent.lang].tagRenamed, `${tag.name} → ${name}`]);
      agent.parts.push(part);
      tag.name = name;
      return { done: true };
    },
  },

  merge_tags: {
    spec: {
      name: "merge_tags",
      description: "Объединить метки: операции с ними получают метку into, сами метки удаляются. Всегда требуется подтверждение",
      parameters: {
        type: "object",
        properties: {
          tags: { type: "array", items: { type: "string" }, description: "Метки t…, которые убрать" },
          into: { type: "string", description: "Метка t… или имя новой метки, которая останется" },
        },
        required: ["tags", "into"],
      },
    },
    async run(agent, args) {
      const sources = (Array.isArray(args.tags) ? args.tags : []).map((ref) => tagArg(agent, ref));
      if (!sources.length) throw new ToolError("какие метки объединить");
      const requested = text(args.into, 40).replace(/^#/, "").trim().replace(/\s+/g, " ");
      const intoRef = agent.tagAliases.get(requested) ?? agent.tags.find((tag) => tag.name.toLowerCase() === requested.toLowerCase());
      const intoName = intoRef?.name ?? requested;
      if (!intoName) throw new ToolError("в какую метку объединить");
      const merged = [...new Set(sources)].filter((tag) => tag.id !== intoRef?.id);
      if (!merged.length) throw new ToolError("нечего объединять");
      const say = T[agent.lang];
      const impact = await tagImpact(agent, merged, intoRef);
      const { ops } = impact;
      const plan: Plan = { tool: "merge_tags", scope: impact.scope, ids: merged.map((tag) => tag.id), into: intoRef?.id ?? `name:${intoName}` };
      const en = agent.lang === "en";
      const to = intoRef ? tagLabel(agent, intoRef) : `«${intoName}» (${en ? "new shared tag" : "новая общая метка"})`;
      const part: Part = {
        kind: "other",
        title: say.mergeTags(merged.map((tag) => `«${tag.name}»`).join(", "), intoName),
        doneTitle: say.tagsMerged(intoName),
        status: "edited",
        sub: [
          impact.summary,
          ...(merged.some((tag) => tag.itemId !== (intoRef?.itemId ?? null))
            ? [en ? "The tag will appear in a different group." : "Внимание! В списке меток изменится группа."]
            : []),
          en ? `Source tags disappear. Result: ${to} · ${impact.scope.total} operations.`
            : `Исходные метки исчезнут. Останется ${to} · ${say.opsCount(impact.scope.total)}.`,
          impact.scope.repeats.length
            ? (en ? `Operations stay in their categories. Repeats get «${intoName}» instead of the source tags.`
              : `Категории операций сохранятся. На повторах исходные метки заменятся на «${intoName}».`)
            : (en ? "Operations stay in their categories." : "Категории операций сохранятся."),
        ].join("\n"),
        danger: true,
        button: say.btnMerge,
        count: merged.length,
        ops,
      };
      const facts: Fact[] = [
        [say.action, say.mergeTags(merged.map((tag) => `«${tag.name}»`).join(", "), intoName)],
        [say.touches, say.ops(ops)],
      ];
      hold(agent, plan, part, facts);
      return { needs_confirmation: true };
    },
  },

  delete_tag: {
    spec: {
      name: "delete_tag",
      description: "Удалить метку: она снимется со всех операций. Всегда требуется подтверждение",
      parameters: { type: "object", properties: { tag: { type: "string" } }, required: ["tag"] },
    },
    async run(agent, args) {
      const tag = tagArg(agent, args.tag);
      const say = T[agent.lang];
      const { ops, summary, scope } = await tagImpact(agent, [tag]);
      const plan: Plan = { tool: "delete_tag", id: tag.id, scope };
      const part: Part = {
        kind: "other",
        title: say.deleteTag(tag.name),
        doneTitle: say.tagDeleted(tag.name),
        status: "deleted",
        sub: [summary, agent.lang === "en" ? "Remove the tag without replacement. Operations and repeats stay." :
          "Метка снимется без замены. Операции и повторы сохранятся."].join("\n"),
        button: say.btnDelete(1),
        danger: true,
        count: 1,
        ops,
      };
      const facts: Fact[] = [[say.action, say.deleteTag(tag.name)], [say.touches, say.ops(ops)]];
      hold(agent, plan, part, facts);
      return { needs_confirmation: true };
    },
  },

  set_repeat: {
    spec: {
      name: "set_repeat",
      description: "Повтор операции o…: каждые every дней, недель, месяцев или лет; stop: true — остановить повтор",
      parameters: {
        type: "object",
        properties: {
          op: { type: "string" },
          unit: { type: "string", enum: ["day", "week", "month", "year"] },
          every: { type: "integer" },
          stop: { type: "boolean" },
        },
        required: ["op"],
      },
    },
    async run(agent, args) {
      const id = opArg(agent, args.op);
      const say = T[agent.lang];
      const unit = ["day", "week", "month", "year"].includes(String(args.unit)) ? (String(args.unit) as "day" | "week" | "month" | "year") : "month";
      const every = Math.min(999, Math.max(1, Math.round(Number(args.every) || 1)));
      const repeat = args.stop ? null : ({ unit, every } as const);
      const fact: Fact = repeat ? [say.repeatSet, say.every(unit, every)] : [say.repeatStopped, ""];
      const [op] = await agent.ctx.db.select().from(operations)
        .where(and(eq(operations.id, id), eq(operations.bookId, agent.book.id), isNull(operations.deletedAt))).limit(1);
      if (!op) throw new ToolError("операция не найдена");
      const before = await currentRepeat(agent, id);
      if (args.stop && !before) throw new ToolError("у операции нет повтора");
      const title = repeat ? `${say.repeatSet}: ${say.every(unit, every)}` : say.repeatStopped;
      const part: Part = {
        kind: "other",
        title: args.stop ? (agent.lang === "en" ? "Stop repeating this operation" : "Остановить повтор операции") : title,
        doneTitle: title,
        status: "edited",
        rows: [opCardRow(agent, op)],
        sub: [operationScope(agent, [op]), dayText(agent, op.date), money(agent, op.amount, currencyOf(agent, op))].join(" · "),
        danger: Boolean(args.stop),
        button: args.stop ? (agent.lang === "en" ? "Stop" : "Остановить") : say.btnSet,
        count: 1,
      };
      if (deferred(agent, "repeat", "set_repeat", { ...args, op: `@${id}` }, part, [fact])) return { needs_confirmation: true };
      await updateOperation(agent.ctx, agent.book, agent.user.id, id, { repeat });
      const afterRule = await operationRuleRevision(agent.ctx, agent.book, id);
      agent.steps.push({ t: "op.repeat", id, repeat: before, previousRev: op?.rev, afterRule });
      agent.done.push(fact);
      agent.parts.push(part);
      return { done: true };
    },
  },

  change_settings: {
    spec: {
      name: "change_settings",
      description:
        "Настройки: валюта новых счетов (ISO), язык ru/en, период главной week/month/year, время операций по повторам ЧЧ:ММ, кнопка в центре меню assistant/add",
      parameters: {
        type: "object",
        properties: {
          currency: { type: "string" },
          language: { type: "string", enum: ["ru", "en"] },
          period: { type: "string", enum: ["week", "month", "year"] },
          repeat_time: { type: "string" },
          center: { type: "string", enum: ["assistant", "add"] },
        },
      },
    },
    async run(agent, args) {
      const patch: Partial<Settings> = {};
      if (typeof args.currency === "string" && /^[A-Z]{3}$/.test(args.currency.toUpperCase())) patch.currency = args.currency.toUpperCase();
      if (args.language === "ru" || args.language === "en") patch.language = args.language;
      if (args.period === "week" || args.period === "month" || args.period === "year") patch.period = args.period;
      if (typeof args.repeat_time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(args.repeat_time)) patch.repeatTime = args.repeat_time;
      if (args.center === "assistant" || args.center === "add") patch.center = args.center;
      if (!Object.keys(patch).length) throw new ToolError("нечего менять");
      const say = T[agent.lang];
      const fact: Fact = [say.settings, Object.entries(patch).map(([key, value]) => `${key}: ${String(value)}`).join(", ")];
      const current = await getSettings(agent.ctx, agent.user.id);
      const part: Part = {
        kind: "other",
        title: say.doSettings,
        doneTitle: say.settingsDone,
        status: "edited",
        diff: Object.entries(patch).map(([key, value]) => ({
          label: say.settingNames[key] ?? key,
          was: String(current[key as keyof Settings] ?? "—"),
          now: String(value),
        })),
        button: say.btnChange(1),
        count: 1,
      };
      if (deferred(agent, "settings", "change_settings", args, part, [fact])) return { needs_confirmation: true };
      const { before, next } = await changeSettings(agent.ctx, agent.user.id, patch);
      const saved = Object.fromEntries(Object.keys(patch).map((key) => [key, before[key as keyof Settings]]));
      const expected = Object.fromEntries(Object.keys(patch).map((key) => [key, next[key as keyof Settings]]));
      agent.steps.push({ t: "settings.before", data: saved, expected });
      agent.settingsChanged = true;
      agent.done.push(fact);
      agent.parts.push(part);
      return { done: true };
    },
  },

  apply_template: {
    spec: {
      name: "apply_template",
      description: `Применить шаблон главного экрана. Пустые статьи уйдут, из шаблона добавятся недостающие. Всегда требуется подтверждение. Шаблоны: ${templatesIn("ru")
        .map((template) => `${template.id} — ${template.name}`)
        .join(", ")}`,
      parameters: {
        type: "object",
        properties: { template: { type: "string", enum: templatesIn("ru").map((template) => template.id) } },
        required: ["template"],
      },
    },
    async run(agent, args) {
      const template = templatesIn(agent.lang).find((entry) => entry.id === String(args.template));
      if (!template) throw new ToolError(`нет шаблона ${String(args.template)}`);
      const say = T[agent.lang];
      // Что останется и что добавится — как в applyTemplate
      const used = await usedItemIds(agent.ctx.db, agent.book.id);
      const { keep, drop } = templateItems(agent.items, used);
      const names = new Set(keep.filter((item) => !item.archived).map((item) => `${item.kind}:${item.name.toLowerCase()}`));
      // Пустая статья с тем же названием уходит и приходит заново — на карточке ее нет
      const same = new Set(drop.map((item) => `${item.kind}:${item.name.toLowerCase()}`));
      const adds = (["income", "account", "expense"] as const).flatMap((kind) =>
        template[kind]
          .filter(([name]) => !names.has(`${kind}:${name.toLowerCase()}`) && !same.has(`${kind}:${name.toLowerCase()}`))
          .map(([name]) => name),
      );
      const kept = new Set(
        (["income", "account", "expense"] as const).flatMap((kind) => template[kind].map(([name]) => `${kind}:${name.toLowerCase()}`)),
      );
      const gone = drop.filter((item) => !kept.has(`${item.kind}:${item.name.toLowerCase()}`));
      const short = (list: string[]) => (list.length > 8 ? `${list.slice(0, 8).join(", ")}…` : list.join(", ")) || "—";
      const plan: Plan = { tool: "apply_template", id: template.id, drop: drop.map((item) => item.id).sort() };
      const facts: Fact[] = [
        [say.action, say.applyTemplate(template.name)],
        [say.adds, short(adds)],
        ...(gone.length ? [[say.removes, short(gone.map((item) => item.name))] as Fact] : []),
      ];
      const part: Part = {
        kind: "other",
        title: say.applyTemplate(template.name),
        doneTitle: say.templateApplied(template.name),
        status: "done",
        diff: [
          { label: say.adds, now: adds.join(", ") || "—" },
          ...(gone.length ? [{ label: say.removes, now: short(gone.map((item) => item.name)) }] : []),
        ],
        sub: [say.templateHint, ...drop.map((item) => {
          const replace = kept.has(`${item.kind}:${item.name.toLowerCase()}`);
          return [itemLabel(agent, item), replace ? (agent.lang === "en" ? "replace" : "заменить") : (agent.lang === "en" ? "remove" : "удалить")].join(" → ");
        })].join("\n"),
        danger: drop.length > 0,
        button: say.btnApply,
        count: 1,
      };
      hold(agent, plan, part, facts);
      return { needs_confirmation: true };
    },
  },

  suggest_plans: {
    spec: {
      name: "suggest_plans",
      description:
        "Предложить планы расходов в месяц по средним тратам трех прошлых месяцев; план статьи один для всех месяцев. Сервер считает сам и показывает карточку с кнопкой «Поставить»: решает человек. Возвращает предложенные суммы для одной фразы",
      parameters: {
        type: "object",
        properties: {
          month: { type: "string", description: "ГГГГ-ММ: средние — за три месяца до него; текущий или будущий, по умолчанию текущий" },
          items: { type: "array", items: { type: "string" }, description: "Расходы e…; по умолчанию все" },
        },
      },
    },
    async run(agent, args) {
      const say = T[agent.lang];
      const current = monthStart(agent.today);
      const asked = typeof args.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(args.month) ? `${args.month}-01` : current;
      const month = asked >= current ? asked : current;
      // Три месяца до выбранного
      const from = shiftMonths(month, -3);
      const to = addDays(month, -1);
      const refs = Array.isArray(args.items) ? args.items.map(String) : [];
      const pool = refs.length
        ? refs.map((ref) => itemArg(agent, ref, ["expense"]))
        : agent.items.filter((item) => item.kind === "expense" && !item.archived);
      const data = await summary(agent.ctx, agent.book, from, to, agent.currency);
      const last = await summary(agent.ctx, agent.book, monthStart(to), to, agent.currency);
      const spentIn = (rows: typeof data.categories, id: string) =>
        rows.filter((row) => row.itemId === id && row.currency === agent.currency).reduce((total, row) => total + row.amount, 0);
      const rows: { item: Item; plan: number; suggested: number; average: number; last: number }[] = [];
      for (const item of pool) {
        const average = Math.round(spentIn(data.categories, item.id) / 3);
        if (!average) continue;
        // Круглые суммы: до 10 000 ₽ — по 100 ₽, больше — по 500 ₽
        const step = average >= 1_000_000 ? 50_000 : 10_000;
        const suggested = Math.ceil(average / step) * step;
        const plan = await planOf(agent, item.id);
        if (suggested === plan) continue;
        rows.push({ item, plan, suggested, average, last: spentIn(last.categories, item.id) });
      }
      rows.sort((a, b) => b.suggested - a.suggested);
      const range = `${monthYear(agent, from, false)}–${monthYear(agent, to, false)}`;
      if (!rows.length) return { month: month.slice(0, 7), items: [], note: `предлагать нечего: трат за ${range} нет или планы уже такие` };
      const n = rows.length;
      const title = say.plansFor(n);
      const part: Part = {
        kind: "plans",
        title,
        doneTitle: title,
        status: "edited",
        cond: [say.averages(range)],
        rows: rows.slice(0, 30).map((row) => ({
          item: row.item.id,
          name: row.item.name,
          was: row.plan ? money(agent, row.plan) : say.none,
          now: money(agent, row.suggested),
        })),
        button: say.btnPlan(n),
        count: n,
      };
      const plan: Plan = { tool: "set_plans", plans: rows.map((row) => ({ id: row.item.id, amount: row.suggested })) };
      hold(agent, plan, part, [[say.action, title], ...rows.slice(0, 8).map((row): Fact => [row.item.name, money(agent, row.suggested)])]);
      const sumOfRows = (pick: (row: (typeof rows)[number]) => number) => money(agent, rows.reduce((total, row) => total + pick(row), 0));
      return {
        needs_confirmation: true,
        month: month.slice(0, 7),
        averages_from: range,
        suggested_total: sumOfRows((row) => row.suggested),
        spent_last_month: sumOfRows((row) => row.last),
        items: rows.map((row) => ({ name: row.item.name, average: money(agent, row.average), suggested: money(agent, row.suggested), plan: row.plan ? money(agent, row.plan) : null })),
      };
    },
  },

  export_operations: {
    spec: {
      name: "export_operations",
      description: "Выгрузка операций по условию в CSV-файл: в переписке появится кнопка скачать",
      parameters: { type: "object", properties: { filter: FILTER_SCHEMA }, required: ["filter"] },
    },
    async run(agent, args) {
      const found = await findOps(agent, args.filter);
      agent.exportIds = found.rows.map((op) => op.id);
      return { count: found.rows.length, ...(found.truncated ? { truncated: true } : {}) };
    },
  },
};

export const TOOL_SPECS: ToolSpec[] = Object.values(TOOLS).map((tool) => tool.spec);

// Вызов инструмента: ошибка уходит модели текстом — она поправит аргументы или спросит
const WRITE_TOOLS = new Set([
  "create_operation", "change_operations", "delete_operations", "create_item", "change_item", "delete_item",
  "create_tag", "rename_tag", "merge_tags", "delete_tag", "set_repeat", "change_settings", "apply_template", "remember", "update_value",
]);

function stepRow(step: Step): { table: "operations" | "items" | "tags" | "memories" | "repeat_rules"; id: string } | undefined {
  if (step.t === "op.before") return { table: "operations", id: step.row.id };
  if (step.t === "op.created" || step.t === "op.repeat") return { table: "operations", id: step.id };
  if (step.t === "item.before") return { table: "items", id: step.row.id };
  if (step.t === "item.created") return { table: "items", id: step.id };
  if (step.t === "memory.before") return { table: "memories", id: step.id };
  if (step.t === "tag.before") return { table: "tags", id: step.row.id };
  if (step.t === "tag.created") return { table: "tags", id: step.id };
  if (step.t === "rule.tag") return { table: "repeat_rules", id: step.id };
}

async function stepRevision(ctx: Ctx, book: BookAccess, row: NonNullable<ReturnType<typeof stepRow>>) {
  const result = await ctx.db.execute<{ rev: string | number }>(sql`
    select rev from ${sql.identifier(row.table)} where id = ${row.id} and book_id = ${book.id}`);
  return result.rows[0] ? Number(result.rows[0].rev) : undefined;
}

async function tracked<T>(agent: Agent, apply: () => Promise<T>): Promise<T> {
  const ctx = agent.ctx;
  const start = agent.steps.length;
  let rev: number | undefined;
  return ctx.db.transaction(async (tx) => {
    const [locked] = await tx.select({ rev: books.rev }).from(books).where(eq(books.id, agent.book.id)).for("update");
    // До первого опасного шага карточка еще не показывает данных: чужие
    // изменения к этому моменту учтены. После него — нет
    const fresh = locked?.rev === agent.rev || !agent.pending.some(({ plan }) => needsReview(plan));
    if (agent.sms?.claimAt) {
      const [claim] = await tx.select({ id: smsMessages.id, operationId: smsMessages.operationId }).from(smsMessages).where(and(
        eq(smsMessages.id, agent.sms.id), eq(smsMessages.userId, agent.user.id), eq(smsMessages.reason, "parsing"),
        eq(smsMessages.updatedAt, new Date(agent.sms.claimAt)),
      )).for("update");
      if (!claim || claim.operationId) throw new ToolError("разбор SMS уже завершен");
    }
    agent.ctx = { ...ctx, db: tx };
    try {
      const result = await apply();
      for (const step of agent.steps.slice(start)) {
        const row = stepRow(step);
        if (row && step.expectedRev === undefined) step.expectedRev = await stepRevision(agent.ctx, agent.book, row);
        if (step.t === "op.before" && !step.after) step.after = await operationState(agent.ctx, agent.book, step.row.id);
      }
      if (fresh) rev = (await tx.select({ rev: books.rev }).from(books).where(eq(books.id, agent.book.id)))[0]?.rev;
      return result;
    } finally {
      agent.ctx = ctx;
    }
  }).then((result) => {
    if (rev !== undefined) agent.rev = rev;
    return result;
  }).catch((error: unknown) => {
    agent.steps.length = start;
    throw error;
  });
}

export async function runTool(agent: Agent, name: string, rawArgs: string): Promise<unknown> {
  const tool = TOOLS[name];
  if (!tool) return { error: `нет инструмента ${name}` };
  let args: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(rawArgs || "{}");
    args = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return { error: "аргументы — JSON-объект" };
  }
  try {
    return await (WRITE_TOOLS.has(name) ? tracked(agent, () => tool.run(agent, args)) : tool.run(agent, args));
  } catch (error) {
    if (error instanceof ToolError) return { error: error.message };
    if (error instanceof AppError) return { error: error.code };
    throw error;
  }
}

// ---------- исполнение плана ----------

function changeFacts(agent: Agent, set: Extract<Plan, { tool: "change_operations" }>["set"]): Fact[] {
  const say = T[agent.lang];
  const facts: Fact[] = [];
  if (set.amount !== undefined) facts.push([say.amount, money(agent, set.amount)]);
  if (set.date !== undefined) facts.push([say.date, dayText(agent, set.date)]);
  if (set.note !== undefined) facts.push([say.note, set.note || "—"]);
  if (set.sourceId) facts.push([say.from, nameOf(agent, set.sourceId)]);
  if (set.targetId) facts.push([say.to, nameOf(agent, set.targetId)]);
  if (set.addTags.length) facts.push([say.tags, set.addTags.map((name) => `+${name}`).join(", ")]);
  if (set.removeTagIds.length)
    facts.push([say.tags, set.removeTagIds.map((id) => `−${agent.tags.find((tag) => tag.id === id)?.name ?? "?"}`).join(", ")]);
  return facts;
}

async function currentRepeat(agent: Agent, opId: string): Promise<z.infer<typeof RepeatSnap>> {
  const [op] = await agent.ctx.db.select().from(operations).where(eq(operations.id, opId)).limit(1);
  if (!op?.repeatRuleId || op.origin === "repeat") return null;
  const [rule] = await agent.ctx.db
    .select()
    .from(repeatRules)
    .where(and(eq(repeatRules.id, op.repeatRuleId), isNull(repeatRules.deletedAt)))
    .limit(1);
  // once — разовая запись: у операции повтора нет
  if (!rule || rule.unit === "once") return null;
  const { unit, every, days, anchor, until, time, mode, before } = rule;
  return { unit, every, days, anchor, until, time, mode, before };
}

// Выполнить план — сразу или после «Подтвердить». Шаги для «Отменить» — в agent.steps
export async function execute(agent: Agent, plan: Plan): Promise<{ count: number; failed: number }> {
  return tracked(agent, () => executePlan(agent, plan));
}

async function executePlan(agent: Agent, plan: Plan): Promise<{ count: number; failed: number }> {
  const say = T[agent.lang];
  let count = 0;
  let failed = 0;
  if (plan.tool === "merge_tags" || plan.tool === "delete_tag") {
    const sources = (plan.tool === "delete_tag" ? [plan.id] : plan.ids).map((id) => tagArg(agent, `@${id}`));
    const into = plan.tool === "merge_tags" && !plan.into.startsWith("name:") ? tagArg(agent, `@${plan.into}`) : undefined;
    const actual = await tagImpact(agent, sources, into);
    if (!isDeepStrictEqual(plan.scope, actual.scope)) throw new AppError(409, "ledger.changed");
  }
  if (plan.tool === "change_operations") {
    const snaps = await snapshotOps(agent, plan.ids);
    const addIds: string[] = [];
    for (const name of plan.set.addTags) addIds.push(await tagIdFor(agent, name));
    for (const snap of snaps) {
      const patch: Parameters<typeof updateOperation>[4] = { scope: "one" };
      if (plan.set.amount !== undefined) patch.amount = plan.set.amount;
      if (plan.set.date !== undefined) patch.date = plan.set.date;
      if (plan.set.note !== undefined) patch.note = plan.set.note;
      if (plan.set.sourceId) patch.sourceId = plan.set.sourceId;
      if (plan.set.targetId) patch.targetId = plan.set.targetId;
      if (addIds.length || plan.set.removeTagIds.length) {
        const next = new Set([...snap.tagIds, ...addIds]);
        for (const id of plan.set.removeTagIds) next.delete(id);
        if (next.size > 20) throw new ToolError("слишком много меток у операции");
        patch.tagIds = [...next];
      }
      try {
        await updateOperation(agent.ctx, agent.book, agent.user.id, snap.id, patch);
        agent.steps.push({ t: "op.before", row: snap });
        count += 1;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        failed += 1;
      }
    }
    agent.done.push([say.done, say.changed(count)], ...changeFacts(agent, plan.set));
  } else if (plan.tool === "delete_operations") {
    const snaps = await snapshotOps(agent, plan.ids);
    for (const snap of snaps) {
      try {
        await deleteOperation(agent.ctx, agent.book, snap.id);
        agent.steps.push({ t: "op.before", row: snap });
        count += 1;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        failed += 1;
      }
    }
    agent.done.push([say.done, say.deleted(count)]);
  } else if (plan.tool === "delete_item") {
    const item = itemById(agent, plan.id);
    if (!item) throw new AppError(404, "common.not_found");
    // Остаток или долг — сначала на свой счет или списанием, как в окне
    // «Куда перенести остаток»: операция сегодняшним днем
    const rest = item.kind === "account" ? await accountRest(agent.ctx.db, item, agent.today) : 0;
    // Перенос на предыдущем шаге мог поменять сумму закрытия счета.
    if (plan.expectedRest !== rest) throw new AppError(409, "ledger.changed");
    let deleted = false;
    if (rest) {
      if (!plan.rest || !restOk(agent, item, rest, plan.rest)) throw new ToolError("не выбрано, куда перенести остаток счета");
      const { item: archived, operation } = await closeAccount(agent.ctx, agent.book, agent.user.id, item.id, {
        targetId: plan.rest,
        expectedRest: rest,
        operationId: randomUUID(),
        date: agent.today,
        note: say.closeNote(item.name),
        origin: "assistant",
      });
      agent.steps.push({ t: "account.closed", id: item.id, operationId: operation.id, archivedRev: archived.rev });
    } else {
      const before = await snapshotItem(agent, item, false);
      const result = await removeItem(agent.ctx, agent.book, item.id);
      agent.steps.push(before);
      deleted = result.result === "deleted";
      if (plan.archive !== (result.result === "archived")) throw new AppError(409, "ledger.changed");
    }
    agent.done.push([say.done, deleted ? say.itemDeleted(item.name) : say.itemArchived(item.name)]);
    count = 1;
  } else if (plan.tool === "merge_tags") {
    const into = plan.into.startsWith("name:") ? await tagIdFor(agent, plan.into.slice(5)) : plan.into;
    if (plan.ids.includes(into)) throw new ToolError("метка назначения совпала с исходной");
    const [destination] = await agent.ctx.db.select({ id: tags.id }).from(tags)
      .where(and(eq(tags.bookId, agent.book.id), eq(tags.id, into), isNull(tags.deletedAt)));
    if (!destination) throw new ToolError("метка назначения недоступна");
    const links = await agent.ctx.db.select().from(operationTags).where(inArray(operationTags.tagId, plan.ids));
    const opIds = [...new Set(links.map((link) => link.operationId))];
    // Повторы с исходными метками: им достанется итоговая
    const rules = (await agent.ctx.db.select({ id: repeatRules.id, tagIds: repeatRules.tagIds }).from(repeatRules)
      .where(and(eq(repeatRules.bookId, agent.book.id), isNull(repeatRules.deletedAt),
        sql`${repeatRules.tagIds} && array[${sql.join(plan.ids.map((id) => sql`${id}::uuid`), sql`, `)}]`)))
      .filter((rule) => !rule.tagIds.includes(into)).map((rule) => rule.id);
    for (const snap of await snapshotOps(agent, opIds)) agent.steps.push({ t: "op.before", row: snap });
    await agent.ctx.db.transaction(async (tx) => {
      const rev = await bumpRev(tx, agent.book.id);
      if (opIds.length) {
        await tx
          .insert(operationTags)
          .values(opIds.map((operationId) => ({ operationId, tagId: into })))
          .onConflictDoNothing();
        await tx.update(operations).set({ rev, updatedAt: new Date() }).where(inArray(operations.id, opIds));
      }
    });
    for (const id of plan.ids) {
      const tag = agent.tags.find((row) => row.id === id);
      if (tag) agent.steps.push({ t: "tag.before", row: { id: tag.id, name: tag.name }, previousRev: tag.rev });
      await deleteTag(agent.ctx, agent.book, id);
    }
    // Последним шагом: «Отменить» сначала снимет итоговую метку с повторов,
    // затем вернет исходные
    if (rules.length) {
      await agent.ctx.db.transaction(async (tx) => {
        const rev = await bumpRev(tx, agent.book.id);
        await tx.update(repeatRules)
          .set({ tagIds: sql`array_append(${repeatRules.tagIds}, ${into}::uuid)`, rev, updatedAt: new Date() })
          .where(and(eq(repeatRules.bookId, agent.book.id), inArray(repeatRules.id, rules)));
      });
      for (const id of rules) agent.steps.push({ t: "rule.tag", id, tagId: into });
    }
    count = opIds.length;
    agent.done.push([say.done, say.tagsMerged(agent.tags.find((tag) => tag.id === into)?.name ?? "")], [T[agent.lang].touches, say.opsDone(count)]);
  } else if (plan.tool === "apply_template") {
    const live = () =>
      agent.ctx.db
        .select()
        .from(items)
        .where(and(eq(items.bookId, agent.book.id), isNull(items.deletedAt)));
    const before = await live();
    const { drop } = templateItems(before, await usedItemIds(agent.ctx.db, agent.book.id));
    if (!isDeepStrictEqual(plan.drop, drop.map((item) => item.id).sort())) throw new AppError(409, "ledger.changed");
    await applyTemplate(agent.ctx, agent.book, agent.user.id, plan.id);
    const after = await live();
    const afterIds = new Set(after.map((item) => item.id));
    const beforeIds = new Set(before.map((item) => item.id));
    // Для «Отменить»: убранные вернуть, добавленные убрать
    for (const item of before) if (!afterIds.has(item.id)) {
      agent.steps.push({ ...await snapshotItem(agent, item, false), previousRev: item.rev });
    }
    for (const item of after) if (!beforeIds.has(item.id)) agent.steps.push({ t: "item.created", id: item.id });
    count = agent.steps.length;
    const name = templatesIn(agent.lang).find((entry) => entry.id === plan.id)?.name ?? plan.id;
    agent.done.push([say.done, say.templateApplied(name)]);
  } else if (plan.tool === "delete_tag") {
    const tag = agent.tags.find((row) => row.id === plan.id);
    const links = await agent.ctx.db.select().from(operationTags).where(eq(operationTags.tagId, plan.id));
    const deletedRev = await deleteTag(agent.ctx, agent.book, plan.id);
    agent.steps.push({ t: "tag.deleted", id: plan.id, deletedRev });
    count = links.length;
    agent.done.push([say.done, say.tagDeleted(tag?.name ?? "")]);
  } else if (plan.tool === "set_plans") {
    for (const row of plan.plans) {
      const item = itemById(agent, row.id);
      if (!item || item.kind === "account" || item.archived) {
        failed += 1;
        continue;
      }
      agent.steps.push(await snapshotItem(agent, item, true));
      await setPlan(agent.ctx, agent.book, item.id, row.amount);
      count += 1;
    }
    agent.done.push([say.done, say.plansFor(count)]);
  } else if (plan.tool === "create_operations") {
    const account = plan.accountId ? itemById(agent, plan.accountId) : undefined;
    if (!account || account.kind !== "account" || account.archived) throw new ToolError("нет счета");
    // Пока карточка ждала, операция могла прийти по SMS или из того же файла
    const known = (await knownAround(agent, plan.rows)).filter((op) => !plan.closed.includes(op.id));
    const { fresh, old } = splitKnown(plan.rows, known);
    failed += old.length;
    for (const row of fresh) {
      const picked = row.out ? plan.choices?.expense : plan.choices?.income;
      const otherId = row.itemId ?? picked;
      if (!otherId || otherId === "skip") continue;
      const other = itemById(agent, otherId);
      if (!other || other.archived || other.id === account.id || (other.kind === "account" && (other.currency ?? "RUB") !== (account.currency ?? "RUB"))) {
        failed += 1;
        continue;
      }
      const { operation } = await createOperation(agent.ctx, agent.book, agent.user.id, {
        sourceId: row.out ? account.id : other.id,
        targetId: row.out ? other.id : account.id,
        amount: row.amount,
        date: row.date,
        note: row.place ?? "",
        tagIds: [],
        origin: "assistant",
        place: row.place,
        card: plan.card,
      });
      agent.steps.push({ t: "op.created", id: operation.id, after: CreatedOp.parse(operation) });
      agent.recorded.push(operation.id);
      count += 1;
    }
    // Ответ — на следующий раз: счет карты и статья, если магазин был один
    for (const out of [true, false]) {
      const picked = out ? plan.choices?.expense : plan.choices?.income;
      const item = picked ? itemById(agent, picked) : undefined;
      const places = new Set(plan.rows.filter((row) => row.out === out && !row.itemId).map((row) => row.place));
      const [place] = places;
      if (item && places.size === 1 && place) await learnName(agent, item, place);
    }
    if (plan.card && !findMemory(plan.card, "account", agent.memory)) await learnName(agent, account, plan.card);
    agent.done.push([say.done, say.opsCount(count)]);
  } else if (plan.tool === "call") {
    // Отложенное действие: тот же инструмент, теперь без карточки
    const tool = TOOLS[plan.name];
    if (!tool) throw new AppError(404, "common.not_found");
    agent.confirmed = true;
    const result = await tool.run(agent, plan.args);
    if (needsReview(plan) && !(result && typeof result === "object" && "done" in result && result.done)) throw new ToolError("изменение не выполнено");
    agent.done = [[say.done, plan.done], ...plan.facts.map((fact): Fact => [fact[0] ?? "", fact[1] ?? ""])];
    count = 1;
  }
  if (failed) agent.done.push([say.skipped(failed), ""]);
  return { count, failed };
}

// Отложенное действие не выполнилось: статью или метку успели удалить
export const isToolError = (error: unknown) => error instanceof ToolError;

// ---------- «Отменить» ----------

// Шаги в обратном порядке. Каждый — в своей транзакции с новым rev: устройства
// получат прежние строки при следующей синхронизации
export async function undoSteps(ctx: Ctx, user: User, book: BookAccess, steps: Step[]): Promise<number> {
  let failed = 0;
  const rewound = new Map<string, { previous: number; current: number }>();
  for (const step of [...steps].reverse()) {
    try {
      const row = stepRow(step);
      const key = row ? `${row.table}:${row.id}` : "";
      if (row) {
        const earlier = rewound.get(key);
        const expected = earlier && earlier.previous === step.expectedRev ? earlier.current : step.expectedRev;
        if (expected === undefined || await stepRevision(ctx, book, row) !== expected) {
          if (!(await sameStepResult(ctx, book, step))) throw new AppError(409, "ledger.changed");
        }
      }
      await undoStep(ctx, user, book, step);
      if (row) {
        const previous = step.t === "op.before" ? step.row.rev : step.previousRev;
        const current = await stepRevision(ctx, book, row);
        if (previous !== undefined && current !== undefined) rewound.set(key, { previous, current });
      }
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      failed += 1;
    }
  }
  return failed;
}

async function operationState(ctx: Ctx, book: BookAccess, id: string) {
  const [op] = await ctx.db.select().from(operations)
    .where(and(eq(operations.bookId, book.id), eq(operations.id, id)));
  if (!op) return;
  const tagIds = (await tagsOf(ctx.db, [op.id])).get(op.id) ?? [];
  return OpState.parse({ ...op, tagIds: tagIds.sort(), deleted: op.deletedAt !== null });
}

async function operationRuleRevision(ctx: Ctx, book: BookAccess, id: string) {
  const [row] = await ctx.db.select({ rule: repeatRules.id, rev: repeatRules.rev }).from(operations)
    .leftJoin(repeatRules, eq(repeatRules.id, operations.repeatRuleId))
    .where(and(eq(operations.bookId, book.id), eq(operations.id, id), isNull(operations.deletedAt)))
    .limit(1);
  if (!row) throw new AppError(409, "ledger.changed");
  return row.rule !== null && row.rev !== null ? { id: row.rule, rev: row.rev } : null;
}

async function sameStepResult(ctx: Ctx, book: BookAccess, step: Step): Promise<boolean> {
  if ((step.t === "op.created" || step.t === "op.before") && step.after) {
    const after = { deleted: false, ...step.after, tagIds: [...step.after.tagIds].sort() };
    return isDeepStrictEqual(await operationState(ctx, book, after.id), after);
  }
  if (step.t === "tag.before" && step.after) {
    const [tag] = await ctx.db.select({ name: tags.name, itemId: tags.itemId }).from(tags)
      .where(and(eq(tags.bookId, book.id), eq(tags.id, step.row.id), isNull(tags.deletedAt)));
    return isDeepStrictEqual(tag, step.after);
  }
  return false;
}

async function undoStep(ctx: Ctx, user: User, book: BookAccess, step: Step) {
  if (step.t === "account.closed") {
    await undoCloseAccount(ctx, book, step.id, step.operationId, step.archivedRev);
    return;
  }
  if (step.t === "settings.before") {
    if (!step.expected) throw new AppError(409, "ledger.changed");
    await changeSettings(ctx, user.id, step.data as Partial<Settings>, step.expected as Partial<Settings>);
    return;
  }
  if (step.t === "tag.deleted") {
    await restoreTag(ctx, book, step.id, { rev: step.deletedRev });
    return;
  }
  if (step.t === "op.repeat") {
    if (!isDeepStrictEqual(await operationRuleRevision(ctx, book, step.id), step.afterRule))
      throw new AppError(409, "ledger.changed");
    await updateOperation(ctx, book, user.id, step.id, { repeat: step.repeat as RepeatInput | null });
    return;
  }
  await ctx.db.transaction(async (tx) => {
    const rev = await bumpRev(tx, book.id);
    const now = new Date();
    if (step.t === "op.created") {
      await tx
        .update(operations)
        .set({ deletedAt: now, rev, updatedAt: now })
        .where(and(eq(operations.id, step.id), eq(operations.bookId, book.id)));
    } else if (step.t === "op.before") {
      const { id, tagIds, rev: _previousRev, ...row } = step.row;
      await tx
        .update(operations)
        .set({ ...row, deletedAt: null, rev, updatedAt: now })
        .where(and(eq(operations.id, id), eq(operations.bookId, book.id)));
      await tx.delete(operationTags).where(eq(operationTags.operationId, id));
      if (tagIds.length) await tx.insert(operationTags).values(tagIds.map((tagId) => ({ operationId: id, tagId }))).onConflictDoNothing();
    } else if (step.t === "item.created") {
      if ((await usedItemIds(tx, book.id)).has(step.id)) throw new AppError(409, "ledger.changed");
      await tx.update(items).set({ deletedAt: now, rev, updatedAt: now }).where(and(eq(items.id, step.id), eq(items.bookId, book.id)));
    } else if (step.t === "item.before") {
      const { id, ...row } = step.row;
      await tx
        .update(items)
        .set({ ...row, deletedAt: null, rev, updatedAt: now })
        .where(and(eq(items.id, id), eq(items.bookId, book.id)));
      if (step.budget) await writePlan(tx, { id, bookId: book.id }, currentMonth(book.timezone), step.budget.amount ?? 0);
    } else if (step.t === "memory.before") {
      await tx
        .update(memories)
        .set({ ...(step.row ?? {}), deletedAt: step.row ? null : now, rev, updatedAt: now })
        .where(and(eq(memories.id, step.id), eq(memories.bookId, book.id)));
    } else if (step.t === "tag.created") {
      const [linked] = await tx.select({ id: operations.id }).from(operationTags).innerJoin(operations, eq(operations.id, operationTags.operationId))
        .where(and(eq(operationTags.tagId, step.id), isNull(operations.deletedAt))).limit(1);
      const [rule] = await tx.select({ id: repeatRules.id }).from(repeatRules).where(and(
        eq(repeatRules.bookId, book.id), isNull(repeatRules.deletedAt), sql`${step.id}::uuid = any(${repeatRules.tagIds})`,
      )).limit(1);
      if (linked || rule) throw new AppError(409, "ledger.changed");
      await tx.delete(operationTags).where(eq(operationTags.tagId, step.id));
      await tx.update(tags).set({ deletedAt: now, rev, updatedAt: now }).where(and(eq(tags.id, step.id), eq(tags.bookId, book.id)));
    } else if (step.t === "tag.before") {
      const [tag] = await tx.select().from(tags).where(and(eq(tags.id, step.row.id), eq(tags.bookId, book.id)));
      const ruleIds = tag?.deletedLinks?.repeatIds ?? [];
      if (ruleIds.length) await tx.update(repeatRules).set({ tagIds: sql`array_append(${repeatRules.tagIds}, ${step.row.id}::uuid)`, rev, updatedAt: now })
        .where(and(eq(repeatRules.bookId, book.id), inArray(repeatRules.id, ruleIds), isNull(repeatRules.deletedAt), sql`not (${step.row.id}::uuid = any(${repeatRules.tagIds}))`));
      await tx
        .update(tags)
        .set({ name: step.row.name, deletedAt: null, deletedLinks: null, rev, updatedAt: now })
        .where(and(eq(tags.id, step.row.id), eq(tags.bookId, book.id)));
    } else if (step.t === "rule.tag") {
      await tx.update(repeatRules)
        .set({ tagIds: sql`array_remove(${repeatRules.tagIds}, ${step.tagId}::uuid)`, rev, updatedAt: now })
        .where(and(eq(repeatRules.id, step.id), eq(repeatRules.bookId, book.id)));
    }
  });
}

// ---------- подсказка для модели ----------

export const AGENT_RULES = `Ты можешь вызывать инструменты: они ищут и считают по базе и меняют учет. Числа о деньгах бери только из результатов инструментов, сам не считай и не выдумывай.
Ответ человеку — карточка по шаблону: сервер сам собирает ее из того, что нашли и сделали инструменты (заголовок, как понял, строки, итог, кнопки). Ты выбираешь шаблон и пишешь одну фразу-вывод до 200 знаков: без Markdown, без списков, не пересказывай цифры карточки, без советов, о которых не просили.
Шаблоны вопросов — что вызвать и какой view назвать в ответе show:
- list — показать операции: find_operations с условием;
- total — сколько по статье, счету или метке: totals с group none и filter.items или tags;
- period — итог за период (баланс, доход, расход, итог): totals с group none и только from и to;
- top — на что больше всего: totals с group item (account, tag);
- groups — какие метки, статьи или счета редкие или частые («метки, у которых до 10 операций», «статьи без операций»): totals с group tag (item, account) и min_count или max_count. Здесь важно число операций, а не сумма;
- compare — сравнить: два вызова totals с group none (два периода или две статьи) или totals с group month, week, day;
- balances — сколько денег, остатки: balances;
- plans — как с планами: plans;
- repeats — какие повторы: list_repeats;
- last — когда последний раз («когда платил за спорт»): find_operations с условием и без периода;
- archive, account, debts, owed, spendable, average, items, rates, memory — report с таким же what: что в архиве; «что по карте», «сколько доступно на кредитке», «что с вкладом», «сколько должен Антон» — account с его счетом; «сколько я должен»; «кто мне должен»; «сколько можно тратить»; «сколько в среднем»; «какие у меня расходы»; «какой курс доллара»; «куда ты записываешь магазины».
Список счетов, статей или названий — всегда карточкой через инструмент, а не перечислением в тексте, даже если он есть в подсказке.
Как работать:
- Записать одну операцию — create_operation. Чего не хватает (суммы, счета, статьи) и не угадать — спроси одним вопросом (ask), по одному за раз, с вариантами ответа options: названия статей или счетов из списков, до 6.
- Магазин или отправителя передавай в place, карту — в card, как в тексте. «Запомнено из ответов человека» — его прошлые ответы: бери статью и счет оттуда. Сомневаешься в статье — вызови create_operation без нее, с options: сервер спросит сам. Статью назвал сам человек — named: true.
- «KEBAB — это кафе», «MIR-0001 — моя кредитка», «спрашивай про Ozon каждый раз», «забудь про KEBAB» — remember. Человек исправил статью магазина и говорит, что так всегда, — change_operations и remember. Подсказка к статье своими словами («сюда — все для дачи») — change_item с hint.
- Завести счет — create_item с тем, что сказал человек: тип, остаток или долг, ставка, валюта. Чего нет — не выдумывай: сервер спросит сам (asked_user), тогда ответь reply с пустым text. Название — как сказал человек, сервер его проверит.
- Долги между людьми: «дал Антону 5000 в долг», «Антон вернул 2000», «занял у Ольги 1500», «отдал долг автосервису» — create_operation с debt и who (имя в именительном падеже), kind transfer; из source и target укажи только свой счет, если он назван. Это не доход и не расход. Вернули за общий обед или покупку, а долга не было, — доход «Возвраты». Счет на каждого человека не заводи.
- Крупный займ со сроком или процентами — отдельный счет: create_item с account_type loan, view и who. Кредитка — view credit-card и limit. Лимит уже заведенной карты — change_item с limit.
- «Инвестиции теперь стоят 268 400» — update_value. «Пополнил инвестиции» — перевод.
- Что можно спланировать, какие поставить планы — suggest_plans: средние считает сервер, человек нажмет «Поставить».
- Удаление, архив, переименование, слияние, изменение записанных операций, остановка повтора и шаблон всегда требуют подтверждения. Не объединяйте метки из разных статей по своей инициативе. При просьбе о совете ничего не меняйте. needs_confirmation — действие ждет: не пиши, что записал или сделал, и не вызывай его второй раз; можно продолжать: следующие изменения встанут в ту же карточку по порядку, одна кнопка и одно «Отменить» на все. Когда все вызвано — ответ reply с одной фразой или пустым text.
- «Отмена», «не надо», «не записывай» в ответ на твой вопрос — человек отказался отвечать: ничего не вызывай, не удаляй и не меняй, ответь reply «Хорошо, ничего не записываю». Удалить или отменить уже сделанное — только когда человек прямо назвал операцию.
- В options только статьи и счета из списков, без архива и без «Другой…»: «Другое…» сервер добавит сам.
- Удалить счет с остатком или долгом — delete_item; rest_to — только если человек сказал, куда остаток. Не сказал — карточка спросит сама.
- Для правки и удаления передай условие в filter или o… из find_operations.
- Удалять или менять все операции без условия нельзя — ответь refuse с подсказками options, как сузить: «За октябрь», «С меткой…», «Старше года», «Меньше 100 ₽».
- Нельзя: пароль, вход, доступ участников, коды приглашения, ключи ИИ, удаление аккаунта — refuse: это делается в настройках вручную.
- Вопрос не подходит ни к одному шаблону («хватит ли до зарплаты») — answer: до 3 коротких фраз с выводом, числа только из инструментов; что использовал, сервер покажет сам.
Ответ после инструментов — один JSON-объект:
{"action":"show","view":"list|total|period|top|groups|compare|balances|plans|repeats|last|archive|account|debts|owed|spendable|average|items|rates|memory","text":"одна фраза или пустая строка"};
{"action":"answer","text":"свободный ответ до 3 фраз"};
{"action":"ask","text":"один вопрос","options":["вариант",...]};
{"action":"refuse","text":"почему нельзя и что можно","options":["подсказка",...]};
{"action":"reply","text":"короткий ответ"}.
Вариант, который человек должен дописать сам, кончается на «…».`;
