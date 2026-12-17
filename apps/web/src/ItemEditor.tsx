import { MAX_AMOUNT, NAME_MAX, addDays, cleanName, isAmount, monthOfYear, nameIssue, splitPayment, yearPlan, type LoanView } from "@evercoin/domain";
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { Check, Pencil } from "lucide-react";
import {
  ACCOUNT_TYPES,
  CATEGORY_COLORS,
  CURRENCIES,
  accountTypeOf,
  balanceOf,
  currencyName,
  colorCss,
  currencyOf,
  iconMap,
  interestItemOf,
  money,
  signOf,
  today,
  type AccountType,
  type Currency,
  type Entry,
  type FinanceItem,
  type FinanceState,
  type InterestSettings,
  type ItemKind,
  type Memory,
} from "./data";
import { accountFrom, formOf, isCredit, lastAccount, putOf, viewOf, type AccountForm, type Plan, type View } from "./accounts";
import { AccountFields, Row, ViewSheet } from "./AccountFields";
import { SchedulePage } from "./accountParts";
import { MemoryList, MemorySection } from "./Memory";
import type { MemoryEdit } from "./memory";
import type { Span } from "./period";
import { scrollScreen } from "./zoom";
import { DateSheet, dayMonth } from "./OperationSheets";
import { ModeSeg } from "./RepeatSheet";
import { PickSheet, amountText, formatAmount, formatRate, parseAmount, parseRate, rateText } from "./fields";
import { BottomSheet, Icon } from "./ui";
import "./item-editor.css";
import "./plans.css";
import { t } from "./i18n";

// Карточка дохода, счета или расхода: цветной экран в цвете вида,
// значок в белом кольце, поля-карточки и внизу Отмена | Добавить.
const COLORS = ["s1", "s2", "s3", "s4", "sky", "s6", "s7", "s8", "brown", "graphite"] as const;
const colorName = (color: string) =>
  (COLORS as readonly string[]).includes(color) ? t(`item.color.${color as (typeof COLORS)[number]}`) : color;
// Группы окна выбора иконки. Иконки вне групп попадают в «Разное».
const ICON_GROUPS: Array<[IconGroup, string[]]> = [
  ["money", ["money", "wallet", "card", "bank", "coins", "dollar", "piggy", "percent", "calculator", "chart", "presentation", "work", "gem", "scale", "target"]],
  ["shopping", ["cart", "food", "cafe", "coffee", "croissant", "cookie", "pizza", "cocktail", "beer", "fridge", "gift", "shirt"]],
  ["home", ["home", "building", "sofa", "bed", "bath", "lamp", "electricity", "wrench", "hammer", "spray", "scissors", "key", "umbrella"]],
  ["travel", ["car", "fuel", "transit", "bike", "truck", "plane", "boat", "luggage", "compass", "globe", "tent", "mountain"]],
  ["health", ["health", "hospital", "bandage", "heart", "dumbbell", "baby"]],
  ["leisure", ["film", "music", "headphones", "game", "dice", "drama", "ticket", "camera", "palette", "book", "notebook", "study", "trees", "flower"]],
];
function iconGroups(kind: ItemKind): Array<[string, string[]]> {
  const used = new Set(ICON_GROUPS.flatMap(([, keys]) => keys));
  const groups = ICON_GROUPS.map(([group, keys]): [string, string[]] => [
    t(`item.iconGroup.${group}`),
    keys.filter((key) => iconMap[key]),
  ]);
  groups.push([
    t("item.iconGroup.other"),
    Object.keys(iconMap).filter((key) => !used.has(key)),
  ]);
  // У расходов деньги в конце: сверху то, на что чаще тратят.
  return kind === "expense" ? [...groups.slice(1), groups[0]] : groups;
}

type IconGroup = "money" | "shopping" | "home" | "travel" | "health" | "leisure";
type Sheet = "" | "type" | "view" | "day" | "payer" | "tile" | "until";

interface ItemEditorProps {
  item: FinanceItem;
  // Все статьи: счета для процентов и название статьи процентов
  items: FinanceItem[];
  balance: number;
  isNew: boolean;
  // Основная валюта: в ней план дохода и расхода
  main?: Currency;
  // Период на главной: год — план на год, остальное — план на месяц
  span?: Span;
  // У счета есть операции: валюту сменить нельзя, суммы уже в ней.
  used?: boolean;
  // Книга: раздел «Для помощника» — магазины, карты и подсказка
  state?: FinanceState;
  notify?: (message: string, undo?: () => void) => void;
  // moves — операции открытия: деньги пришли на карту, покупка в рассрочку
  onSave: (item: FinanceItem, desiredBalance?: number, memories?: MemoryEdit, moves?: Omit<Entry, "id">[]) => void;
  // Деньги для нового счета уже выбраны: долг выносят из счета «Долги»
  moneyId?: string;
  onDelete: () => void;
  onCancel: () => void;
  // Ошибка ввода — общим сообщением снизу, как на главной
  onError: (message: string) => void;
}

export default function ItemEditor({
  item,
  items,
  balance,
  isNew,
  main = "RUB",
  span = { step: "month", anchor: today, custom: null },
  used = false,
  state,
  notify = () => undefined,
  onSave,
  moneyId,
  onDelete,
  onCancel,
  onError,
}: ItemEditorProps) {
  const isAccount = item.kind === "account";
  const [name, setName] = useState(item.name);
  const [icon, setIcon] = useState(item.icon);
  const [color, setColor] = useState(item.color || "s1");
  // План один для всех месяцев. На главной год — вводится сумма на год,
  // иначе в месяц
  const byYear = !span.custom && span.step === "year";
  const planNow = byYear ? yearPlan(item.budget) : item.budget;
  const [amount, setAmount] = useState(
    amountText(isAccount ? balance : planNow, isAccount),
  );
  const [included, setIncluded] = useState(item.included);
  const [currency, setCurrency] = useState<Currency>(currencyOf(item));
  const [picker, setPicker] = useState(false);
  const [currencySheet, setCurrencySheet] = useState(false);
  // Тип счета и проценты
  const [type, setType] = useState<AccountType>(accountTypeOf(item));
  const [rate, setRate] = useState(rateText(item.interest?.rate ?? 0));
  const [day, setDay] = useState(item.interest?.day ?? Number(today.slice(8)));
  const [until, setUntil] = useState(item.interest?.until ?? "");
  const [sheet, setSheet] = useState<Sheet>("");
  // Условия счета: вид кредита или займа, вклад, вложения. Прежний кредит
  // без вида — с полями процентов, пока вид не выбрали
  const book = state ?? EMPTY_BOOK;
  const invested = item.accountType === "investment" ? putOf(book, item) - (item.terms?.put ?? 0) : 0;
  const startForm = (view: View, old?: AccountForm): AccountForm => {
    const spare = lastAccount({ ...book, items }, currency, item.id)?.id;
    const made = formOf(item, view, balance, { payFromId: spare, moneyId: isNew && view !== "deposit" && view !== "org-loan" ? (moneyId ?? spare) : moneyId });
    const own = old && isCredit(old.view) === isCredit(view);
    return {
      ...made,
      start: made.start || (isCredit(view) && !item.interest ? today : ""),
      ...(old ? { sum: old.sum, who: old.who } : {}),
      ...(own ? { rate: old.rate, rateUnit: old.rateUnit, count: old.count, unit: old.unit, until: old.until, start: old.start } : {}),
      ...(made.put !== undefined ? { put: made.put + invested } : {}),
    };
  };
  const [form, setForm] = useState<AccountForm | undefined>(() => {
    const view = isAccount ? (viewOf(accountTypeOf(item), item.terms) ?? (isNew && item.accountType === "loan" ? "bank-loan" : undefined)) : undefined;
    return view && startForm(view);
  });
  const [schedule, setSchedule] = useState<Plan | null>(null);
  const opened = form && accountFrom({ ...form, ...(form.put === undefined ? {} : { put: form.put - invested }) }, item, { isNew, balance, currency, items });
  const draftAccount: FinanceItem = { ...item, name: cleanName(name) || item.name, icon, currency, accountType: type, interest: opened?.interest, terms: opened?.terms };
  const sketch = opened && draftBook(book, items, draftAccount, opened, isNew);
  const withInterest = isAccount && type === "loan" && !form;
  const rateValue = parseRate(rate) ?? 0;
  // Счета для процентов вклада: свои, той же валюты, не кредиты
  const payouts = items.filter(
    (other) =>
      other.kind === "account" &&
      !other.archived &&
      other.id !== item.id &&
      accountTypeOf(other) !== "loan" &&
      currencyOf(other) === currency,
  );
  // Откуда платить кредит — те же счета; платеж делится на проценты и долг
  const [payerId, setPayerId] = useState(item.interest?.payFromId ?? "");
  const payer = payouts.find((other) => other.id === payerId);
  const [payment, setPayment] = useState(amountText(item.interest?.payment ?? 0, false));
  const [mode, setMode] = useState<"operation" | "reminder">(item.interest?.mode ?? "operation");
  // Статья процентов: общая или своя
  const [tileId, setTileId] = useState(item.interest?.itemId ?? "");
  const tiles = items.filter((other) => other.kind === "expense" && !other.archived && !other.system);
  const ownTile = tiles.find((other) => other.id === tileId);
  const tile = interestItemOf(items, { ...item, accountType: type, interest: undefined, terms: undefined });
  const tileName = tile && !tile.archived ? tile.name : t("interest.expense");
  // Примерно за месяц, до рубля: остаток × ставка / 12
  const base = Math.max(-(parseAmount(amount) ?? 0), 0);
  const estimate = Math.round((base * rateValue) / 10000 / 12 / 100) * 100;
  const paid = payer ? (parseAmount(payment) ?? 0) : 0;
  const parts = splitPayment(paid, estimate, base);
  function interestNote(): string {
    const sum = money(estimate, currency);
    if (!rateValue) return t("item.interest.summaryNone");
    if (paid)
      return t("item.interest.summaryPayment", {
        payment: money(paid, currency),
        interest: money(parts.interest, currency),
        debt: money(parts.principal, currency),
      });
    if (mode === "reminder") return t("item.interest.summaryReminder", { sum, day });
    return `${t("item.interest.summaryExpense", {
      sum,
      name: ownTile?.name ?? tileName,
    })}. ${t("item.interest.auto")}`;
  }
  // Раздел «Для помощника»: до «Сохранить» — черновик, как остальные поля
  const [hint, setHint] = useState(item.hint ?? "");
  const [known] = useState<Memory[]>(state?.memories ?? []);
  const [memories, setMemories] = useState(known);
  const [memoryPage, setMemoryPage] = useState(false);
  // Список открывается сверху, карточка после него — снова на разделе
  const wasPage = useRef(false);
  useLayoutEffect(() => {
    if (wasPage.current !== memoryPage) scrollScreen(memoryPage ? 0 : "end");
    wasPage.current = memoryPage;
  }, [memoryPage]);
  const draft = useMemo(() => {
    if (!state) return undefined;
    const own = { ...item, name: cleanName(name) || item.name, icon, color };
    const listed = state.items.some((other) => other.id === item.id);
    return {
      ...state,
      memories,
      items: listed ? state.items.map((other) => (other.id === item.id ? own : other)) : [...state.items, own],
    };
  }, [state, memories, item, name, icon, color]);
  const SelectedIcon = iconMap[icon] || iconMap.money;
  const kind = item.kind;
  const vars = {
    "--ic": isAccount ? "var(--account)" : colorCss(color),
  } as CSSProperties;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) {
      onError(t("item.enterName"));
      return;
    }
    // Новое или измененное имя — как на сервере: без повтора подряд, до 40
    // знаков, счет — не как другой счет. Повтор и длину исправляем в поле
    if (isNew || cleanName(name) !== cleanName(item.name)) {
      const others = isAccount ? items.filter((other) => other.kind === "account" && !other.archived && other.id !== item.id).map((other) => other.name) : [];
      const issue = nameIssue(name, others);
      if (issue?.issue === "repeat" || issue?.issue === "long") {
        setName(issue.fixed);
        onError(t(issue.issue === "repeat" ? "item.nameRepeat" : "item.nameLong", { fixed: issue.fixed }));
        return;
      }
      if (issue?.issue === "taken") {
        onError(t("item.nameTaken", { name: cleanName(name) }));
        return;
      }
    }
    if (form && opened) {
      const wrong = formError(form, currency);
      if (wrong) return onError(wrong);
      const { interest, terms } = opened;
      onSave(
        { ...item, name: cleanName(name), icon, included, currency, accountType: type, interest, terms, hint: hint.trim() || undefined },
        opened.balance,
        memories !== known ? { before: known, after: memories } : undefined,
        opened.moves,
      );
      return;
    }
    const parsed = parseAmount(amount);
    if (parsed === null || (!isAccount && parsed < 0)) {
      onError(t("item.amountMax", { max: money(99999999999, isAccount ? currency : main) }));
      return;
    }
    if (withInterest && parseRate(rate) === null) {
      onError(t("item.interest.rateError"));
      return;
    }
    if (withInterest && rateValue > 0 && payer && payment && !isAmount(paid)) {
      onError(t("item.interest.paymentError"));
      return;
    }
    // Ставка появилась — считаем с сегодняшнего дня, только вперед
    const before = item.interest && item.interest.rate > 0 ? item.interest : undefined;
    const interest: InterestSettings | undefined =
      withInterest && rateValue > 0
        ? {
            rate: rateValue,
            day,
            ...(until ? { until } : {}),
            since: before?.since ?? today,
            ...(before?.last ? { last: before.last } : {}),
            ...(mode === "reminder" ? { mode } : {}),
            ...(payer ? { payFromId: payer.id, ...(paid ? { payment: paid } : {}) } : {}),
            ...(ownTile ? { itemId: ownTile.id } : {}),
          }
        : undefined;
    // План не трогали — копейки месяца от деления года на 12 остаются
    const budget =
      isAccount || parsed === parseAmount(amountText(planNow, false)) ? item.budget : byYear ? monthOfYear(parsed) : parsed;
    onSave(
      {
        ...item,
        budget,
        name: cleanName(name),
        icon,
        color: isAccount ? item.color : color,
        included,
        ...(isAccount ? { currency, accountType: type, interest, terms: undefined } : {}),
        hint: hint.trim() || undefined,
      },
      isAccount ? parsed : undefined,
      memories !== known ? { before: known, after: memories } : undefined,
    );
  }
  // Под суммой: сколько это в месяц или за год
  function planNote(): string {
    const typed = parseAmount(amount) ?? 0;
    if (!typed) return t("item.plan.all");
    const sum = byYear ? Math.round(monthOfYear(typed) / 100) * 100 : yearPlan(typed);
    return t(byYear ? "item.plan.inMonth" : "item.plan.inYear", { sum: money(sum, main) });
  }
  function pickType(next: AccountType) {
    setType(next);
    setSheet("");
    const view = viewOf(next, item.terms) ?? (next === "loan" && isNew ? "bank-loan" : undefined);
    setForm((old) => (view ? (old?.view === view ? old : startForm(view, old)) : undefined));
    // Новый счет: иконка типа. Кредит в общем балансе, как все счета, — минусом
    if (isNew) setIcon(ACCOUNT_TYPES.find((entry) => entry.id === next)!.icon);
  }

  if (draft && memoryPage)
    return (
      <MemoryList
        state={draft}
        view={{ page: "item", id: item.id }}
        onBack={() => setMemoryPage(false)}
        onChange={setMemories}
        notify={notify}
      />
    );
  if (schedule) return <SchedulePage plan={schedule} saving={type !== "loan"} currency={currency} onBack={() => setSchedule(null)} />;
  const currencyRow = (
    <button
      type="button"
      className="item-editor-card item-editor-row item-editor-currency"
      aria-disabled={used}
      onClick={() => (used ? onError(t("item.currencyLocked")) : setCurrencySheet(true))}
    >
      <span>
        <small>{t("item.currency")}</small>
        <b>{currencyName(currency)}</b>
      </span>
      <em className="item-editor-sign" aria-hidden="true">
        {signOf(currency)}
      </em>
    </button>
  );
  return (
    <div className={`item-editor kind-${kind}`} style={vars}>
      <form className="item-editor-form" onSubmit={save} noValidate>
        <h1 className="item-editor-title">
          {isNew ? t(`item.new.${kind}`) : t(`item.edit.${kind}`)}
        </h1>
        <button
          type="button"
          className="item-editor-icon"
          aria-label={t("item.chooseIcon")}
          onClick={() => setPicker(true)}
        >
          <span>
            <SelectedIcon aria-hidden="true" />
          </span>
          <i aria-hidden="true">
            <Pencil />
          </i>
        </button>
        <div className="item-editor-fields">
          <label className="item-editor-card">
            <small>{t("item.name")}</small>
            <input
              value={name}
              maxLength={Math.max(NAME_MAX, item.name.length)}
              placeholder={t("item.enterName")}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {isAccount && (
            <button
              type="button"
              className="item-editor-card item-editor-row"
              onClick={() => setSheet("type")}
            >
              <span>
                <small>{t("item.accountType.label")}</small>
                <b>{t(`item.accountType.${type}`)}</b>
              </span>
              <em className="item-editor-sign" aria-hidden="true">
                <Icon name={ACCOUNT_TYPES.find((entry) => entry.id === type)!.icon} size={24} />
              </em>
            </button>
          )}
          {type === "loan" && isAccount && (
            <Row
              label={t("acc.view.label")}
              value={form ? t(`acc.view.${form.view as LoanView}`) : t("acc.view.none")}
              none={!form}
              onClick={() => setSheet("view")}
            />
          )}
          {form && (
            <AccountFields
              key={form.view}
              form={form}
              onChange={(patch) => setForm((old) => old && { ...old, ...patch })}
              item={item}
              draft={sketch!}
              draftItem={sketch!.items.find((other) => other.id === item.id)!}
              isNew={isNew}
              balance={balance}
              currency={currency}
              onSchedule={(plan) => {
                setSchedule(plan);
                scrollScreen(0);
              }}
            >
              {currencyRow}
            </AccountFields>
          )}
          {!form && (
          <label className="item-editor-card item-editor-row">
            <span>
              <small>
                {isAccount
                  ? t("plate.balance")
                  : byYear
                    ? t("item.plan.year")
                    : t("item.plan.month")}
              </small>
              <input
                className="item-editor-amount"
                inputMode={isAccount ? "text" : "decimal"}
                value={amount}
                placeholder="0"
                autoComplete="off"
                onChange={(event) => setAmount(formatAmount(event.target.value, isAccount))}
              />
            </span>
            <em className="item-editor-sign">{signOf(isAccount ? currency : main)}</em>
          </label>
          )}
          {!isAccount && <p className="item-editor-note item-editor-plan">{planNote()}</p>}
          {isAccount && !form && currencyRow}
          {withInterest && (
            <>
              <h2 className="item-editor-group">{t("item.interest.title")}</h2>
              <label className="item-editor-card item-editor-row">
                <span>
                  <small>{t("item.interest.rate")}</small>
                  <input
                    className="item-editor-amount"
                    inputMode="decimal"
                    value={rate}
                    placeholder={t("item.interest.rateEmpty")}
                    autoComplete="off"
                    onChange={(event) => setRate(formatRate(event.target.value))}
                  />
                </span>
                <em className="item-editor-sign">%</em>
              </label>
              {rateValue > 0 && (
                <>
                  <button
                    type="button"
                    className="item-editor-card item-editor-row"
                    onClick={() => setSheet("day")}
                  >
                    <span>
                      <small>{t(payer ? "item.interest.payDay" : "item.interest.day")}</small>
                      <b>{t("item.interest.dayValue", { day })}</b>
                    </span>
                  </button>
                  <button type="button" className="item-editor-card item-editor-row" onClick={() => setSheet("payer")}>
                    <span>
                      <small>{t("item.interest.payFrom")}</small>
                      <b>{payer ? payer.name : t("item.interest.payFromNone")}</b>
                    </span>
                  </button>
                  {payer && (
                    <label className="item-editor-card item-editor-row">
                      <span>
                        <small>{t("item.interest.payment")}</small>
                        <input
                          className="item-editor-amount"
                          inputMode="decimal"
                          value={payment}
                          placeholder="0"
                          autoComplete="off"
                          onChange={(event) => setPayment(formatAmount(event.target.value, false))}
                        />
                      </span>
                      <em className="item-editor-sign">{signOf(currency)}</em>
                    </label>
                  )}
                  <button type="button" className="item-editor-card item-editor-row" onClick={() => setSheet("tile")}>
                    <span>
                      <small>{t("item.interest.tileExpense")}</small>
                      <b>{ownTile?.name ?? tileName}</b>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="item-editor-card item-editor-row"
                    onClick={() => setSheet("until")}
                  >
                    <span>
                      <small>{t("item.interest.until")}</small>
                      <b>
                        {until
                          ? `${dayMonth(until)} ${until.slice(0, 4)}`
                          : t("item.interest.untilNone")}
                      </b>
                    </span>
                  </button>
                  <div className="item-editor-card item-editor-mode">
                    <small>{t(payer ? "item.interest.onPayDay" : "item.interest.onDay")}</small>
                    <ModeSeg value={mode} onChange={setMode} />
                  </div>
                </>
              )}
              <p className="item-editor-note">{interestNote()}</p>
            </>
          )}
          {isAccount ? (
            <button
              type="button"
              className="item-editor-card item-editor-row item-editor-toggle"
              role="switch"
              aria-checked={included}
              onClick={() => setIncluded(!included)}
            >
              <span>
                <b>{t("item.includeInTotal")}</b>
                <small>{t(`acc.include.${includeKey(type, form)}`)}</small>
              </span>
              <span
                className={`item-editor-switch ${included ? "is-on" : ""}`}
                aria-hidden="true"
              >
                <i />
              </span>
            </button>
          ) : (
            <div className="item-editor-card item-editor-colors">
              <small id="item-color-label">{t("item.color.label")}</small>
              <div
                className="item-editor-swatches"
                role="radiogroup"
                aria-labelledby="item-color-label"
              >
                {CATEGORY_COLORS.map((choice) => (
                  <button
                    type="button"
                    key={choice}
                    role="radio"
                    aria-checked={choice === color}
                    aria-label={colorName(choice)}
                    className={choice === color ? "is-on" : ""}
                    style={{ "--sw": colorCss(choice) } as CSSProperties}
                    onClick={() => setColor(choice)}
                  >
                    {choice === color && <Check aria-hidden="true" />}
                  </button>
                ))}
              </div>
            </div>
          )}
          {draft && draft.preferences.memoryCards && !item.system && (
            <MemorySection
              state={draft}
              item={item}
              hint={hint}
              onHint={setHint}
              onChange={setMemories}
              onMore={() => setMemoryPage(true)}
            />
          )}
        </div>
        <footer className="item-editor-actions">
          {!isNew && (
            <button
              type="button"
              className="item-editor-delete"
              onClick={onDelete}
            >
              {t(`item.delete.${kind}`)}
            </button>
          )}
          <button type="button" className="item-editor-cancel" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="item-editor-save">
            {isNew ? t("common.add") : t("common.save")}
          </button>
        </footer>
      </form>
      {sheet === "type" && (
        <BottomSheet title={t("item.accountType.label")} className="st-sheet" onClose={() => setSheet("")}>
          <div className="period-steps item-editor-types" role="radiogroup" aria-label={t("item.accountType.label")}>
            {ACCOUNT_TYPES.map((option) => (
              <button
                type="button"
                key={option.id}
                role="radio"
                aria-checked={option.id === type}
                className={option.id === type ? "is-on" : ""}
                onClick={() => pickType(option.id)}
              >
                <span className="period-step-radio" />
                <span>
                  <strong>{t(`item.accountType.${option.id}`)}</strong>
                  <small>{t(`item.accountTypeHint.${option.id}`)}</small>
                </span>
                <b className="st-cur">
                  <Icon name={option.icon} size={22} />
                </b>
              </button>
            ))}
          </div>
        </BottomSheet>
      )}
      {sheet === "day" && (
        <BottomSheet title={t(payer ? "item.interest.payDay" : "item.interest.day")} className="st-sheet" onClose={() => setSheet("")}>
          <div className="period-cal-grid item-editor-days" role="radiogroup" aria-label={t("item.interest.day")}>
            {Array.from({ length: 31 }, (_, index) => index + 1).map((number) => (
              <button
                type="button"
                key={number}
                role="radio"
                aria-checked={number === day}
                className={`period-cal-day ${number === day ? "in start end" : ""}`}
                onClick={() => {
                  setDay(number);
                  setSheet("");
                }}
              >
                <b>{number}</b>
              </button>
            ))}
          </div>
          <p className="st-sheet-note">{t("item.interest.dayNote")}</p>
        </BottomSheet>
      )}
      {sheet === "view" && (
        <ViewSheet
          value={form?.view}
          onPick={(view) => {
            setForm((old) => (old?.view === view ? old : startForm(view, old)));
            setSheet("");
          }}
          onClose={() => setSheet("")}
        />
      )}
      {(sheet === "payer" || sheet === "tile") && (
        <PickSheet
          title={t(sheet === "payer" ? "item.interest.payFrom" : "item.interest.tileExpense")}
          none={sheet === "payer" ? t("item.interest.payFromNone") : tileName}
          noneIcon={sheet === "payer" ? icon : (tile?.icon ?? "percent")}
          note={t(sheet === "payer" ? "item.interest.payFromNote" : "item.interest.tileNote")}
          options={sheet === "payer" ? payouts : tiles}
          value={(sheet === "payer" ? payer : ownTile)?.id ?? ""}
          onPick={(id) => {
            if (sheet === "payer") setPayerId(id);
            else setTileId(id);
            setSheet("");
          }}
          onClose={() => setSheet("")}
        />
      )}
      {sheet === "until" && (
        <DateSheet
          title={t("item.interest.until")}
          value={until}
          min={addDays(today, 1)}
          onPick={(picked) => {
            setUntil(picked);
            setSheet("");
          }}
          onClear={() => {
            setUntil("");
            setSheet("");
          }}
          onClose={() => setSheet("")}
        />
      )}
      {currencySheet && (
        <BottomSheet title={t("item.accountCurrency")} className="st-sheet" onClose={() => setCurrencySheet(false)}>
          <div className="period-steps" role="radiogroup" aria-label={t("item.accountCurrency")}>
            {CURRENCIES.map((option) => (
              <button
                type="button"
                key={option.id}
                role="radio"
                aria-checked={option.id === currency}
                className={option.id === currency ? "is-on" : ""}
                onClick={() => {
                  setCurrency(option.id);
                  setCurrencySheet(false);
                }}
              >
                <span className="period-step-radio" />
                <span>
                  <strong>{currencyName(option.id)}</strong>
                  <small>{option.id}</small>
                </span>
                <b className="st-cur">{option.sign}</b>
              </button>
            ))}
          </div>
          <p className="st-sheet-note">
            {t("item.currencyNote")}
          </p>
        </BottomSheet>
      )}
      {picker && (
        <BottomSheet
          title={t("item.pickIcon")}
          className="icon-sheet"
          onClose={() => setPicker(false)}
        >
          <div className="icon-sheet-body" data-scroll>
            {iconGroups(kind).map(([title, keys]) => (
              <section key={title}>
                <h3>{title}</h3>
                <div className="icon-sheet-grid">
                  {keys.map((key) => {
                    const Choice = iconMap[key];
                    return (
                      <button
                        type="button"
                        key={key}
                        aria-label={t("item.icon", { name: key })}
                        aria-pressed={key === icon}
                        className={key === icon ? "is-on" : ""}
                        onClick={() => {
                          setIcon(key);
                          setPicker(false);
                        }}
                      >
                        <Choice aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </BottomSheet>
      )}
    </div>
  );
}

const EMPTY_BOOK = { items: [], entries: [], memories: [] } as unknown as FinanceState;
const includeKey = (type: AccountType, form?: AccountForm) =>
  !form ? (type === "loan" ? "loan" : "plain") : form.view === "credit-card" || form.view === "debts" || form.view === "deposit" || form.view === "invest" ? form.view : form.view.endsWith("lent") ? "lent" : "loan";
function formError(form: AccountForm, currency: Currency): string | undefined {
  if (isCredit(form.view) && !isAmount(form.sum)) return t("acc.error.sum", { max: money(MAX_AMOUNT, currency) });
  if (form.view === "credit-card" && !isAmount(form.limit)) return t("acc.error.limit");
  return undefined;
}
// Книга, какой она станет после «Сохранить»: по ней считается график в карточке
function draftBook(book: FinanceState, items: FinanceItem[], account: FinanceItem, opened: ReturnType<typeof accountFrom>, isNew: boolean): FinanceState {
  const entries = opened.moves.length ? [...book.entries, ...opened.moves.map((move, index) => ({ ...move, id: `new-${index}` }))] : book.entries;
  const next = { ...book, entries };
  const saved = { ...account, opening: account.opening + opened.balance - balanceOf(next, account, today) };
  return { ...next, items: isNew ? [...items, saved] : items.map((other) => (other.id === account.id ? saved : other)) };
}
