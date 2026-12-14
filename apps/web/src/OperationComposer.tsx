import { isAmount, MAX_AMOUNT, nextDates, weekdayOf } from "@evercoin/domain";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  CalendarDays,
  ChevronRight,
  Delete,
  Hash,
  MessageCircle,
  Repeat2,
  Trash2,
} from "lucide-react";
import {
  atRate,
  balanceOf,
  altMoney,
  currencyOf,
  inMain,
  isValidDate,
  monthlyBudget,
  signOf,
  today,
  type FinanceItem,
  type FinanceState,
  type EditScope,
  type OperationDraft,
  type RepeatRule,
} from "./data";
import { dots, shiftDays } from "./period";
import {
  DateSheet,
  ItemCircle,
  NoteSheet,
  PartySheet,
  TagSheet,
  dayMonth,
  monthTotal,
  rub,
} from "./OperationSheets";
import { RepeatSheet, repeatLabel, repeatSummary } from "./RepeatSheet";
import { BottomSheet, Icon } from "./ui";
import { categoryOf } from "./Tags";
import { corrections, type Correction, type Lesson } from "./memory";
import "./operation.css";
import { language, locale, t } from "./i18n";

// Окно операции: откуда → куда со стрелкой между кругами, метки строкой
// под расходом, сумма, дата, заметка и повтор, цифры и внизу
// Отмена | Добавить. Доход идет на счет, со счета — в расход.

interface Props {
  state: FinanceState;
  initialDraft: OperationDraft;
  entryId: string | null;
  // Кнопка «Добавить» в меню: вид операции выбран, а расхода или источника
  // дохода еще нет — окно выбора открыто сразу.
  intent?: Intent;
  initialPanel?: Panel;
  // Новый повтор из настроек: после выбора статьи сразу окно «Повтор»,
  // дата операции — первая дата повтора, не раньше сегодня
  repeatFirst?: boolean;
  // lessons — чему правка учит помощника: статья магазина, счет карты
  onSave: (draft: OperationDraft, scope?: EditScope, lessons?: Lesson[]) => void;
  // Операция повтора на сервере: при правке спросить «Только эту / Эту и следующие»
  askScope?: boolean;
  // Корзина при правке: удалить операцию или только ее повтор.
  onDelete: (repeatOnly: boolean) => void;
  onClose: () => void;
  // Ошибка ввода — общим сообщением снизу, как на главной
  onError: (message: string) => void;
}
export type Intent = "expense" | "income" | "transfer";
export type Panel =
  | "source"
  | "target"
  | "date"
  | "note"
  | "repeat"
  | "tags"
  | "delete"
  | "scope"
  | "lesson"
  | null;

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ",", "0", "back"];
// Разделители по языку: «1 200,50» и «1,200.50». Черновик хранит запятую
const decimalMark = () => (language() === "en" ? "." : ",");
const groupDigits = (value: string) =>
  value.replace(/\B(?=(\d{3})+(?!\d))/g, language() === "en" ? "," : " ");
// Курс для проверки: сколько более дешевой валюты за 1 более дорогую.
function rateText(spent: number, got: number, from: string, to: string) {
  if (!spent || !got) return "";
  const forward = spent / got >= 1;
  const rate = forward ? spent / got : got / spent;
  const value = new Intl.NumberFormat(locale(), {
    maximumFractionDigits: rate >= 10 ? 2 : 4,
  }).format(rate);
  return forward
    ? t("composer.rate", { value, cheap: signOf(from), dear: signOf(to) })
    : t("composer.rate", { value, cheap: signOf(to), dear: signOf(from) });
}
const toKopeks = (value = "") => Math.round(Number(value.replace(",", ".") || "0") * 100);
function prettyAmount(amount: string) {
  const [whole, cents] = amount.replace(".", ",").split(",");
  return groupDigits(whole || "0") + (cents !== undefined ? decimalMark() + cents : "");
}

// Метки в одну строку: те, что не влезли целиком, прячутся
// и считаются в «+N», слово не режется посередине.
function useHiddenCount(tags: string[]) {
  const listRef = useRef<HTMLSpanElement>(null);
  const [hidden, setHidden] = useState(0);
  useEffect(() => {
    const measure = () => {
      const list = listRef.current;
      if (!list) return setHidden(0);
      const right = list.getBoundingClientRect().right;
      let count = 0;
      for (const child of Array.from(list.children) as HTMLElement[]) {
        child.style.visibility = "";
        if (child.getBoundingClientRect().right > right + 0.5) {
          child.style.visibility = "hidden";
          count += 1;
        }
      }
      setHidden(count);
    };
    measure();
    void document.fonts?.ready.then(measure);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [tags]);
  return { listRef, hidden };
}

// Пустая сторона операции для окна выбора: источник дохода или расход.
function blankParty(role: "source" | "target", intent?: Intent): FinanceItem {
  return {
    id: "",
    kind:
      role === "source" ? "income" : intent === "transfer" ? "account" : "expense",
    name: "",
    icon: "",
    opening: 0,
    budget: 0,
    included: false,
    goal: false,
  };
}

export default function OperationComposer({
  state,
  initialDraft,
  entryId,
  intent,
  initialPanel,
  repeatFirst,
  onSave,
  askScope,
  onDelete,
  onClose,
  onError,
}: Props) {
  const [draft, setDraft] = useState<OperationDraft>(initialDraft);
  // Исходная операция в том же виде, что уходит в onSave: для сравнения при правке
  const initialFinal = {
    ...initialDraft,
    amount: (toKopeks(initialDraft.amount) / 100).toString(),
    targetAmount: initialDraft.targetAmount ? (toKopeks(initialDraft.targetAmount) / 100).toString() : undefined,
  };
  const [panel, setPanel] = useState<Panel>(initialPanel || null);
  // Какое поле набирают цифры при переводе между валютами
  const [field, setField] = useState<"amount" | "targetAmount">("amount");
  const source = state.items.find((item) => item.id === draft.sourceId);
  const target = state.items.find((item) => item.id === draft.targetId);
  const main = state.preferences.currency;
  // Валюта суммы — валюта счета операции: у дохода счет-получатель
  const currency = currencyOf(source?.kind === "account" ? source : target);
  const targetCurrency = currencyOf(target);
  const cross =
    source?.kind === "account" && target?.kind === "account" && currency !== targetCurrency;
  const active = cross ? field : "amount";
  // «Зачислено» по курсу дня, пока человек не набрал свое: банк мог
  // зачислить другую сумму. Курса нет — поле пустое
  const [ownTarget, setOwnTarget] = useState(Boolean(initialDraft.targetAmount));
  const byRate = cross && !ownTarget ? atRate(state, toKopeks(draft.amount), currency, targetCurrency, draft.date) : undefined;
  const targetAmount = cross && !ownTarget ? (byRate ? (byRate / 100).toFixed(2).replace(/\.?0+$/, "").replace(".", ",") : "") : (draft.targetAmount ?? "");
  const yesterday = shiftDays(today, -1);
  const month = draft.date.slice(0, 7);
  const kind =
    source?.kind === "income" || (!source && intent === "income")
      ? "income"
      : target?.kind === "account" || (!target && intent === "transfer")
        ? "transfer"
        : "expense";
  const title = entryId ? t(`composer.edit.${kind}`) : t(`composer.new.${kind}`);
  const kopeks = toKopeks(draft.amount);
  const alt = kopeks > 0 ? altMoney(state, kopeks, currency, draft.date) : undefined;
  const targetKopeks = toKopeks(targetAmount);
  const { listRef, hidden } = useHiddenCount(draft.tags);

  function update(values: Partial<OperationDraft>) {
    setDraft((previous) => ({ ...previous, ...values }));
  }
  const askedRepeat = useRef(false);
  // У нового повтора расписание задает окно «Повтор»: выбранная дата его
  // не меняет, а только сдвигает начало — первая дата повтора с этого дня.
  // Начало храним отдельно: дата операции — уже первая дата расписания
  const startFrom = useRef(today);
  function setDate(date: string) {
    const rule = draft.repeat;
    if (!repeatFirst || !rule) return update({ date });
    startFrom.current = date > today ? date : today;
    update({ date: firstDate(rule) });
  }
  // Первая операция повтора — его первая дата с начала (не раньше
  // сегодня): заранее ничего не списывается
  function firstDate(rule: RepeatRule) {
    const from = startFrom.current;
    if (rule.unit === "day") return from;
    if (rule.unit === "week") {
      const days = rule.days?.length ? rule.days : [weekdayOf(from)];
      if (days.includes(weekdayOf(from))) return from;
      return nextDates(from, rule, 1)[0] ?? from;
    }
    return nextDates(shiftDays(from, -1), rule, 1)[0] ?? from;
  }
  function press(key: string) {
    // Первая цифра в «Зачислено» заменяет сумму по курсу, стирание — правит ее
    const own = active === "targetAmount";
    const fresh = own && !ownTarget && key !== "back" ? "" : targetAmount;
    if (own) setOwnTarget(true);
    setDraft((previous) => {
      const current = own ? (ownTarget ? (previous.targetAmount ?? "") : fresh) : previous.amount;
      let amount = current;
      if (key === "back") amount = current.slice(0, -1);
      else if (key === ",") {
        if (!/[.,]/.test(current)) amount = (current || "0") + ",";
      } else if (/^\d$/.test(key)) {
        const [whole, cents] = current.split(/[.,]/);
        if (cents !== undefined) {
          if (cents.length < 2) amount = current + key;
        } else if (whole.length < 10)
          amount = current === "0" ? key : current + key;
      }
      return { ...previous, [active]: amount };
    });
  }
  // Цифры, запятая и стирание работают и с клавиатуры компьютера.
  const pressRef = useRef(press);
  pressRef.current = press;
  useEffect(() => {
    if (panel) return;
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea") || event.metaKey || event.ctrlKey)
        return;
      if (/^\d$/.test(event.key)) pressRef.current(event.key);
      else if (event.key === "," || event.key === ".") pressRef.current(",");
      else if (event.key === "Backspace") pressRef.current("back");
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel]);

  function save() {
    if (!isAmount(kopeks)) {
      onError(t("composer.amountError", { max: rub(MAX_AMOUNT, currency) }));
      setField("amount");
      return;
    }
    if (cross && !isAmount(targetKopeks)) {
      onError(t("composer.creditedError", { sign: signOf(targetCurrency) }));
      setField("targetAmount");
      return;
    }
    if (
      !source ||
      !target ||
      source.id === target.id ||
      source.kind === "expense" ||
      target.kind === "income" ||
      (source.kind === "income" && target.kind !== "account")
    ) {
      onError(t("composer.pickAccount"));
      return;
    }
    if (!isValidDate(draft.date)) {
      onError(t("composer.pickDate"));
      return;
    }
    const final = {
      ...draft,
      amount: (kopeks / 100).toString(),
      targetAmount: cross ? (targetKopeks / 100).toString() : undefined,
    };
    // Правка операции повтора: изменилось что-то кроме самого повтора — спросить,
    // только эта или эта и следующие. Поменяли повтор — это про следующие
    const entry = entryId ? state.entries.find((row) => row.id === entryId) : undefined;
    const changed = JSON.stringify({ ...final, repeat: null }) !== JSON.stringify({ ...initialFinal, repeat: null });
    if (
      askScope &&
      entry &&
      (entry.repeat || entry.repeatOf) &&
      changed &&
      JSON.stringify(final.repeat) === JSON.stringify(initialDraft.repeat)
    ) {
      setPanel("scope");
      return;
    }
    saveLearned();
  }
  // Исправили статью магазина или счет карты. Помощник угадал сам и ошибся —
  // запомнит молча; человек раньше отвечал иначе — спросим, навсегда ли
  const [pending, setPending] = useState<{ scope?: EditScope; ask: Correction[]; learn: Lesson[] } | null>(null);
  function saveLearned(scope?: EditScope) {
    const entry = entryId ? state.entries.find((row) => row.id === entryId) : undefined;
    const found = entry ? corrections(state, entry, draft) : [];
    const learn = found.filter((row) => !row.known);
    const ask = found.filter((row) => row.known);
    if (ask.length) {
      setPending({ scope, ask, learn });
      setPanel("lesson");
    } else finish(scope, learn);
  }
  function answerLesson(always: boolean) {
    if (!pending) return;
    const [first, ...ask] = pending.ask;
    const learn = always && first ? [...pending.learn, first] : pending.learn;
    if (ask.length) return setPending({ ...pending, ask, learn });
    setPanel(null);
    finish(pending.scope, learn);
  }
  function saveScoped(scope: EditScope) {
    setPanel(null);
    saveLearned(scope);
  }
  function finish(scope: EditScope | undefined, lessons: Lesson[]) {
    onSave(
      {
        ...draft,
        amount: (kopeks / 100).toString(),
        targetAmount: cross ? (targetKopeks / 100).toString() : undefined,
      },
      scope,
      lessons,
    );
  }

  function partyNote(item: FinanceItem, role: "source" | "target") {
    if (item.kind === "account")
      return {
        text: t("composer.accountNote", {
          role: role === "source" ? t("sheets.fromAccount") : t("sheets.toAccount"),
          sum: rub(balanceOf(state, item), currencyOf(item)),
        }),
        over: false,
      };
    const spent = monthTotal(state, item, month, entryId);
    const plan = monthlyBudget(item, month);
    const inMonth = t("format.monthsIn").split(",")[Number(month.slice(5, 7)) - 1];
    return {
      text: plan
        ? t("composer.inMonthOf", { month: inMonth, spent: rub(spent, main), plan: rub(plan, main) })
        : t("composer.inMonth", { month: inMonth, spent: rub(spent, main) }),
      // Перерасход плохой только у расхода; доход сверх плана — хорошо.
      over:
        item.kind === "expense" &&
        plan > 0 &&
        spent + (inMain(state, kopeks, currency, draft.date) ?? 0) > plan,
    };
  }
  // Проценты начисляет приложение: счета у них не меняются, только сумма и дата
  const interest = !!entryId && state.entries.some((entry) => entry.id === entryId && entry.origin === "interest");
  function openParty(role: "source" | "target") {
    if (interest) onError(t("composer.interestLocked"));
    else setPanel(role);
  }
  // Выбор меняет и вид операции: вторая сторона подстраивается, чтобы деньги
  // шли как положено — доход на счет, со счета в расход или на другой счет
  function pickParty(role: "source" | "target", item: FinanceItem) {
    setPanel(null);
    const accounts = state.items.filter((row) => row.kind === "account" && !row.archived);
    const otherAccount = (except?: string) => accounts.find((row) => row.id !== except);
    let sourceId = draft.sourceId;
    let targetId = draft.targetId;
    if (role === "source") {
      sourceId = item.id;
      if (item.kind === "income" && target?.kind !== "account")
        // Расход стал доходом: деньги приходят на тот счет, с которого уходили
        targetId = (source?.kind === "account" ? source.id : otherAccount()?.id) ?? targetId;
      else if (item.kind === "account" && target?.kind === "account" && target.id === item.id)
        targetId = (source?.kind === "account" ? source.id : otherAccount(item.id)?.id) ?? targetId;
    } else {
      targetId = item.id;
      if (source?.kind === "income" && item.kind === "expense")
        // Доход стал расходом: деньги уходят со счета, куда приходили
        sourceId = (target?.kind === "account" ? target.id : otherAccount()?.id) ?? sourceId;
      else if (item.kind === "account" && source?.id === item.id)
        sourceId = (target?.kind === "account" ? target.id : otherAccount(item.id)?.id) ?? sourceId;
    }
    if (sourceId === targetId) return;
    // Другая пара валют — прежнее «Зачислено» уже не про нее
    const pair = (from: string, to: string) =>
      [from, to].map((id) => currencyOf(state.items.find((row) => row.id === id))).join();
    if (pair(sourceId, targetId) !== pair(draft.sourceId, draft.targetId)) {
      setOwnTarget(false);
      setField("amount");
    }
    update({ sourceId, targetId });
    if (repeatFirst && !askedRepeat.current) {
      askedRepeat.current = true;
      setPanel("repeat");
    }
  }

  const dateChoice =
    draft.date === today ? "today" : draft.date === yesterday ? "yesterday" : "other";
  const dates: Array<[string, ReactNode]> = [
    ["yesterday", t("composer.yesterday")],
    ["today", t("composer.today")],
    [
      "other",
      <>
        <CalendarDays aria-hidden="true" />
        {dateChoice !== "other"
          ? t("composer.date")
          : draft.date.slice(0, 4) === today.slice(0, 4)
            ? dayMonth(draft.date)
            : // Другой год — цифрами, иначе не помещается.
              dots(draft.date)}
      </>,
    ],
  ];
  const repeatText = repeatLabel(draft.repeat);

  return (
    <div className="operation-screen">
      <header className="op-bar">
        <h1>{title}</h1>
        {entryId && (
          <button
            type="button"
            className="op-trash"
            aria-label={draft.repeat ? t("composer.deleteRepeat") : t("composer.deleteOperation")}
            onClick={() => setPanel("delete")}
          >
            <Trash2 aria-hidden="true" />
          </button>
        )}
      </header>
      <div className="op-parties">
        <div className="op-pair">
          {(["source", "target"] as const).map((role) => {
            const item = role === "source" ? source : target;
            if (!item)
              return (
                <button
                  type="button"
                  key={role}
                  className="op-party"
                  onClick={() => openParty(role)}
                >
                  <span className="op-circle" />
                  <span>
                    <strong>{role === "source" ? t("composer.from") : t("sheets.where")}</strong>
                    <small>{t("composer.choose")}</small>
                  </span>
                  <ChevronRight aria-hidden="true" />
                </button>
              );
            const note = partyNote(item, role);
            return (
              <button
                type="button"
                key={role}
                className="op-party"
                aria-label={`${role === "source" ? t("composer.from") : t("sheets.where")}: ${item.name}. ${note.text}`}
                onClick={() => openParty(role)}
              >
                <ItemCircle item={item} />
                <span>
                  <strong>{item.name}</strong>
                  <small className={note.over ? "is-over" : ""}>{note.text}</small>
                </span>
                <ChevronRight aria-hidden="true" />
              </button>
            );
          })}
          <span className="op-link" aria-hidden="true">
            <ArrowDown />
          </span>
        </div>
        <button
          type="button"
          className="op-tags"
          aria-label={
            draft.tags.length ? t("composer.tagsLabel", { tags: draft.tags.join(", ") }) : t("composer.addTag")
          }
          onClick={() => setPanel("tags")}
        >
          <span className="op-tags-icon">
            <Hash aria-hidden="true" />
          </span>
          {draft.tags.length ? (
            <span className="op-tags-list" ref={listRef}>
              {draft.tags.map((tag) => (
                <i key={tag}>{tag}</i>
              ))}
            </span>
          ) : (
            <span className="op-tags-empty">{t("composer.addTag")}</span>
          )}
          <b className="op-tags-more">{hidden ? `+${hidden}` : ""}</b>
          <ChevronRight aria-hidden="true" />
        </button>
      </div>
      {cross ? (
        <div className="op-amount op-fx">
          <div className="op-fx-pair">
            {(["amount", "targetAmount"] as const).map((key) => {
              const value = prettyAmount(key === "amount" ? draft.amount : targetAmount);
              return (
                <button
                  type="button"
                  key={key}
                  // Длинная сумма — мельче, чтобы была видна целиком
                  className={`op-fx-row ${active === key ? "is-on" : ""} ${value.length > 12 ? "is-tiny" : value.length > 9 ? "is-long" : ""}`}
                  aria-pressed={active === key}
                  onClick={() => {
                    // Стерли «Зачислено» целиком — снова по курсу
                    if (key === "amount" && !draft.targetAmount) setOwnTarget(false);
                    setField(key);
                  }}
                >
                  <small>{key === "amount" ? t("composer.debited") : t("composer.credited")}</small>
                  <output aria-label={key === "amount" ? t("composer.debited") : t("composer.credited")} aria-live="polite">
                    {value} <span>{signOf(key === "amount" ? currency : targetCurrency)}</span>
                  </output>
                </button>
              );
            })}
          </div>
          <small>
            {rateText(kopeks, targetKopeks, currency, targetCurrency) ||
              t("composer.creditedHint", { sign: signOf(targetCurrency) })}
          </small>
        </div>
      ) : (
      <div className="op-amount">
        <output aria-label={t("composer.amountLabel")} aria-live="polite">
          {prettyAmount(draft.amount)} <span>{signOf(currency)}</span>
        </output>
        {/* Счет в другой валюте — серым та же сумма в основной по курсу дня */}
        {alt && <small className="op-alt">{alt}</small>}
        {draft.origin === "assistant" && <small>{t("composer.draft")}</small>}
      </div>
      )}
      <div className="op-seg op-dates" role="radiogroup" aria-label={t("composer.dateLabel")}>
        {dates.map(([id, label]) => (
          <button
            type="button"
            key={id}
            role="radio"
            aria-checked={dateChoice === id}
            className={dateChoice === id ? "is-on" : ""}
            // Повтор не начинается в прошлом
            disabled={repeatFirst && id === "yesterday"}
            onClick={() =>
              id === "other"
                ? setPanel("date")
                : setDate(id === "today" ? today : yesterday)
            }
          >
            {label}
          </button>
        ))}
      </div>
      <div className="op-tools">
        <button
          type="button"
          className={`op-tool ${draft.note ? "is-on" : ""}`}
          aria-label={draft.note ? t("composer.noteLabel", { note: draft.note }) : t("sheets.note")}
          onClick={() => setPanel("note")}
        >
          <MessageCircle aria-hidden="true" />
          <span>{draft.note || t("sheets.note")}</span>
        </button>
        <button
          type="button"
          className={`op-tool ${repeatText ? "is-on" : ""}`}
          aria-label={repeatText ? t("composer.repeatLabel", { repeat: repeatText }) : t("composer.repeat")}
          onClick={() => setPanel("repeat")}
        >
          <Repeat2 aria-hidden="true" />
          <span>{repeatText || t("composer.repeat")}</span>
        </button>
      </div>
      <div className="op-keys">
        {KEYS.map((value) => (
          <button
            type="button"
            key={value}
            aria-label={value === "back" ? t("common.erase") : value === "," ? t("composer.decimal") : value}
            onClick={() => press(value)}
          >
            {value === "back" ? <Delete aria-hidden="true" /> : value === "," ? decimalMark() : value}
          </button>
        ))}
      </div>
      <footer className="op-actions">
        <button type="button" className="op-cancel" onClick={onClose}>
          {t("common.cancel")}
        </button>
        <button type="button" className="op-add" onClick={save}>
          {entryId ? t("common.save") : t("common.add")}
        </button>
      </footer>
      {(panel === "source" || panel === "target") && (source || target) && (
        <PartySheet
          state={state}
          role={panel}
          current={(panel === "source" ? source : target) || blankParty(panel, intent)}
          other={
            (panel === "source" ? target : source) ||
            blankParty(panel === "source" ? "target" : "source", intent)
          }
          month={month}
          skipId={entryId}
          onPick={(item) => pickParty(panel, item)}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "date" && (
        <DateSheet
          title={t("composer.dateLabel")}
          value={draft.date}
          onPick={(date) => {
            setDate(date);
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "note" && (
        <NoteSheet
          value={draft.note}
          onSave={(note) => {
            update({ note });
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "repeat" && (
        <RepeatSheet
          date={draft.date}
          value={draft.repeat}
          time={state.preferences.repeatTime}
          required={repeatFirst}
          onSave={(repeat) => {
            update(repeatFirst && repeat ? { repeat, date: firstDate(repeat) } : { repeat });
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "tags" && (
        <TagSheet
          state={state}
          value={draft.tags}
          itemId={categoryOf(state.items, draft)}
          onSave={(tags) => {
            update({ tags });
            setPanel(null);
          }}
        />
      )}
      {panel === "scope" && (
        <BottomSheet title={t("composer.scopeQ")} className="op-sheet op-scope" onClose={() => setPanel(null)}>
          <p className="op-del-text">{t("composer.scopeHint")}</p>
          <div className="op-scope-list">
            <button type="button" onClick={() => saveScoped("one")}>
              <strong>{t("composer.scopeOne")}</strong>
              <small>{t("composer.scopeOneHint")}</small>
            </button>
            <button type="button" onClick={() => saveScoped("following")}>
              <strong>{t("composer.scopeFollowing")}</strong>
              <small>{t("composer.scopeFollowingHint")}</small>
            </button>
          </div>
          <div className="op-sheet-actions op-scope-cancel">
            <button type="button" className="op-cancel" onClick={() => setPanel(null)}>
              {t("common.cancel")}
            </button>
          </div>
        </BottomSheet>
      )}
      {panel === "lesson" && pending?.ask[0] && (
        <LessonSheet
          lesson={pending.ask[0]}
          state={state}
          onAnswer={answerLesson}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "delete" && source && target && (
        <DeleteSheet
          main={source.kind === "income" ? source : target}
          amount={kopeks}
          sign={source.kind === "income" ? "+" : target.kind === "expense" ? "−" : ""}
          when={draft.repeat ? repeatSummary(draft.repeat) : dayMonth(draft.date)}
          repeat={Boolean(draft.repeat)}
          onClose={() => setPanel(null)}
          onDelete={() => onDelete(Boolean(draft.repeat))}
        />
      )}
    </div>
  );
}

// «Куда дальше записывать KEBAB?»: правка одной операции или навсегда
function LessonSheet({
  lesson,
  state,
  onAnswer,
  onClose,
}: {
  lesson: Correction;
  state: FinanceState;
  onAnswer: (always: boolean) => void;
  onClose: () => void;
}) {
  const nameOf = (id?: string | null) => state.items.find((item) => item.id === id)?.name ?? "";
  const { name } = lesson;
  const was = nameOf(lesson.known?.itemId);
  return (
    <BottomSheet title={t("memory.fix.title", { name })} className="op-sheet op-scope" onClose={onClose}>
      <p className="op-del-text">{t("memory.fix.text", { item: was })}</p>
      <div className="op-scope-list">
        <button type="button" onClick={() => onAnswer(true)}>
          <strong>{t("memory.fix.always", { item: nameOf(lesson.itemId) })}</strong>
          <small>{t("memory.fix.alwaysHint", { name })}</small>
        </button>
        <button type="button" onClick={() => onAnswer(false)}>
          <strong>{t("memory.fix.once")}</strong>
          <small>{t("memory.fix.onceHint", { item: was })}</small>
        </button>
      </div>
      <div className="op-sheet-actions op-scope-cancel">
        <button type="button" className="op-cancel" onClick={onClose}>
          {t("common.cancel")}
        </button>
      </div>
    </BottomSheet>
  );
}

// Подтверждение удаления: что удаляется и что будет с прошлыми операциями.
// onRepeatOnly — из ленты: операция с повтором удаляется вместе с ним,
// а можно убрать только повтор
export function DeleteSheet({
  main,
  amount,
  sign,
  when,
  repeat,
  onClose,
  onDelete,
  onRepeatOnly,
}: {
  main: FinanceItem;
  amount: number;
  sign: string;
  when: string;
  repeat: boolean;
  onClose: () => void;
  onDelete: () => void;
  onRepeatOnly?: () => void;
}) {
  return (
    <BottomSheet
      title={repeat && !onRepeatOnly ? t("composer.deleteRepeatQ") : t("composer.deleteOperationQ")}
      className="op-sheet op-del"
      onClose={onClose}
    >
      <div className="op-del-card">
        <span className={`op-del-icon is-${main.kind}`} aria-hidden="true">
          <Icon name={main.icon} size={20} />
        </span>
        <span className="op-del-names">
          <strong>{main.name}</strong>
          <small>{when}</small>
        </span>
        <b className={sign === "+" ? "is-plus" : sign ? "is-minus" : ""}>
          {sign}
          {rub(amount)}
        </b>
      </div>
      <p className="op-del-text">
        {onRepeatOnly
          ? t("composer.deleteWithRepeatHint")
          : repeat
            ? t("composer.deleteRepeatHint")
            : t("composer.deleteOperationHint")}
      </p>
      {onRepeatOnly && (
        <button type="button" className="op-del-repeat" onClick={onRepeatOnly}>
          {t("composer.deleteRepeatOnly")}
        </button>
      )}
      <div className="op-sheet-actions">
        <button type="button" className="op-cancel" onClick={onClose}>
          {t("common.cancel")}
        </button>
        <button type="button" className="op-danger" onClick={onDelete}>
          {t("common.delete")}
        </button>
      </div>
    </BottomSheet>
  );
}
