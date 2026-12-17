import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { ArrowRight, CalendarDays, Search, Trash2, X } from "lucide-react";
import {
  balanceOf,
  compactMoney,
  credited,
  currencyOf,
  dateLabel,
  entriesBetween,
  entryCurrency,
  money,
  altMoney,
  amountIn,
  totalBalance,
  today,
  type Entry,
  type FinanceItem,
  type FinanceState,
} from "./data";
import { Icon } from "./ui";
import { PeriodPlate, PeriodSheet, type SheetKind } from "./PeriodPlate";
import { spanRange, type Span } from "./period";
import "./feed.css";
import { language, t } from "./i18n";
import { newSizes, useVirtual, type Sizes } from "./virtual";
import { plannedEntries } from "./plans";
import { ReminderCards, type ReminderActions } from "./PlanSheets";

// Лента: операции по дням за период плашки, поиск и фильтр.
// Статистика — отдельный экран Stats.tsx.
type TypeFilter = "all" | "expense" | "income" | "transfer";

// Что искали и где остановились. Операция открывается вместо ленты, поэтому
// лента пишет это сюда, а после операции берет обратно. Новый вход в ленту —
// новая память (App.tsx, enterFeed)
export interface FeedMemory {
  id: number;
  query: string;
  type: TypeFilter;
  from: string;
  to: string;
  // Прокрутка: верна только для того же периода
  top: number;
  range: string;
  // Высоты дней: без них место в длинной ленте угадывается неточно
  sizes: Sizes;
}
let visits = 0;
export const newFeedMemory = (): FeedMemory => ({
  id: ++visits,
  query: "",
  type: "all",
  from: "",
  to: "",
  top: 0,
  range: "",
  sizes: newSizes(),
});

interface FeedProps {
  // Память ленты; без нее (витрина) поиск живет, пока лента на экране
  memory?: FeedMemory;
  state: FinanceState;
  // Период общий с главной и статистикой.
  span: Span;
  filterId: string | null;
  onFilter: (id: string | null) => void;
  // Только операции из карточки помощника: метка «Из помощника · N»
  onlyIds?: string[] | null;
  onClearOnly?: () => void;
  onSpan: (span: Span) => void;
  onSelectEntry: (entry: Entry) => void;
  // Свайп влево и корзина: удалить без окна операции
  onDeleteEntry: (entry: Entry) => void;
  // Запланированная операция: ее окно или карточка счета
  onPlan?: (entry: Entry) => void;
  reminders?: ReminderActions;
}

// Один знак минуса во всей ленте: «−1 223к ₽», «−370 ₽», «+25 000 ₽».
const minus = (text: string) => text.replace("-", "−");
// Итоги дня — до рубля, как плашка периода
function signed(value: number, currency?: string): string {
  return (value < 0 ? "−" : value > 0 ? "+" : "") + compactMoney(Math.abs(value), currency);
}
export default function Feed({
  memory: given,
  state,
  span,
  filterId,
  onFilter,
  onlyIds,
  onClearOnly,
  onSpan,
  onSelectEntry,
  onDeleteEntry,
  onPlan,
  reminders,
}: FeedProps) {
  // Строка, у которой открыта корзина; открыта всегда одна
  const [openRow, setOpenRow] = useState<string | null>(null);
  const selectedItem = state.items.find((item) => item.id === filterId);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [memory] = useState(() => given ?? newFeedMemory());
  const [query, setQuery] = useState(memory.query);
  // Лента: окна периода и фильтры поиска.
  const [sheet, setSheet] = useState<SheetKind>("none");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>(memory.type);
  const [amountFrom, setAmountFrom] = useState(memory.from);
  const [amountTo, setAmountTo] = useState(memory.to);
  useEffect(() => {
    Object.assign(memory, { query, type: typeFilter, from: amountFrom, to: amountTo });
  }, [memory, query, typeFilter, amountFrom, amountTo]);
  // Группы меток, раскрытые целиком: «Еще N»
  const [expanded, setExpanded] = useState<FinanceItem["kind"][]>([]);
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

  const only = useMemo(() => (onlyIds ? new Set(onlyIds) : null), [onlyIds]);
  // Операций тысячи: отбор, сортировка и группы по дням считаются при смене
  // данных или условий, а не на каждое нажатие в ленте
  const filteredEntries = useMemo(
    () =>
      state.entries.filter(
        (entry) =>
          (!filterId || entry.sourceId === filterId || entry.targetId === filterId) &&
          (!only || only.has(entry.id)),
      ),
    [state.entries, filterId, only],
  );
  const range = spanRange(span);
  const [from, to] = range;
  const periodEntries = useMemo(() => entriesBetween(filteredEntries, [from, to]), [filteredEntries, from, to]);
  const isIncome = (entry: Entry) =>
    itemsById.get(entry.sourceId)?.kind === "income";
  const isExpense = (entry: Entry) =>
    itemsById.get(entry.targetId)?.kind === "expense";
  // Итоги — в валюте выбранного счета, без него — в основной. Другие
  // валюты — по курсу дня операции, без курса в итоги не входят
  const currency =
    selectedItem?.kind === "account" ? currencyOf(selectedItem) : state.preferences.currency;
  const inCurrency = (entry: Entry) => amountIn(state, itemsById, entry, currency) ?? 0;
  const sumIncome = (entries: Entry[]) =>
    entries.reduce((value, entry) => value + (isIncome(entry) ? inCurrency(entry) : 0), 0);
  const sumExpense = (entries: Entry[]) =>
    entries.reduce((value, entry) => value + (isExpense(entry) ? inCurrency(entry) : 0), 0);
  // Сумма операции в другой валюте — серым в основной по курсу ее дня
  const altOf = (entry: Entry) =>
    altMoney(state, entry.amount, entryCurrency(itemsById, entry), entry.date);
  const totalIncome = sumIncome(periodEntries);
  const totalExpense = sumExpense(periodEntries);
  // Поиск по всей информации операции: категория, счет, заметка, метки,
  // сумма (с пробелами и без), дата и тип. Текст операции собирается один
  // раз: суммы и даты форматируются долго
  const lang = language();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const texts = useMemo(() => new WeakMap<Entry, string>(), [itemsById, lang]);
  const searchText = (entry: Entry) => {
    let text = texts.get(entry);
    if (text === undefined) {
      text = [
        itemsById.get(entry.sourceId)?.name,
        itemsById.get(entry.targetId)?.name,
        entry.note,
        ...(entry.who ? [entry.who] : []),
        ...entry.tags,
        money(entry.amount, entryCurrency(itemsById, entry)),
        String(entry.amount / 100),
        dateLabel(entry.date),
        isIncome(entry)
          ? t("feed.searchIncome")
          : isExpense(entry)
            ? t("feed.searchExpense")
            : t("feed.transfer"),
      ]
        .join(" ")
        .toLowerCase();
      texts.set(entry, text);
    }
    return text;
  };
  const needleText = query.trim().toLowerCase();
  const matchesQuery = (entry: Entry) => {
    if (!needleText) return true;
    const text = searchText(entry);
    return (
      text.includes(needleText) ||
      text.replace(/\s/g, "").includes(needleText.replace(/\s/g, ""))
    );
  };
  const amountMin =
    Number(amountFrom.replace(/\s/g, "").replace(",", ".")) * 100 || 0;
  const amountMax =
    Number(amountTo.replace(/\s/g, "").replace(",", ".")) * 100 || Infinity;
  const matchesSearch = (entry: Entry) =>
    (typeFilter === "all" ||
      (typeFilter === "income"
        ? isIncome(entry)
        : typeFilter === "expense"
          ? isExpense(entry)
          : !isIncome(entry) && !isExpense(entry))) &&
    entry.amount >= amountMin &&
    entry.amount <= amountMax;
  // Дни по убыванию даты, внутри дня — порядок книги. Сравнение строк
  // без localeCompare: даты ISO так и сортируются, а localeCompare медленный
  const visibleDays = (entries: Entry[]) => {
    const visible = entries
      .filter((entry) => matchesQuery(entry) && matchesSearch(entry))
      .sort((left, right) => (left.date < right.date ? 1 : left.date > right.date ? -1 : 0));
    const days: { date: string; entries: Entry[] }[] = [];
    for (const entry of visible) {
      const last = days[days.length - 1];
      if (last?.date === entry.date) last.entries.push(entry);
      else days.push({ date: entry.date, entries: [entry] });
    }
    return days;
  };
  const days = useMemo(() => {
    return visibleDays(periodEntries);
    // Условия поиска — в зависимостях; функции выше читают только их
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodEntries, needleText, typeFilter, amountMin, amountMax, texts]);
  // Запланированное — только с включенным «Показывать в ленте» и не в итогах
  const showPlanned = state.preferences.plannedInFeed && !only;
  const planned = useMemo(
    () =>
      showPlanned
        ? visibleDays(
            plannedEntries(state, from, to).filter(
              (entry) =>
                (!filterId || entry.sourceId === filterId || entry.targetId === filterId) &&
                itemsById.has(entry.sourceId) &&
                itemsById.has(entry.targetId),
            ),
          )
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [showPlanned, state, from, to, filterId, needleText, typeFilter, amountMin, amountMax, texts],
  );
  // Напоминания — над сегодняшним днем, без поиска и отбора
  const showReminders = reminders && !only && !filterId && !needleText && from <= today && to >= today;
  const found = useMemo(() => days.reduce((count, day) => count + day.entries.length, 0), [days]);
  // Лента рисует только дни у экрана (virtual.ts). Ключ — день и число
  // строк: у дня с другим набором операций другая высота
  const dayKeys = useMemo(() => days.map((day) => `${day.date}:${day.entries.length}`), [days]);
  const daySizes = useMemo(() => days.map((day) => day.entries.length), [days]);
  // Назад из операции — на то же место. Раньше useVirtual: он считает дни
  // у экрана уже по этой прокрутке
  const rangeKey = range.join();
  const rangeRef = useRef(rangeKey);
  rangeRef.current = rangeKey;
  useLayoutEffect(() => {
    const root = document.getElementById("root");
    if (!root) return;
    if (memory.top && memory.range === rangeRef.current) root.scrollTop = memory.top;
    return () => {
      memory.top = root.scrollTop;
      memory.range = rangeRef.current;
    };
  }, [memory]);
  const virtual = useVirtual(dayKeys, daySizes, ".feed-swipe", memory.sizes);
  // Баланс на конец дня — по индексу остатков, без перебора всех операций
  function balanceAt(date: string): number {
    return selectedItem?.kind === "account" ? balanceOf(state, selectedItem, date) : totalBalance(state, date, currency);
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
  // Все, что нужно дню ленты. День перерисовывается, только когда меняется
  // он сам или это (данные, фильтр, валюта): при прокрутке новые дни
  // добавляются, нарисованные не трогаются
  const actions = useRef({ openRow, onSelectEntry, onDeleteEntry, onPlan });
  actions.current = { openRow, onSelectEntry, onDeleteEntry, onPlan };
  const dayContext = useMemo<DayContext>(
    () => ({
      itemsById,
      selectedItem,
      currency,
      isIncome,
      isExpense,
      sumIncome,
      sumExpense,
      dailyChange,
      altOf,
      onOpen: (id) => setOpenRow(id),
      onDelete: (entry) => {
        setOpenRow(null);
        actions.current.onDeleteEntry(entry);
      },
      // Нажатие при открытой корзине у другой строки ее закрывает
      onSelect: (entry) => {
        if (actions.current.openRow) setOpenRow(null);
        else actions.current.onSelectEntry(entry);
      },
      onPlan: (entry) => actions.current.onPlan?.(entry),
    }),
    // Функции выше читают только эти значения
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [itemsById, selectedItem, currency, state],
  );
  // ----- Панель поиска: тип, категория, счет, сумма -----
  const needle = needleText;
  // Число операций статьи за период — одним проходом, только с открытой панелью
  const counts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!filtersOpen) return counts;
    for (const entry of periodEntries) {
      counts.set(entry.sourceId, (counts.get(entry.sourceId) ?? 0) + 1);
      if (entry.targetId !== entry.sourceId) counts.set(entry.targetId, (counts.get(entry.targetId) ?? 0) + 1);
    }
    return counts;
  }, [periodEntries, filtersOpen]);
  const searchRows = (kind: FinanceItem["kind"]) =>
    state.items
      .filter(
        (item) =>
          item.kind === kind &&
          !item.archived &&
          item.name.toLowerCase().includes(needle),
      )
      .map((item) => ({ item, count: counts.get(item.id) ?? 0 }))
      .sort((left, right) => right.count - left.count);
  // Точка метки — в цвете вида: расходы зеленые, доходы синие, счета желтые
  const KIND_COLOR: Record<FinanceItem["kind"], string> = {
    expense: "var(--positive)",
    income: "var(--income)",
    account: "var(--account)",
  };
  function searchChip({ item }: { item: FinanceItem }) {
    return (
      <button
        key={item.id}
        className={`feed-search-chip ${item.id === filterId ? "is-on" : ""}`}
        style={{ "--chip": KIND_COLOR[item.kind] } as CSSProperties}
        aria-pressed={item.id === filterId}
        onClick={() => onFilter(item.id === filterId ? null : item.id)}
      >
        <i aria-hidden="true" />
        {item.name}
      </button>
    );
  }
  // Группа меток: с операциями за период — сверху, до восьми, остальное «Еще N»
  function searchGroup(kind: FinanceItem["kind"], label: string) {
    const rows = searchRows(kind);
    if (!rows.length) return null;
    const open = expanded.includes(kind) || needle !== "";
    const shown = open ? rows : rows.filter((row) => row.count > 0 || row.item.id === filterId).slice(0, 8);
    const hidden = rows.length - shown.length;
    return (
      <>
        <p className="feed-search-label">{label}</p>
        <div className="feed-search-chips">
          {shown.map(searchChip)}
          {hidden > 0 && (
            <button className="feed-search-chip is-more" onClick={() => setExpanded((list) => [...list, kind])}>
              {t("feed.more", { count: hidden })}
            </button>
          )}
        </div>
      </>
    );
  }
  function renderSearchPanel() {
    // Группы по типу: у расходов — расходы и счета, у переводов — только счета
    const groups = [
      typeFilter === "all" || typeFilter === "expense" ? searchGroup("expense", t("home.expenses")) : null,
      typeFilter === "all" || typeFilter === "income" ? searchGroup("income", t("home.incomes")) : null,
      searchGroup("account", t("home.accounts")),
    ];
    return (
      <div className="feed-search" role="dialog" aria-label={t("feed.searchAndFilter")}>
        <p className="feed-search-label">{t("feed.type")}</p>
        <div className="feed-search-types" role="radiogroup" aria-label={t("feed.type")}>
          {(
            [
              ["all", t("feed.typeAll")],
              ["expense", t("home.expenses")],
              ["income", t("home.incomes")],
              ["transfer", t("feed.typeTransfer")],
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
        {groups}
        {groups.every((group) => !group) && <span className="feed-search-empty">{t("feed.noCategories")}</span>}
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
              setExpanded([]);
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
        balance={balanceAt(to)}
        income={totalIncome}
        expense={totalExpense}
        currency={currency}
        onStep={() => setSheet("step")}
      />
      <header className="feed-header">
        <div className="feed-filter-box">
          <Search size={16} className="feed-search-icon" aria-hidden="true" />
          {only && (
            <span className="feed-filter-chip is-assistant">
              <span className="feed-chip-name">{t("feed.fromAssistant", { count: filteredEntries.length })}</span>
              <button type="button" aria-label={t("feed.removeFilter")} onClick={() => onClearOnly?.()}>
                <X size={14} aria-hidden="true" />
              </button>
            </span>
          )}
          {selectedItem && (
            <button
              className="feed-filter-chip"
              style={{ "--chip": KIND_COLOR[selectedItem.kind] } as CSSProperties}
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
            placeholder={selectedItem || only ? "" : t("feed.searchAndFilter")}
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
      {showReminders && <ReminderCards state={state} {...reminders} />}
      {planned.map((day) => (
        <FeedDay key={`planned-${day.date}`} day={day} index={1} dayKey="" balance={0} openId={null} context={dayContext} planned />
      ))}
      <div className="feed-days" ref={virtual.listRef}>
      {virtual.before > 0 && <div style={{ height: virtual.before }} aria-hidden="true" />}
      {days.slice(virtual.start, virtual.end).map((day, offset) => {
        const index = virtual.start + offset;
        return (
          <FeedDay
            key={day.date}
            day={day}
            index={index}
            dayKey={dayKeys[index]!}
            balance={balanceAt(day.date)}
            openId={openRow && day.entries.some((entry) => entry.id === openRow) ? openRow : null}
            context={dayContext}
          />
        );
      })}
      {virtual.after > 0 && <div style={{ height: virtual.after }} aria-hidden="true" />}
      </div>
      {!days.length && !planned.length && (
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

interface DayContext {
  itemsById: Map<string, FinanceItem>;
  selectedItem: FinanceItem | undefined;
  currency: string;
  isIncome: (entry: Entry) => boolean;
  isExpense: (entry: Entry) => boolean;
  sumIncome: (entries: Entry[]) => number;
  sumExpense: (entries: Entry[]) => number;
  dailyChange: (entries: Entry[]) => number;
  altOf: (entry: Entry) => string | undefined;
  onOpen: (id: string | null) => void;
  onDelete: (entry: Entry) => void;
  onSelect: (entry: Entry) => void;
  onPlan: (entry: Entry) => void;
}

// День ленты: дата, операции и итоги дня. Обертка с data-key — блок,
// который меряет virtual.ts
const FeedDay = memo(function FeedDay({
  day,
  index,
  dayKey,
  balance,
  openId,
  context,
  planned = false,
}: {
  // День еще не наступил: строки бледные, вместо итогов — прочерки
  planned?: boolean;
  day: { date: string; entries: Entry[] };
  index: number;
  dayKey: string;
  // Баланс на конец дня
  balance: number;
  // Строка этого дня с открытой корзиной
  openId: string | null;
  context: DayContext;
}) {
  const { itemsById, selectedItem, currency, isIncome, isExpense } = context;
  const { date, entries: dayEntries } = day;
  const net = context.dailyChange(dayEntries);
  const dayIncome = context.sumIncome(dayEntries);
  const dayExpense = context.sumExpense(dayEntries);
  return (
    <div className="feed-day-slot" {...(planned ? {} : { "data-key": dayKey, "data-index": index })}>
      <section className={`feed-day ${planned ? "is-planned" : index ? "" : "is-first"}`}>
        <h2>{planned ? t("plans.plannedOn", { date: dateLabel(date) }) : dateLabel(date)}</h2>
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
          // Крупно — на что или откуда деньги, мелко — счет. У перевода
          // крупно «Перевод между счетами», мелко — откуда → куда
          const main = isIncome(entry) ? source : target;
          const via = isIncome(entry) ? target : source;
          const transfer = source.kind === "account" && target.kind === "account";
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
          // Заметки в строке нет: длинная занимает место. Она в самой операции,
          // поиск по ней работает
          const meta = [
            cross ? "" : context.altOf(entry),
            entry.origin === "interest" ? t("feed.interestAuto") : "",
            second,
            transfer ? "" : (entry.who ?? ""),
            ...entry.tags.map((value) => "#" + value),
          ]
            .filter(Boolean)
            .join(" · ");
          const body = (
            <>
              <span
                className={`feed-op-icon is-${main.kind}`}
                aria-hidden="true"
              >
                <Icon name={main.icon} size={20} />
              </span>
              <div className="feed-operation-names">
                <strong>{transfer ? (entry.who ?? t("feed.transfer")) : main.name}</strong>
                {transfer ? (
                  <small className="feed-route">
                    <span>{source.name}</span>
                    <ArrowRight size={12} aria-hidden="true" />
                    <span>{target.name}</span>
                  </small>
                ) : (
                  <small>{via.name}</small>
                )}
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
                {meta && <small className={cross ? "is-fx" : undefined}>{meta}</small>}
              </div>
            </>
          );
          if (planned)
            return (
              <button type="button" className="feed-operation" key={entry.id} onClick={() => context.onPlan(entry)}>
                {body}
              </button>
            );
          return (
            <SwipeRow
              key={entry.id}
              open={openId === entry.id}
              confirm={Boolean(entry.repeat)}
              onOpen={(open) => context.onOpen(open ? entry.id : null)}
              onDelete={() => context.onDelete(entry)}
              onSelect={() => context.onSelect(entry)}
            >
              {body}
            </SwipeRow>
          );
        })}
        <div className="feed-day-total">
          <span>
            <small>{t("plate.balance")}</small>
            <b className={planned ? "zero-text" : "balance-text"}>
              {planned ? "—" : minus(compactMoney(balance, currency))}
            </b>
          </span>
          <span>
            <small>{t("plate.income")}</small>
            <b className={dayIncome && !planned ? "income-text" : "zero-text"}>
              {planned ? "—" : signed(dayIncome, currency)}
            </b>
          </span>
          <span>
            <small>{t("plate.expense")}</small>
            <b className={dayExpense && !planned ? "expense-text" : "zero-text"}>
              {planned ? "—" : signed(-dayExpense, currency)}
            </b>
          </span>
          <span>
            <small>{t("feed.dayTotal")}</small>
            <b
              className={
                planned ? "zero-text" : net > 0
                  ? "income-text"
                  : net < 0
                    ? "expense-text"
                    : "zero-text"
              }
            >
              {planned ? "—" : signed(net, currency)}
            </b>
          </span>
        </div>
      </section>
    </div>
  );
});

// Строка ленты: свайп влево, как в «Почте» iPhone. Строка плавно идет
// за пальцем, под ней красное поле, корзина стоит у правого края и не едет.
// Отпустили — строка доезжает: открыта кнопка шириной REVEAL или закрыта.
// Дотянули дальше DELETE_AT ширины — строка уезжает, ряд схлопывается,
// операция удаляется. Строку двигаем прямо в ее стиле раз в кадр, без
// перерисовки React — поэтому без рывков. Вертикальную прокрутку ведет
// браузер (pan-y). При «уменьшить движение» — сразу результат
const REVEAL = 76;
const DELETE_AT = 0.6;
const SETTLE = "transform 0.26s cubic-bezier(0.2, 0.8, 0.2, 1)";
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
export function SwipeRow({
  open,
  confirm,
  onOpen,
  onDelete,
  onSelect,
  children,
  className = "feed-operation",
  label = t("feed.deleteOperation"),
}: {
  // Класс строки и имя красной кнопки: строка ленты или метка в настройках
  className?: string;
  label?: string;
  open: boolean;
  // Удаление со своим вопросом (повтор): строка возвращается на место
  confirm: boolean;
  onOpen: (open: boolean) => void;
  onDelete: () => void;
  onSelect: () => void;
  children: ReactNode;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLButtonElement>(null);
  const gesture = useRef<{
    x: number;
    y: number;
    base: number;
    swiping: boolean;
    lastX: number;
    lastT: number;
    speed: number;
  } | null>(null);
  const offset = useRef(0);
  const frame = useRef(0);
  const hideTimer = useRef(0);
  const swiped = useRef(false);
  const removing = useRef(false);

  // Строку — на место x; красное поле видно, пока строка сдвинута
  function place(x: number, animate: boolean) {
    const row = rowRef.current;
    const wrap = wrapRef.current;
    if (!row || !wrap) return;
    const smooth = animate && !reducedMotion();
    offset.current = x;
    row.style.transition = smooth ? SETTLE : "none";
    row.style.transform = x ? `translateX(${x}px)` : "";
    clearTimeout(hideTimer.current);
    if (x < 0) wrap.classList.add("is-revealed");
    else if (!smooth) wrap.classList.remove("is-revealed");
    else hideTimer.current = window.setTimeout(() => wrap.classList.remove("is-revealed"), 280);
  }
  useEffect(() => {
    if (gesture.current?.swiping || removing.current) return;
    place(open ? -REVEAL : 0, true);
  }, [open]);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      clearTimeout(hideTimer.current);
    },
    [],
  );

  function remove() {
    const row = rowRef.current;
    const wrap = wrapRef.current;
    if (!row || !wrap || removing.current) return;
    if (confirm) {
      place(0, true);
      onOpen(false);
      onDelete();
      return;
    }
    removing.current = true;
    if (reducedMotion()) return onDelete();
    // Строка уезжает влево, затем ряд схлопывается — и удаление
    place(-row.offsetWidth, true);
    wrap.style.height = `${wrap.offsetHeight}px`;
    window.setTimeout(() => {
      wrap.style.transition = "height 0.2s ease";
      wrap.style.height = "0px";
      window.setTimeout(onDelete, 200);
    }, 200);
  }
  function down(event: ReactPointerEvent<HTMLButtonElement>) {
    if (removing.current || (event.pointerType === "mouse" && event.button !== 0)) return;
    gesture.current = {
      x: event.clientX,
      y: event.clientY,
      base: offset.current,
      swiping: false,
      lastX: event.clientX,
      lastT: event.timeStamp,
      speed: 0,
    };
    swiped.current = false;
  }
  function move(event: ReactPointerEvent<HTMLButtonElement>) {
    const state = gesture.current;
    if (!state) return;
    if (!state.swiping) {
      const dx = event.clientX - state.x;
      const dy = event.clientY - state.y;
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      // Повели вверх или вниз — это прокрутка ленты
      if (Math.abs(dy) >= Math.abs(dx)) {
        gesture.current = null;
        return;
      }
      // Отсчет — от этой точки: строка трогается плавно, без скачка
      state.swiping = true;
      state.x = event.clientX;
      swiped.current = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      if (rowRef.current) rowRef.current.style.transition = "none";
      wrapRef.current?.classList.add("is-revealed");
    }
    const elapsed = event.timeStamp - state.lastT;
    if (elapsed > 0) state.speed = (event.clientX - state.lastX) / elapsed;
    state.lastX = event.clientX;
    state.lastT = event.timeStamp;
    const width = rowRef.current?.offsetWidth ?? 360;
    let x = state.base + event.clientX - state.x;
    // Вправо от края — с сопротивлением, влево — не дальше ширины строки
    if (x > 0) x = x / 4;
    x = Math.max(-width, Math.min(24, x));
    offset.current = x;
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        const row = rowRef.current;
        if (row) row.style.transform = `translateX(${offset.current}px)`;
      });
  }
  function up() {
    const state = gesture.current;
    gesture.current = null;
    if (!state?.swiping) return;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    const width = rowRef.current?.offsetWidth ?? 360;
    const x = offset.current;
    if (x < -width * DELETE_AT) return remove();
    // Быстрый короткий взмах тоже открывает или закрывает
    const opened = state.speed < -0.45 ? true : state.speed > 0.45 ? false : x < -REVEAL / 2;
    place(opened ? -REVEAL : 0, true);
    if (opened !== open) onOpen(opened);
  }
  return (
    <div ref={wrapRef} className="feed-swipe">
      <div className="feed-swipe-back">
        <button
          type="button"
          className="feed-swipe-delete"
          aria-label={label}
          tabIndex={open ? 0 : -1}
          onClick={remove}
        >
          <Trash2 size={22} />
        </button>
      </div>
      <button
        ref={rowRef}
        className={className}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => {
          const state = gesture.current;
          gesture.current = null;
          if (state?.swiping) place(state.base, true);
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
