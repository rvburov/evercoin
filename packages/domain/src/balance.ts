import { convert, NO_RATES, type Rates } from "./rates.js";

// Остатки, суммы статей и итоги периода по операциям. Доход — источник →
// счет, расход — счет → расход, перевод — счет → свой счет.
export type ItemKind = "income" | "account" | "expense";

export interface LedgerItem {
  id: string;
  kind: ItemKind;
  // Остаток счета до первой операции
  opening: number;
  // Счет учитывается в общем балансе
  included: boolean;
  archived?: boolean;
  // Только у счета; нет — рубль
  currency?: string;
}

export interface LedgerEntry {
  sourceId: string;
  targetId: string;
  amount: number;
  // Перевод между валютами: сколько зачислено в валюте счета-получателя
  targetAmount?: number;
  date: string;
}

export const DEFAULT_CURRENCY = "RUB";
export const currencyOf = (item?: Pick<LedgerItem, "currency">) => item?.currency ?? DEFAULT_CURRENCY;

// Сколько пришло на счет: у перевода между валютами — targetAmount
export const credited = (entry: LedgerEntry) => entry.targetAmount ?? entry.amount;

export const entriesBetween = <T extends LedgerEntry>(entries: readonly T[], [start, end]: [string, string]) =>
  entries.filter((entry) => entry.date >= start && entry.date <= end);

// Сколько пришло в статью (расход, а у счета — без списаний)
export const itemTotal = (id: string, entries: readonly LedgerEntry[]) =>
  entries.reduce((total, entry) => total + (entry.targetId === id ? entry.amount : 0), 0);

export function accountBalance(item: Pick<LedgerItem, "id" | "opening">, entries: readonly LedgerEntry[]): number {
  return entries.reduce(
    (total, entry) => total + (entry.targetId === item.id ? credited(entry) : 0) - (entry.sourceId === item.id ? entry.amount : 0),
    item.opening,
  );
}

// Валюта операции — валюта ее счета: у дохода счет-получатель, у расхода
// и перевода — счет-источник
export function entryCurrency(byId: ReadonlyMap<string, LedgerItem>, entry: LedgerEntry): string {
  const source = byId.get(entry.sourceId);
  return currencyOf(source?.kind === "account" ? source : byId.get(entry.targetId));
}

// Сумма операции в валюте currency: своя валюта — как есть, другая —
// по курсу дня операции. Курса нет — undefined, в итоги она не идет
export function amountIn(
  byId: ReadonlyMap<string, LedgerItem>,
  entry: LedgerEntry,
  currency: string,
  rates: Rates = NO_RATES,
): number | undefined {
  return convert(entry.amount, entryCurrency(byId, entry), currency, rates, entry.date);
}

// Доходы и расходы, которые идут в итоги валюты currency: ее собственные
// и другие валюты, если есть курс. Переводы остаются — на доходы
// и расходы они не влияют
export function entriesIn<T extends LedgerEntry>(
  items: readonly LedgerItem[],
  entries: readonly T[],
  currency: string,
  rates: Rates = NO_RATES,
): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return entries.filter((entry) => {
    const source = byId.get(entry.sourceId);
    const target = byId.get(entry.targetId);
    if (source?.kind === "account" && target?.kind === "account") return true;
    return amountIn(byId, entry, currency, rates) !== undefined;
  });
}

// Доход и расход в валюте currency: другие валюты — по курсу дня операции.
// Без курсов — только операции этой валюты
export function totals(items: readonly LedgerItem[], entries: readonly LedgerEntry[], currency: string, rates: Rates = NO_RATES) {
  const byId = new Map(items.map((item) => [item.id, item]));
  let income = 0;
  let expense = 0;
  for (const entry of entries) {
    const source = byId.get(entry.sourceId)?.kind;
    const target = byId.get(entry.targetId)?.kind;
    if (source !== "income" && target !== "expense") continue;
    const value = amountIn(byId, entry, currency, rates);
    if (value === undefined) continue;
    if (source === "income") income += value;
    if (target === "expense") expense += value;
  }
  return { income, expense };
}

// Сколько пришло в статью в валюте currency (расход, а у счета — без
// списаний); доход статьи-источника — по sourceId
export function itemTotalIn(
  items: readonly LedgerItem[],
  id: string,
  entries: readonly LedgerEntry[],
  currency: string,
  rates: Rates = NO_RATES,
): number {
  const byId = new Map(items.map((item) => [item.id, item]));
  const side = byId.get(id)?.kind === "income" ? "sourceId" : "targetId";
  let total = 0;
  for (const entry of entries) if (entry[side] === id) total += amountIn(byId, entry, currency, rates) ?? 0;
  return total;
}

// Общий баланс в валюте currency на конец дня date (без даты — сейчас):
// счета, включенные в баланс, кредит — минусом. Счет в другой валюте —
// по курсу этого дня; без курсов — только счета этой валюты. Архивный счет
// тоже считается: в архив уходит только пустой счет, а в прошлых периодах
// деньги на нем были
export function totalBalance(
  items: readonly LedgerItem[],
  entries: readonly LedgerEntry[],
  currency: string,
  date?: string,
  rates: Rates = NO_RATES,
): number {
  const upTo = date ? entries.filter((entry) => entry.date <= date) : entries;
  let total = 0;
  for (const item of items) {
    if (item.kind !== "account" || !item.included) continue;
    total += convert(accountBalance(item, upTo), currencyOf(item), currency, rates, date) ?? 0;
  }
  return total;
}
