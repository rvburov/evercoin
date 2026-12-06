// Название дохода, счета или расхода. Одна проверка у экрана и помощника
// (docs/ASSISTANT.md, «Числа, даты, названия»): без лишних пробелов,
// без повтора подряд («Сбер Сбер»), до 40 знаков, счет — не как другой счет.

export const NAME_MAX = 40;

// Пробелы по краям убраны, внутри — по одному
export const cleanName = (raw: string): string => raw.trim().replace(/\s+/g, " ");

// Слова, которые повторяются подряд, — один раз: «Кредитка Сбера Кредитка
// Сбера» → «Кредитка Сбера», «А А А» → «А». null — повтора нет
export function withoutRepeats(raw: string): string | null {
  const words = cleanName(raw).split(" ");
  const same = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
  let changed = false;
  let found = true;
  while (found) {
    found = false;
    // Сначала самые длинные куски: «А Б А Б» — это «А Б» дважды
    for (let size = Math.floor(words.length / 2); size >= 1 && !found; size--)
      for (let start = 0; start + size * 2 <= words.length && !found; start++) {
        let equal = true;
        for (let index = 0; index < size && equal; index++) equal = same(words[start + index]!, words[start + size + index]!);
        if (equal) {
          words.splice(start + size, size);
          changed = found = true;
        }
      }
  }
  return changed ? words.join(" ") : null;
}

// Длинное — по последнему целому слову, которое влезает
export function shortName(raw: string, max = NAME_MAX): string {
  const name = cleanName(raw);
  if (name.length <= max) return name;
  const cut = name.slice(0, max + 1);
  const space = cut.lastIndexOf(" ");
  return (space > max / 2 ? cut.slice(0, space) : name.slice(0, max)).trimEnd();
}

export type NameIssue =
  | { issue: "empty" }
  | { issue: "repeat"; fixed: string }
  | { issue: "long"; fixed: string }
  | { issue: "taken" };

// Что не так с названием; null — можно сохранять. taken — среди others
// уже есть такое же без учета регистра (others — имена других счетов)
export function nameIssue(raw: string, others: readonly string[] = []): NameIssue | null {
  const name = cleanName(raw);
  if (!name) return { issue: "empty" };
  const fixed = withoutRepeats(name);
  if (fixed) return { issue: "repeat", fixed: shortName(fixed) };
  if (name.length > NAME_MAX) return { issue: "long", fixed: shortName(name) };
  const lower = name.toLocaleLowerCase();
  if (others.some((other) => cleanName(other).toLocaleLowerCase() === lower)) return { issue: "taken" };
  return null;
}
