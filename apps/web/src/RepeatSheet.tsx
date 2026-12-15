import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { addDays, daysIn, nextDates, scheduleAt, weekdayOf, ymd } from "@evercoin/domain";
import { today, type Plan, type RepeatRule } from "./data";
import { BottomSheet } from "./ui";
import { DateSheet, dayMonth } from "./OperationSheets";
import { capital, weekdays } from "./period";
import "./repeat.css";
import { t, textOf } from "./i18n";

// Окно «Повтор»: вкладки Нет | День | Неделя | Месяц | Год. У недели —
// периодичность и дни, у месяца и года — периодичность и дата, от которой
// считаются повторы. Внизу «Повторять до» и ближайшие даты: по ним видно,
// что значит число в «Периодичности».

type Unit = RepeatRule["unit"];
// Списки по языку: тексты в shared/strings, через запятую
const list = (key: string) => textOf(key).split(",");
const wdShort = () => list("format.weekdaysMon");
const wdFull = () => weekdays("long");
const monthsGen = () => list("format.monthsGen");
const monthsShort = () => list("format.monthsShort").map(capital);
const everyOne = (unit: Unit) => t(`repeat.everyOne.${unit}`);
const tabs = (): Array<[Unit | "none", string]> => [
  ["none", t("repeat.none")],
  ["day", t("period.step.day")],
  ["week", t("period.step.week")],
  ["month", t("period.step.month")],
  ["year", t("period.step.year")],
];

const fullDate = (date: string) => `${dayMonth(date)} ${date.slice(0, 4)}`;
const andList = (items: string[]) =>
  items.length === 1
    ? items[0]
    : t("format.andList", { list: items.slice(0, -1).join(", "), last: items[items.length - 1] });

// Даты повторов операции от даты base: позже after и не позже даты
// окончания (packages/domain, их же считает сервер)
export { nextDates };

function daysText(days: number[]) {
  const sorted = [...days].sort((left, right) => left - right);
  if (sorted.length === 7) return t("repeat.everyDay");
  if (sorted.join() === "1,2,3,4,5") return t("repeat.weekdays");
  if (sorted.join() === "6,7") return t("repeat.weekends");
  if (sorted.length === 1) return t("repeat.onDay", { day: list("repeat.weekdaysDat")[sorted[0] - 1] });
  const names = sorted.map((day) => wdShort()[day - 1]);
  return t("repeat.onDay", { day: andList(names) });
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
      groups.push(`${andList(days)} ${monthsGen()[Number(month.slice(5)) - 1]}`);
    }
    parts.push(groups.join(", ") + (year === baseYear ? "" : ` ${year}`));
  }
  return parts.join(", ");
}

// Подпись кнопки «Повтор» в окне операции.
export function repeatLabel(rule: RepeatRule | null): string {
  if (!rule) return "";
  if (rule.unit === "day") return everyOne("day");
  if (rule.every > 1)
    return rule.unit === "month" && rule.every === 6
      ? t("repeat.halfYear")
      : t(`repeat.onceIn.${rule.unit}`, { count: rule.every });
  if (rule.unit === "week" && rule.days?.length)
    return capital(daysText(rule.days));
  return everyOne(rule.unit);
}

// Коротко о повторе для списка повторов и окна удаления:
// «Каждый месяц, 10-го», «Каждую неделю, вс».
export function repeatSummary(rule: RepeatRule) {
  const head =
    rule.every === 1
      ? everyOne(rule.unit)
      : t(`repeat.everyN.${rule.unit}`, { count: rule.every });
  const day = rule.anchor ? Number(rule.anchor.slice(8, 10)) : 0;
  if (rule.unit === "week" && rule.days?.length)
    return `${head}, ${rule.days.map((item) => wdShort()[item - 1]).join(", ")}`;
  if (rule.unit === "month" && day) return `${head}, ${t("repeat.monthDay", { day })}`;
  if (rule.unit === "year" && day)
    return `${head}, ${day} ${monthsGen()[Number(rule.anchor!.slice(5, 7)) - 1]}`;
  return head;
}
// Строка «Запланировано»: «Каждый месяц, 10-го, за 1 день», «Один раз»
export const planSummary = (plan: Pick<Plan, "repeat" | "mode" | "before">) =>
  (plan.repeat ? repeatSummary(plan.repeat) : t("plans.once")) +
  (plan.mode === "reminder" && plan.before ? `, ${beforeText(plan.before).toLowerCase()}` : "");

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
    <span className="op-stepper" role="group" aria-label={t("repeat.frequency")}>
      <button
        type="button"
        aria-label={t("repeat.less")}
        disabled={value <= 1}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      <output aria-live="polite">{value}</output>
      <button
        type="button"
        aria-label={t("repeat.more")}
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
    <div className="rp-days" role="group" aria-label={t("repeat.weekdaysLabel")}>
      {list("repeat.weekdayButtons").map((label, index) => {
        const day = index + 1;
        const on = value.includes(day);
        return (
          <button
            type="button"
            key={day}
            aria-pressed={on}
            aria-label={wdFull()[index]}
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
    <div className="rp-months" role="group" aria-label={t("repeat.month")}>
      {monthsShort().map((name, index) => (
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
    <div className="rp-mdays" role="group" aria-label={t("repeat.dayOfMonth")}>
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

// «В этот же день», «За 1 день»
export const beforeText = (days: number) => (days ? t("plans.before", { count: days }) : t("plans.sameDay"));
const BEFORE = [0, 1, 2, 3, 7];

// Что сделать в день: записать операцию или только напомнить
export function ModeSeg({
  value,
  onChange,
  className = "",
}: {
  value: Plan["mode"];
  onChange: (mode: Plan["mode"]) => void;
  className?: string;
}) {
  return (
    <div className={`op-seg op-mode ${className}`} role="radiogroup" aria-label={t("plans.modeLabel")}>
      {(["operation", "reminder"] as const).map((mode) => (
        <button
          type="button"
          key={mode}
          role="radio"
          aria-checked={mode === value}
          className={mode === value ? "is-on" : ""}
          onClick={() => onChange(mode)}
        >
          {t(`plans.mode.${mode}`)}
        </button>
      ))}
    </div>
  );
}

// Ближайшая дата расписания, не раньше from
function firstDate(rule: RepeatRule, from: string): string {
  if (rule.unit === "day") return from;
  if (rule.unit === "week") {
    const days = rule.days?.length ? rule.days : [weekdayOf(from)];
    return days.includes(weekdayOf(from)) ? from : (nextDates(from, rule, 1)[0] ?? from);
  }
  return nextDates(addDays(from, -1), rule, 1)[0] ?? from;
}

// Расписание строки «Запланировано»: число то же — отсчет от ближайшей даты
export function planRule(rule: RepeatRule, date: string): RepeatRule {
  const next = scheduleAt(rule, date) as RepeatRule;
  return next.anchor && next.anchor.slice(8) === date.slice(8) ? { ...next, anchor: date } : next;
}
// Ближайшая дата нового расписания: у месяца и года ее задает их дата,
// у дней и недель — прежняя ближайшая
export const planDate = (rule: RepeatRule, date: string) =>
  firstDate(rule, date > today && (rule.unit === "day" || rule.unit === "week") ? date : today);

export function RepeatSheet({
  date,
  value,
  time,
  plan,
  onSave,
  onClose,
}: {
  date: string;
  value: RepeatRule | null;
  // Время повторных операций из настроек, например 09:00.
  time: string;
  // Строка «Запланировано»: date — ближайшая дата, на нее еще ничего
  // не записано. Записать или напомнить выбирают в самом окне операции
  plan?: Pick<Plan, "mode" | "before">;
  onSave: (rule: RepeatRule | null, before: number) => void;
  onClose: () => void;
}) {
  const [rule, setRule] = useState<RepeatRule | null>(
    value ? { ...(plan ? planRule(value, date) : value), until: "" } : null,
  );
  const [mode, setMode] = useState<Plan["mode"]>(plan?.mode ?? value?.mode ?? "operation");
  const [before, setBefore] = useState(plan?.before ?? value?.before ?? 0);
  const [until, setUntil] = useState(value?.until || "");
  const [win, setWin] = useState<"" | "until" | "date" | "before">("");
  const anchor = rule?.anchor || date;
  const tab = rule ? rule.unit : "none";

  // У запланированного ближайшая дата — сама первая из «Следующих»
  const from = plan && rule ? planDate(rule, date) : date;
  const nextFrom = (limit: number) => {
    const dates = nextDates(from, { ...rule!, until }, limit);
    return plan && (!until || from <= until) ? [from, ...dates].slice(0, limit) : dates;
  };
  let summary = t(plan ? (plan.mode === "reminder" ? "plans.onceRemind" : "plans.onceRecord") : "repeat.once");
  let error = false;
  if (rule && until && (plan ? until < from : until <= date)) {
    summary = t("repeat.untilEarly");
    error = true;
  } else if (rule) {
    // Три ближайшие даты: сразу видно, когда появятся операции.
    const next = nextFrom(3);
    if (!next.length) {
      summary = t("repeat.noneUntil");
      error = true;
    } else {
      summary = t("repeat.next", { count: next.length, dates: datesText(next, date.slice(0, 4)) });
      if (until) {
        const count = nextFrom(1000).length;
        summary += " " + t("repeat.total", { count });
      }
    }
  }

  if (win === "before")
    return (
      <BottomSheet title={t("plans.when")} className="st-sheet" onClose={() => setWin("")}>
        <div className="period-steps" role="radiogroup" aria-label={t("plans.when")}>
          {BEFORE.map((days) => (
            <button
              type="button"
              key={days}
              role="radio"
              aria-checked={days === before}
              className={days === before ? "is-on" : ""}
              onClick={() => {
                setBefore(days);
                setWin("");
              }}
            >
              <span className="period-step-radio" />
              <span>
                <strong>{beforeText(days)}</strong>
              </span>
            </button>
          ))}
        </div>
        <p className="st-sheet-note">{t("plans.whenNote", { time })}</p>
      </BottomSheet>
    );

  if (win === "until")
    return (
      <DateSheet
        title={t("repeat.until")}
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
        title={t("repeat.date")}
        className="op-sheet rp rp-win"
        onClose={back}
      >
        {isYear && (
          <div className="period-cal-nav rp-year-nav">
            <button
              type="button"
              aria-label={t("period.prev.year")}
              onClick={() => setAnchor(year - 1, month, day)}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <strong>{t("period.yearTitle", { year })}</strong>
            <button
              type="button"
              aria-label={t("period.next.year")}
              onClick={() => setAnchor(year + 1, month, day)}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
        )}
        <p className="rp-cap">{t("repeat.month")}</p>
        <MonthGrid value={month} onChange={(next) => setAnchor(year, next, day)} />
        <p className="rp-cap">{t("repeat.dayOfMonth")}</p>
        <DayGrid
          value={day}
          count={daysIn(year, month)}
          onChange={(next) => setAnchor(year, month, next)}
        />
        {!isYear && day >= 29 && (
          <p className="op-hint">
            {t("repeat.lastDay")}
          </p>
        )}
        {isYear && month === 2 && day === 29 && (
          <p className="op-hint">{t("repeat.leap")}</p>
        )}
        <button type="button" className="period-sheet-primary" onClick={back}>
          {t("common.done")}
        </button>
      </BottomSheet>
    );
  }

  return (
    <BottomSheet title={t("composer.repeat")} className="op-sheet op-repeat rp" onClose={onClose}>
      <div className="op-seg rp-tabs" role="radiogroup" aria-label={t("composer.repeat")}>
        {tabs().map(([id, label]) => (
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
              <b>{t(mode === "reminder" ? "plans.oncePerDay" : "repeat.oncePerDay")}</b>
              <span>{t("repeat.defaultTime", { time })}</span>
            </div>
          ) : (
            // Число без единиц: что оно значит, видно по вкладке
            // и по строке «Следующие».
            <div className="rp-row rp-step">
              <span>{t("repeat.frequency")}</span>
              <Stepper
                value={rule.every}
                onChange={(every) => setRule({ ...rule, every })}
              />
            </div>
          )}
          {rule.unit === "week" && (
            <div className="rp-row rp-col">
              <span className="rp-label">{t("repeat.byDays")}</span>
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
              <span>{t("composer.date")}</span>
              <b>{rule.unit === "year" ? fullDate(anchor) : dayMonth(anchor)}</b>
              <ChevronRight aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {rule?.unit === "month" && Number(anchor.slice(8)) >= 29 && (
        <p className="op-hint">{t("repeat.lastDay")}</p>
      )}
      {rule && !plan && (
        <>
          <p className="rp-cap rp-mode">{t("plans.modeLabel")}</p>
          <ModeSeg value={mode} onChange={setMode} />
        </>
      )}
      {mode === "reminder" && (rule || plan) && (
        <button type="button" className="op-until" onClick={() => setWin("before")}>
          <span>{t("plans.when")}</span>
          <b>{t("plans.whenValue", { when: beforeText(before), time })}</b>
          <ChevronRight aria-hidden="true" />
        </button>
      )}
      {rule && (
        <button type="button" className="op-until" onClick={() => setWin("until")}>
          <span>{t("repeat.until")}</span>
          <b>{until ? fullDate(until) : t("sheets.noEnd")}</b>
          <ChevronRight aria-hidden="true" />
        </button>
      )}
      <p className={`op-hint ${error ? "is-error" : ""}`}>{summary}</p>
      <button
        type="button"
        className="period-sheet-primary"
        disabled={error}
        onClick={() => {
          if (!rule) return onSave(null, before);
          const { mode: _mode, before: _before, ...schedule } = rule;
          onSave(
            { ...schedule, until, ...(!plan && mode === "reminder" ? { mode, before } : {}) },
            before,
          );
        }}
      >
        {t("common.done")}
      </button>
    </BottomSheet>
  );
}
