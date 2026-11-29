import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { RepeatRule } from "./data";
import { BottomSheet } from "./ui";
import { DateSheet, dayMonth, plural } from "./OperationSheets";
import { capital } from "./period";
import "./repeat.css";

// Окно «Повтор»: вкладки Нет | День | Неделя | Месяц | Год. У недели —
// периодичность и дни, у месяца и года — периодичность и дата, от которой
// считаются повторы. Внизу «Повторять до» и ближайшие даты: по ним видно,
// что значит число в «Периодичности».

type Unit = RepeatRule["unit"];
const WD_SHORT = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];
const WD_FULL = [
  "понедельник",
  "вторник",
  "среда",
  "четверг",
  "пятница",
  "суббота",
  "воскресенье",
];
const WD_DAT = [
  "понедельникам",
  "вторникам",
  "средам",
  "четвергам",
  "пятницам",
  "субботам",
  "воскресеньям",
];
const MONTHS = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
];
const MONTHS_SHORT = [
  "Янв",
  "Фев",
  "Мар",
  "Апр",
  "Май",
  "Июн",
  "Июл",
  "Авг",
  "Сен",
  "Окт",
  "Ноя",
  "Дек",
];
const UNIT_FORMS: Record<Unit, [string, string, string]> = {
  day: ["день", "дня", "дней"],
  week: ["неделю", "недели", "недель"],
  month: ["месяц", "месяца", "месяцев"],
  year: ["год", "года", "лет"],
};
const EVERY_ONE: Record<Unit, string> = {
  day: "Каждый день",
  week: "Каждую неделю",
  month: "Каждый месяц",
  year: "Каждый год",
};
const TABS: Array<[Unit | "none", string]> = [
  ["none", "Нет"],
  ["day", "День"],
  ["week", "Неделя"],
  ["month", "Месяц"],
  ["year", "Год"],
];

const parse = (date: string) => new Date(date + "T00:00:00Z");
function addDays(date: string, count: number) {
  const value = parse(date);
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}
const weekdayOf = (date: string) => ((parse(date).getUTCDay() + 6) % 7) + 1;
const daysIn = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();
const ymd = (year: number, month: number, day: number) =>
  `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
const fullDate = (date: string) => `${dayMonth(date)} ${date.slice(0, 4)}`;
const andList = (items: string[]) =>
  items.length === 1
    ? items[0]
    : `${items.slice(0, -1).join(", ")} и ${items[items.length - 1]}`;

// Даты повторов операции от даты base: позже after и не позже даты
// окончания. 31-е в коротком месяце и 29 февраля в невисокосный год —
// последний день месяца.
export function nextDates(
  base: string,
  rule: RepeatRule,
  limit: number,
  after = base,
): string[] {
  const found: string[] = [];
  const every = Math.max(1, rule.every);
  const floor = after > base ? after : base;
  // false — искать дальше не нужно.
  const accept = (date: string) => {
    if (date <= floor) return true;
    if (rule.until && date > rule.until) return false;
    found.push(date);
    return found.length < limit;
  };
  if (rule.unit === "day") {
    for (let step = 1; step < 40000; step++)
      if (!accept(addDays(base, step * every))) break;
  } else if (rule.unit === "week") {
    const monday = addDays(base, 1 - weekdayOf(base));
    const days = [...(rule.days?.length ? rule.days : [weekdayOf(base)])].sort(
      (left, right) => left - right,
    );
    outer: for (let week = 0; week < 6000; week += every)
      for (const day of days)
        if (!accept(addDays(monday, week * 7 + day - 1))) break outer;
  } else {
    const [year, month, day] = (rule.anchor || base).split("-").map(Number);
    const months = rule.unit === "month" ? every : every * 12;
    for (let step = 0; step < 2400; step++) {
      const total = month - 1 + step * months;
      const y = year + Math.floor(total / 12);
      const m = (total % 12) + 1;
      if (!accept(ymd(y, m, Math.min(day, daysIn(y, m))))) break;
    }
  }
  return found;
}

function daysText(days: number[]) {
  const sorted = [...days].sort((left, right) => left - right);
  if (sorted.length === 7) return "каждый день";
  if (sorted.join() === "1,2,3,4,5") return "по будням";
  if (sorted.join() === "6,7") return "по выходным";
  if (sorted.length === 1) return "по " + WD_DAT[sorted[0] - 1];
  const names = sorted.map((day) => WD_SHORT[day - 1]);
  return `по ${names.slice(0, -1).join(", ")} и ${names[names.length - 1]}`;
}
// «25, 26 и 27 ноября», «29 ноября, 6 и 13 декабря», «24 ноября 2028 и 2030».
function datesText(dates: string[], baseYear: string) {
  if (
    dates.length > 1 &&
    dates.every((date) => date.slice(5) === dates[0].slice(5))
  )
    return `${dayMonth(dates[0])} ${andList(dates.map((date) => date.slice(0, 4)))}`;
  const parts: string[] = [];
  for (let index = 0; index < dates.length; ) {
    const year = dates[index].slice(0, 4);
    const groups: string[] = [];
    while (index < dates.length && dates[index].slice(0, 4) === year) {
      const month = dates[index].slice(0, 7);
      const days: string[] = [];
      while (index < dates.length && dates[index].slice(0, 7) === month)
        days.push(String(Number(dates[index++].slice(8))));
      groups.push(`${andList(days)} ${MONTHS[Number(month.slice(5)) - 1]}`);
    }
    parts.push(groups.join(", ") + (year === baseYear ? "" : ` ${year}`));
  }
  return parts.join(", ");
}

// Подпись кнопки «Повтор» в окне операции.
export function repeatLabel(rule: RepeatRule | null): string {
  if (!rule) return "";
  if (rule.unit === "day") return EVERY_ONE.day;
  if (rule.every > 1)
    return rule.unit === "month" && rule.every === 6
      ? "Раз в полгода"
      : `Раз в ${rule.every} ${plural(rule.every, UNIT_FORMS[rule.unit])}`;
  if (rule.unit === "week" && rule.days?.length)
    return capital(daysText(rule.days));
  return EVERY_ONE[rule.unit];
}

// Коротко о повторе для списка повторов и окна удаления:
// «Каждый месяц, 10-го», «Каждую неделю, вс».
export function repeatSummary(rule: RepeatRule) {
  const head =
    rule.every === 1
      ? EVERY_ONE[rule.unit]
      : `Каждые ${rule.every} ${plural(rule.every, UNIT_FORMS[rule.unit])}`;
  const day = rule.anchor ? Number(rule.anchor.slice(8, 10)) : 0;
  if (rule.unit === "week" && rule.days?.length)
    return `${head}, ${rule.days.map((item) => WD_SHORT[item - 1]).join(", ")}`;
  if (rule.unit === "month" && day) return `${head}, ${day}-го`;
  if (rule.unit === "year" && day)
    return `${head}, ${day} ${MONTHS[Number(rule.anchor!.slice(5, 7)) - 1]}`;
  return head;
}

function startRule(unit: Unit, base: string): RepeatRule {
  return {
    every: 1,
    unit,
    until: "",
    days: unit === "week" ? [weekdayOf(base)] : undefined,
    anchor: unit === "month" || unit === "year" ? base : undefined,
  };
}

function Stepper({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <span className="op-stepper" role="group" aria-label="Периодичность">
      <button
        type="button"
        aria-label="Меньше"
        disabled={value <= 1}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      <output aria-live="polite">{value}</output>
      <button
        type="button"
        aria-label="Больше"
        disabled={value >= 99}
        onClick={() => onChange(value + 1)}
      >
        +
      </button>
    </span>
  );
}

function Weekdays({
  value,
  onChange,
}: {
  value: number[];
  onChange: (days: number[]) => void;
}) {
  return (
    <div className="rp-days" role="group" aria-label="Дни недели">
      {WD_SHORT.map((label, index) => {
        const day = index + 1;
        const on = value.includes(day);
        return (
          <button
            type="button"
            key={day}
            aria-pressed={on}
            aria-label={WD_FULL[index]}
            className={on ? "is-on" : ""}
            onClick={() => {
              // Хотя бы один день остается отмеченным.
              if (on && value.length === 1) return;
              onChange(
                on
                  ? value.filter((item) => item !== day)
                  : [...value, day].sort((left, right) => left - right),
              );
            }}
          >
            {capital(label)}
          </button>
        );
      })}
    </div>
  );
}

function MonthGrid({
  value,
  onChange,
}: {
  value: number;
  onChange: (month: number) => void;
}) {
  return (
    <div className="rp-months" role="group" aria-label="Месяц">
      {MONTHS_SHORT.map((name, index) => (
        <button
          type="button"
          key={name}
          aria-pressed={value === index + 1}
          className={value === index + 1 ? "is-on" : ""}
          onClick={() => onChange(index + 1)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

function DayGrid({
  value,
  count,
  onChange,
}: {
  value: number;
  count: number;
  onChange: (day: number) => void;
}) {
  return (
    <div className="rp-mdays" role="group" aria-label="Число">
      {Array.from({ length: count }, (_, index) => index + 1).map((day) => (
        <button
          type="button"
          key={day}
          aria-pressed={day === value}
          className={day === value ? "is-on" : ""}
          onClick={() => onChange(day)}
        >
          {day}
        </button>
      ))}
    </div>
  );
}

export function RepeatSheet({
  date,
  value,
  time,
  onSave,
  onClose,
}: {
  date: string;
  value: RepeatRule | null;
  // Время повторных операций из настроек, например 09:00.
  time: string;
  onSave: (rule: RepeatRule | null) => void;
  onClose: () => void;
}) {
  const [rule, setRule] = useState<RepeatRule | null>(
    value ? { ...value, until: "" } : null,
  );
  const [until, setUntil] = useState(value?.until || "");
  const [win, setWin] = useState<"" | "until" | "date">("");
  const anchor = rule?.anchor || date;
  const tab = rule ? rule.unit : "none";

  let summary = "Операция будет записана один раз.";
  let error = false;
  if (rule && until && until <= date) {
    summary = "Дата окончания должна быть позже даты операции.";
    error = true;
  } else if (rule) {
    // Три ближайшие даты: сразу видно, когда появятся операции.
    const next = nextDates(date, { ...rule, until }, 3);
    if (!next.length) {
      summary = "До даты окончания повторов нет.";
      error = true;
    } else {
      summary = `${next.length === 1 ? "Следующая" : "Следующие"}: ${datesText(next, date.slice(0, 4))}.`;
      if (until) {
        const count = nextDates(date, { ...rule, until }, 1000).length;
        summary += ` Всего ${count} ${plural(count, ["повтор", "повтора", "повторов"])}.`;
      }
    }
  }

  if (win === "until")
    return (
      <DateSheet
        title="Повторять до"
        value={until}
        min={addDays(date, 1)}
        onPick={(picked) => {
          setUntil(picked);
          setWin("");
        }}
        onClear={() => {
          setUntil("");
          setWin("");
        }}
        onClose={() => setWin("")}
      />
    );

  if (win === "date" && rule) {
    // У месяца — месяц и число, у года сверху еще год стрелками.
    const back = () => setWin("");
    const [year, month, day] = anchor.split("-").map(Number);
    const isYear = rule.unit === "year";
    const setAnchor = (y: number, m: number, d: number) =>
      setRule({ ...rule, anchor: ymd(y, m, Math.min(d, daysIn(y, m))) });
    return (
      <BottomSheet
        title="Дата повтора"
        className="op-sheet rp rp-win"
        onClose={back}
      >
        {isYear && (
          <div className="period-cal-nav rp-year-nav">
            <button
              type="button"
              aria-label="Предыдущий год"
              onClick={() => setAnchor(year - 1, month, day)}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <strong>{year} год</strong>
            <button
              type="button"
              aria-label="Следующий год"
              onClick={() => setAnchor(year + 1, month, day)}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
        )}
        <p className="rp-cap">Месяц</p>
        <MonthGrid value={month} onChange={(next) => setAnchor(year, next, day)} />
        <p className="rp-cap">Число</p>
        <DayGrid
          value={day}
          count={daysIn(year, month)}
          onChange={(next) => setAnchor(year, month, next)}
        />
        {!isYear && day >= 29 && (
          <p className="op-hint">
            Если в месяце нет такого числа — в последний день.
          </p>
        )}
        {isYear && month === 2 && day === 29 && (
          <p className="op-hint">В невисокосный год — 28 февраля.</p>
        )}
        <button type="button" className="period-sheet-primary" onClick={back}>
          Готово
        </button>
      </BottomSheet>
    );
  }

  return (
    <BottomSheet title="Повтор" className="op-sheet op-repeat rp" onClose={onClose}>
      <div className="op-seg rp-tabs" role="radiogroup" aria-label="Повтор">
        {TABS.map(([id, label]) => (
          <button
            type="button"
            key={id}
            role="radio"
            aria-checked={tab === id}
            className={tab === id ? "is-on" : ""}
            onClick={() => {
              if (tab !== id) setRule(id === "none" ? null : startRule(id, date));
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {rule && (
        <div className="rp-panel">
          {rule.unit === "day" ? (
            <div className="rp-note">
              <b>Одна операция в день</b>
              <span>Время по умолчанию — {time}</span>
            </div>
          ) : (
            // Число без единиц: что оно значит, видно по вкладке
            // и по строке «Следующие».
            <div className="rp-row rp-step">
              <span>Периодичность</span>
              <Stepper
                value={rule.every}
                onChange={(every) => setRule({ ...rule, every })}
              />
            </div>
          )}
          {rule.unit === "week" && (
            <div className="rp-row rp-col">
              <span className="rp-label">По дням</span>
              <Weekdays
                value={rule.days || [weekdayOf(date)]}
                onChange={(days) => setRule({ ...rule, days })}
              />
            </div>
          )}
          {(rule.unit === "month" || rule.unit === "year") && (
            <button
              type="button"
              className="rp-row rp-line"
              onClick={() => setWin("date")}
            >
              <span>Дата</span>
              <b>{rule.unit === "year" ? fullDate(anchor) : dayMonth(anchor)}</b>
              <ChevronRight aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {rule?.unit === "month" && Number(anchor.slice(8)) >= 29 && (
        <p className="op-hint">Если в месяце нет такого числа — в последний день.</p>
      )}
      {rule && (
        <button type="button" className="op-until" onClick={() => setWin("until")}>
          <span>Повторять до</span>
          <b>{until ? fullDate(until) : "Без окончания"}</b>
          <ChevronRight aria-hidden="true" />
        </button>
      )}
      <p className={`op-hint ${error ? "is-error" : ""}`}>{summary}</p>
      <button
        type="button"
        className="period-sheet-primary"
        disabled={error}
        onClick={() => onSave(rule ? { ...rule, until } : null)}
      >
        Готово
      </button>
    </BottomSheet>
  );
}
