// Память помощника на экране: какие записи в деле, сколько раз встречались
// магазины и карты, перенос, «забыть» и обучение на правке операции.
// Сравнение названий — packages/domain, одно с сервером.
import {
  cleanMemoryName,
  exactMemory,
  findMemory,
  learnMemory,
  memoryKey,
  memoryKeys,
  memoryNames,
  saveMemory,
  type MemoryKind,
} from "@evercoin/domain";
import { newId, today, type Entry, type FinanceItem, type FinanceState, type Memory } from "./data";
import { locale } from "./i18n";

const NONE: Memory[] = [];
// Карты вопросов «каждый раз» не бывает: счет у карты один
const alive = (byId: ReadonlyMap<string, FinanceItem>, entry: Memory) =>
  entry.ask || Boolean(entry.itemId && byId.get(entry.itemId) && !byId.get(entry.itemId)!.archived);

// Записи, у которых есть куда записывать: удаленная статья и счет в архиве
// в разборе не участвуют, но вернутся вместе со своими записями
const liveMade = new WeakMap<Memory[], { items: FinanceItem[]; list: Memory[] }>();
export function liveMemories(state: Pick<FinanceState, "items" | "memories">): Memory[] {
  const all = state.memories ?? NONE;
  const made = liveMade.get(all);
  if (made?.items === state.items) return made.list;
  const byId = new Map(state.items.map((item) => [item.id, item]));
  const list = all.filter((entry) => alive(byId, entry));
  liveMade.set(all, { items: state.items, list });
  return list;
}

// Магазин операции. У записей помощника до памяти он только в заметке
export const placeOf = (entry: Entry): string => entry.place ?? (entry.origin === "assistant" ? entry.note : "");

// Что запоминают по операции: магазин — у расхода, отправителя — у дохода
export function placeKind(items: ReadonlyMap<string, FinanceItem>, entry: Pick<Entry, "sourceId" | "targetId">): MemoryKind | null {
  if (items.get(entry.targetId)?.kind === "expense") return "expense";
  return items.get(entry.sourceId)?.kind === "income" ? "income" : null;
}

export interface Usage {
  count: number;
  // День последней операции, ГГГГ-ММ-ДД
  last: string;
}
// Сколько раз встречалась запись и когда в последний раз — из операций.
// Названий в тысячи раз меньше, чем операций: каждое сверяется один раз
const usageMade = new WeakMap<Entry[], { list: Memory[]; items: FinanceItem[]; usage: Map<string, Usage> }>();
export function usageOf(state: Pick<FinanceState, "items" | "entries" | "memories">): Map<string, Usage> {
  const list = liveMemories(state);
  const made = usageMade.get(state.entries);
  if (made && made.list === list && made.items === state.items) return made.usage;
  const items = new Map(state.items.map((item) => [item.id, item]));
  const raw = new Map<string, Usage & { kind: MemoryKind; text: string }>();
  const add = (kind: MemoryKind, text: string, date: string) => {
    const key = `${kind} ${text}`;
    const row = raw.get(key);
    if (!row) raw.set(key, { kind, text, count: 1, last: date });
    else {
      row.count++;
      if (date > row.last) row.last = date;
    }
  };
  for (const entry of state.entries) {
    const place = placeOf(entry);
    const kind = place && placeKind(items, entry);
    if (kind) add(kind, place, entry.date);
    if (entry.card) add("account", entry.card, entry.date);
  }
  const exact = new Map<string, Memory>();
  for (const entry of list) for (const key of memoryKeys(entry)) exact.set(`${entry.kind} ${key}`, entry);
  const usage = new Map<string, Usage>();
  for (const row of raw.values()) {
    const found = exact.get(`${row.kind} ${memoryKey(row.text, row.kind)}`) ?? findMemory(row.text, row.kind, list);
    if (!found) continue;
    const before = usage.get(found.id);
    usage.set(found.id, {
      count: (before?.count ?? 0) + row.count,
      last: before && before.last > row.last ? before.last : row.last,
    });
  }
  usageMade.set(state.entries, { list, items: state.items, usage });
  return usage;
}

export type MemorySort = "often" | "fresh" | "name";
export function sortMemories(list: Memory[], usage: Map<string, Usage>, by: MemorySort): Memory[] {
  const name = (a: Memory, b: Memory) => a.name.localeCompare(b.name, locale());
  const count = (entry: Memory) => usage.get(entry.id)?.count ?? 0;
  return [...list].sort((a, b) =>
    by === "name"
      ? name(a, b)
      : by === "fresh"
        ? (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || name(a, b)
        : count(b) - count(a) || name(a, b),
  );
}

// Не встречались больше года: ни операции, ни свежего ответа
export function staleMemories(list: Memory[], usage: Map<string, Usage>, day = today): Memory[] {
  const edge = `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;
  return list.filter((entry) => {
    if (entry.kind === "account") return false;
    const last = usage.get(entry.id)?.last ?? "";
    const made = entry.createdAt?.slice(0, 10) ?? day;
    return (last > made ? last : made) < edge;
  });
}

// Поиск по названию и по тому, как пишет банк: «лен» находит «LENTA»
export function searchMemories(list: Memory[], query: string): Memory[] {
  const text = query.trim().toLowerCase().replaceAll("\u0451", "е");
  if (!text) return list;
  return list.filter((entry) => {
    const key = memoryKey(query, entry.kind);
    return (
      memoryNames(entry).some((name) => name.toLowerCase().replaceAll("\u0451", "е").includes(text)) ||
      (key.length > 1 && memoryKeys(entry).some((own) => own.includes(key)))
    );
  });
}

// ---------- изменения списка ----------

// Сохранить запись: ее названия уходят из других записей того же вида
export function withMemory(list: Memory[] | undefined, entry: Memory): Memory[] {
  const all = list ?? NONE;
  const plan = saveMemory(all, entry);
  const saved = new Map(plan.save.map((row) => [row.id, row]));
  const gone = new Set(plan.forget);
  const next = all.filter((row) => !gone.has(row.id)).map((row) => saved.get(row.id) ?? row);
  return all.some((row) => row.id === entry.id) ? next : [...next, saved.get(entry.id)!];
}
export const withoutMemories = (list: Memory[] | undefined, ids: ReadonlySet<string>): Memory[] =>
  (list ?? NONE).filter((entry) => !ids.has(entry.id));

// Правки карточки — поверх нынешнего списка: пока она открыта, помощник
// мог запомнить новое
export interface MemoryEdit {
  before: Memory[];
  after: Memory[];
}
export function withEdit(list: Memory[] | undefined, { before, after }: MemoryEdit): Memory[] {
  const old = new Map(before.map((entry) => [entry.id, entry]));
  const kept = new Set(after.map((entry) => entry.id));
  const gone = new Set(before.filter((entry) => !kept.has(entry.id)).map((entry) => entry.id));
  return after.filter((entry) => old.get(entry.id) !== entry).reduce(withMemory, withoutMemories(list, gone));
}

export const newMemory = (kind: MemoryKind, name: string, itemId: string | null, manual: boolean): Memory => ({
  id: newId(),
  kind,
  name: cleanMemoryName(name),
  names: [],
  itemId,
  ask: false,
  manual,
  createdAt: new Date().toISOString(),
});

// Запись с точно таким названием — в другой или этой же статье
export const sameMemory = (list: Memory[], kind: MemoryKind, name: string) => exactMemory(name, kind, list);

export const exactPlace = (state: Pick<FinanceState, "items" | "memories">, name: string) =>
  sameMemory(liveMemories(state), "expense", name);

export interface Lesson {
  kind: MemoryKind;
  name: string;
  itemId: string;
}
// Запомнить ответ или исправление человека
export function withLesson(list: Memory[] | undefined, lesson: Lesson): { list: Memory[]; entry: Memory } | null {
  const all = list ?? NONE;
  const entry = learnMemory(all, lesson, (made): Memory => ({ ...made, id: newId(), createdAt: new Date().toISOString() }));
  return entry ? { list: withMemory(all, entry), entry } : null;
}

// Правка операции учит помощника: у магазина другая статья, у карты другой
// счет. known — человек уже отвечал об этом магазине: спросим, навсегда ли
export interface Correction extends Lesson {
  known?: Memory;
}
export function corrections(
  state: Pick<FinanceState, "items" | "memories">,
  before: Entry,
  after: Pick<Entry, "sourceId" | "targetId">,
): Correction[] {
  const items = new Map(state.items.map((item) => [item.id, item]));
  const list = liveMemories(state);
  const found: Correction[] = [];
  const add = (kind: MemoryKind, name: string, was: string, now: string) => {
    const item = items.get(now);
    if (!name || was === now || item?.kind !== kind || item.archived) return;
    const known = sameMemory(list, kind, name);
    // «Спрашивать каждый раз» и уже верная запись правке не мешают
    if (known?.ask || known?.itemId === now || !memoryKey(name, kind)) return;
    found.push({ kind, name: cleanMemoryName(known?.name ?? name), itemId: now, ...(known ? { known } : {}) });
  };
  const kind = placeKind(items, before);
  if (kind && placeKind(items, after) === kind) {
    const side = kind === "expense" ? "targetId" : "sourceId";
    add(kind, before.place ?? "", before[side], after[side]);
  }
  // Карта — счет, с которого или на который прошли деньги. У перевода
  // неизвестно, какая из сторон — карта
  if (before.card && kind && placeKind(items, after) === kind) {
    const side = kind === "expense" ? "sourceId" : "targetId";
    add("account", before.card, before[side], after[side]);
  }
  return found;
}
