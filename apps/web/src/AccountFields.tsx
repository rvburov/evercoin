// Условия счета в карточке: кредит и займ, кредитная карта, долги, вклад,
// вложения. Вводят сумму, ставку и срок, остальное уже заполнено
import { useState, type ReactNode } from "react";
import { Building2, CreditCard, HandCoins, Landmark, Plus, Trash2, UserRound } from "lucide-react";
import { MAX_RATE, cardFree, isRate, totalOf, type LoanView, type Method, type PayRow, type TermUnit } from "@evercoin/domain";
import {
  LOAN_GROUPS, balanceFrom, debtTotals, isCredit, peopleOf, planOf, settle, usedShare, yearAhead,
  type AccountForm, type Plan, type Settled, type View,
} from "./accounts";
import { accountTypeOf, currencyOf, newId, signOf, today, type Currency, type FinanceItem, type FinanceState } from "./data";
import { PickSheet, amountText, formatAmount, formatRate, parseAmount, parseRate, rateText } from "./fields";
import { DateSheet } from "./OperationSheets";
import { ModeSeg, beforeText } from "./RepeatSheet";
import { ChoiceSheet, Meter, Result, Seg, SumRow, bare, fullDay, longDay, percent, shortFull, whole, type ResultRow } from "./accountParts";
import { BottomSheet } from "./ui";
import { t } from "./i18n";

const VIEW_ICONS: Record<LoanView, ReactNode> = {
  "bank-loan": <Landmark />,
  "credit-card": <CreditCard />,
  "org-loan": <Building2 />,
  "person-loan": <UserRound />,
  "org-lent": <Building2 />,
  "person-lent": <UserRound />,
  debts: <HandCoins />,
};
export function ViewSheet({ value, onPick, onClose }: { value?: View; onPick: (view: LoanView) => void; onClose: () => void }) {
  return (
    <ChoiceSheet
      title={t("acc.view.label")}
      className="vd"
      value={value as LoanView | undefined}
      rows={LOAN_GROUPS.flatMap(([group, views]) =>
        views.map((id: LoanView, index: number) => ({
          id,
          title: t(`acc.view.${id}`),
          sub: t(`acc.viewHint.${id}`),
          icon: VIEW_ICONS[id],
          ...(index ? {} : { head: t(`acc.group.${group}`) }),
        })),
      )}
      onPick={onPick}
      onClose={onClose}
    />
  );
}

// ---------- поля ----------

export const Row = ({ label, value, none, onClick, children }: { label: string; value: ReactNode; none?: boolean; onClick: () => void; children?: ReactNode }) => (
  <button type="button" className="item-editor-card item-editor-row" onClick={onClick}>
    <span>
      <small>{label}</small>
      <b className={none ? "is-none" : ""}>{value}</b>
    </span>
    {children}
  </button>
);
export function MoneyField({ label, value, sign, placeholder = "0", onChange }: { label: string; value: number; sign: string; placeholder?: string; onChange: (sum: number) => void }) {
  const [text, setText] = useState(amountText(value, false));
  const shown = (parseAmount(text) ?? 0) === value ? text : amountText(value, false);
  return (
    <label className="item-editor-card item-editor-row">
      <span>
        <small>{label}</small>
        <input
          className="item-editor-amount"
          inputMode="decimal"
          autoComplete="off"
          placeholder={placeholder}
          value={shown}
          onChange={(event) => {
            const next = formatAmount(event.target.value, false);
            setText(next);
            onChange(parseAmount(next) ?? 0);
          }}
        />
      </span>
      <em className="item-editor-sign">{sign}</em>
    </label>
  );
}
function RateField({ label, value, unit, onUnit, onChange }: { label: string; value: number; unit: ReactNode; onUnit?: () => void; onChange: (rate: number) => void }) {
  const [text, setText] = useState(rateText(value));
  const shown = (parseRate(text) ?? 0) === value ? text : rateText(value);
  return (
    <div className="item-editor-card item-editor-row">
      <label>
        <small>{label}</small>
        <input
          className="item-editor-amount"
          inputMode="decimal"
          autoComplete="off"
          aria-label={label}
          placeholder={t("acc.noRate")}
          value={shown}
          onChange={(event) => {
            const next = formatRate(event.target.value);
            setText(next);
            onChange(Math.min(parseRate(next) ?? 0, MAX_RATE));
          }}
        />
      </label>
      {onUnit ? (
        <button type="button" className="item-editor-unit" aria-label={t("acc.rateUnit")} onClick={onUnit}>{unit}</button>
      ) : (
        <span className="item-editor-unit is-plain">{unit}</span>
      )}
    </div>
  );
}
function CountField({ label, value, max, unit, onChange }: { label: string; value: number; max: number; unit: string; onChange: (count: number) => void }) {
  return (
    <div className="item-editor-card item-editor-row">
      <label>
        <small>{label}</small>
        <input
          className="item-editor-amount"
          inputMode="numeric"
          autoComplete="off"
          aria-label={label}
          placeholder="—"
          value={value || ""}
          onChange={(event) => onChange(Math.min(Number(event.target.value.replace(/\D/g, "")), max))}
        />
      </label>
      <span className="item-editor-unit is-plain">{unit}</span>
    </div>
  );
}
export const termText = (form: Pick<AccountForm, "count" | "unit" | "until">) =>
  form.count ? t(`acc.term.${form.unit}`, { count: form.count }) : form.until ? t("acc.term.to", { date: shortFull(form.until) }) : t("acc.term.none");

// Срок: число и единица, дата или без срока
function TermSheet({ form, isSaving, onSave, onClose }: { form: AccountForm; isSaving: boolean; onSave: (patch: Partial<AccountForm>) => void; onClose: () => void }) {
  const [count, setCount] = useState(form.count);
  const [unit, setUnit] = useState<TermUnit>(form.unit);
  const [date, setDate] = useState(false);
  if (date)
    return (
      <DateSheet
        title={t("acc.term.date")}
        value={form.until}
        min={form.start > today ? form.start : today}
        onPick={(until) => onSave({ count: 0, until })}
        onClose={() => setDate(false)}
      />
    );
  return (
    <BottomSheet title={t("acc.term.label")} className="op-sheet" onClose={onClose}>
      <label className="in">
        <span>{t("acc.term.howLong")}</span>
        <b>
          <input
            inputMode="numeric"
            autoComplete="off"
            placeholder="0"
            aria-label={t("acc.term.howLong")}
            size={3}
            value={count || ""}
            onChange={(event) => setCount(Math.min(Number(event.target.value.replace(/\D/g, "")), unit === "day" ? 20_000 : unit === "month" ? 600 : 50))}
          />
        </b>
      </label>
      <Seg
        label={t("acc.term.label")}
        options={(["day", "month", "year"] as const).map((id) => [id, t(`acc.term.units.${id}`)] as const)}
        value={unit}
        onChange={setUnit}
      />
      <button type="button" className="op-text-button" onClick={() => setDate(true)}>{t("acc.term.byDate")}</button>
      <button type="button" className="op-text-button" onClick={() => onSave({ count: 0, until: "" })}>{t(isSaving ? "acc.term.noneSaving" : "acc.term.none")}</button>
      <button
        type="button"
        className="period-sheet-primary"
        onClick={() => onSave({ count: unit === "year" ? Math.min(count, 50) : unit === "month" ? Math.min(count, 600) : count, unit, until: "" })}
      >
        {t("common.done")}
      </button>
    </BottomSheet>
  );
}
function Ask<T extends string>({ label, options, value, note, onChange }: { label: string; options: readonly (readonly [T, string])[]; value: T; note: string; onChange: (value: T) => void }) {
  return (
    <div className="aq">
      <p>{label}</p>
      <Seg label={label} options={options} value={value} onChange={onChange} />
      <small>{note}</small>
    </div>
  );
}
export function DaySheet({ title, value, none, note, onPick, onClose }: { title: string; value?: number; none?: string; note?: string; onPick: (day?: number) => void; onClose: () => void }) {
  return (
    <BottomSheet title={title} className="st-sheet" onClose={onClose}>
      <div className="period-cal-grid item-editor-days" role="radiogroup" aria-label={title}>
        {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
          <button type="button" key={day} role="radio" aria-checked={day === value} className={`period-cal-day ${day === value ? "in start end" : ""}`} onClick={() => onPick(day)}>
            <b>{day}</b>
          </button>
        ))}
      </div>
      {none && <button type="button" className="op-text-button" onClick={() => onPick(undefined)}>{none}</button>}
      <p className="st-sheet-note">{note ?? t("item.interest.dayNote")}</p>
    </BottomSheet>
  );
}

type Open = "" | "rate" | "term" | "start" | "day" | "accrual" | "how" | "method" | "money" | "payer" | "tile" | "payout" | "payoutAccount" | "before" | "month" | "remind" | "dividends" | "papers";

export interface FieldsProps {
  form: AccountForm;
  onChange: (patch: Partial<AccountForm>) => void;
  // Сохраненный счет и книга с черновиком: график считается по ним
  item: FinanceItem;
  draft: FinanceState;
  draftItem: FinanceItem;
  isNew: boolean;
  balance: number;
  currency: Currency;
  onSchedule: (plan: Plan) => void;
  // Поле валюты: стоит внизу условий
  children: ReactNode;
}

export function AccountFields(props: FieldsProps) {
  const { form, onChange, item, draft, draftItem, isNew, balance, currency, onSchedule, children } = props;
  const [open, setOpen] = useState<Open>("");
  const { view } = form;
  const sign = signOf(currency);
  const done = settle(form);
  const credit = isCredit(view);
  const lent = credit && done.side === "asset";
  const set = (patch: Partial<AccountForm>) => {
    onChange(patch);
    setOpen("");
  };
  const accounts = draft.items.filter(
    (other) => other.kind === "account" && !other.archived && other.id !== item.id && accountTypeOf(other) !== "loan" && currencyOf(other) === currency,
  );
  const nameOf = (id: string) => draft.items.find((other) => other.id === id && !other.archived)?.name;
  const plan = done.rule && view !== "credit-card" ? planOf(draft, draftItem) : undefined;
  const left = balanceFrom(form, { isNew, balance }, done);
  const dated = form.start || today;

  if (view === "debts") {
    const totals = debtTotals(peopleOf(draft, item), balance);
    return (
      <>
        <Result
          rows={[
            [t("acc.debts.rest"), whole(balance, currency), t("acc.debts.restHint")],
            [t("acc.debts.mine"), whole(totals.mine, currency)],
            [t("acc.debts.theirs"), whole(totals.theirs, currency)],
          ]}
        />
        {children}
      </>
    );
  }

  const rateRow = (
    <RateField label={t("acc.rate")} value={form.rate} unit={t(`acc.per.${form.rateUnit}`)} onUnit={() => setOpen("rate")} onChange={(rate) => onChange({ rate })} />
  );
  const termRow = (
    <Row label={t("acc.term.label")} value={termText(form)} none={!form.count && !form.until} onClick={() => setOpen("term")} />
  );
  const tiles = draft.items.filter((other) => other.kind === (done.side === "debt" ? "expense" : "income") && !other.archived && !other.system);
  const tileRow = isRate(done.rate) && (
    <Row label={t(done.side === "debt" ? "item.interest.tileExpense" : "item.interest.tileIncome")} value={nameOf(form.itemId) ?? t(done.side === "debt" ? "interest.expense" : "interest.income")} onClick={() => setOpen("tile")} />
  );
  const modeRow = (
    <div className="item-editor-card item-editor-mode">
      <small>{t(view === "deposit" || view === "invest" ? "acc.onPayout" : "item.interest.onPayDay")}</small>
      <ModeSeg value={done.mode} onChange={(mode) => onChange({ mode })} />
    </div>
  );
  const beforeRow = (label: string) => <Row label={label} value={beforeText(done.before)} onClick={() => setOpen("before")} />;
  const first = plan?.rows[0] ?? done.rows[0];

  let body: ReactNode;
  if (view === "credit-card") {
    const debt = left;
    body = (
      <>
        <MoneyField label={t("acc.card.limit")} value={form.limit} sign={sign} placeholder={t("acc.card.limitEmpty")} onChange={(limit) => onChange({ limit })} />
        <MoneyField label={t("acc.card.debt")} value={debt} sign={sign} onChange={(value) => onChange({ left: value, sum: value })} />
        {form.limit > 0 && (
          <Result rows={[[t("acc.card.free"), whole(cardFree(form.limit, -debt), currency)]]}>
            <Meter share={usedShare(form.limit, -debt)} debt />
          </Result>
        )}
        <Head note={t("acc.card.note")}>{t("acc.terms")}</Head>
        <div className="fx-pair">
          <CountField label={t("acc.card.grace")} value={form.grace} max={400} unit={t("acc.term.units.day")} onChange={(grace) => onChange({ grace })} />
          <RateField label={t("acc.rate")} value={form.cardRate} unit={t("acc.per.year")} onChange={(cardRate) => onChange({ cardRate })} />
        </div>
        <div className="fx-pair">
          <Row label={t("acc.card.monthStart")} value={t("item.interest.dayValue", { day: form.monthStart ?? 1 })} onClick={() => setOpen("month")} />
          <Row label={t("acc.card.payTill")} value={form.day ? t("item.interest.dayValue", { day: form.day }) : t("acc.notSet")} none={!form.day} onClick={() => setOpen("day")} />
        </div>
        <RateField label={t("acc.card.min")} value={form.minShare} unit={t("acc.card.ofDebt")} onChange={(minShare) => onChange({ minShare: Math.min(minShare, 10_000) })} />
        {form.day !== undefined && (
          <>
            <Row label={t("acc.payFrom")} value={nameOf(form.payFromId) ?? t("acc.notSet")} none={!nameOf(form.payFromId)} onClick={() => setOpen("payer")} />
            {modeRow}
            {done.mode === "reminder" && beforeRow(t("acc.remind"))}
          </>
        )}
        {children}
      </>
    );
  } else if (view === "invest") {
    const value = left;
    const put = form.put ?? 0;
    const profit = value - put;
    body = (
      <>
        <MoneyField label={t("acc.invest.put")} value={put} sign={sign} placeholder={t("acc.notSet")} onChange={(sum) => onChange({ put: sum || undefined })} />
        <MoneyField label={t("acc.invest.now")} value={value} sign={sign} onChange={(sum) => onChange({ left: sum, sum })} />
        {put > 0 && (
          <Result
            rows={[
              [t(profit < 0 ? "acc.invest.loss" : "acc.invest.profit"), signed(profit, currency)],
              [t("acc.invest.toPut"), share(profit, put)],
            ]}
          />
        )}
        <Head note={t("acc.invest.note")}>{t("acc.more")}</Head>
        <Row label={t("acc.invest.papers")} value={form.papers.map((paper) => paper.name).join(", ") || t("acc.notSet")} none={!form.papers.length} onClick={() => setOpen("papers")} />
        <Row label={t("acc.invest.remind")} value={form.remindDay ? t("acc.invest.remindDay", { day: form.remindDay }) : t("acc.invest.remindNone")} none={!form.remindDay} onClick={() => setOpen("remind")} />
        <Row label={t("acc.invest.dividends")} value={nameOf(form.dividendsId) ?? t("item.interest.payoutSame")} onClick={() => setOpen("dividends")} />
        <div className="fx-pair">
          {rateRow}
          {termRow}
        </div>
        {isRate(done.rate) ? (
          <>
            <Row label={t("acc.payoutDay")} value={t("item.interest.dayValue", { day: done.day })} onClick={() => setOpen("day")} />
            <Row label={t("item.interest.payout")} value={nameOf(form.payoutId) ?? t("item.interest.payoutSame")} onClick={() => setOpen("payoutAccount")} />
            {tileRow}
            {modeRow}
          </>
        ) : (
          <p className="item-editor-note">{t("acc.invest.rateNote")}</p>
        )}
        {children}
      </>
    );
  } else if (view === "deposit") {
    const rows: ResultRow[] = !plan?.rows.length
      ? []
      : done.until
        ? [
            [t("acc.deposit.total"), whole(totalOf(plan.rows, "interest"), currency)],
            [t("acc.deposit.take", { date: fullDay(plan.rows.at(-1)!.date) }), whole(plan.rows.at(-1)!.left + (form.payoutId || form.every === "end" ? lastInterest(form, plan) : 0), currency)],
          ]
        : [
            [t("acc.deposit.month"), whole(plan.rows[plan.passed]?.interest ?? 0, currency)],
            [t("acc.deposit.year"), whole(yearAhead(plan.rows.slice(plan.passed)), currency)],
          ];
    body = (
      <>
        {isNew ? (
          <MoneyField label={t("acc.sum")} value={form.sum} sign={sign} onChange={(sum) => onChange({ sum })} />
        ) : (
          <MoneyField label={t("acc.deposit.now")} value={left} sign={sign} onChange={(value) => onChange({ left: value })} />
        )}
        <div className="fx-pair">
          {rateRow}
          {termRow}
        </div>
        {isNew && !done.isFresh && <MoneyField label={t("acc.deposit.now")} value={left} sign={sign} onChange={(value) => onChange({ left: value })} />}
        {rows.length > 0 && <Result rows={rows} link={t("acc.schedule.accruals")} onLink={() => onSchedule(plan!)} />}
        {isRate(done.rate) && (
          <>
            <Head note={t("acc.termsNote")}>{t("acc.terms")}</Head>
            <Row label={t("acc.deposit.payout")} value={payoutText(form, nameOf(form.payoutId))} onClick={() => setOpen("payout")} />
            <Row label={t("acc.how.label")} value={howText(form)} onClick={() => setOpen("how")} />
            <div className="fx-pair">
              <Row label={t("acc.deposit.start")} value={form.start ? shortFull(form.start) : t("acc.notSet")} none={!form.start} onClick={() => setOpen("start")} />
              <Row label={t("acc.payoutDay")} value={t("item.interest.dayValue", { day: done.day })} onClick={() => setOpen("day")} />
            </div>
          </>
        )}
        {isNew && done.isFresh && <Row label={t("acc.moneyFrom")} value={nameOf(form.moneyId) ?? t("acc.notRecord")} none={!nameOf(form.moneyId)} onClick={() => setOpen("money")} />}
        {isRate(done.rate) && (
          <>
            {tileRow}
            {done.until && beforeRow(t("acc.deposit.ends"))}
          </>
        )}
        {children}
        {isRate(done.rate) && modeRow}
      </>
    );
  } else {
    const scheduled = done.method !== "free";
    const buying = view === "org-loan" && !isRate(done.rate) && scheduled;
    body = (
      <>
        {view !== "bank-loan" && (
          <label className="item-editor-card">
            <small>{t(lent ? "acc.whom" : "acc.who")}</small>
            <input value={form.who} maxLength={60} placeholder={t(view.startsWith("org") ? "acc.orgName" : "acc.personName")} autoComplete="off" onChange={(event) => onChange({ who: event.target.value })} />
          </label>
        )}
        <MoneyField label={t("acc.sum")} value={form.sum} sign={sign} onChange={(sum) => onChange({ sum })} />
        <div className="fx-pair">
          {rateRow}
          {termRow}
        </div>
        {(!isNew || !done.isFresh) && (
          <MoneyField label={t(lent ? "acc.leftLent" : "acc.leftNow")} value={left} sign={sign} onChange={(value) => onChange({ left: value })} />
        )}
        {(!isNew || !done.isFresh) && <p className="item-editor-note">{t("acc.leftNote", { sum: whole(done.left, currency) })}</p>}
        {plan && plan.rows.length > 0 && form.sum > 0 && (
          <Result rows={creditRows(done, plan, currency, lent)} link={scheduled && plan.rows.length > 1 ? t("acc.schedule.title") : undefined} onLink={() => onSchedule(plan)} />
        )}
        {!plan && <p className="item-editor-note">{t("acc.justDebt")}</p>}
        <Head note={t(view === "bank-loan" ? "acc.termsNote" : "acc.termsNoteOther")}>{t("acc.terms")}</Head>
        {done.until ? <Row label={t("acc.method.label")} value={methodName(done.method, done.rate)} onClick={() => setOpen("method")} /> : null}
        {isRate(done.rate) && <Row label={t("acc.how.label")} value={howText(form)} onClick={() => setOpen("how")} />}
        <div className={done.rule && done.method !== "end" ? "fx-pair" : ""}>
          <Row label={t(lent ? "acc.givenOn" : "acc.takenOn")} value={form.start ? shortFull(form.start) : t("acc.notSet")} none={!form.start} onClick={() => setOpen("start")} />
          {done.rule && done.method !== "end" && <Row label={t("item.interest.payDay")} value={t("item.interest.dayValue", { day: done.day })} onClick={() => setOpen("day")} />}
        </div>
        {isNew && done.isFresh && (
          <Row label={t(buying ? "acc.buyNow" : lent ? "acc.moneyOut" : "acc.moneyIn")} value={nameOf(form.moneyId) ?? t("acc.notRecord")} none={!nameOf(form.moneyId)} onClick={() => setOpen("money")} />
        )}
        {scheduled && <Row label={t(lent ? "acc.payTo" : "acc.payFrom")} value={nameOf(form.payFromId) ?? t("acc.notSet")} none={!nameOf(form.payFromId)} onClick={() => setOpen("payer")} />}
        {tileRow}
        {children}
        {done.rule && modeRow}
        {done.rule && done.mode === "reminder" && beforeRow(t(lent ? "acc.remindBack" : "acc.remind"))}
      </>
    );
  }

  const methods: Method[] = isRate(done.rate) ? ["annuity", "diff", "interest", "end", "free"] : ["annuity", "end", "free"];
  const methodSums = (method: Method) => {
    const other = settle({ ...form, method });
    const { rows } = other;
    if (!rows.length || method === "free") return undefined;
    const over = isRate(done.rate) ? ` · ${t(lent ? "acc.method.gain" : "acc.method.over", { sum: whole(totalOf(rows, "interest"), currency) })}` : "";
    const text =
      method === "diff"
        ? t("acc.method.fromTo", { from: whole(rows[0]!.pay, currency), to: whole(rows.at(-1)!.pay, currency) })
        : method === "end"
          ? t("acc.method.once", { sum: whole(rows.at(-1)!.pay, currency) })
          : method === "interest"
            ? t("acc.method.about", { sum: whole(totalOf(rows, "interest") / rows.length, currency) })
            : t("acc.method.monthly", { sum: whole(rows[0]!.pay, currency) });
    return text + over;
  };
  const payoutSums = (patch: Partial<AccountForm>) => {
    const other = settle({ ...form, ...patch });
    return other.until && other.rows.length ? t("acc.deposit.forTerm", { sum: whole(totalOf(other.rows, "interest"), currency) }) : undefined;
  };
  const payoutKey = form.every ? (form.every === "end" ? "end" : "own") : form.payoutId ? "other" : "same";
  const spareId = form.payoutId || accounts[0]?.id || "";

  return (
    <>
      {body}
      {open === "rate" && (
        <ChoiceSheet
          title={t("acc.rateUnit")}
          value={form.rateUnit}
          rows={(["year", "month", "day"] as const).map((id) => ({ id, title: t(`acc.per.${id}`), sub: t(`acc.perHint.${id}`) }))}
          onPick={(rateUnit) => set({ rateUnit })}
          onClose={() => setOpen("")}
        />
      )}
      {open === "term" && <TermSheet form={form} isSaving={view === "deposit"} onSave={set} onClose={() => setOpen("")} />}
      {open === "start" && (
        <DateSheet
          title={t(view === "deposit" ? "acc.deposit.start" : lent ? "acc.givenOn" : "acc.takenOn")}
          value={dated}
          hint={t("acc.startHint")}
          onPick={(date) => set({ start: date > today ? today : date, ...(form.left === undefined ? {} : { left: undefined }) })}
          onClose={() => setOpen("")}
        />
      )}
      {open === "day" && (
        <DaySheet
          title={t(view === "deposit" || view === "invest" ? "acc.payoutDay" : view === "credit-card" ? "acc.card.payTill" : "item.interest.payDay")}
          value={view === "credit-card" ? form.day : done.day}
          none={view === "credit-card" ? t("acc.notSet") : undefined}
          onPick={(day) => set({ day })}
          onClose={() => setOpen("")}
        />
      )}
      {open === "month" && <DaySheet title={t("acc.card.monthStart")} value={form.monthStart ?? 1} note={t("acc.card.monthNote")} onPick={(day) => set({ monthStart: day === 1 ? undefined : day })} onClose={() => setOpen("")} />}
      {open === "remind" && (
        <DaySheet title={t("acc.invest.remind")} value={form.remindDay || undefined} none={t("acc.invest.remindNone")} onPick={(day) => set({ remindDay: day ?? 0 })} onClose={() => setOpen("")} />
      )}
      {open === "method" && (
        <ChoiceSheet
          title={t("acc.method.label")}
          value={done.method}
          rows={methods.map((id) => ({ id, title: methodName(id, done.rate), sub: t(`acc.methodHint.${!isRate(done.rate) && id === "annuity" ? "equal" : id}`), sums: methodSums(id) }))}
          onPick={(method) => set({ method })}
          onClose={() => setOpen("")}
        />
      )}
      {open === "how" && (
        <BottomSheet title={t("acc.how.label")} className="op-sheet" onClose={() => setOpen("")}>
          {view === "deposit" ? (
            <Ask
              label={t("acc.how.base")}
              options={[["day", t("acc.how.eachDay")], ["min", t("acc.how.min")]]}
              value={form.base ?? "day"}
              note={t("acc.how.baseNote")}
              onChange={(base) => onChange({ base: base === "min" ? "min" : undefined })}
            />
          ) : (
            <Ask
              label={t("acc.how.when")}
              options={[["same", t("acc.how.payDay")], ["other", form.accrualDay ? t("item.interest.dayValue", { day: form.accrualDay }) : t("acc.how.otherDay")]]}
              value={form.accrualDay ? "other" : "same"}
              note={t("acc.how.whenNote")}
              onChange={(when) => (when === "same" ? onChange({ accrualDay: undefined }) : setOpen("accrual"))}
            />
          )}
          <Ask
            label={t("acc.how.count")}
            options={[["day", t("acc.how.days")], ["month", t("acc.how.months")]]}
            value={form.basis ?? "day"}
            note={t("acc.how.countNote")}
            onChange={(basis) => onChange({ basis: basis === "month" ? "month" : undefined })}
          />
          <Ask
            label={t("acc.how.from")}
            options={[["start", t(view === "deposit" ? "acc.how.openDay" : "acc.how.takeDay")], ["next", t("acc.how.nextDay")]]}
            value={form.fromStart ? "start" : "next"}
            note={t(view === "deposit" ? "acc.how.fromNoteDeposit" : "acc.how.fromNote")}
            onChange={(from) => onChange({ fromStart: from === "start" ? true : undefined })}
          />
          {first && first.interest > 0 && <p className="bx">{t("acc.how.first", { sum: whole(first.interest, currency), date: longDay(first.date) })}</p>}
          <button type="button" className="period-sheet-primary" onClick={() => setOpen("")}>{t("common.done")}</button>
        </BottomSheet>
      )}
      {open === "accrual" && <DaySheet title={t("acc.how.otherDay")} value={form.accrualDay} onPick={(accrualDay) => { onChange({ accrualDay }); setOpen("how"); }} onClose={() => setOpen("how")} />}
      {open === "money" && (
        <PickSheet
          title={t(view === "deposit" ? "acc.moneyFrom" : view === "org-loan" && !isRate(done.rate) ? "acc.buyNow" : lent ? "acc.moneyOut" : "acc.moneyIn")}
          none={t("acc.notRecord")}
          noneIcon="receipt"
          note={t(view === "org-loan" && !isRate(done.rate) ? "acc.buyNote" : "acc.moneyNote")}
          options={view === "org-loan" && !isRate(done.rate) ? [...draft.items.filter((other) => other.kind === "expense" && !other.archived && !other.system), ...accounts] : accounts}
          value={form.moneyId}
          onPick={(moneyId) => set({ moneyId })}
          onClose={() => setOpen("")}
        />
      )}
      {open === "payer" && (
        <PickSheet
          title={t(lent ? "acc.payTo" : "acc.payFrom")}
          none={t("acc.notSet")}
          noneIcon={item.icon}
          note={t("acc.payerNote")}
          options={accounts}
          value={form.payFromId}
          onPick={(payFromId) => set({ payFromId })}
          onClose={() => setOpen("")}
        />
      )}
      {open === "tile" && (
        <PickSheet
          title={t(done.side === "debt" ? "item.interest.tileExpense" : "item.interest.tileIncome")}
          none={t(done.side === "debt" ? "interest.expense" : "interest.income")}
          noneIcon="percent"
          note={t("item.interest.tileNote")}
          options={tiles}
          value={form.itemId}
          onPick={(itemId) => set({ itemId })}
          onClose={() => setOpen("")}
        />
      )}
      {(open === "payoutAccount" || open === "dividends") && (
        <PickSheet
          title={t(open === "dividends" ? "acc.invest.dividends" : "item.interest.payout")}
          none={t("item.interest.payoutSame")}
          noneIcon={item.icon}
          note={t(open === "dividends" ? "acc.invest.dividendsNote" : "item.interest.payoutNote")}
          options={accounts}
          value={open === "dividends" ? form.dividendsId : form.payoutId}
          onPick={(id) => set(open === "dividends" ? { dividendsId: id } : { payoutId: id })}
          onClose={() => setOpen("")}
        />
      )}
      {open === "payout" && (
        <ChoiceSheet<string>
          title={t("acc.deposit.payout")}
          value={payoutKey}
          rows={[
            { id: "same", title: t("acc.payouts.same"), sub: t("acc.payouts.sameHint"), sums: payoutSums({ every: undefined, payoutId: "" }) },
            ...(accounts.length ? [{ id: "other", title: t("acc.payouts.other"), sub: t("acc.payouts.otherHint"), sums: payoutSums({ every: undefined, payoutId: spareId }) }] : []),
            ...(done.until ? [{ id: "end", title: t("acc.payouts.end"), sub: t("acc.payouts.endHint"), sums: payoutSums({ every: "end" }) }] : []),
            ...(["day", "quarter", "year"] as const).map((id) => ({ id, title: t(`acc.payouts.${id}`), sums: payoutSums({ every: id }) })),
          ].map((row) => (payoutKey === "own" && row.id === form.every ? { ...row, id: "own" } : row))}
          onPick={(id) => {
            if (id === "same") set({ every: undefined, payoutId: "" });
            else if (id === "other") {
              onChange({ every: undefined, payoutId: spareId });
              setOpen("payoutAccount");
            } else if (id !== "own") set({ every: id as AccountForm["every"] });
            else setOpen("");
          }}
          onClose={() => setOpen("")}
        />
      )}
      {open === "before" && (
        <ChoiceSheet
          title={t("acc.remind")}
          value={String(done.before)}
          rows={[0, 1, 3, 7, 14].map((days) => ({ id: String(days), title: beforeText(days) }))}
          onPick={(days) => set({ before: Number(days) })}
          onClose={() => setOpen("")}
        />
      )}
      {open === "papers" && <PapersSheet form={form} currency={currency} onSave={set} onClose={() => setOpen("")} />}
    </>
  );
}

export const Head = ({ children, note }: { children: ReactNode; note?: string }) => (
  <div className="fx-head">
    <h2 className="item-editor-group">{children}</h2>
    {note && <p className="item-editor-note">{note}</p>}
  </div>
);
export const signed = (sum: number, currency: string) => `${sum > 0 ? "+" : sum < 0 ? "−" : ""}${whole(Math.abs(sum), currency)}`;
export const share = (part: number, all: number) => `${part > 0 ? "+" : part < 0 ? "−" : ""}${percent(Math.round((Math.abs(part) / (all || 1)) * 1000) * 10)}`;
export const methodName = (method: Method, rate: number) => t(`acc.method.${method === "annuity" && !isRate(rate) ? "equal" : method}`);
const payoutText = (form: AccountForm, name?: string) =>
  form.every ? t(`acc.payouts.${form.every}`) : name ? t("acc.payouts.to", { name }) : t("acc.payouts.same");
const howText = (form: AccountForm) =>
  [
    t(form.basis === "month" ? "acc.how.months" : "acc.how.days"),
    form.view === "deposit"
      ? t(form.base === "min" ? "acc.how.onMin" : "acc.how.onDay")
      : form.accrualDay
        ? t("acc.how.onNumber", { day: form.accrualDay })
        : t("acc.how.onPayDay"),
  ].join(", ");
// Проценты на другой счет на вкладе не лежат, а в конце срока приходят вместе с ним
const lastInterest = (form: AccountForm, plan: Plan) => (form.every === "end" && !form.payoutId ? 0 : form.payoutId ? (plan.rows.at(-1)?.interest ?? 0) : 0);

// Плашка кредита или займа: платеж, когда закроется, переплата
function creditRows(done: Settled, plan: Plan, currency: string, lent: boolean): ResultRow[] {
  const { rows, passed } = plan;
  const next: PayRow = rows[passed] ?? rows.at(-1)!;
  const last = rows.at(-1)!;
  const over = totalOf(rows, "interest");
  const result: ResultRow[] = [];
  const sum = (value: number) => whole(value, currency);
  if (done.method === "free") {
    result.push([t("acc.deposit.month"), sum(next.interest), t("acc.growsDebt")]);
    return result;
  }
  if (done.method === "end") result.push([t(lent ? "acc.backOn" : "acc.payBackOn", { date: fullDay(last.date) }), sum(last.pay)]);
  else if (done.method === "interest") {
    result.push([t(lent ? "acc.gainMonth" : "acc.interestMonth"), sum(next.interest)]);
    result.push([t(lent ? "acc.backOn" : "acc.payBackOn", { date: fullDay(last.date) }), sum(last.principal)]);
  } else {
    const varied = done.method === "diff" && isRate(done.rate);
    result.push([t(lent ? "acc.comesMonth" : "acc.payMonth"), varied ? t("acc.range", { from: bare(next.pay), to: sum(last.pay) }) : sum(next.pay)]);
    // Платеж меньше процентов — долг не кончится, дня нет
    if (!last.left) result.push([t("acc.lastPay"), fullDay(last.date)]);
  }
  if (over > 0 && !last.left) result.push([t(lent ? "acc.gain" : "acc.over"), sum(over)]);
  if (passed) result.push([t("acc.paysLeft"), t("acc.ofCount", { left: rows.length - passed, all: rows.length })]);
  return result;
}

// «Что внутри»: бумаги и металлы, у каждой вложено и сколько стоит
function PapersSheet({ form, currency, onSave, onClose }: { form: AccountForm; currency: Currency; onSave: (patch: Partial<AccountForm>) => void; onClose: () => void }) {
  const [papers, setPapers] = useState(form.papers);
  const [name, setName] = useState("");
  const sign = signOf(currency);
  const edit = (id: string, patch: Partial<AccountForm["papers"][number]>) => setPapers((list) => list.map((paper) => (paper.id === id ? { ...paper, ...patch } : paper)));
  const add = (list = papers) => {
    const clean = name.trim().slice(0, 60);
    return clean && list.length < 50 ? [...list, { id: newId(), name: clean, icon: "chart", put: 0, now: 0 }] : list;
  };
  return (
    <BottomSheet title={t("acc.invest.papers")} className="op-sheet ac-sheet" onClose={onClose}>
      <div className="ac-scroll" data-scroll>
        {papers.map((paper) => (
          <section key={paper.id} className="ac-paper">
            <p>
              <strong>{paper.name}</strong>
              <button type="button" aria-label={t("acc.invest.paperDelete", { name: paper.name })} onClick={() => setPapers((list) => list.filter((row) => row.id !== paper.id))}>
                <Trash2 aria-hidden="true" />
              </button>
            </p>
            <SumRow label={t("acc.invest.paperPut")} value={paper.put} sign={sign} onChange={(put) => edit(paper.id, { put })} />
            <SumRow label={t("acc.invest.paperNow")} value={paper.now} sign={sign} onChange={(now) => edit(paper.id, { now })} />
          </section>
        ))}
        <label className="op-search">
          <Plus aria-hidden="true" />
          <input value={name} maxLength={60} placeholder={t("acc.invest.paperAdd")} aria-label={t("acc.invest.paperAdd")} onChange={(event) => setName(event.target.value)} />
        </label>
        {name.trim() && (
          <button type="button" className="op-text-button" onClick={() => { setPapers(add()); setName(""); }}>{t("acc.add", { name: name.trim() })}</button>
        )}
      </div>
      <button
        type="button"
        className="period-sheet-primary"
        onClick={() => {
          const list = add();
          const put = list.reduce((sum, paper) => sum + paper.put, 0);
          const now = list.reduce((sum, paper) => sum + paper.now, 0);
          // Суммы бумаг — сумма счета
          onSave({ papers: list, ...(put ? { put } : {}), ...(now ? { left: now, sum: now } : {}) });
        }}
      >
        {t("common.done")}
      </button>
    </BottomSheet>
  );
}
