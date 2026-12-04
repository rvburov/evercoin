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
  // Только у счета: тип; loan — кредиты и займы, их минус — долг
  accountType?: string;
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

// Доходы и расходы одной валюты: в итоги и планы идут только они.
// Переводы остаются — на доходы и расходы они не влияют
export function entriesIn<T extends LedgerEntry>(items: readonly LedgerItem[], entries: readonly T[], currency: string): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return entries.filter((entry) => {
    const source = byId.get(entry.sourceId);
    const target = byId.get(entry.targetId);
    if (source?.kind === "account" && target?.kind === "account") return true;
    return entryCurrency(byId, entry) === currency;
  });
}

// Доход и расход по операциям в одной валюте
export function totals(items: readonly LedgerItem[], entries: readonly LedgerEntry[], currency: string) {
  const byId = new Map(items.map((item) => [item.id, item]));
  let income = 0;
  let expense = 0;
  for (const entry of entriesIn(items, entries, currency)) {
    if (byId.get(entry.sourceId)?.kind === "income") income += entry.amount;
    if (byId.get(entry.targetId)?.kind === "expense") expense += entry.amount;
  }
  return { income, expense };
}

// Остаток на счетах одной валюты, включенных в общий баланс; с датой —
// на конец этого дня
// Долг по кредитам и займам одной валюты на конец дня date: минус на счете —
// сколько должны, плюс (переплата по кредитке) долгом не считается. Входит
// и счет вне общего баланса: долг есть, даже если его не вычитают из баланса
export function totalDebt(items: readonly LedgerItem[], entries: readonly LedgerEntry[], currency: string, date?: string): number {
  const upTo = date ? entries.filter((entry) => entry.date <= date) : entries;
  return items
    .filter(
      (item) => item.kind === "account" && item.accountType === "loan" && !item.archived && currencyOf(item) === currency,
    )
    .reduce((total, item) => total + Math.max(-accountBalance(item, upTo), 0), 0);
}

export function totalBalance(items: readonly LedgerItem[], entries: readonly LedgerEntry[], currency: string, date?: string): number {
  const upTo = date ? entries.filter((entry) => entry.date <= date) : entries;
  return items
    .filter((item) => item.kind === "account" && item.included && !item.archived && currencyOf(item) === currency)
    .reduce((total, item) => total + accountBalance(item, upTo), 0);
}
