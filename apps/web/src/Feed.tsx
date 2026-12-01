import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { CalendarDays, Search, X } from "lucide-react";
import {
  accountBalance,
  colorCss,
  compactMoney,
  credited,
  currencyOf,
  dateLabel,
  entriesBetween,
  entriesIn,
  entryCurrency,
  money,
  otherCurrencies,
  otherCurrenciesText,
  type Entry,
  type FinanceItem,
  type FinanceState,
} from "./data";
import { Icon } from "./ui";
import { PeriodPlate, PeriodSheet, type SheetKind } from "./PeriodPlate";
import { spanRange, type Span } from "./period";
import "./feed.css";

// Лента: операции по дням за период плашки, поиск и фильтр.
// Статистика — отдельный экран Stats.tsx.
interface FeedProps {
  state: FinanceState;
  // Период общий с главной и статистикой.
  span: Span;
  filterId: string | null;
  onFilter: (id: string | null) => void;
  onSpan: (span: Span) => void;
  onSelectEntry: (entry: Entry) => void;
}

// Один знак минуса во всей ленте: «−1 223к ₽», «−370 ₽», «+25 000 ₽».
const minus = (text: string) => text.replace("-", "−");
function signed(value: number, currency?: string): string {
  return (value < 0 ? "−" : value > 0 ? "+" : "") + money(Math.abs(value), currency);
}
function operationsWord(count: number): string {
  const last = count % 10;
  const lastTwo = count % 100;
  if (last === 1 && lastTwo !== 11) return "операция";
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14))
    return "операции";
  return "операций";
}
export default function Feed({
  state,
  span,
  filterId,
  onFilter,
  onSpan,
  onSelectEntry,
}: FeedProps) {
  const selectedItem = state.items.find((item) => item.id === filterId);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Лента: окна периода и фильтры поиска.
  const [sheet, setSheet] = useState<SheetKind>("none");
  const [typeFilter, setTypeFilter] = useState<"all" | "expense" | "income">(
    "all",
  );
  const [amountFrom, setAmountFrom] = useState("");
  const [amountTo, setAmountTo] = useState("");
  const [allCategories, setAllCategories] = useState(false);
  const itemsById = useMemo(
    () => new Map(state.items.map((item) => [item.id, item])),
    [state.items],
  );

  useEffect(() => {
    if (!filtersOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFiltersOpen(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [filtersOpen]);

  const filteredEntries = state.entries.filter(
    (entry) =>
      !filterId || entry.sourceId === filterId || entry.targetId === filterId,
  );
  const range = spanRange(span);
  const periodEntries = entriesBetween(filteredEntries, range);
  const isIncome = (entry: Entry) =>
    itemsById.get(entry.sourceId)?.kind === "income";
  const isExpense = (entry: Entry) =>
    itemsById.get(entry.targetId)?.kind === "expense";
  // Итоги — в валюте выбранного счета, без него — в основной.
  // Остальные валюты — строкой «Без пересчета»
  const currency =
    selectedItem?.kind === "account" ? currencyOf(selectedItem) : state.preferences.currency;
  const sumIncome = (entries: Entry[]) =>
    entriesIn(state, entries, currency)
      .filter(isIncome)
      .reduce((value, entry) => value + entry.amount, 0);
  const sumExpense = (entries: Entry[]) =>
    entriesIn(state, entries, currency)
      .filter(isExpense)
      .reduce((value, entry) => value + entry.amount, 0);
  const otherText = (entries: Entry[], date?: string) =>
    selectedItem?.kind === "account"
      ? ""
      : otherCurrenciesText(otherCurrencies(state, entries, date), date !== undefined);
  const totalIncome = sumIncome(periodEntries);
  const totalExpense = sumExpense(periodEntries);
  // Поиск по всей информации операции: категория, счет, заметка, метки,
  // сумма (с пробелами и без), дата и тип.
  const searchText = (entry: Entry) =>
    [
      itemsById.get(entry.sourceId)?.name,
      itemsById.get(entry.targetId)?.name,
      entry.note,
      ...entry.tags,
      money(entry.amount, entryCurrency(itemsById, entry)),
      String(entry.amount / 100),
      dateLabel(entry.date),
      isIncome(entry) ? "доход" : isExpense(entry) ? "расход" : "",
    ]
      .join(" ")
      .toLowerCase();
  const matchesQuery = (entry: Entry) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    const text = searchText(entry);
    return (
      text.includes(needle) ||
      text.replace(/\s/g, "").includes(needle.replace(/\s/g, ""))
    );
  };
  const amountMin =
    Number(amountFrom.replace(/\s/g, "").replace(",", ".")) * 100 || 0;
  const amountMax =
    Number(amountTo.replace(/\s/g, "").replace(",", ".")) * 100 || Infinity;
  const matchesSearch = (entry: Entry) =>
    (typeFilter === "all" ||
      (typeFilter === "income" ? isIncome(entry) : isExpense(entry))) &&
    entry.amount >= amountMin &&
    entry.amount <= amountMax;
  const visibleEntries = periodEntries
    .filter((entry) => matchesQuery(entry) && matchesSearch(entry))
    .sort((left, right) => right.date.localeCompare(left.date));
  const dates = [...new Set(visibleEntries.map((entry) => entry.date))];
  const accountItems =
    selectedItem?.kind === "account"
      ? [selectedItem]
      : state.items.filter(
          (item) =>
            item.kind === "account" && item.included && currencyOf(item) === currency,
        );
  function balanceAt(date: string): number {
    const entries = state.entries.filter((entry) => entry.date <= date);
    return accountItems.reduce(
      (value, item) => value + accountBalance(item, entries),
      0,
    );
  }
  function clearFilter() {
    onFilter(null);
    setFiltersOpen(false);
    setQuery("");
  }
  function dailyChange(entries: Entry[]): number {
    if (selectedItem?.kind === "account") {
      return entries.reduce(
        (value, entry) =>
          value +
          (entry.targetId === selectedItem.id ? credited(entry) : 0) -
          (entry.sourceId === selectedItem.id ? entry.amount : 0),
        0,
      );
    }
    return sumIncome(entries) - sumExpense(entries);
  }
  // ----- Панель поиска: тип, категория, счет, сумма -----
  const needle = query.trim().toLowerCase();
  const searchRows = (kind: FinanceItem["kind"]) =>
    state.items
      .filter(
        (item) =>
          item.kind === kind &&
          !item.archived &&
          item.name.toLowerCase().includes(needle),
      )
      .map((item) => ({
        item,
        count: periodEntries.filter(
          (entry) => entry.sourceId === item.id || entry.targetId === item.id,
        ).length,
      }))
      .sort((left, right) => right.count - left.count);
  function searchChip({ item }: { item: FinanceItem }) {
    return (
      <button
        key={item.id}
        className={`feed-search-chip ${item.id === filterId ? "is-on" : ""}`}
        style={{ "--chip": colorCss(item.color) } as CSSProperties}
        aria-pressed={item.id === filterId}
        onClick={() => onFilter(item.id === filterId ? null : item.id)}
      >
        <i aria-hidden="true" />
        {item.name}
      </button>
    );
  }
  function renderSearchPanel() {
    const categories = searchRows("expense");
    const accounts = searchRows("account");
    const shown = allCategories
      ? categories
      : categories.filter((row) => row.count > 0).slice(0, 8);
    const hidden = categories.length - shown.length;
    const found = visibleEntries.length;
    return (
      <div className="feed-search" role="dialog" aria-label="Поиск и фильтр">
        <p className="feed-search-label">Тип</p>
        <div className="feed-search-types" role="radiogroup" aria-label="Тип">
          {(
            [
              ["all", "Все"],
              ["expense", "Расходы"],
              ["income", "Доходы"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="radio"
              aria-checked={typeFilter === id}
              className={typeFilter === id ? "is-on" : ""}
              onClick={() => setTypeFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="feed-search-label">Категория</p>
        <div className="feed-search-chips">
          {shown.map(searchChip)}
          {hidden > 0 && (
            <button
              className="feed-search-chip is-more"
              onClick={() => setAllCategories(true)}
            >
              Еще {hidden}
            </button>
          )}
          {!categories.length && (
            <span className="feed-search-empty">Нет таких категорий</span>
          )}
        </div>
        {accounts.length > 0 && (
          <>
            <p className="feed-search-label">Счет</p>
            <div className="feed-search-chips">{accounts.map(searchChip)}</div>
          </>
        )}
        <p className="feed-search-label">Сумма, ₽</p>
        <div className="feed-search-amounts">
          <input
            id="amount-from"
            aria-label="Сумма от"
            inputMode="decimal"
            placeholder="от"
            value={amountFrom}
            onChange={(event) => setAmountFrom(event.target.value)}
          />
          <span aria-hidden="true">–</span>
          <input
            id="amount-to"
            aria-label="Сумма до"
            inputMode="decimal"
            placeholder="до"
            value={amountTo}
            onChange={(event) => setAmountTo(event.target.value)}
          />
        </div>
        <div className="feed-search-actions">
          <button
            className="feed-search-reset"
            onClick={() => {
              setTypeFilter("all");
              setAmountFrom("");
              setAmountTo("");
              setQuery("");
              setAllCategories(false);
              onFilter(null);
            }}
          >
            Сбросить
          </button>
          <button
            className="feed-search-apply"
            onClick={() => setFiltersOpen(false)}
          >
            Показать {found} {operationsWord(found)}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="feed-screen view-feed">
      <PeriodPlate
        span={span}
        onSpan={onSpan}
        balance={balanceAt(range[1])}
        income={totalIncome}
        expense={totalExpense}
        currency={currency}
        other={otherText(periodEntries, range[1])}
        onStep={() => setSheet("step")}
      />
      <header className="feed-header">
        <div className="feed-filter-box">
          <Search size={16} className="feed-search-icon" aria-hidden="true" />
          {selectedItem && (
            <button
              className="feed-filter-chip"
              style={{ "--chip": colorCss(selectedItem.color) } as CSSProperties}
              onClick={() => setFiltersOpen(true)}
            >
              <span className="feed-chip-dot" aria-hidden="true">
                <Icon name={selectedItem.icon} size={12} />
              </span>
              <span className="feed-chip-name">{selectedItem.name}</span>
              <X
                size={14}
                aria-label="Убрать фильтр"
                onClick={(event) => {
                  event.stopPropagation();
                  clearFilter();
                }}
              />
            </button>
          )}
          <input
            aria-label="Поиск и фильтр"
            placeholder={selectedItem ? "" : "Поиск и фильтр"}
            value={query}
            onFocus={() => setFiltersOpen(true)}
            onChange={(event) => {
              setQuery(event.target.value);
              setFiltersOpen(true);
            }}
          />
          {query && (
            <button
              className="feed-clear"
              aria-label="Очистить поиск"
              onClick={() => setQuery("")}
            >
              <X size={12} />
            </button>
          )}
        </div>
        <button
          className="icon-button"
          aria-label="Выбрать период"
          onClick={() => setSheet("period")}
        >
          <CalendarDays size={28} />
        </button>
        {filtersOpen && renderSearchPanel()}
      </header>
      {filtersOpen && (
        <div
          className="feed-search-dim"
          onClick={() => setFiltersOpen(false)}
        />
      )}
      {dates.map((date) => {
        const dayEntries = visibleEntries.filter(
          (entry) => entry.date === date,
        );
        const net = dailyChange(dayEntries);
        const dayIncome = sumIncome(dayEntries);
        const dayExpense = sumExpense(dayEntries);
        const dayOther = otherText(dayEntries);
        return (
          <section className="feed-day" key={date}>
            <h2>{dateLabel(date)}</h2>
            {dayEntries.map((entry) => {
              const source = itemsById.get(entry.sourceId)!;
              const target = itemsById.get(entry.targetId)!;
              const positive =
                isIncome(entry) ||
                (selectedItem?.kind === "account" &&
                  entry.targetId === selectedItem.id);
              const negative =
                isExpense(entry) ||
                (selectedItem?.kind === "account" &&
                  entry.sourceId === selectedItem.id);
              // Крупно — на что или откуда деньги, мелко — счет.
              const main = isIncome(entry) ? source : target;
              const via = isIncome(entry) ? target : source;
              // Сумма в валюте счета. Перевод между валютами: крупно — сколько
              // пришло, мелко — сколько списано; по счету-источнику — наоборот
              const sourceCurrency = currencyOf(source);
              const cross = entry.targetAmount !== undefined && target.kind === "account";
              const fromSource = cross && selectedItem?.id === source.id;
              const shown = cross && !fromSource
                ? money(credited(entry), currencyOf(target))
                : money(entry.amount, entryCurrency(itemsById, entry));
              const second = cross
                ? fromSource
                  ? `зачислено ${money(credited(entry), currencyOf(target))}`
                  : `списано ${money(entry.amount, sourceCurrency)}`
                : "";
              const meta = [
                second,
                ...entry.tags.map((value) => "#" + value),
                entry.note,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <button
                  key={entry.id}
                  className="feed-operation"
                  onClick={() => onSelectEntry(entry)}
                >
                  <span
                    className={`feed-op-icon is-${main.kind}`}
                    aria-hidden="true"
                  >
                    <Icon name={main.icon} size={20} />
                  </span>
                  <div className="feed-operation-names">
                    <strong>{main.name}</strong>
                    <small>{via.name}</small>
                  </div>
                  <div className="feed-operation-values">
                    <strong
                      className={
                        positive
                          ? "income-text"
                          : negative
                            ? "expense-text"
                            : ""
                      }
                    >
                      {positive ? "+" : negative ? "−" : ""}
                      {shown}
                    </strong>
                    {meta && <small>{meta}</small>}
                  </div>
                </button>
              );
            })}
            <div className="feed-day-total">
              <span>
                <small>Баланс</small>
                <b className="balance-text">
                  {minus(compactMoney(balanceAt(date), currency))}
                </b>
              </span>
              <span>
                <small>Доход</small>
                <b className={dayIncome ? "income-text" : "zero-text"}>
                  {signed(dayIncome, currency)}
                </b>
              </span>
              <span>
                <small>Расход</small>
                <b className={dayExpense ? "expense-text" : "zero-text"}>
                  {signed(-dayExpense, currency)}
                </b>
              </span>
              <span>
                <small>Итог дня</small>
                <b
                  className={
                    net > 0
                      ? "income-text"
                      : net < 0
                        ? "expense-text"
                        : "zero-text"
                  }
                >
                  {signed(net, currency)}
                </b>
              </span>
              {dayOther && <small className="feed-day-other">Без пересчета: {dayOther}</small>}
            </div>
          </section>
        );
      })}
      {!visibleEntries.length && (
        <p className="feed-empty">За этот период операций нет</p>
      )}
      {sheet !== "none" && (
        <PeriodSheet
          kind={sheet}
          span={span}
          onSpan={onSpan}
          onKind={setSheet}
        />
      )}
    </div>
  );
}
