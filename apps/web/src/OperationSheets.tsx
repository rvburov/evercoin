import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Hash, Plus, Search } from "lucide-react";
import {
  balanceOf,
  entryById,
  currencyOf,
  amountIn,
  colorCss,
  iconMap,
  monthLabel,
  monthName,
  plainAmount,
  money,
  today,
  type Entry,
  type FinanceItem,
  type FinanceState,
  type PickKind,
} from "./data";
import {
  dateTemplate,
  calCells,
  capital,
  dots,
  maskDate,
  parseDots,
  shiftMonth,
  weekdays,
} from "./period";
import { BottomSheet } from "./ui";
import { tagOwner } from "./Tags";
import { otherDay } from "./PeriodPlate";
import { locale, t } from "./i18n";

// Окна, которые открываются с экрана операции: счет или расход, дата,
// заметка, повтор и метки.

export const rub = (kopeks: number, currency?: string) =>
  money(kopeks, currency).replace(/^-/, "−");
export const dayMonth = (date: string) =>
  new Intl.DateTimeFormat(locale(), {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(date + "T00:00:00Z"));

export function ItemCircle({ item }: { item: FinanceItem }) {
  const ItemIcon = iconMap[item.icon] || iconMap.money;
  const color =
    item.kind === "account"
      ? "var(--account)"
      : item.kind === "income"
        ? colorCss(item.color || "s1")
        : colorCss(item.color);
  return (
    <span className="op-circle" style={{ "--dc": color } as CSSProperties}>
      <ItemIcon aria-hidden="true" />
    </span>
  );
}

// Траты расхода или поступления дохода за месяц даты операции,
// без операции, которую сейчас меняют.
// Суммы статей за месяц: один проход по операциям на месяц и книгу, а не
// перебор всех операций для каждой статьи списка
const monthSums = new WeakMap<Entry[], WeakMap<FinanceItem[], Map<string, Map<string, number>>>>();
function sumsOf(state: FinanceState, month: string): Map<string, number> {
  let byItems = monthSums.get(state.entries);
  if (!byItems) monthSums.set(state.entries, (byItems = new WeakMap()));
  let byMonth = byItems.get(state.items);
  if (!byMonth) byItems.set(state.items, (byMonth = new Map()));
  // Курсы подгружаются отдельно — их число и последний день в ключе
  const key = `${month}|${state.preferences.currency}|${state.rates?.dates.length ?? 0}|${state.rates?.dates.at(-1) ?? ""}`;
  let sums = byMonth.get(key);
  if (!sums) {
    sums = new Map();
    const byId = new Map(state.items.map((item) => [item.id, item]));
    for (const entry of state.entries) {
      if (!entry.date.startsWith(month)) continue;
      const amount = amountIn(state, byId, entry);
      if (amount === undefined) continue;
      sums.set(entry.targetId, (sums.get(entry.targetId) ?? 0) + amount);
      sums.set("from:" + entry.sourceId, (sums.get("from:" + entry.sourceId) ?? 0) + amount);
    }
    byMonth.set(key, sums);
  }
  return sums;
}

export function monthTotal(
  state: FinanceState,
  item: FinanceItem,
  month: string,
  skipId: string | null,
) {
  // План — в основной валюте: другие валюты по курсу дня операции
  const key = item.kind === "income" ? "from:" + item.id : item.id;
  let total = sumsOf(state, month).get(key) ?? 0;
  // Операция, которую правят, в сумму не входит
  const skip = skipId ? entryById(state, skipId) : undefined;
  if (skip && skip.date.startsWith(month) && (item.kind === "income" ? skip.sourceId : skip.targetId) === item.id)
    total -= amountIn(state, new Map(state.items.map((one) => [one.id, one])), skip) ?? 0;
  return total;
}

// Нажатие на счет или расход: выбранный с галочкой. Доход идет только
// на счет, со счета — в расход или на другой счет.
export function PartySheet({
  state,
  role,
  current,
  other,
  month,
  skipId,
  onPick,
  onClose,
}: {
  state: FinanceState;
  role: "source" | "target";
  current: FinanceItem;
  other: FinanceItem;
  month: string;
  skipId: string | null;
  onPick: (item: FinanceItem) => void;
  onClose: () => void;
}) {
  const live = state.items.filter((item) => !item.archived);
  const income = current.kind === "income" || other.kind === "income";
  let groups: Array<[string, FinanceItem[]]>;
  let title: string;
  // Откуда — счета и источники дохода, куда — расходы и счета: так операцию
  // можно сменить с дохода на перевод или расход. Вторую сторону окно операции
  // подстроит само
  const accounts = live.filter((item) => item.kind === "account");
  if (role === "source") {
    title = income ? t("sheets.incomeSource") : t("sheets.fromAccount");
    const incomes: [string, FinanceItem[]] = [t("sheets.incomeSource"), live.filter((item) => item.kind === "income")];
    const own: [string, FinanceItem[]] = [t("sheets.fromAccount"), accounts];
    groups = income ? [incomes, own] : [own, incomes];
  } else {
    title = income ? t("sheets.toAccount") : current.kind === "account" ? t("sheets.where") : t("sheets.toExpense");
    const expenses: [string, FinanceItem[]] = [
      t("sheets.spentOfPlan", { month: capital(monthName(month)) }),
      live.filter((item) => item.kind === "expense"),
    ];
    const own: [string, FinanceItem[]] = [income ? t("sheets.toAccount") : t("sheets.toOwnAccount"), accounts];
    groups = current.kind === "account" ? [own, expenses] : [expenses, own];
  }
  return (
    <PickList state={state} title={title} groups={groups} currentId={current.id} month={month} skipId={skipId} onPick={onPick} onClose={onClose} />
  );
}

// Выбор статьи или счета для помощника: ответ на его вопрос и «Куда
// записывать» в окне магазина. source — откуда пришли деньги
export function ItemPickSheet({
  state,
  pick,
  title,
  currentId = "",
  month,
  onPick,
  onClose,
}: {
  state: FinanceState;
  pick: PickKind;
  title: string;
  currentId?: string;
  month: string;
  onPick: (item: FinanceItem) => void;
  onClose: () => void;
}) {
  const live = (kind: FinanceItem["kind"]) => state.items.filter((item) => item.kind === kind && !item.archived);
  const groups: Array<[string, FinanceItem[]]> =
    pick === "expense"
      ? [[t("sheets.spentOfPlan", { month: capital(monthName(month)) }), live("expense")]]
      : pick === "income"
        ? [[t("sheets.incomeSource"), live("income")]]
        : pick === "account"
          ? [["", live("account")]]
          : [
              [t("sheets.fromAccount"), live("account")],
              [t("sheets.incomeSource"), live("income")],
            ];
  return (
    <PickList state={state} title={title} groups={groups} currentId={currentId} month={month} skipId={null} onPick={onPick} onClose={onClose} />
  );
}

// Статья метки: все расходы и доходы, первой строкой — «Общая». Суммы за
// месяц здесь не нужны
export function CategoryPickSheet({
  state,
  title,
  none,
  currentId,
  onPick,
  onClose,
}: {
  state: FinanceState;
  title: string;
  // Строка без статьи
  none: string;
  currentId: string;
  // "" — без статьи
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const live = (kind: FinanceItem["kind"]) => state.items.filter((item) => item.kind === kind && !item.archived);
  return (
    <PickList
      state={state}
      title={title}
      groups={[
        [t("tags.expenses"), live("expense")],
        [t("tags.incomes"), live("income")],
      ]}
      none={none}
      onNone={() => onPick("")}
      currentId={currentId}
      month=""
      skipId={null}
      onPick={(item) => onPick(item.id)}
      onClose={onClose}
    />
  );
}

// Поле выбора: значок, название и стрелка вниз; список — окном снизу.
// Один вид в браузере и на телефоне, системный select не используем
export function PickField({
  label,
  item,
  empty,
  onClick,
}: {
  // Подпись поля для чтения вслух
  label: string;
  item: FinanceItem | undefined;
  // Что написать, когда ничего не выбрано
  empty: string;
  onClick: () => void;
}) {
  const name = item?.name ?? empty;
  return (
    <button type="button" className="pick-field" aria-haspopup="dialog" aria-label={`${label}: ${name}`} onClick={onClick}>
      {item && <ItemCircle item={item} />}
      <span>{name}</span>
      <ChevronDown aria-hidden="true" />
    </button>
  );
}

// Список статей и счетов с поиском по названию. Без month — одни названия
function PickList({
  state,
  title,
  groups: all,
  none,
  onNone,
  currentId,
  month,
  skipId,
  onPick,
  onClose,
}: {
  state: FinanceState;
  title: string;
  groups: Array<[string, FinanceItem[]]>;
  none?: string;
  onNone?: () => void;
  currentId: string;
  month: string;
  skipId: string | null;
  onPick: (item: FinanceItem) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  // Выбранное видно сразу: длинный список открывается на нем
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !row) return;
    const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (top + row.offsetHeight > list.clientHeight) list.scrollTop = top - (list.clientHeight - row.offsetHeight) / 2;
  }, []);
  const search = query.trim().toLowerCase();
  const groups = search
    ? all.map(([heading, items]): [string, FinanceItem[]] => [
        heading,
        items.filter((item) => item.name.toLowerCase().includes(search)),
      ])
    : all;
  const searchable = groups.reduce((sum, [, items]) => sum + items.length, 0) > 8 || !!search;
  return (
    <BottomSheet title={title} className="op-sheet op-pick" onClose={onClose}>
      {searchable && (
        <label className="op-search">
          <Search aria-hidden="true" />
          <input
            aria-label={t("sheets.findByName")}
            placeholder={t("sheets.findByName")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      )}
      <div className="op-pick-list" data-scroll ref={listRef}>
        {none && !search && (
          <button type="button" aria-pressed={!currentId} onClick={onNone}>
            <span className="op-circle is-none">
              <Hash aria-hidden="true" />
            </span>
            <span>
              <strong>{none}</strong>
            </span>
            {!currentId && <Check aria-hidden="true" />}
          </button>
        )}
        {groups.map(([heading, items]) =>
          items.length ? (
            <section key={heading || "items"}>
              {heading && <h3 className="op-sheet-h">{heading}</h3>}
              {items.map((item) => {
                const on = item.id === currentId;
                const spent = month ? monthTotal(state, item, month, skipId) : 0;
                const over =
                  item.kind === "expense" && item.budget > 0 && spent > item.budget;
                const note =
                  !month ? "" : item.kind === "account"
                    ? t("sheets.left", { sum: rub(balanceOf(state, item), currencyOf(item)) })
                    : item.budget
                      ? t("sheets.of", { spent: plainAmount(spent), plan: rub(item.budget, state.preferences.currency) })
                      : rub(spent, state.preferences.currency);
                return (
                  <button
                    type="button"
                    key={item.id}
                    aria-pressed={on}
                    onClick={() => onPick(item)}
                  >
                    <ItemCircle item={item} />
                    <span>
                      <strong>{item.name}</strong>
                      {note && <small className={over ? "is-over" : ""}>{note}</small>}
                    </span>
                    {on && <Check aria-hidden="true" />}
                  </button>
                );
              })}
            </section>
          ) : null,
        )}
        {search && groups.every(([, items]) => !items.length) && (
          <p className="op-empty">{t("sheets.nothingFound")}</p>
        )}
      </div>
    </BottomSheet>
  );
}

// Удалить можно только пустой счет. Остаток или долг сначала уходит:
// на свой счет той же валюты переводом (так и рефинансирование — долг
// на новый кредит) или списывается: остаток в расход, долг доходом.
export function RemainderSheet({
  state,
  account,
  onPick,
  onClose,
}: {
  state: FinanceState;
  account: FinanceItem;
  onPick: (item: FinanceItem) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const currency = currencyOf(account);
  const rest = balanceOf(state, account);
  const debt = rest < 0;
  const live = state.items.filter((item) => !item.archived && item.id !== account.id);
  let groups: Array<[string, FinanceItem[]]> = [
    [t("remainder.toAccount"), live.filter((item) => item.kind === "account" && currencyOf(item) === currency)],
    [
      debt ? t("remainder.asIncome") : t("remainder.asExpense"),
      live.filter((item) => item.kind === (debt ? "income" : "expense")),
    ],
  ];
  const search = query.trim().toLowerCase();
  if (search)
    groups = groups.map(([heading, items]) => [
      heading,
      items.filter((item) => item.name.toLowerCase().includes(search)),
    ]);
  const count = groups.reduce((sum, [, items]) => sum + items.length, 0);
  return (
    <BottomSheet
      title={debt ? t("remainder.titleDebt") : t("remainder.title")}
      className="op-sheet op-pick"
      onClose={onClose}
    >
      <p className="op-sheet-text">
        {t(account.archived ? "archive.zeroAsk" : "remainder.hint", { name: account.name, sum: rub(rest, currency) })}
      </p>
      {(count > 8 || !!search) && (
        <label className="op-search">
          <Search aria-hidden="true" />
          <input
            aria-label={t("sheets.findByName")}
            placeholder={t("sheets.findByName")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      )}
      <div className="op-pick-list" data-scroll>
        {groups.map(([heading, items]) =>
          items.length ? (
            <section key={heading}>
              <h3 className="op-sheet-h">{heading}</h3>
              {items.map((item) => (
                <button type="button" key={item.id} onClick={() => onPick(item)}>
                  <ItemCircle item={item} />
                  <span>
                    <strong>{item.name}</strong>
                    {item.kind === "account" && (
                      <small>{t("sheets.left", { sum: rub(balanceOf(state, item), currency) })}</small>
                    )}
                  </span>
                </button>
              ))}
            </section>
          ) : null,
        )}
        {!count && <p className="op-empty">{search ? t("sheets.nothingFound") : t("remainder.nowhere")}</p>}
      </div>
    </BottomSheet>
  );
}

// Календарь как в окне «Период», один день. Нажатие на число выбирает
// его и закрывает окно; дату можно ввести цифрами.
export function DateSheet({
  title,
  value,
  min,
  caption,
  hint,
  onPick,
  onClear,
  onClose,
}: {
  title: string;
  value: string;
  min?: string;
  // Подпись над календарем и подсказка под полем даты.
  caption?: string;
  hint?: string;
  onPick: (date: string) => void;
  onClear?: () => void;
  onClose: () => void;
}) {
  const [month, setMonth] = useState((value || min || today).slice(0, 7));
  const [text, setText] = useState(value ? dots(value) : "");
  const { days, lead, trail } = calCells(month);
  const cells: ReactNode[] = lead.map(otherDay);
  for (let day = 1; day <= days; day++) {
    const date = `${month}-${String(day).padStart(2, "0")}`;
    const on = date === value;
    const disabled = !!min && date < min;
    cells.push(
      <button
        type="button"
        key={day}
        aria-label={dots(date)}
        aria-pressed={on}
        disabled={disabled}
        onClick={() => onPick(date)}
        className={[
          "period-cal-day",
          on ? "in start end" : "",
          date === today ? "today" : "",
        ].join(" ")}
      >
        <b>{day}</b>
      </button>,
    );
  }
  cells.push(...trail.map(otherDay));
  function type(next: string) {
    const masked = maskDate(next);
    setText(masked);
    const date = parseDots(masked);
    if (date && (!min || date >= min)) onPick(date);
  }
  return (
    <BottomSheet title={title} className="op-sheet op-date" onClose={onClose}>
      {caption && <p className="op-date-lead">{caption}</p>}
      <div className="period-cal-nav">
        <button
          type="button"
          aria-label={t("period.prev.month")}
          onClick={() => setMonth(shiftMonth(month, -1))}
        >
          <ChevronLeft size={22} />
        </button>
        <strong>{capital(monthLabel(month))}</strong>
        <button
          type="button"
          aria-label={t("period.next.month")}
          onClick={() => setMonth(shiftMonth(month, 1))}
        >
          <ChevronRight size={22} />
        </button>
      </div>
      <div className="period-cal-grid">
        {weekdays().map((label) => (
          <span key={label} className="period-cal-weekday">
            {label}
          </span>
        ))}
        {cells}
      </div>
      <div className="period-dates">
        <label className="period-date">
          <span className="period-date-box">
            <span className="period-date-size" aria-hidden="true">
              00.00.0000
            </span>
            <span className="period-date-ghost" aria-hidden="true">
              <span>{text}</span>
              {dateTemplate().slice(text.length)}
            </span>
            <input
              aria-label={title}
              inputMode="numeric"
              autoComplete="off"
              value={text}
              onChange={(event) => type(event.target.value)}
            />
          </span>
        </label>
      </div>
      {hint && <p className="op-date-hint">{hint}</p>}
      {onClear && (
        <button type="button" className="op-text-button" onClick={onClear}>
          {t("sheets.noEnd")}
        </button>
      )}
    </BottomSheet>
  );
}

export const NOTE_MAX = 200;

// Заметка: поле на несколько строк. Видна в ленте, по ней ищет поиск.
export function NoteSheet({
  value,
  onSave,
  onClose,
}: {
  value: string;
  onSave: (note: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(value);
  return (
    <BottomSheet title={t("sheets.note")} className="op-sheet op-note" onClose={onClose}>
      <textarea
        aria-label={t("sheets.note")}
        placeholder={t("sheets.notePlaceholder")}
        rows={4}
        maxLength={Math.max(NOTE_MAX, value.length)}
        value={text}
        autoFocus
        onChange={(event) => setText(event.target.value)}
      />
      <p className="op-note-meta">
        <span>{t("sheets.noteHint")}</span>
        <span>
          {text.length} / {NOTE_MAX}
        </span>
      </p>
      <div className="op-sheet-actions">
        {value ? (
          <button type="button" className="op-cancel" onClick={() => onSave("")}>
            {t("common.delete")}
          </button>
        ) : (
          <button type="button" className="op-cancel" onClick={onClose}>
            {t("common.cancel")}
          </button>
        )}
        <button
          type="button"
          className="op-add"
          onClick={() => onSave(text.trim())}
        >
          {t("common.done")}
        </button>
      </div>
    </BottomSheet>
  );
}

// Метки: список с числом операций и флажками, частые сверху. Поиск
// и создание новой метки — в одном поле. Выбор сохраняется и при
// закрытии нажатием вне окна.
export function TagSheet({
  state,
  value,
  itemId,
  onSave,
}: {
  state: FinanceState;
  value: string[];
  // Статья операции: ее метки сверху, метки других статей скрыты
  itemId?: string;
  onSave: (tags: string[]) => void;
}) {
  const [tags, setTags] = useState(value);
  const [query, setQuery] = useState("");
  const counts = new Map<string, number>();
  for (const entry of state.entries)
    for (const tag of entry.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
  for (const tag of tags) if (!counts.has(tag)) counts.set(tag, 0);
  for (const tag of Object.keys(state.tagItems ?? {}))
    if (!counts.has(tag) && tagOwner(state, tag)) counts.set(tag, 0);
  const ownerOf = (tag: string) => tagOwner(state, tag)?.id;
  const all = [...counts.entries()]
    // Метка чужой статьи — только если уже стоит или ее ищут
    .filter(([tag]) => {
      const owner = ownerOf(tag);
      return !owner || owner === itemId || tags.includes(tag);
    })
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], locale()));
  const item = itemId ? state.items.find((row) => row.id === itemId) : undefined;
  const typed = query.trim().replace(/\s+/g, " ").slice(0, 30);
  const search = typed.toLowerCase();
  const found = search
    ? [...counts.entries()].filter(([tag]) => tag.toLowerCase().includes(search))
    : all;
  const own = found.filter(([tag]) => itemId && ownerOf(tag) === itemId);
  const rest = found.filter(([tag]) => !itemId || ownerOf(tag) !== itemId);
  const exact = [...counts.keys()].some((tag) => tag.toLowerCase() === search);
  const toggle = (tag: string) =>
    setTags((current) =>
      current.includes(tag)
        ? current.filter((item) => item !== tag)
        : [...current, tag],
    );
  function create() {
    if (!typed) return;
    const match = [...counts.keys()].find((tag) => tag.toLowerCase() === search);
    if (match) {
      if (!tags.includes(match)) toggle(match);
    } else setTags((current) => [...current, typed]);
    setQuery("");
  }
  const row = ([tag, count]: [string, number]) => {
          const on = tags.includes(tag);
          return (
            <li key={tag}>
              <button type="button" aria-pressed={on} onClick={() => toggle(tag)}>
                <Hash aria-hidden="true" />
                <span>{tag}</span>
                {count > 0 && <small>{count}</small>}
                <i className={on ? "is-on" : ""} aria-hidden="true">
                  {on && <Check />}
                </i>
              </button>
            </li>
          );
  };
  return (
    <BottomSheet title={t("sheets.tags")} className="op-sheet op-tagsheet" onClose={() => onSave(tags)}>
      <form
        className="op-search"
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <Search aria-hidden="true" />
        <input
          aria-label={t("sheets.findOrCreateTag")}
          placeholder={t("sheets.findOrCreateTag")}
          value={query}
          maxLength={40}
          onChange={(event) => setQuery(event.target.value)}
        />
      </form>
      <ul className="op-taglist" data-scroll>
        {typed && !exact && (
          <li>
            <button type="button" onClick={create}>
              <Plus aria-hidden="true" />
              <span>{t("sheets.createTag", { tag: typed })}</span>
            </button>
          </li>
        )}
        {own.length > 0 && item && <li className="op-taglist-h">{item.name}</li>}
        {own.map(row)}
        {own.length > 0 && rest.length > 0 && <li className="op-taglist-h">{t("tags.general")}</li>}
        {rest.map(row)}
        {!typed && !all.length && (
          <li className="op-empty">{t("sheets.noTags")}</li>
        )}
      </ul>
      <button
        type="button"
        className="period-sheet-primary"
        onClick={() => onSave(tags)}
      >
        {tags.length ? t("sheets.doneSelected", { count: tags.length }) : t("common.done")}
      </button>
    </BottomSheet>
  );
}
