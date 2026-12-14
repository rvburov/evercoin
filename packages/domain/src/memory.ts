// Память помощника: какой магазин к какой статье, какая карта к какому счету.
// Одна проверка у экрана и сервера: «LENTA», «Лента-1201» и «лента» — один
// магазин, «MIR-0001» и «*0001» — одна карта.

export type MemoryKind = "income" | "account" | "expense";

export interface MemoryEntry {
  id: string;
  // Чья запись: магазин — расхода, отправитель — дохода, карта — счета
  kind: MemoryKind;
  // Название для человека и как пишет банк
  name: string;
  names: string[];
  // null — статья не выбрана («Спрашивать каждый раз»)
  itemId: string | null;
  ask: boolean;
  // Добавил человек в карточке, а не помощник из ответа
  manual: boolean;
}

export const MEMORY_NAME_MAX = 40;
export const MEMORY_NAMES_MAX = 20;
export const HINT_MAX = 200;
const GRAM = 5;

const LATIN: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", "\u0451": "e", ж: "zh", з: "z", и: "i", й: "i", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "",
  ы: "i", ь: "", э: "e", ю: "iu", я: "ia",
};

// Буквы одного звука — одинаково: банк пишет название латиницей по-своему
const fold = (word: string) =>
  [...word]
    .map((char) => LATIN[char] ?? char)
    .join("")
    .replace(/shch/g, "sch")
    .replace(/kh/g, "h")
    .replace(/[yj]/g, "i")
    .replace(/x/g, "ks")
    .replace(/w/g, "v")
    .replace(/([a-z])\1+/g, "$1");

const words = (text: string): string[] =>
  text
    .normalize("NFC")
    .toLocaleLowerCase("ru")
    // Апостроф и точка внутри слова слово не делят: «O'KEY», «Н.Ж.Т.И.»
    .replace(/(\p{L})['’`.](?=\p{L})/gu, "$1")
    .split(/[^\p{L}\p{N}]+/u)
    .map(fold)
    .filter(Boolean);

// Магазин без номера точки: «LENTA-1201», «LENTA1201» → «lenta»
const plain = (word: string) => (/^\d+$/.test(word) ? "" : word.replace(/\d{3,}$/, ""));

const isCardWord = (word: string) => /^(kart[a-z]*|card)$/.test(word);

// Ключ сравнения; пустой — сравнивать нечего
export function memoryKey(raw: string, kind: MemoryKind): string {
  const all = words(raw);
  if (kind === "account") return (all.length > 1 && isCardWord(all[0]!) ? all.slice(1) : all).join("");
  return all.map(plain).join("") || all.join("");
}

const CURRENCY = "(?:р(?![\\p{L}])|руб|₽|rub|rur|\\$|usd|€|eur|коп)";
const AMOUNT = new RegExp(`(?<![\\d\\p{L}*•·-])\\d[\\d\\s\\u00a0]*(?:[.,]\\d+)?\\s*${CURRENCY}\\p{L}*\\.?`, "giu");

interface Gram {
  from: number;
  to: number;
}

// Все сочетания до пяти слов подряд: «ВКУСНО И ТОЧКА» — это «VKUSNOITOCHKA»
function grams(text: string, kind: MemoryKind): Map<string, Gram> {
  const all = words(text.replace(AMOUNT, " "));
  const found = new Map<string, Gram>();
  const add = (list: { word: string; at: number }[]) => {
    for (let from = 0; from < list.length; from++) {
      let key = "";
      for (let to = from; to < Math.min(from + GRAM, list.length); to++) {
        key += list[to]!.word;
        if (!found.has(key)) found.set(key, { from: list[from]!.at, to: list[to]!.at });
      }
    }
  };
  add(all.map((word, at) => ({ word, at })));
  if (kind !== "account") add(all.map((word, at) => ({ word: plain(word), at })).filter(({ word }) => word));
  return found;
}

export const memoryNames = (entry: Pick<MemoryEntry, "name" | "names">): string[] => [entry.name, ...entry.names];
// Ключи записи считаются один раз: записей тысячи, а спрашивают их на каждый
// текст. Запись не меняют на месте — только новой
const keyCache = new WeakMap<object, string[]>();
export function memoryKeys(entry: Pick<MemoryEntry, "name" | "names" | "kind">): string[] {
  let keys = keyCache.get(entry);
  if (!keys) {
    keys = [...new Set(memoryNames(entry).map((name) => memoryKey(name, entry.kind)).filter(Boolean))];
    keyCache.set(entry, keys);
  }
  return keys;
}

// Запись целиком с таким названием: «Магнит Косметик» — не «Магнит»
export function exactMemory<T extends MemoryEntry>(raw: string, kind: MemoryKind, list: readonly T[]): T | undefined {
  const key = memoryKey(raw, kind);
  return key ? list.find((entry) => entry.kind === kind && memoryKeys(entry).includes(key)) : undefined;
}

// Записи, которые есть в тексте. Длинное название важнее короткого внутри него:
// в «Магнит Косметик» — только «Магнит Косметик»
export function matchMemories<T extends MemoryEntry>(text: string, kind: MemoryKind, list: readonly T[]): T[] {
  const found = grams(text, kind);
  const hits: { entry: T; span: Gram }[] = [];
  for (const entry of list) {
    if (entry.kind !== kind) continue;
    let best: Gram | undefined;
    for (const key of memoryKeys(entry)) {
      const span = key.length > 1 ? found.get(key) : undefined;
      if (span && (!best || span.to - span.from > best.to - best.from)) best = span;
    }
    if (best) hits.push({ entry, span: best });
  }
  const size = ({ from, to }: Gram) => to - from;
  return hits
    .filter(({ span }) => !hits.some((other) => size(other.span) > size(span) && other.span.from <= span.from && other.span.to >= span.to))
    .sort((a, b) => size(b.span) - size(a.span) || a.span.from - b.span.from)
    .map(({ entry }) => entry);
}

// Магазин или карта по названию. Карта — еще и по четырем цифрам, если банк
// пишет ее то «MIR-0001», то «*0001», а счет с такими цифрами один
export function findMemory<T extends MemoryEntry>(raw: string, kind: MemoryKind, list: readonly T[]): T | undefined {
  const found = exactMemory(raw, kind, list) ?? matchMemories(raw, kind, list)[0];
  if (found || kind !== "account") return found;
  const key = memoryKey(raw, kind);
  const tail = /\d{4}$/.exec(key)?.[0];
  if (!tail) return undefined;
  const digits = (text: string) => /^\d+$/.test(text);
  const near = list.filter(
    (entry) => entry.kind === "account" && memoryKeys(entry).some((other) => other.endsWith(tail) && (digits(other) || digits(key))),
  );
  return new Set(near.map((entry) => entry.itemId)).size === 1 ? near[0] : undefined;
}

// Карта или счет в SMS: «MIR-0001», «СЧЕТ4321», «*1234». Не сумма и не дата
const CARD = new RegExp(
  `(?<![\\p{L}\\d])(?:(?:mir|мир|visa|mc|mastercard|maestro|ecmc|сч[е\\u0451]т|счет|сч)[\\s*•·.№x-]{0,4}|(?:карт\\p{L}*|card)\\s?[*•·x№.-]{0,4}\\s?|[*•·]{1,4}\\s?)\\d{4}(?!\\d|[.,]\\d|\\s?${CURRENCY})`,
  "iu",
);
export function cardIn(text: string): string | null {
  const found = CARD.exec(text)?.[0].trim();
  if (!found) return null;
  // «Карта *1234» и «**1234» — «*1234»: слово «карта» не название
  const tail = found.slice(-4);
  return /^(?:карт|card|[*•·])/iu.test(found) ? `*${tail}` : found;
}

export const cleanMemoryName = (raw: string): string => raw.trim().replace(/\s+/g, " ").slice(0, MEMORY_NAME_MAX).trim();

// Что изменить, чтобы записать entry: сама запись без повторов и другие
// записи без ее названий. У магазина одна статья, у карты один счет
export function saveMemory<T extends MemoryEntry>(list: readonly T[], entry: T): { save: T[]; forget: string[] } {
  const name = cleanMemoryName(entry.name);
  // Название и то, как пишет банк, могут совпасть: «так пишет банк» остается
  const seen = new Set<string>();
  const names = entry.names
    .map(cleanMemoryName)
    .filter((raw) => {
      const key = memoryKey(raw, entry.kind);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MEMORY_NAMES_MAX);
  const next = { ...entry, name, names };
  const keys = new Set(memoryKeys(next));
  const save: T[] = [next];
  const forget: string[] = [];
  for (const other of list) {
    if (other.id === entry.id || other.kind !== entry.kind || !memoryKeys(other).some((key) => keys.has(key))) continue;
    const rest = other.names.filter((raw) => !keys.has(memoryKey(raw, other.kind)));
    const own = !keys.has(memoryKey(other.name, other.kind));
    if (own || rest.length) save.push({ ...other, name: own ? other.name : rest[0]!, names: rest });
    else forget.push(other.id);
  }
  return { save, forget };
}

// Записать ответ человека: та же запись меняет статью, новая — добавляется
export function learnMemory<T extends MemoryEntry>(
  list: readonly T[],
  answer: { kind: MemoryKind; name: string; itemId: string | null; ask?: boolean; manual?: boolean },
  create: (entry: MemoryEntry) => T,
): T | null {
  const name = cleanMemoryName(answer.name);
  if (!memoryKey(name, answer.kind)) return null;
  const known = exactMemory(name, answer.kind, list);
  if (known) return { ...known, itemId: answer.itemId, ask: answer.ask ?? false };
  return create({
    id: "",
    kind: answer.kind,
    name,
    names: [name],
    itemId: answer.itemId,
    ask: answer.ask ?? false,
    manual: answer.manual ?? false,
  });
}
