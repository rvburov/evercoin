import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { CalendarDays, Search, Trash2, X } from "lucide-react";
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
import { t } from "./i18n";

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
  // Свайп влево и корзина: удалить без окна операции
  onDeleteEntry: (entry: Entry) => void;
}

// Один знак минуса во всей ленте: «−1 223к ₽», «−370 ₽», «+25 000 ₽».
const minus = (text: string) => text.replace("-", "−");
function signed(value: number, currency?: string): string {
  return (value < 0 ? "−" : value > 0 ? "+" : "") + money(Math.abs(value), currency);
}
export default function Feed({
  state,
  span,
  filterId,
  onFilter,
  onSpan,
  onSelectEntry,
  onDeleteEntry,
}: FeedProps) {
  // Строка, у которой открыта корзина; открыта всегда одна
  const [openRow, setOpenRow] = useState<string | null>(null);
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
      isIncome(entry) ? t("feed.searchIncome") : isExpense(entry) ? t("feed.searchExpense") : "",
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
      <div className="feed-search" role="dialog" aria-label={t("feed.searchAndFilter")}>
        <p className="feed-search-label">{t("feed.type")}</p>
        <div className="feed-search-types" role="radiogroup" aria-label={t("feed.type")}>
          {(
            [
              ["all", t("feed.typeAll")],
              ["expense", t("home.expenses")],
              ["income", t("home.incomes")],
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
        <p className="feed-search-label">{t("feed.category")}</p>
        <div className="feed-search-chips">
          {shown.map(searchChip)}
          {hidden > 0 && (
            <button
              className="feed-search-chip is-more"
              onClick={() => setAllCategories(true)}
            >
              {t("feed.more", { count: hidden })}
            </button>
          )}
          {!categories.length && (
            <span className="feed-search-empty">{t("feed.noCategories")}</span>
          )}
        </div>
        {accounts.length > 0 && (
          <>
            <p className="feed-search-label">{t("feed.account")}</p>
            <div className="feed-search-chips">{accounts.map(searchChip)}</div>
          </>
        )}
        <p className="feed-search-label">{t("feed.amount")}</p>
        <div className="feed-search-amounts">
          <input
            id="amount-from"
            aria-label={t("feed.amountFrom")}
            inputMode="decimal"
            placeholder={t("feed.from")}
            value={amountFrom}
            onChange={(event) => setAmountFrom(event.target.value)}
          />
          <span aria-hidden="true">–</span>
          <input
            id="amount-to"
            aria-label={t("feed.amountTo")}
            inputMode="decimal"
            placeholder={t("feed.to")}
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
            {t("common.reset")}
          </button>
          <button
            className="feed-search-apply"
            onClick={() => setFiltersOpen(false)}
          >
            {t("feed.show", { count: found })}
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
                aria-label={t("feed.removeFilter")}
                onClick={(event) => {
                  event.stopPropagation();
                  clearFilter();
                }}
              />
            </button>
          )}
          <input
            aria-label={t("feed.searchAndFilter")}
            placeholder={selectedItem ? "" : t("feed.searchAndFilter")}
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
              aria-label={t("feed.clearSearch")}
              onClick={() => setQuery("")}
            >
              <X size={12} />
            </button>
          )}
        </div>
        <button
          className="icon-button"
          aria-label={t("feed.choosePeriod")}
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
                  ? t("feed.credited", { sum: money(credited(entry), currencyOf(target)) })
                  : t("feed.debited", { sum: money(entry.amount, sourceCurrency) })
                : "";
              const meta = [
                second,
                ...entry.tags.map((value) => "#" + value),
                entry.note,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <SwipeRow
                  key={entry.id}
                  open={openRow === entry.id}
                  onOpen={(open) => setOpenRow(open ? entry.id : null)}
                  onDelete={() => {
                    setOpenRow(null);
                    onDeleteEntry(entry);
                  }}
                  onSelect={() => {
                    // Нажатие при открытой корзине у другой строки ее закрывает
                    if (openRow) setOpenRow(null);
                    else onSelectEntry(entry);
                  }}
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
                </SwipeRow>
              );
            })}
            <div className="feed-day-total">
              <span>
                <small>{t("plate.balance")}</small>
                <b className="balance-text">
                  {minus(compactMoney(balanceAt(date), currency))}
                </b>
              </span>
              <span>
                <small>{t("plate.income")}</small>
                <b className={dayIncome ? "income-text" : "zero-text"}>
                  {signed(dayIncome, currency)}
                </b>
              </span>
              <span>
                <small>{t("plate.expense")}</small>
                <b className={dayExpense ? "expense-text" : "zero-text"}>
                  {signed(-dayExpense, currency)}
                </b>
              </span>
              <span>
                <small>{t("feed.dayTotal")}</small>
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
              {dayOther && <small className="feed-day-other">{t("plate.other", { text: dayOther })}</small>}
            </div>
          </section>
        );
      })}
      {!visibleEntries.length && (
        <p className="feed-empty">{t("feed.empty")}</p>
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

// Строка ленты: свайп влево открывает красную корзину, долгий свайп
// удаляет сразу. Вертикальную прокрутку ведет браузер (pan-y)
const REVEAL = 76;
function SwipeRow({
  open,
  onOpen,
  onDelete,
  onSelect,
  children,
}: {
  open: boolean;
  onOpen: (open: boolean) => void;
  onDelete: () => void;
  onSelect: () => void;
  children: ReactNode;
}) {
  const rowRef = useRef<HTMLButtonElement>(null);
  const gesture = useRef<{ x: number; y: number; base: number; swiping: boolean } | null>(null);
  const current = useRef(0);
  const swiped = useRef(false);
  const [offset, setOffset] = useState<number | null>(null);
  const shown = offset ?? (open ? -REVEAL : 0);
  function down(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    gesture.current = { x: event.clientX, y: event.clientY, base: open ? -REVEAL : 0, swiping: false };
    swiped.current = false;
  }
  function move(event: ReactPointerEvent<HTMLButtonElement>) {
    const state = gesture.current;
    if (!state) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if (!state.swiping) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      // Повели вверх или вниз — это прокрутка ленты
      if (Math.abs(dy) >= Math.abs(dx)) {
        gesture.current = null;
        return;
      }
      state.swiping = true;
      swiped.current = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    const width = rowRef.current?.offsetWidth ?? 360;
    current.current = Math.max(-width, Math.min(0, state.base + dx));
    setOffset(current.current);
  }
  function up() {
    const state = gesture.current;
    gesture.current = null;
    if (!state?.swiping) return;
    const width = rowRef.current?.offsetWidth ?? 360;
    const value = current.current;
    setOffset(null);
    if (value < -width * 0.55) onDelete();
    else onOpen(value < -REVEAL / 2);
  }
  return (
    <div className={`feed-swipe ${offset !== null ? "is-moving" : ""}`}>
      {shown < 0 && (
        <div className="feed-swipe-back">
          <button
            type="button"
            className="feed-swipe-delete"
            style={{ width: Math.max(REVEAL, -shown) }}
            aria-label={t("feed.deleteOperation")}
            tabIndex={open ? 0 : -1}
            onClick={onDelete}
          >
            <Trash2 size={22} />
          </button>
        </div>
      )}
      <button
        ref={rowRef}
        className="feed-operation"
        style={{ transform: shown ? `translateX(${shown}px)` : undefined }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => {
          gesture.current = null;
          setOffset(null);
        }}
        onClick={() => {
          if (swiped.current) {
            swiped.current = false;
            return;
          }
          if (open) onOpen(false);
          else onSelect();
        }}
      >
        {children}
      </button>
    </div>
  );
}
