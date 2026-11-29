import { useState, type CSSProperties, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, Hash, Plus, Search } from "lucide-react";
import {
  accountBalance,
  colorCss,
  iconMap,
  monthLabel,
  money,
  today,
  type FinanceItem,
  type FinanceState,
  type RepeatRule,
} from "./data";
import {
  DATE_TEMPLATE,
  capital,
  dots,
  maskDate,
  parseDots,
  shiftMonth,
} from "./period";
import { BottomSheet } from "./ui";

// Окна, которые открываются с экрана операции: счет или расход, дата,
// заметка, повтор и метки.

export const rub = (kopeks: number) => money(kopeks).replace(/^-/, "−");
export const dayMonth = (date: string) =>
  new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(date + "T00:00:00Z"));
const fullDate = (date: string) => `${dayMonth(date)} ${date.slice(0, 4)}`;
export function plural(count: number, forms: [string, string, string]) {
  const tens = count % 100;
  const ones = count % 10;
  if (tens > 10 && tens < 20) return forms[2];
  if (ones === 1) return forms[0];
  return ones >= 2 && ones <= 4 ? forms[1] : forms[2];
}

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
export function monthTotal(
  state: FinanceState,
  item: FinanceItem,
  month: string,
  skipId: string | null,
) {
  return state.entries
    .filter(
      (entry) =>
        entry.id !== skipId &&
        (item.kind === "income" ? entry.sourceId : entry.targetId) ===
          item.id &&
        entry.date.startsWith(month),
    )
    .reduce((sum, entry) => sum + entry.amount, 0);
}

// Нажатие на счет или расход: список того же вида, выбранный с галочкой.
// Доход идет только на счет, со счета — в расход или на другой счет.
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
  const [query, setQuery] = useState("");
  const live = state.items.filter((item) => !item.archived);
  const income = current.kind === "income" || other.kind === "income";
  let groups: Array<[string, FinanceItem[]]>;
  let title: string;
  if (role === "source" && income) {
    title = "Источник дохода";
    groups = [["", live.filter((item) => item.kind === "income")]];
  } else if (role === "source") {
    title = "Со счета";
    groups = [["", live.filter((item) => item.kind === "account" && item.id !== other.id)]];
  } else if (income) {
    title = "На счет";
    groups = [["", live.filter((item) => item.kind === "account")]];
  } else {
    title = current.kind === "account" ? "Куда" : "На расход";
    groups = [
      [`${capital(monthLabel(month).split(" ")[0])}: потрачено из плана`, live.filter((item) => item.kind === "expense")],
      ["Перевод на свой счет", live.filter((item) => item.kind === "account" && item.id !== other.id)],
    ];
  }
  const search = query.trim().toLowerCase();
  if (search)
    groups = groups.map(([heading, items]) => [
      heading,
      items.filter((item) => item.name.toLowerCase().includes(search)),
    ]);
  const searchable = groups.reduce((sum, [, items]) => sum + items.length, 0) > 8 || !!search;
  return (
    <BottomSheet title={title} className="op-sheet op-pick" onClose={onClose}>
      {searchable && (
        <label className="op-search">
          <Search aria-hidden="true" />
          <input
            aria-label="Найти по названию"
            placeholder="Найти по названию"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      )}
      <div className="op-pick-list" data-scroll>
        {groups.map(([heading, items]) =>
          items.length ? (
            <section key={heading || "items"}>
              {heading && <h3 className="op-sheet-h">{heading}</h3>}
              {items.map((item) => {
                const on = item.id === current.id;
                const spent = monthTotal(state, item, month, skipId);
                const over =
                  item.kind === "expense" && item.budget > 0 && spent > item.budget;
                const note =
                  item.kind === "account"
                    ? `остаток ${rub(accountBalance(item, state.entries))}`
                    : item.budget
                      ? `${rub(spent).replace(" ₽", "")} из ${rub(item.budget)}`
                      : rub(spent);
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
                      <small className={over ? "is-over" : ""}>{note}</small>
                    </span>
                    {on && <Check aria-hidden="true" />}
                  </button>
                );
              })}
            </section>
          ) : null,
        )}
        {search && groups.every(([, items]) => !items.length) && (
          <p className="op-empty">Ничего не найдено</p>
        )}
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
  onPick,
  onClear,
  onClose,
}: {
  title: string;
  value: string;
  min?: string;
  onPick: (date: string) => void;
  onClear?: () => void;
  onClose: () => void;
}) {
  const [month, setMonth] = useState((value || min || today).slice(0, 7));
  const [text, setText] = useState(value ? dots(value) : "");
  const [year, monthNumber] = month.split("-").map(Number);
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const offset = (new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay() + 6) % 7;
  const cells: ReactNode[] = [];
  for (let index = 0; index < offset; index++)
    cells.push(<span key={"empty" + index} className="period-cal-day" />);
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
  function type(next: string) {
    const masked = maskDate(next);
    setText(masked);
    const date = parseDots(masked);
    if (date && (!min || date >= min)) onPick(date);
  }
  return (
    <BottomSheet title={title} className="op-sheet op-date" onClose={onClose}>
      <div className="period-cal-nav">
        <button
          type="button"
          aria-label="Предыдущий месяц"
          onClick={() => setMonth(shiftMonth(month, -1))}
        >
          <ChevronLeft size={22} />
        </button>
        <strong>{capital(monthLabel(month))}</strong>
        <button
          type="button"
          aria-label="Следующий месяц"
          onClick={() => setMonth(shiftMonth(month, 1))}
        >
          <ChevronRight size={22} />
        </button>
      </div>
      <div className="period-cal-grid">
        {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((label) => (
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
              {DATE_TEMPLATE.slice(text.length)}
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
      {onClear && (
        <button type="button" className="op-text-button" onClick={onClear}>
          Без окончания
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
    <BottomSheet title="Заметка" className="op-sheet op-note" onClose={onClose}>
      <textarea
        aria-label="Заметка"
        placeholder="Например: обед с командой"
        rows={4}
        maxLength={Math.max(NOTE_MAX, value.length)}
        value={text}
        autoFocus
        onChange={(event) => setText(event.target.value)}
      />
      <p className="op-note-meta">
        <span>Видна в ленте под операцией, по ней работает поиск.</span>
        <span>
          {text.length} / {NOTE_MAX}
        </span>
      </p>
      <div className="op-sheet-actions">
        {value ? (
          <button type="button" className="op-cancel" onClick={() => onSave("")}>
            Удалить
          </button>
        ) : (
          <button type="button" className="op-cancel" onClick={onClose}>
            Отмена
          </button>
        )}
        <button
          type="button"
          className="op-add"
          onClick={() => onSave(text.trim())}
        >
          Готово
        </button>
      </div>
    </BottomSheet>
  );
}

type RepeatUnit = RepeatRule["unit"];
type RepeatMode = "none" | RepeatUnit | "custom";
const UNITS: RepeatUnit[] = ["day", "week", "month", "year"];
const UNIT_FORMS: Record<RepeatUnit, [string, string, string]> = {
  day: ["день", "дня", "дней"],
  week: ["неделя", "недели", "недель"],
  month: ["месяц", "месяца", "месяцев"],
  year: ["год", "года", "лет"],
};
const EVERY_ONE: Record<RepeatUnit, string> = {
  day: "Каждый день",
  week: "Каждую неделю",
  month: "Каждый месяц",
  year: "Каждый год",
};
const WEEKDAYS_ON = [
  "по воскресеньям",
  "по понедельникам",
  "по вторникам",
  "по средам",
  "по четвергам",
  "по пятницам",
  "по субботам",
];

export function repeatLabel(rule: RepeatRule | null): string {
  if (!rule) return "";
  if (rule.every === 1) return EVERY_ONE[rule.unit];
  return `Каждые ${rule.every} ${plural(rule.every, UNIT_FORMS[rule.unit])}`;
}
function addRepeat(date: string, unit: RepeatUnit, every: number) {
  const value = new Date(date + "T00:00:00Z");
  if (unit === "day") value.setUTCDate(value.getUTCDate() + every);
  if (unit === "week") value.setUTCDate(value.getUTCDate() + every * 7);
  if (unit === "month") value.setUTCMonth(value.getUTCMonth() + every);
  if (unit === "year") value.setUTCFullYear(value.getUTCFullYear() + every);
  return value.toISOString().slice(0, 10);
}

// Повтор: готовые варианты от даты операции и свой интервал.
export function RepeatSheet({
  date,
  value,
  onSave,
  onClose,
}: {
  date: string;
  value: RepeatRule | null;
  onSave: (rule: RepeatRule | null) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<RepeatMode>(
    !value ? "none" : value.every === 1 ? value.unit : "custom",
  );
  const [every, setEvery] = useState(value && value.every > 1 ? value.every : 2);
  const [unit, setUnit] = useState<RepeatUnit>(
    value && value.every > 1 ? value.unit : "week",
  );
  const [until, setUntil] = useState(value?.until || "");
  const [untilOpen, setUntilOpen] = useState(false);
  const rule: RepeatRule | null =
    mode === "none"
      ? null
      : mode === "custom"
        ? { every, unit, until }
        : { every: 1, unit: mode, until };
  const day = Number(date.slice(8, 10));
  const weekday = new Date(date + "T00:00:00Z").getUTCDay();
  const options: Array<[RepeatMode, string, string]> = [
    ["none", "Не повторять", ""],
    ["day", "Каждый день", ""],
    ["week", "Каждую неделю", WEEKDAYS_ON[weekday]],
    ["month", "Каждый месяц", `${day}-го числа`],
    ["year", "Каждый год", dayMonth(date)],
    [
      "custom",
      "Свой интервал",
      mode === "custom" ? repeatLabel(rule).toLowerCase() : "например, раз в 2 недели",
    ],
  ];
  const tooEarly = !!rule && !!until && until <= date;
  let summary = "Операция будет записана один раз.";
  if (rule && tooEarly) summary = "Дата окончания должна быть позже даты операции.";
  else if (rule) {
    const next = addRepeat(date, rule.unit, rule.every);
    summary = `Следующая — ${fullDate(next)}`;
    if (until) {
      let count = 0;
      for (
        let current = next;
        current <= until && count < 1000;
        current = addRepeat(current, rule.unit, rule.every)
      )
        count += 1;
      summary += `, всего ${count} ${plural(count, ["повтор", "повтора", "повторов"])}`;
    }
    summary += ".";
  }
  if (untilOpen)
    return (
      <DateSheet
        title="Повторять до"
        value={until}
        min={addRepeat(date, "day", 1)}
        onPick={(picked) => {
          setUntil(picked);
          setUntilOpen(false);
        }}
        onClear={() => {
          setUntil("");
          setUntilOpen(false);
        }}
        onClose={() => setUntilOpen(false)}
      />
    );
  return (
    <BottomSheet title="Повтор" className="op-sheet op-repeat" onClose={onClose}>
      <div className="period-steps" role="radiogroup" aria-label="Повтор">
        {options.map(([option, label, hint]) => (
          <button
            type="button"
            key={option}
            role="radio"
            aria-checked={mode === option}
            className={mode === option ? "is-on" : ""}
            onClick={() => setMode(option)}
          >
            <span className="period-step-radio" />
            <strong>{label}</strong>
            {hint && <small>{hint}</small>}
          </button>
        ))}
      </div>
      {mode === "custom" && (
        <div className="op-every">
          <span>Каждые</span>
          <span className="op-stepper">
            <button
              type="button"
              aria-label="Меньше"
              disabled={every <= 2}
              onClick={() => setEvery(Math.max(2, every - 1))}
            >
              −
            </button>
            <output aria-live="polite">{every}</output>
            <button
              type="button"
              aria-label="Больше"
              disabled={every >= 99}
              onClick={() => setEvery(Math.min(99, every + 1))}
            >
              +
            </button>
          </span>
          <div className="op-seg op-units" role="radiogroup" aria-label="Единица">
            {UNITS.map((choice) => (
              <button
                type="button"
                key={choice}
                role="radio"
                aria-checked={unit === choice}
                className={unit === choice ? "is-on" : ""}
                onClick={() => setUnit(choice)}
              >
                {plural(every, UNIT_FORMS[choice])}
              </button>
            ))}
          </div>
        </div>
      )}
      {rule && (
        <button type="button" className="op-until" onClick={() => setUntilOpen(true)}>
          <span>Повторять до</span>
          <b>{until ? fullDate(until) : "Без окончания"}</b>
          <ChevronRight aria-hidden="true" />
        </button>
      )}
      <p className={`op-hint ${tooEarly ? "is-error" : ""}`}>{summary}</p>
      <button
        type="button"
        className="period-sheet-primary"
        disabled={tooEarly}
        onClick={() => onSave(rule)}
      >
        Готово
      </button>
    </BottomSheet>
  );
}

// Метки: список с числом операций и флажками, частые сверху. Поиск
// и создание новой метки — в одном поле. Выбор сохраняется и при
// закрытии нажатием вне окна.
export function TagSheet({
  state,
  value,
  onSave,
}: {
  state: FinanceState;
  value: string[];
  onSave: (tags: string[]) => void;
}) {
  const [tags, setTags] = useState(value);
  const [query, setQuery] = useState("");
  const counts = new Map<string, number>();
  for (const entry of state.entries)
    for (const tag of entry.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
  for (const tag of tags) if (!counts.has(tag)) counts.set(tag, 0);
  const all = [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ru"),
  );
  const typed = query.trim().replace(/\s+/g, " ").slice(0, 30);
  const search = typed.toLowerCase();
  const shown = search
    ? all.filter(([tag]) => tag.toLowerCase().includes(search))
    : all;
  const exact = all.some(([tag]) => tag.toLowerCase() === search);
  const toggle = (tag: string) =>
    setTags((current) =>
      current.includes(tag)
        ? current.filter((item) => item !== tag)
        : [...current, tag],
    );
  function create() {
    if (!typed) return;
    const found = all.find(([tag]) => tag.toLowerCase() === search);
    if (found) {
      if (!tags.includes(found[0])) toggle(found[0]);
    } else setTags((current) => [...current, typed]);
    setQuery("");
  }
  return (
    <BottomSheet title="Метки" className="op-sheet op-tagsheet" onClose={() => onSave(tags)}>
      <form
        className="op-search"
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <Search aria-hidden="true" />
        <input
          aria-label="Найти или создать метку"
          placeholder="Найти или создать метку"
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
              <span>Создать «{typed}»</span>
            </button>
          </li>
        )}
        {shown.map(([tag, count]) => {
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
        })}
        {!typed && !all.length && (
          <li className="op-empty">Меток пока нет — введите первую в поле поиска.</li>
        )}
      </ul>
      <button
        type="button"
        className="period-sheet-primary"
        onClick={() => onSave(tags)}
      >
        {tags.length ? `Готово · выбрано ${tags.length}` : "Готово"}
      </button>
    </BottomSheet>
  );
}
