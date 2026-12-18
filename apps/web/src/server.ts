// Учет на сервере. В памяти — копия книги: строки, метки, операции и повторы.
// Экраны работают с FinanceState как в макете: итоги, лента и статистика
// считаются из него. Каждое изменение состояния переводится в запросы к API
// (planChanges), после них копия догружается изменениями с сервера (changes).
// Ошибка — состояние возвращается к серверному, человек видит причину.
import {
  api,
  ApiError,
  isOffline,
  type ApiBook,
  type ApiChanges,
  type ApiItem,
  type ApiMemory,
  type ApiOperation,
  type ApiRate,
  type ApiRepeat,
  type ApiRepeatIn,
  type ApiSettings,
  type ApiTag,
  type ApiUser,
  type ApiChatMessage,
  chat as chatApi,
} from "./api";
import { keepRecent, atOf, bodyOf, chatKey, chatOutKey, chatRevKey, fromRow, mergeRows, rangeIso, sortChat, type ChatSearch } from "./chat";
import {
  defaultPreferences,
  isCurrency,
  newId,
  today,
  type ChatMessage,
  type Entry,
  type FinanceItem,
  type FinanceState,
  type InterestSettings,
  type Memory,
  type Plan,
  type Preferences,
  type RepeatRule,
  boundItem,
} from "./data";
import { saveBook, type SavedBook } from "./offline";
import { ratesFrom, type Rates, type Terms } from "@evercoin/domain";
import { t } from "./i18n";

export interface Snapshot {
  book: ApiBook;
  rev: number;
  items: Map<string, ApiItem>;
  tags: Map<string, ApiTag>;
  operations: Map<string, ApiOperation>;
  repeats: Map<string, ApiRepeat>;
  // Память помощника; в копии, сохраненной до нее, — нет
  memories?: Map<string, ApiMemory>;
  settings: ApiSettings;
  // Курсы валют по дням; в копии до курсов их нет
  rates?: ApiRate[];
}

// Курсы для расчетов — одни на массив строк с сервера
const ratesMade = new WeakMap<ApiRate[], Rates>();
function ratesOfSnap(snap: Snapshot): Rates | undefined {
  if (!snap.rates) return undefined;
  let rates = ratesMade.get(snap.rates);
  if (!rates) ratesMade.set(snap.rates, (rates = ratesFrom(snap.rates)));
  return rates;
}

// Настройки устройства: код-пароль и Face ID на сервер не уходят.
type DeviceKey = "password" | "gracePeriod" | "biometric";
export type DevicePrefs = Pick<Preferences, DeviceKey>;
const SERVER_KEYS = [
  "center",
  "voiceOnOpen",
  "confirm",
  "memoryCards",
  "aiProvider",
  "currency",
  "language",
  "period",
  "startDate",
  "repeatTime",
  "summaryTime",
  "remindTime",
  "colorOverspend",
  "plannedInFeed",
  "sounds",
  "alerts",
] as const;

export interface Step {
  method: "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
}

export function emptySnapshot(book: ApiBook, settings: ApiSettings): Snapshot {
  return {
    book,
    rev: 0,
    items: new Map(),
    tags: new Map(),
    operations: new Map(),
    repeats: new Map(),
    memories: new Map(),
    settings,
  };
}

export function mergeChanges(snap: Snapshot, changes: ApiChanges): Snapshot {
  // Без изменений — та же Map: экран по ней узнает, что пересчитывать нечего
  const merge = <T extends { id: string }>(map: Map<string, T>, rows: T[]) => {
    if (!rows.length) return map;
    const next = new Map(map);
    for (const row of rows) next.set(row.id, row);
    return next;
  };
  return {
    ...snap,
    book: changes.book,
    rev: Math.max(snap.rev, changes.rev),
    items: merge(snap.items, changes.items),
    tags: merge(snap.tags, changes.tags),
    operations: merge(snap.operations, changes.operations),
    repeats: merge(snap.repeats, changes.repeats),
    ...(snap.memories ? { memories: merge(snap.memories, changes.memories ?? []) } : {}),
  };
}

function ruleOf(snap: Snapshot, op: ApiOperation): RepeatRule | null {
  // Повтор показывается у операции, с которой он начался
  if (!op.repeatRuleId || op.origin === "repeat") return null;
  const rule = snap.repeats.get(op.repeatRuleId);
  return rule && !rule.deleted ? repeatOf(rule) : null;
}

function repeatOf(rule: ApiRepeat): RepeatRule | null {
  if (rule.unit === "once") return null;
  return {
    every: rule.every,
    unit: rule.unit,
    ...(rule.mode === "reminder" ? { mode: rule.mode, before: rule.before ?? 0 } : {}),
    until: rule.until ?? "",
    ...(rule.unit === "week" && rule.days?.length ? { days: rule.days } : {}),
    ...((rule.unit === "month" || rule.unit === "year") && rule.anchor
      ? { anchor: rule.anchor }
      : {}),
  };
}

function itemOf(item: ApiItem): FinanceItem {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    icon: item.icon,
    budget: item.budget,
    opening: item.opening,
    included: item.included,
    goal: false,
    archived: item.archived,
    ...(item.color ? { color: item.color } : {}),
    ...(item.kind === "account" && isCurrency(item.currency) ? { currency: item.currency } : {}),
    ...(item.kind === "account" && item.accountType ? { accountType: item.accountType } : {}),
    ...(item.kind === "account" && item.interest
      ? {
          interest: {
            rate: item.interest.rate,
            day: item.interest.day,
            ...(item.interest.payoutId ? { payoutId: item.interest.payoutId } : {}),
            ...(item.interest.until ? { until: item.interest.until } : {}),
            since: item.interest.since,
            ...(item.interest.last ? { last: item.interest.last } : {}),
            ...(item.interest.mode === "reminder" ? { mode: item.interest.mode } : {}),
            ...(item.interest.payFromId ? { payFromId: item.interest.payFromId } : {}),
            ...(item.interest.payment ? { payment: item.interest.payment } : {}),
            ...(item.interest.itemId ? { itemId: item.interest.itemId } : {}),
          },
        }
      : {}),
    ...(item.terms ? { terms: item.terms } : {}),
    ...(item.system ? { system: item.system } : {}),
    ...(item.hint ? { hint: item.hint } : {}),
  };
}

// Списки экрана из копии книги — те же массивы и объекты, пока их данные
// не менялись: mergeChanges оставляет прежние Map. Тогда расчеты экранов
// (индекс остатков, группы ленты) не повторяются после каждой догрузки,
// а тысячи операций не собираются заново
const itemsMade = new WeakMap<Snapshot["items"], FinanceItem[]>();
const tagItemsMade = new WeakMap<Snapshot["tags"], Record<string, string>>();
// Привязка меток к статьям: имя метки → id статьи
function tagItemsOf(snap: Snapshot) {
  let made = tagItemsMade.get(snap.tags);
  if (!made) {
    made = {};
    for (const tag of snap.tags.values()) if (!tag.deleted && tag.itemId) made[tag.name] = tag.itemId;
    tagItemsMade.set(snap.tags, made);
  }
  return made;
}
const memoriesMade = new WeakMap<NonNullable<Snapshot["memories"]>, Memory[]>();
function memoriesOf(snap: Snapshot): Memory[] {
  if (!snap.memories) return [];
  let made = memoriesMade.get(snap.memories);
  if (!made) {
    made = [...snap.memories.values()]
      .filter((row) => !row.deleted)
      .map(({ id, kind, name, names, itemId, ask, manual, createdAt }) => ({ id, kind, name, names, itemId, ask, manual, createdAt }));
    memoriesMade.set(snap.memories, made);
  }
  return made;
}
const whoOf = (row: { who?: string | null; whoKind?: "org" | null }) =>
  row.who ? { who: row.who, ...(row.whoKind ? { whoKind: row.whoKind } : {}) } : {};
type Made = { tags: Snapshot["tags"]; repeats: Snapshot["repeats"] };
const entriesMade = new WeakMap<Snapshot["operations"], Made & { entries: Entry[] }>();
const entryMade = new WeakMap<ApiOperation, Made & { entry: Entry }>();

function entriesOf(snap: Snapshot): Entry[] {
  const made = entriesMade.get(snap.operations);
  if (made && made.tags === snap.tags && made.repeats === snap.repeats) return made.entries;
  const tagName = new Map(
    [...snap.tags.values()].filter((tag) => !tag.deleted).map((tag) => [tag.id, tag.name]),
  );
  // Новые сверху; строки сравниваются напрямую — localeCompare на тысячах
  // операций медленный, а даты и время ISO так и упорядочены
  const ops = [...snap.operations.values()]
    .filter((op) => !op.deleted)
    .sort((left, right) =>
      left.date !== right.date
        ? left.date < right.date
          ? 1
          : -1
        : left.createdAt < right.createdAt
          ? 1
          : left.createdAt > right.createdAt
            ? -1
            : 0,
    );
  const entries = ops.map((op): Entry => {
    const cached = entryMade.get(op);
    if (cached && cached.tags === snap.tags && cached.repeats === snap.repeats) return cached.entry;
    const repeat = ruleOf(snap, op);
    const entry: Entry = {
      id: op.id,
      sourceId: op.sourceId,
      targetId: op.targetId,
      amount: op.amount,
      ...(op.targetAmount !== null ? { targetAmount: op.targetAmount } : {}),
      date: op.date,
      note: op.note,
      tags: op.tagIds.map((id) => tagName.get(id)).filter((name): name is string => !!name),
      repeat,
      ...(repeat && op.repeatRuleId ? { planId: op.repeatRuleId } : {}),
      ...(op.origin === "assistant" || op.origin === "interest" ? { origin: op.origin } : {}),
      ...(op.origin === "repeat" && op.repeatRuleId && snap.repeats.get(op.repeatRuleId)?.deleted === false
        ? { repeatOf: op.repeatRuleId }
        : {}),
      ...(op.place ? { place: op.place } : {}),
      ...(op.card ? { card: op.card } : {}),
      ...whoOf(op),
      ...(op.forId ? { forId: op.forId } : {}),
    };
    entryMade.set(op, { tags: snap.tags, repeats: snap.repeats, entry });
    return entry;
  });
  entriesMade.set(snap.operations, { tags: snap.tags, repeats: snap.repeats, entries });
  return entries;
}

// Операции с датой в будущем — не прошлое и не настоящее: в итоги, остатки
// и ленту попадут в свой день. Списки — те же, пока не сменились день или книга
const splitMade = new WeakMap<Entry[], { today: string; entries: Entry[]; planned: Entry[] }>();
function splitOf(all: Entry[]) {
  let made = splitMade.get(all);
  if (made?.today !== today) {
    // Новые сверху: будущие — в начале списка
    const first = all.findIndex((entry) => entry.date <= today);
    const count = first < 0 ? all.length : first;
    made = { today, entries: count ? all.slice(count) : all, planned: all.slice(0, count) };
    splitMade.set(all, made);
  }
  return made;
}

const plansMade = new WeakMap<Entry[], { repeats: Snapshot["repeats"]; tags: Snapshot["tags"]; plans: Plan[] }>();
function plansOfSnap(snap: Snapshot, planned: Entry[]): Plan[] {
  const cached = plansMade.get(planned);
  if (cached && cached.repeats === snap.repeats && cached.tags === snap.tags) return cached.plans;
  // Будущая операция, с которой начнется повтор, — его ближайшая дата
  const ahead = new Map(planned.filter((entry) => entry.planId).map((entry) => [entry.planId!, entry]));
  const plans: Plan[] = [];
  for (const rule of snap.repeats.values()) {
    const { sourceId, targetId, amount } = rule;
    if (rule.deleted || !sourceId || !targetId || amount === undefined) continue;
    const op = ahead.get(rule.id);
    const date = op && (!rule.nextDate || op.date < rule.nextDate) ? op.date : rule.nextDate;
    if (!date) continue;
    const repeat = repeatOf(rule);
    if (repeat) {
      delete repeat.mode;
      delete repeat.before;
    }
    plans.push({
      id: rule.id,
      mode: rule.mode ?? "operation",
      before: rule.before ?? 0,
      sourceId,
      targetId,
      amount,
      ...(rule.targetAmount ? { targetAmount: rule.targetAmount } : {}),
      note: rule.note ?? "",
      tags: (rule.tagIds ?? []).flatMap((id) => {
        const tag = snap.tags.get(id);
        return tag && !tag.deleted ? [tag.name] : [];
      }),
      ...whoOf(rule),
      repeat,
      date,
      time: rule.time,
      ...(op && op.date === date ? { op: op.id } : {}),
    });
  }
  // Разовая операция на потом, записанная до «Запланировано» или помощником
  for (const { id, sourceId, targetId, amount, targetAmount, note, tags, date, planId, who, whoKind } of planned)
    if (!planId)
      plans.push({
        id, op: id, mode: "operation", before: 0, sourceId, targetId, amount, note, tags, repeat: null, date, ...whoOf({ who, whoKind }),
        ...(targetAmount === undefined ? {} : { targetAmount }),
      });
  plansMade.set(planned, { repeats: snap.repeats, tags: snap.tags, plans });
  return plans;
}

export function toState(snap: Snapshot, device: DevicePrefs, chat: ChatMessage[]): FinanceState {
  let items = itemsMade.get(snap.items);
  if (!items) {
    items = [...snap.items.values()]
      .filter((item) => !item.deleted)
      .sort((left, right) => left.position - right.position)
      .map(itemOf);
    itemsMade.set(snap.items, items);
  }
  const { entries, planned } = splitOf(entriesOf(snap));
  return {
    version: 3,
    items,
    entries,
    planned,
    plans: plansOfSnap(snap, planned),
    preferences: {
      ...defaultPreferences(),
      ...snap.settings,
      currency: isCurrency(snap.settings.currency) ? snap.settings.currency : "RUB",
      ...device,
    },
    chat,
    tagItems: tagItemsOf(snap),
    memories: memoriesOf(snap),
    rates: ratesOfSnap(snap),
  };
}

function repeatIn(rule: RepeatRule): ApiRepeatIn {
  return {
    unit: rule.unit,
    every: rule.every,
    ...(rule.unit === "week" && rule.days?.length ? { days: rule.days } : {}),
    ...((rule.unit === "month" || rule.unit === "year") && rule.anchor
      ? { anchor: rule.anchor }
      : {}),
    until: rule.until || null,
    mode: rule.mode ?? "operation",
    before: rule.before ?? 0,
  };
}
// Расписание строки «Запланировано»; один раз — без повтора
const scheduleIn = (repeat: RepeatRule | null) => {
  if (!repeat) return { unit: "once" as const, every: 1, until: null };
  const { mode: _mode, before: _before, ...schedule } = repeatIn(repeat);
  return schedule;
};
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
// Ставка для сервера: начало и последнее начисление он ведет сам
const interestIn = (interest?: InterestSettings) =>
  interest
    ? {
        rate: interest.rate,
        day: interest.day,
        payoutId: interest.payoutId ?? null,
        until: interest.until ?? null,
        mode: interest.mode ?? ("operation" as const),
        payFromId: interest.payFromId ?? null,
        payment: interest.payment ?? null,
        itemId: interest.itemId ?? null,
      }
    : null;
// Условия без пустых полей: порядок полей от сервера может быть другим
const termsIn = (terms?: Terms): Terms | null => {
  const rows = Object.entries(terms ?? {}).filter(([, value]) => value !== undefined);
  return rows.length ? (Object.fromEntries(rows.sort(([left], [right]) => (left < right ? -1 : 1))) as Terms) : null;
};
const sameRepeat = (left: RepeatRule | null, right: RepeatRule | null) =>
  same(left && repeatIn(left), right && repeatIn(right));
// Записей памяти в одном запросе
const MEMORY_BATCH = 500;
const tagKey = (name: string) => name.trim().toLowerCase();

// Какие запросы превращают prev в next. Порядок важен: метки и строки до операций,
// которые на них ссылаются; удаление строк — после операций.
export function planChanges(
  snap: Snapshot,
  prev: FinanceState,
  next: FinanceState,
  makeId: () => string = newId,
): Step[] {
  const book = `/books/${snap.book.id}`;
  const steps: Step[] = [];

  const settings: Partial<Record<(typeof SERVER_KEYS)[number], unknown>> = {};
  for (const key of SERVER_KEYS)
    if (!same(prev.preferences[key], next.preferences[key])) settings[key] = next.preferences[key];
  if (Object.keys(settings).length) steps.push({ method: "PATCH", path: "/me/settings", body: settings });

  // Метки: по названию без учета регистра; новые создаются с id устройства
  const tagIds = new Map<string, string>();
  for (const tag of snap.tags.values()) if (!tag.deleted) tagIds.set(tagKey(tag.name), tag.id);
  const before = new Map(prev.entries.map((entry) => [entry.id, entry]));
  const oldPlans = new Map((prev.plans ?? []).map((plan) => [plan.id, plan]));
  const changedPlans = prev.plans === next.plans ? [] : (next.plans ?? []).filter((plan) => oldPlans.get(plan.id) !== plan);
  for (const plan of changedPlans)
    if (!same(oldPlans.get(plan.id)?.tags, plan.tags)) newTags(plan.tags);
  for (const entry of next.entries) {
    const old = before.get(entry.id);
    // Тот же объект — операция не менялась: таких тысячи, сравнивать незачем
    if (old && (old === entry || same(old.tags, entry.tags))) continue;
    newTags(entry.tags);
  }
  function newTags(names: string[]) {
    for (const name of names) {
      const key = tagKey(name);
      if (!key || tagIds.has(key)) continue;
      const id = makeId();
      tagIds.set(key, id);
      const itemId = boundItem(next, name);
      steps.push({ method: "POST", path: `${book}/tags`, body: { id, name: name.trim(), ...(itemId ? { itemId } : {}) } });
    }
  }
  // Метку привязали к статье или сделали общей
  if (prev.tagItems !== next.tagItems) {
    for (const tag of snap.tags.values()) {
      if (tag.deleted) continue;
      const itemId = boundItem(next, tag.name) ?? null;
      if (itemId !== (boundItem(prev, tag.name) ?? null) && itemId !== (tag.itemId ?? null))
        steps.push({ method: "PATCH", path: `${book}/tags/${tag.id}`, body: { itemId } });
    }
  }
  const idsOf = (tags: string[]) => [
    ...new Set(tags.map((name) => tagIds.get(tagKey(name))).filter((id): id is string => !!id)),
  ];

  const oldItems = new Map(prev.items.map((item) => [item.id, item]));
  const newItems = new Set(next.items.map((item) => item.id));
  const removeItems: Step[] = [];
  // Отметки дат — после операций, которые по ним записали
  const done: Step[] = [];
  const parts: unknown[] = [];
  const target = next.entries.find((entry) => entry.settlement && before.get(entry.id) !== entry)?.settlement;
  const month = today.slice(0, 7);
  const positions: Record<string, number> = {};
  for (const item of snap.items.values())
    if (!item.deleted) positions[item.kind] = Math.max(positions[item.kind] ?? -1, item.position);
  // Плитки переставили: порядок поля — номерами по порядку на экране
  const orderOf = (list: FinanceItem[], kind: string) =>
    list.filter((item) => item.kind === kind && oldItems.has(item.id)).map((item) => item.id).join();
  const moved = new Map<string, number>();
  for (const kind of ["income", "account", "expense"])
    if (orderOf(prev.items, kind) !== orderOf(next.items, kind))
      next.items.filter((item) => item.kind === kind).forEach((item, index) => moved.set(item.id, index));
  for (const item of next.items) {
    const old = oldItems.get(item.id);
    const path = `${book}/items/${item.id}`;
    if (!old) {
      positions[item.kind] = (positions[item.kind] ?? -1) + 1;
      steps.push({
        method: "POST",
        path: `${book}/items`,
        body: {
          id: item.id,
          kind: item.kind,
          name: item.name,
          icon: item.icon,
          ...(item.color ? { color: item.color } : {}),
          opening: item.opening,
          included: item.included,
          ...(item.kind === "account" && item.currency ? { currency: item.currency } : {}),
          ...(item.kind === "account" && item.accountType ? { accountType: item.accountType } : {}),
          ...(item.kind === "account" && item.interest ? { interest: interestIn(item.interest) } : {}),
          ...(item.kind === "account" && termsIn(item.terms) ? { terms: termsIn(item.terms) } : {}),
          ...(item.system ? { system: item.system } : {}),
          position: positions[item.kind],
          budget: item.budget,
          ...(item.hint ? { hint: item.hint } : {}),
        },
      });
      continue;
    }
    // Удаление с главной: сервер сам решит — в архив или совсем
    if (item.archived && !old.archived) {
      removeItems.push({ method: "DELETE", path });
      continue;
    }
    const patch: Record<string, unknown> = {};
    for (const key of ["name", "icon", "color", "opening", "included", "currency", "accountType"] as const)
      if (item[key] !== old[key] && item[key] !== undefined) patch[key] = item[key];
    if (item.kind === "account" && !same(interestIn(item.interest), interestIn(old.interest)))
      patch.interest = interestIn(item.interest);
    // Напоминание о платеже записали или пропустили
    else if (item.interest?.last && old.interest && item.interest.last !== old.interest.last &&
      !(target?.kind === "interest" && target.id === item.id))
      done.push({ method: "POST", path: `${path}/interest/done`, body: { date: item.interest.last } });
    if (item.kind === "account" && item.terms !== old.terms && !same(termsIn(item.terms), termsIn(old.terms)))
      patch.terms = termsIn(item.terms);
    if ((item.hint ?? "") !== (old.hint ?? "")) patch.hint = item.hint ?? "";
    if (!item.archived && old.archived) patch.archived = false;
    const position = moved.get(item.id);
    if (position !== undefined && snap.items.get(item.id)?.position !== position) patch.position = position;
    if (Object.keys(patch).length) steps.push({ method: "PATCH", path, body: patch });
    if (item.budget !== old.budget)
      steps.push({ method: "PUT", path: `${path}/budgets/${month}`, body: { amount: item.budget } });
  }
  for (const item of prev.items)
    if (!newItems.has(item.id))
      removeItems.push({ method: "DELETE", path: `${book}/items/${item.id}` });

  // Память — после новых статей: запись ссылается на статью. Названия,
  // которые ушли к другой записи, сервер снимает сам, как и экран
  if (prev.memories !== next.memories) {
    const old = new Map((prev.memories ?? []).map((row) => [row.id, row]));
    const kept = new Set((next.memories ?? []).map((row) => row.id));
    const save = (next.memories ?? [])
      .filter((row) => old.get(row.id) !== row && !same(old.get(row.id), row))
      .map(({ id, kind, name, names, itemId, ask, manual }) => ({ id, kind, name, names, itemId, ask, manual }));
    const forget = [...old.keys()].filter((id) => !kept.has(id));
    for (let from = 0; from < Math.max(save.length, forget.length ? 1 : 0); from += MEMORY_BATCH)
      steps.push({
        method: "POST",
        path: `${book}/memories`,
        body: { save: save.slice(from, from + MEMORY_BATCH), forget: from ? [] : forget },
      });
  }

  const nextIds = new Set(next.entries.map((entry) => entry.id));
  for (const entry of prev.entries)
    if (!nextIds.has(entry.id))
      steps.push({ method: "DELETE", path: `${book}/operations/${entry.id}` });
  for (const entry of next.entries) {
    const old = before.get(entry.id);
    if (old === entry) continue;
    if (!old || entry.settlement) {
      const body = {
        id: entry.id,
        sourceId: entry.sourceId,
        targetId: entry.targetId,
        amount: entry.amount,
        ...(entry.targetAmount !== undefined ? { targetAmount: entry.targetAmount } : {}),
        date: entry.date,
        note: entry.note,
        tagIds: idsOf(entry.tags),
        origin: entry.origin === "assistant" ? "assistant" : "manual",
        ...(entry.place ? { place: entry.place } : {}),
        ...(entry.card ? { card: entry.card } : {}),
        ...whoOf(entry),
        ...(entry.forId ? { forId: entry.forId } : {}),
        ...(entry.repeat ? { repeat: repeatIn(entry.repeat) } : {}),
        ...(entry.settled ? { keepReminders: true } : {}),
      };
      if (entry.settlement) parts.push(body);
      else steps.push({ method: "POST", path: `${book}/operations`, body });
      continue;
    }
    const patch: Record<string, unknown> = {};
    for (const key of ["sourceId", "targetId", "amount", "date", "note"] as const)
      if (entry[key] !== old[key]) patch[key] = entry[key];
    if (entry.targetAmount !== old.targetAmount) patch.targetAmount = entry.targetAmount ?? null;
    if (!same(entry.tags, old.tags)) patch.tagIds = idsOf(entry.tags);
    if (entry.who !== old.who || entry.whoKind !== old.whoKind) Object.assign(patch, { who: entry.who ?? null, whoKind: entry.whoKind ?? null });
    if (entry.forId !== old.forId) patch.forId = entry.forId ?? null;
    // Повтор меняли в «Запланировано» — уйдет с ним
    const plan = old.planId ? oldPlans.get(old.planId) : undefined;
    const viaPlan = plan !== undefined && !(next.plans ?? []).includes(plan);
    if (!viaPlan && !sameRepeat(entry.repeat, old.repeat))
      patch.repeat = entry.repeat ? repeatIn(entry.repeat) : null;
    if (Object.keys(patch).length) {
      if (entry.scope) patch.scope = entry.scope;
      steps.push({ method: "PATCH", path: `${book}/operations/${entry.id}`, body: patch });
    }
  }

  // «Запланировано»: новые, измененные, отмеченные и удаленные строки
  const keptPlans = new Set((next.plans ?? []).map((plan) => plan.id));
  for (const plan of prev.plans ?? []) {
    if (keptPlans.has(plan.id) || prev.plans === next.plans || target?.id === plan.id) continue;
    // Разовая операция книги с датой в будущем — удаляется сама операция
    const path = plan.op === plan.id ? `operations/${plan.id}` : `repeats/${plan.id}`;
    steps.push({ method: "DELETE", path: `${book}/${path}` });
  }
  for (const plan of changedPlans) {
    const old = oldPlans.get(plan.id);
    const path = `${book}/repeats`;
    const body = {
      sourceId: plan.sourceId,
      targetId: plan.targetId,
      amount: plan.amount,
      targetAmount: plan.targetAmount ?? null,
      note: plan.note,
      mode: plan.mode,
      before: plan.before,
    };
    if (!old) {
      steps.push({
        method: "POST",
        path,
        body: { id: plan.id, ...body, ...whoOf(plan), tagIds: idsOf(plan.tags), ...scheduleIn(plan.repeat), date: plan.date },
      });
      continue;
    }
    if (plan.done && plan.done !== old.done) {
      if (target?.kind === "repeat" && target.id === plan.id) continue;
      done.push({ method: "POST", path: `${path}/${plan.id}/done`, body: { date: plan.done } });
      continue;
    }
    const patch: Record<string, unknown> = {};
    for (const key of Object.keys(body) as (keyof typeof body)[])
      if (body[key] !== (key === "targetAmount" ? (old.targetAmount ?? null) : old[key])) patch[key] = body[key];
    // Сменили сумму или счет — «Зачислено» уже не прежнее
    if (body.targetAmount !== null && Object.keys(patch).length) patch.targetAmount = body.targetAmount;
    if (!same(plan.tags, old.tags)) patch.tagIds = idsOf(plan.tags);
    if (plan.who !== old.who || plan.whoKind !== old.whoKind) Object.assign(patch, { who: plan.who ?? null, whoKind: plan.whoKind ?? null });
    const moved = plan.date !== old.date || !same(scheduleIn(plan.repeat), scheduleIn(old.repeat));
    if (moved) Object.assign(patch, scheduleIn(plan.repeat));
    // С датой сервер убирает и будущую операцию, с которой повтор начинался
    if (moved || (old.op && Object.keys(patch).length)) patch.date = plan.date;
    if (Object.keys(patch).length) steps.push({ method: "PATCH", path: `${path}/${plan.id}`, body: patch });
  }
  if (target && parts.length) steps.push({ method: "POST", path: `${book}/settlements`, body: { target, operations: parts } });
  return [...steps, ...done, ...removeItems];
}

// ---------- хранилище: очередь запросов и догрузка изменений ----------

const DEVICE_KEY = "evercoin-device";

// До какого времени SMS из импорта уже в переписке

function readJson<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

interface ChatCopy {
  messages: ChatMessage[];
  rev: number;
  out: string[];
}
function readDevice(): DevicePrefs {
  const base = defaultPreferences();
  const saved = readJson<Partial<DevicePrefs>>(DEVICE_KEY, {});
  return {
    password: typeof saved.password === "boolean" ? saved.password : base.password,
    gracePeriod: typeof saved.gracePeriod === "boolean" ? saved.gracePeriod : base.gracePeriod,
    biometric: typeof saved.biometric === "boolean" ? saved.biometric : base.biometric,
  };
}

export interface TagUndo {
  id: string;
  rev: number;
}

export interface StoreEvents {
  // Новое состояние с сервера: после записи, ошибки или догрузки
  onState: (state: FinanceState) => void;
  onError: (message: string) => void;
  // Сессия кончилась или доступ закрыт — на экран входа
  onSignedOut: () => void;
  // Связь с сервером пропала или вернулась
  onOffline?: (offline: boolean) => void;
}

export class ServerStore {
  private snap: Snapshot;
  private chat: ChatMessage[];
  // Переписка в аккаунте: номер последнего изменения и свои сообщения,
  // которые еще не ушли на сервер
  private chatRev: number;
  private chatOut: Set<string>;
  private chatSending = false;
  private device: DevicePrefs;
  private queue: Promise<boolean> = Promise.resolve(true);
  private pending = 0;
  private events: StoreEvents | null = null;
  // Копия на устройстве уже совпадает с этой
  private saved = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  // Копия сохранена прежней версией: без планов по месяцам или памяти
  // помощника — книга берется с сервера целиком
  private needsFull: boolean;
  // Открыта с копии устройства: настройки и изменения еще не сверены с сервером
  private resumed = false;
  lastSync = new Date();
  // Нет связи: открыта копия с устройства, изменения не сохраняются
  offline = false;

  private constructor(
    // Имя и логин меняются в профиле — копия книги сохраняется уже с новыми
    public user: ApiUser,
    snap: Snapshot,
    cached = false,
  ) {
    this.snap = snap;
    this.needsFull = cached && !snap.memories;
    const saved = readJson<ChatCopy | ChatMessage[] | null>(chatKey(user.id), null);
    // Старый номер мог сохраниться с устаревшей или пустой перепиской.
    // Один раз сверяем последнюю страницу и переводим копию в общий формат.
    const legacy = Array.isArray(saved);
    const messages = legacy ? saved : saved?.messages;
    this.chat = Array.isArray(messages) ? messages.filter((msg) => typeof msg?.id === "string") : [];
    const rev = legacy ? readJson<number>(chatRevKey(user.id), 0) : saved?.rev;
    const complete = !legacy && Array.isArray(messages) && this.chat.length === messages.length && this.chat.length > 0;
    this.chatRev = complete && rev && Number.isSafeInteger(rev) && rev > 0 ? rev : 0;
    const out = legacy ? readJson<string[]>(chatOutKey(user.id), []) : saved?.out;
    this.chatOut = new Set(Array.isArray(out) ? out : []);
    if (legacy && !rev)
      for (const message of this.chat) if (!message.id.startsWith("sms-")) this.chatOut.add(message.id);
    this.device = readDevice();
  }

  // Книга, ее данные и настройки. Новой книге — «Базовый» шаблон и пояс браузера.
  static async open(user: ApiUser): Promise<ServerStore> {
    const [book] = await api.get<ApiBook[]>("/books");
    const [changes, settings, rates] = await Promise.all([
      api.get<ApiChanges>(`/books/${book.id}/changes?since=0`),
      api.get<ApiSettings>("/me/settings"),
      // Без курсов книга все равно открывается: итоги — только основной валюты
      api.get<{ rates: ApiRate[] }>("/rates").then((body) => body.rates, () => undefined),
    ]);
    const store = new ServerStore(user, { ...mergeChanges(emptySnapshot(book, settings), changes), ...(rates ? { rates } : {}) });
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone && zone !== book.timezone)
      await api.patch(`/books/${book.id}`, { timezone: zone }).catch(() => undefined);
    if (changes.items.length === 0) {
      await api.post(`/books/${book.id}/templates/base/apply`).catch(() => undefined);
      await store.pull().catch(() => undefined);
    }
    store.save();
    // Переписку догрузит первая сверка (App, refresh): экран не ждет ее
    return store;
  }

  // Копия книги с устройства есть — открываем сразу с нее, а с сервера
  // догружаем только изменения (refresh). Раньше каждое открытие качало
  // всю книгу: с тысячами операций это долгий экран загрузки
  static resume(user: ApiUser, saved: SavedBook): ServerStore {
    const store = new ServerStore(user, saved.snap, true);
    store.saved = true;
    store.resumed = true;
    store.lastSync = saved.savedAt;
    return store;
  }

  // Без сети: последняя копия с устройства, только для просмотра
  static fromSaved(saved: SavedBook): ServerStore {
    const store = new ServerStore(saved.user, saved.snap, true);
    store.offline = true;
    store.saved = true;
    store.lastSync = saved.savedAt;
    return store;
  }

  // Старые даты появляются после свежих. Раз в час и при открытии
  // сохраненной книги сверяем весь ряд, включая исправленные прошлые дни.
  private checkedRates = 0;
  async pullRates() {
    if (this.closed || this.offline) return;
    this.checkedRates = Date.now();
    try {
      const { rates } = await api.get<{ rates: ApiRate[] }>("/rates");
      if (this.closed || !Array.isArray(rates) || same(this.snap.rates, rates)) return;
      this.snap = { ...this.snap, rates };
      this.saved = false;
      if (!this.pending) this.events?.onState(this.state());
      this.save();
    } catch {
      this.checkedRates = 0;
    }
  }

  // Первая сверка после открытия: изменения, переписка, курсы, а у копии
  // с устройства еще настройки и часовой пояс книги
  async refresh(): Promise<boolean> {
    if (this.resumed || !this.snap.rates) void this.pullRates();
    else this.checkedRates = Date.now();
    if (this.resumed && !this.offline) {
      try {
        const settings = await api.get<ApiSettings>("/me/settings");
        this.resumed = false;
        if (!same(settings, this.snap.settings)) {
          this.snap = { ...this.snap, settings };
          this.saved = false;
          this.events?.onState(this.state());
        }
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (zone && zone !== this.snap.book.timezone)
          void api.patch(`/books/${this.snap.book.id}`, { timezone: zone }).catch(() => undefined);
      } catch (error) {
        if (isOffline(error)) this.setOffline(true);
        else this.fail(error, false);
      }
    }
    return this.sync();
  }

  get bookId() {
    return this.snap.book.id;
  }

  // День последнего состояния: после полуночи запланированное на этот день — уже в ленте
  private day = today;
  state(): FinanceState {
    this.day = today;
    return toState(this.snap, this.device, this.chat);
  }

  listen(events: StoreEvents) {
    this.events = events;
    return () => {
      if (this.events === events) this.events = null;
    };
  }

  close() {
    this.closed = true;
    this.events = null;
    clearTimeout(this.saveTimer);
  }

  // Изменение экрана: локальное (переписка, код-пароль) сохраняется сразу,
  // учет и настройки — запросами по очереди.
  commit(prev: FinanceState, next: FinanceState) {
    if (this.closed) return Promise.resolve(false);
    if (prev.chat !== next.chat) this.commitChat(prev.chat, next.chat);
    const device: DevicePrefs = {
      password: next.preferences.password,
      gracePeriod: next.preferences.gracePeriod,
      biometric: next.preferences.biometric,
    };
    if (!same(device, this.device)) {
      this.device = device;
      writeJson(DEVICE_KEY, device);
    }
    return this.run(async () => {
      for (const step of planChanges(this.snap, prev, next)) {
        const result = await this.send(step);
        if (step.path === "/me/settings" && result) {
          this.snap = { ...this.snap, settings: result as ApiSettings };
          this.saved = false;
        }
      }
    });
  }

  // Для отмены сервер хранит связи на момент удаления.
  async deleteTag(name: string): Promise<TagUndo | null> {
    let undo: TagUndo | null = null;
    await this.run(async () => {
      const key = tagKey(name);
      const tag = [...this.snap.tags.values()].find((row) => !row.deleted && tagKey(row.name) === key);
      if (!tag) return;
      const { rev } = await api.delete<{ rev: number }>(`/books/${this.bookId}/tags/${tag.id}?undo=1`);
      undo = { id: tag.id, rev };
    });
    return undo;
  }

  restoreTag(undo: TagUndo) {
    return this.run(async () => {
      await api.post(`/books/${this.bookId}/tags/${undo.id}/restore`, { rev: undo.rev });
    });
  }

  async removeOperation(id: string): Promise<number | null> {
    let rev: number | null = null;
    const ok = await this.run(async () => {
      const deleted = await api.delete<{ rev: number }>(`/books/${this.bookId}/operations/${id}?undo=1`);
      rev = deleted.rev;
    });
    return ok ? rev : null;
  }

  restoreOperation(id: string, rev: number) {
    return this.run(async () => {
      await api.post(`/books/${this.bookId}/operations/${id}/restore`, { rev });
    });
  }

  async closeAccount(id: string, targetId: string, entry: Entry, rest: number): Promise<number | null> {
    let rev: number | null = null;
    const ok = await this.run(async () => {
      const { item } = await api.post<{ item: ApiItem }>(`/books/${this.bookId}/items/${id}/close`, {
        targetId, date: entry.date, operationId: entry.id, expectedRest: rest, note: entry.note,
      });
      rev = item.rev;
    });
    return ok ? rev : null;
  }

  undoCloseAccount(id: string, operationId: string, rev: number) {
    return this.run(async () => {
      await api.post(`/books/${this.bookId}/items/${id}/undo-close`, { operationId, rev });
    });
  }

  // Новое имя метки: операции ссылаются на нее по id и не меняются
  renameTag(from: string, to: string) {
    this.run(async () => {
      const key = tagKey(from);
      const tag = [...this.snap.tags.values()].find((row) => !row.deleted && tagKey(row.name) === key);
      if (tag) await api.patch(`/books/${this.snap.book.id}/tags/${tag.id}`, { name: to });
    });
  }

  applyTemplate(templateId: string) {
    this.run(async () => {
      await api.post(`/books/${this.snap.book.id}/templates/${encodeURIComponent(templateId)}/apply`);
    });
  }

  // Догрузить изменения: по таймеру, при возврате на вкладку и по кнопке.
  async sync(): Promise<boolean> {
    if (this.closed || this.pending) return false;
    const rev = this.snap.rev;
    const needsFull = this.needsFull;
    try {
      await this.pull();
    } catch (error) {
      // Нет связи — это видно по плашке, сообщение каждую минуту не нужно
      if (!isOffline(error)) this.fail(error, false);
      return false;
    }
    // Переписка: SMS и сообщения с других устройств; ошибка здесь не мешает учету
    if (Date.now() - this.checkedRates >= 3_600_000) void this.pullRates();
    const chat = await this.syncChat().catch(() => false);
    if (!this.pending && (this.snap.rev !== rev || needsFull !== this.needsFull || chat || this.day !== today))
      this.events?.onState(this.state());
    return true;
  }

  // Открыт чат: новые SMS и ответы — раз в 10 секунд
  async pollChat() {
    if (this.closed || this.offline || this.pending) return;
    const changed = await this.syncChat().catch(() => false);
    if (changed && !this.pending) this.events?.onState(this.state());
  }

  // Свои сообщения — на сервер, новое с сервера — сюда. Первый раз
  // на устройстве — последние 200 сообщений, дальше — только изменения
  private syncingChat?: Promise<boolean>;
  syncChat(): Promise<boolean> {
    return this.syncingChat ??= this.readChat().finally(() => { this.syncingChat = undefined; });
  }

  private async readChat(): Promise<boolean> {
    if (this.closed || this.offline) return false;
    await this.flushChat().catch(() => undefined);
    if (this.closed) return false;
    let changed = false;
    const since = this.chatRev;
    if (!this.chatRev) {
      const page = await chatApi.page({ limit: 200 });
      changed = this.takeRows(page.messages);
      this.chatRev = page.rev;
    } else
      for (let round = 0; round < 10; round++) {
        if (this.closed) return false;
        const page = await chatApi.changes(this.chatRev);
        if (this.takeRows(page.messages)) changed = true;
        this.chatRev = page.rev;
        if (!page.more) break;
      }
    if (changed || since !== this.chatRev) this.saveChat();
    return changed;
  }

  // История раньше before или поиск — страницей с сервера
  async chatPage(search: ChatSearch, before?: ChatMessage): Promise<{ messages: ChatMessage[]; more: boolean }> {
    const page = await chatApi.page({
      limit: 100,
      q: search.q.trim() || undefined,
      kind: search.kind,
      ...(search.range ? rangeIso(search.range) : {}),
      ...(before ? { beforeAt: atOf(before), beforeN: before.n ?? Number.MAX_SAFE_INTEGER } : {}),
    });
    return { messages: page.messages.map(fromRow), more: page.more };
  }

  // Сообщения, курсор и очередь заменяются одним setItem. Если не хватает
  // места, оставляем только очередь с нулевым курсором для полной догрузки.
  private saveChat() {
    if (this.closed) return;
    const key = chatKey(this.user.id);
    const out = [...this.chatOut];
    if (!writeJson(key, { messages: this.chat, rev: this.chatRev, out } satisfies ChatCopy)) {
      const messages = this.chat.filter((msg) => this.chatOut.has(msg.id));
      if (!out.length || !writeJson(key, { messages, rev: 0, out } satisfies ChatCopy)) return;
    }
    try {
      localStorage.removeItem(chatRevKey(this.user.id));
      localStorage.removeItem(chatOutKey(this.user.id));
    } catch {
      // В новом формате эти ключи уже не читаются.
    }
  }

  private takeRows(rows: ApiChatMessage[]): boolean {
    const merged = mergeRows(this.chat, rows, this.chatOut);
    if (merged === this.chat) return false;
    this.chat = merged;
    return true;
  }

  // Изменение переписки на экране: новые и измененные сообщения (нажатые
  // кнопки) — в очередь на сервер. Пришедшие с сервера, которых экран
  // еще не получил, не теряются
  private commitChat(prev: ChatMessage[], next: ChatMessage[]) {
    const before = new Map(prev.map((message) => [message.id, message]));
    const known = new Map(this.chat.map((message) => [message.id, message]));
    const seen = new Set([...prev, ...next].map((message) => message.id));
    const arrived = this.chat.filter((message) => !seen.has(message.id));
    const list = next.map((message) => {
      const had = known.get(message.id);
      // Не менялось — то же сообщение, что уже у хранилища (с at и n)
      if (before.get(message.id) === message && had) return had;
      if (message.who !== "sms") this.chatOut.add(message.id);
      const at = message.at ?? had?.at ?? new Date().toISOString();
      const n = message.n ?? had?.n;
      return { ...message, at, ...(n === undefined ? {} : { n }) };
    });
    this.chat = keepRecent(sortChat([...list, ...arrived]), this.chatOut);
    this.saveChat();
    void this.flushChat().catch(() => undefined);
  }

  // Свои сообщения — на сервер по 20. Нет связи — останутся в очереди
  // до следующей догрузки; сервер отверг — повтор не поможет
  private async flushChat() {
    if (this.closed || this.chatSending || this.offline) return;
    this.chatSending = true;
    try {
      for (let round = 0; !this.closed && round < 50 && this.chatOut.size; round++) {
        const have = new Map(this.chat.map((message) => [message.id, message]));
        for (const id of this.chatOut) if (!have.has(id)) this.chatOut.delete(id);
        const batch = this.chat.filter((message) => this.chatOut.has(message.id)).slice(0, 20);
        if (!batch.length) break;
        try {
          await chatApi.save(batch.map((message) => ({ id: message.id, who: message.who === "me" ? "me" : "bot", at: atOf(message), body: bodyOf(message) })));
        } catch (error) {
          if (!(error instanceof ApiError) || ![400, 413].includes(error.status)) throw error;
        }
        // Изменилось, пока шла отправка, — уйдет следующим заходом
        const now = new Map(this.chat.map((message) => [message.id, message]));
        for (const message of batch) if (now.get(message.id) === message) this.chatOut.delete(message.id);
        this.saveChat();
      }
    } finally {
      this.chatSending = false;
    }
  }

  // Дождаться записей из очереди: после них догрузка увидит все
  async settle() {
    await this.queue;
  }

  // Настройки поменял помощник: перечитать с сервера
  async reloadSettings() {
    if (this.closed) return;
    const settings = await api.get<ApiSettings>("/me/settings");
    this.snap = { ...this.snap, settings };
    this.events?.onState(this.state());
  }

  exportUrl(format: "csv" | "json") {
    return `/api/v1/books/${this.snap.book.id}/export.${format}`;
  }

  private async pull() {
    let changes: ApiChanges;
    try {
      const since = this.needsFull ? 0 : this.snap.rev;
      changes = await api.get<ApiChanges>(`/books/${this.snap.book.id}/changes?since=${since}`);
    } catch (error) {
      if (isOffline(error)) this.setOffline(true);
      throw error;
    }
    const rev = this.snap.rev;
    // Номер изменений на сервере меньше нашего — базу вернули из копии:
    // наша копия книги могла разойтись с ней, берем книгу целиком
    if (this.needsFull) {
      this.snap = { ...mergeChanges(emptySnapshot(changes.book, this.snap.settings), changes), rates: this.snap.rates };
      this.needsFull = false;
      this.saved = false;
    } else if (changes.rev < rev) {
      const all = await api.get<ApiChanges>(`/books/${this.snap.book.id}/changes?since=0`);
      this.snap = { ...mergeChanges(emptySnapshot(all.book, this.snap.settings), all), rates: this.snap.rates };
      this.saved = false;
    } else {
      this.snap = mergeChanges(this.snap, changes);
      if (this.snap.rev !== rev) this.saved = false;
    }
    this.lastSync = new Date();
    this.save();
    this.setOffline(false);
  }

  // Копия на устройство — не сразу: запись тысяч операций в IndexedDB
  // занимает экран, а правки идут подряд. Пауза собирает их в одну запись
  private save() {
    if (this.closed || this.saved) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      if (this.closed || this.saved) return;
      this.saved = true;
      void saveBook(this.user, this.snap, () => !this.closed);
    }, 1500);
  }

  private setOffline(offline: boolean) {
    if (this.offline === offline) return;
    this.offline = offline;
    this.events?.onOffline?.(offline);
  }

  private send(step: Step) {
    if (this.closed) throw new ApiError(401, "auth.unauthorized", t("app.sessionEnded"));
    if (step.method === "DELETE") return api.delete(step.path);
    if (step.method === "POST") return api.post(step.path, step.body);
    if (step.method === "PUT") return api.put(step.path, step.body);
    return api.patch(step.path, step.body);
  }

  private run(task: () => Promise<void>): Promise<boolean> {
    this.pending++;
    this.queue = this.queue.then(async () => {
      if (this.closed) {
        this.pending--;
        return false;
      }
      let failed = false;
      try {
        await task();
      } catch (error) {
        failed = true;
        this.fail(error, true);
      }
      try {
        if (!this.closed) await this.pull();
      } catch (error) {
        if (!failed) this.fail(error, false);
      }
      this.pending--;
      // Пока в очереди есть записи, экран не трогаем: там их изменения
      if (!this.pending) this.events?.onState(this.state());
      return !failed && !this.closed;
    });
    return this.queue;
  }

  private fail(error: unknown, write: boolean) {
    if (error instanceof ApiError && error.status === 401) {
      this.events?.onSignedOut();
      return;
    }
    if (isOffline(error)) this.setOffline(true);
    const message = error instanceof Error ? error.message : t("sync.saveFailed");
    this.events?.onError(write ? t("sync.notSaved", { message }) : message);
  }
}
