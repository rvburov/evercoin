// Части карточки и экрана счета: плашка расчета, полоса, факты, график, выбор
import { useState, type ReactNode } from "react";
import { Building2, ChevronRight } from "lucide-react";
import type { PayRow } from "@evercoin/domain";
import type { Plan } from "./accounts";
import { amountText, formatAmount, parseAmount } from "./fields";
import { locale, t } from "./i18n";
import { rub } from "./OperationSheets";
import { BottomSheet, ScreenHeader } from "./ui";
import "./settings.css";
import "./operation.css";
import "./period.css";
import "./archive.css";
import "./account.css";

const at = (date: string) => new Date(`${date}T00:00:00Z`);
const format = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale(), { timeZone: "UTC", ...options }).format(at(date));
// «25 декабря», «25 декабря 2026», «25 дек», «25 дек 2026»
export const longDay = (date: string) => format(date, { day: "numeric", month: "long" });
export const fullDay = (date: string) => `${longDay(date)} ${date.slice(0, 4)}`;
export const shortDay = (date: string) => format(date, { day: "numeric", month: "short" }).replace(".", "");
export const shortFull = (date: string) => `${shortDay(date)} ${date.slice(0, 4)}`;
// Сумма до рубля: в графике копейки мешают читать
export const whole = (sum: number, currency?: string) => rub(Math.round(sum / 100) * 100, currency);
export const bare = (sum: number) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(Math.round(sum / 100));
export const percent = (share: number) => `${new Intl.NumberFormat(locale(), { maximumFractionDigits: 2 }).format(share / 100)} %`;

export const Meter = ({ share, debt }: { share: number; debt?: boolean }) => (
  <i className={`mt ${debt ? "is-debt" : ""}`} aria-hidden="true">
    <em style={{ width: `${Math.max(share > 0 ? 1 : 0, Math.min(share, 1) * 100)}%` }} />
  </i>
);
export type ResultRow = [label: string, value: string, sub?: string];
// Что посчитало приложение: белая плашка сразу под полями
export const Result = ({ rows, link, onLink, children }: { rows: ResultRow[]; link?: string; onLink?: () => void; children?: ReactNode }) => (
  <div className="fx">
    {rows.map(([label, value, sub], index) => (
      <div key={label} className={`fx-row ${index ? "" : "is-main"}`}>
        <span>
          {label}
          {sub && <small>{sub}</small>}
        </span>
        <b>{value}</b>
      </div>
    ))}
    {children}
    {link && (
      <button type="button" className="fx-link" onClick={onLink}>
        {link}
        <ChevronRight aria-hidden="true" />
      </button>
    )}
  </div>
);
export const Hero = ({ label, value, sub, share, debt, left, right }: { label: string; value: string; sub?: ReactNode; share?: number; debt?: boolean; left?: string; right?: string }) => (
  <div className="hr">
    <small>{label}</small>
    <strong>{value}</strong>
    {sub && <p className="hr-sub">{sub}</p>}
    {share !== undefined && <Meter share={share} debt={debt} />}
    {(left || right) && (
      <p className="hr-ends">
        <span>{left}</span>
        <span>{right}</span>
      </p>
    )}
  </div>
);
export const Facts = ({ rows }: { rows: [string, ReactNode][] }) =>
  rows.length > 0 && (
    <dl className="ar-facts">
      {rows.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
export const Next = ({ title, sum, lines, icon }: { title: string; sum: string; lines: string[]; icon: ReactNode }) => (
  <div className="nx">
    <span className="st-icon" aria-hidden="true">{icon}</span>
    <span className="st-text">
      <span className="st-label">{title}</span>
      {lines.map((line) => <small key={line}>{line}</small>)}
    </span>
    <b>{sum}</b>
  </div>
);
export const Line = ({ icon, label, sub, value, onClick }: { icon: ReactNode; label: string; sub?: string; value?: ReactNode; onClick?: () => void }) => {
  const body = (
    <>
      {icon}
      <span className="st-text">
        <span className="st-label">{label}</span>
        {sub && <small>{sub}</small>}
      </span>
      {value}
      {onClick && <ChevronRight className="st-chev" aria-hidden="true" />}
    </>
  );
  return onClick ? (
    <button type="button" className="st-row" onClick={onClick}>{body}</button>
  ) : (
    <div className="st-row">{body}</div>
  );
};
export const Sign = ({ children }: { children: ReactNode }) => <span className="st-icon" aria-hidden="true">{children}</span>;
// Круг человека: первая буква имени, у организации — дом
export const Face = ({ name, org }: { name: string; org?: boolean }) => (
  <span className="pp" aria-hidden="true">{org ? <Building2 /> : (name.trim()[0] ?? "").toUpperCase()}</span>
);

// Сумма в белом окне: что вводят — крупно справа
export function SumRow({ label, sub, value, sign, onChange, autoFocus }: { label: string; sub?: string; value: number; sign: string; onChange: (sum: number) => void; autoFocus?: boolean }) {
  const [text, setText] = useState(amountText(value, false));
  const shown = (parseAmount(text) ?? 0) === value ? text : amountText(value, false);
  return (
    <label className="in">
      <span>
        {label}
        {sub && <small>{sub}</small>}
      </span>
      <b>
        <input
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          aria-label={label}
          autoFocus={autoFocus}
          size={Math.max(shown.length, 1)}
          value={shown}
          onChange={(event) => {
            const next = formatAmount(event.target.value, false);
            setText(next);
            onChange(parseAmount(next) ?? 0);
          }}
        />{" "}
        {sign}
      </b>
    </label>
  );
}
export const Seg = <T extends string>({ label, options, value, onChange }: { label: string; options: readonly (readonly [T, string])[]; value: T; onChange: (value: T) => void }) => (
  <div className="op-seg" role="radiogroup" aria-label={label}>
    {options.map(([id, text]) => (
      <button type="button" key={id} role="radio" aria-checked={id === value} className={id === value ? "is-on" : ""} onClick={() => onChange(id)}>
        {text}
      </button>
    ))}
  </div>
);
export interface ChoiceRow<T extends string> {
  id: T;
  title: string;
  sub?: string;
  sums?: string;
  icon?: ReactNode;
  // Заголовок группы над строкой
  head?: string;
}
export const Choices = <T extends string>({ label, rows, value, onPick, className = "" }: { label: string; rows: ChoiceRow<T>[]; value?: T; onPick: (id: T) => void; className?: string }) => (
  <div className={`period-steps ac-choices ${className}`} role="radiogroup" aria-label={label}>
    {rows.flatMap((row) => [
      row.head && <h4 key={`h-${row.id}`}>{row.head}</h4>,
      <button type="button" key={row.id} role="radio" aria-checked={row.id === value} className={row.id === value ? "is-on" : ""} onClick={() => onPick(row.id)}>
        <span className="period-step-radio" />
        <span className="ch">
          <strong>{row.title}</strong>
          {row.sub && <small>{row.sub}</small>}
          {row.sums && <em>{row.sums}</em>}
        </span>
        {row.icon && <b className="st-cur" aria-hidden="true">{row.icon}</b>}
      </button>,
    ])}
  </div>
);
export const ChoiceSheet = <T extends string>({ title, note, onClose, ...rest }: { title: string; note?: string; onClose: () => void; rows: ChoiceRow<T>[]; value?: T; onPick: (id: T) => void; className?: string }) => (
  <BottomSheet title={title} className="st-sheet ac-sheet" onClose={onClose}>
    <div data-scroll className="ac-scroll">
      <Choices label={title} {...rest} />
    </div>
    {note && <p className="st-sheet-note">{note}</p>}
  </BottomSheet>
);

// ---------- график ----------

// Столбик — платеж: снизу долг, сверху проценты. Прошлые бледнее
function PayChart({ rows, passed }: { rows: PayRow[]; passed: number }) {
  const W = 354;
  const H = 84;
  const slot = W / rows.length;
  const gap = slot > 5 ? 2.2 : slot * 0.3;
  const top = Math.max(...rows.map((row) => row.pay), 1);
  const years = [...new Set(rows.map((row) => row.date.slice(0, 4)))].slice(1);
  const step = Math.ceil(years.length / 6);
  const now = passed > 0 && passed < rows.length ? (passed + 0.5) * slot : undefined;
  return (
    <div className="gp-chart">
      <p>
        <b>{t("acc.chart.title")}</b>
        <span><i className="is-interest" />{t("acc.chart.interest")}</span>
        <span><i className="is-debt" />{t("acc.chart.debt")}</span>
      </p>
      <svg viewBox={`0 0 ${W} ${H + 20}`} role="img" aria-label={t("acc.chart.label")}>
        {rows.map((row, index) => {
          const debt = (row.principal / top) * (H - 2);
          const interest = (row.interest / top) * (H - 2);
          const x = index * slot + gap / 2;
          return (
            <g key={row.date} opacity={index < passed ? 0.36 : 1}>
              <rect x={x} y={H - debt} width={slot - gap} height={debt} className="is-debt" />
              <rect x={x} y={H - debt - (debt && interest ? 1.6 : 0) - interest} width={slot - gap} height={interest} rx={Math.min(1.8, interest / 2)} className="is-interest" />
            </g>
          );
        })}
        <line x1="0" x2={W} y1={H + 0.5} y2={H + 0.5} className="is-axis" />
        {years.map((year, index) => {
          const x = rows.findIndex((row) => row.date.startsWith(year)) * slot;
          if (index % step || x > W - 26 || (now !== undefined && Math.abs(x + 12 - now) < 42)) return null;
          return <text key={year} x={x} y={H + 15}>{year}</text>;
        })}
        {now !== undefined && <text className="is-strong" x={Math.min(Math.max(now, 22), W - 22)} y={H + 15} textAnchor="middle">{t("acc.chart.now")}</text>}
      </svg>
    </div>
  );
}
// Дата, проценты и остаток вклада; у кредита — платеж и часть в долг
export function PayTable({ rows, passed, saving }: { rows: PayRow[]; passed: number; saving?: boolean }) {
  const heads = saving ? (["date", "interest", "onDeposit"] as const) : (["date", "pay", "interest", "principal", "left"] as const);
  return (
    <div className="gp-tb" role="table" aria-label={t(saving ? "acc.schedule.accruals" : "acc.schedule.title")}>
      <div className={`gp-tr is-head ${saving ? "is-3" : ""}`} role="row">
        {heads.map((key) => <span key={key} role="columnheader">{t(`acc.schedule.${key}`)}</span>)}
      </div>
      {rows.map((row, index) => {
        const year = row.date.slice(0, 4);
        const cells = saving ? [row.interest, row.left] : [row.pay, row.interest, row.principal, row.left];
        return [
          (index === 0 || rows[index - 1]!.date.slice(0, 4) !== year) && <p className="gp-year" key={`y${row.date}`}>{year}</p>,
          <div key={row.date} role="row" className={`gp-tr ${saving ? "is-3" : ""} ${index < passed ? "is-paid" : index === passed ? "is-next" : ""}`}>
            <span role="cell">{shortDay(row.date)}</span>
            {cells.map((sum, cell) => <span key={cell} role="cell">{bare(sum)}</span>)}
          </div>,
        ];
      })}
    </div>
  );
}
// Экран «График платежей»: из карточки счета и с экрана счета
export function SchedulePage({ plan, saving, currency, onBack }: { plan: Plan; saving?: boolean; currency: string; onBack: () => void }) {
  const { rows, passed } = plan;
  const next = rows[passed] ?? rows.at(-1);
  const last = rows.at(-1);
  if (!next || !last) return null;
  return (
    <section className="settings-screen st">
      <ScreenHeader title={t(saving ? "acc.schedule.accruals" : "acc.schedule.title")} onBack={onBack} />
      <div className="st-scroll ac is-page">
        <div className="gp-top">
          <span>{t(saving ? "acc.schedule.interest" : "acc.schedule.pay")}<b>{whole(next.pay, currency)}</b></span>
          <span>{t("acc.schedule.rest")}<b>{t("acc.ofCount", { left: rows.length - passed, all: rows.length })}</b></span>
          <span>{t(saving ? "acc.schedule.ends" : "acc.schedule.closes")}<b>{shortFull(last.date)}</b></span>
        </div>
        {!saving && rows.length > 1 && <PayChart rows={rows} passed={passed} />}
        {saving && <div className="gp-gap" />}
        <PayTable rows={rows} passed={passed} saving={saving} />
      </div>
    </section>
  );
}
