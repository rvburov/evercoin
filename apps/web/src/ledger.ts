// Остатки быстро. Один проход по операциям строит для каждого счета ряд
// «день → остаток на его конец», остаток на дату — двоичный поиск по ряду.
// Раньше каждый остаток заново перебирал все операции: лента за год
// с тысячами операций и десятками счетов считала секунды.
// Расчет тот же, что accountBalance и totalBalance в packages/domain:
// ledger.test.ts сверяет их на случайных книгах. Индекс строится один раз
// на массив операций и строк (FinanceState меняет массив при любой правке).
import { credited, currencyOf, type LedgerEntry, type LedgerItem } from "@evercoin/domain";

interface Line {
  // Дни с операциями по возрастанию и остаток на конец каждого
  dates: string[];
  sums: number[];
  // Остаток до первой операции
  base: number;
}

function lineOf(deltas: Map<string, number> | undefined, base: number): Line {
  const dates = deltas ? [...deltas.keys()].sort() : [];
  const sums = new Array<number>(dates.length);
  let total = base;
  dates.forEach((date, index) => {
    total += deltas!.get(date)!;
    sums[index] = total;
  });
  return { dates, sums, base };
}

// Остаток на конец дня date; без даты — после всех операций
function valueAt(line: Line, date?: string): number {
  if (date === undefined) return line.sums.length ? line.sums[line.sums.length - 1]! : line.base;
  let low = 0;
  let high = line.dates.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (line.dates[middle]! <= date) low = middle + 1;
    else high = middle;
  }
  return low ? line.sums[low - 1]! : line.base;
}

export class Ledger {
  // Движение по дням: id строки → день → сумма за день
  private readonly deltas = new Map<string, Map<string, number>>();
  private readonly lines = new Map<string, Line>();
  private readonly totals = new Map<string, Line>();
  private readonly byId: Map<string, LedgerItem>;

  constructor(
    private readonly items: readonly LedgerItem[],
    entries: readonly LedgerEntry[],
  ) {
    this.byId = new Map(items.map((item) => [item.id, item]));
    const add = (id: string, date: string, value: number) => {
      let days = this.deltas.get(id);
      if (!days) this.deltas.set(id, (days = new Map()));
      days.set(date, (days.get(date) ?? 0) + value);
    };
    for (const entry of entries) {
      add(entry.targetId, entry.date, credited(entry));
      add(entry.sourceId, entry.date, -entry.amount);
    }
  }

  // Остаток счета на конец дня; как accountBalance по операциям до этой даты
  balance(id: string, date?: string): number {
    let line = this.lines.get(id);
    if (!line) this.lines.set(id, (line = lineOf(this.deltas.get(id), this.byId.get(id)?.opening ?? 0)));
    return valueAt(line, date);
  }

  // Общий баланс одной валюты на конец дня; как totalBalance: счета,
  // включенные в баланс, и архивные тоже
  total(currency: string, date?: string): number {
    let line = this.totals.get(currency);
    if (!line) {
      const sum = new Map<string, number>();
      let base = 0;
      for (const item of this.items) {
        if (item.kind !== "account" || !item.included || currencyOf(item) !== currency) continue;
        base += item.opening;
        for (const [day, value] of this.deltas.get(item.id) ?? []) sum.set(day, (sum.get(day) ?? 0) + value);
      }
      this.totals.set(currency, (line = lineOf(sum, base)));
    }
    return valueAt(line, date);
  }
}

const cache = new WeakMap<readonly LedgerEntry[], WeakMap<readonly LedgerItem[], Ledger>>();

// Индекс для этих строк и операций: один на пару массивов
export function ledgerOf(items: readonly LedgerItem[], entries: readonly LedgerEntry[]): Ledger {
  let byItems = cache.get(entries);
  if (!byItems) cache.set(entries, (byItems = new WeakMap()));
  let ledger = byItems.get(items);
  if (!ledger) byItems.set(items, (ledger = new Ledger(items, entries)));
  return ledger;
}
