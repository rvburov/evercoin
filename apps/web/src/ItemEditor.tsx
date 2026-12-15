import { NAME_MAX, addDays, cleanName, evenYear, isAmount, isBalance, MAX_RATE, nameIssue, planAt, splitPayment, withMonthPlan, withYearPlan, yearPlan } from "@evercoin/domain";
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { Check, Pencil } from "lucide-react";
import {
  ACCOUNT_TYPES,
  CATEGORY_COLORS,
  CURRENCIES,
  accountTypeOf,
  currencyName,
  colorCss,
  currencyOf,
  hasInterest,
  iconMap,
  interestItemOf,
  interestSide,
  money,
  monthLabel,
  plansOf,
  signOf,
  today,
  withPlans,
  type AccountType,
  type Currency,
  type FinanceItem,
  type FinanceState,
  type InterestSettings,
  type ItemKind,
  type Memory,
} from "./data";
import { MemoryList, MemorySection } from "./Memory";
import type { MemoryEdit } from "./memory";
import { monthFrom, spanMonth, type Span } from "./period";
import { scrollScreen } from "./zoom";
import { DateSheet, dayMonth } from "./OperationSheets";
import { ModeSeg } from "./RepeatSheet";
import { BottomSheet, Icon } from "./ui";
import "./item-editor.css";
import "./plans.css";
import { language, t } from "./i18n";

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
// Разделители по языку: «1 200,50» и «1,200.50»
const decimalMark = () => (language() === "en" ? "." : ",");
const groupDigits = (value: string) =>
  value.replace(/\B(?=(\d{3})+(?!\d))/g, language() === "en" ? "," : " ");
// Сумма в поле: группы по три цифры, копейки после запятой,
// минус только у баланса счета (кредитки и долги).
export function formatAmount(text: string, allowNegative: boolean): string {
  const negative = allowNegative && /^\s*[-−]/.test(text);
  const mark = decimalMark();
  const cleaned =
    mark === "." ? text.replace(/[^\d.]/g, "") : text.replace(/[^\d,.]/g, "").replace(".", ",");
  const [whole, ...rest] = cleaned.split(mark);
  const digits = whole.replace(/^0+(?=\d)/, "").slice(0, 11);
  const cents = rest.length ? mark + rest.join("").slice(0, 2) : "";
  return (negative ? "−" : "") + groupDigits(digits) + (digits || !cents ? "" : "0") + cents;
}
export function parseAmount(text: string): number | null {
  const compact = text.replace(/\s/g, "").replace("−", "-");
  const normalized = decimalMark() === "." ? compact.replace(/,/g, "") : compact.replace(",", ".");
  if (!normalized || normalized === "-") return 0;
  if (!/^-?\d+(\.\d{0,2})?$/.test(normalized)) return null;
  const amount = Math.round(Number(normalized) * 100);
  return isBalance(amount) ? amount : null;
}
export const amountText = (kopeks: number, allowNegative: boolean) =>
  kopeks
    ? formatAmount(
        (kopeks < 0 ? "-" : "") +
          (Math.abs(kopeks) / 100).toFixed(kopeks % 100 ? 2 : 0).replace(".", decimalMark()),
        allowNegative,
      )
    : "";

// Ставка в поле: «14» или «12,75»; в данных — сотые доли процента (1275)
function rateText(rate: number): string {
  if (!rate) return "";
  const whole = Math.floor(rate / 100);
  const part = rate % 100;
  return part ? `${whole}${decimalMark()}${String(part).padStart(2, "0").replace(/0$/, "")}` : `${whole}`;
}
// Набор ставки: до трех цифр, запятая и две цифры после нее
function formatRate(text: string): string {
  const [whole, ...rest] = text.replace(/[^\d.,]/g, "").split(/[.,]/);
  const digits = whole.replace(/^0+(?=\d)/, "").slice(0, 3);
  return rest.length ? `${digits || "0"}${decimalMark()}${rest.join("").slice(0, 2)}` : digits;
}
function parseRate(text: string): number | null {
  if (!text.trim()) return 0;
  const value = Math.round(Number(text.replace(",", ".")) * 100);
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_RATE ? value : null;
}
type Sheet = "" | "type" | "day" | "payout" | "payer" | "tile" | "until";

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
  onSave: (item: FinanceItem, desiredBalance?: number, memories?: MemoryEdit) => void;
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
  onDelete,
  onCancel,
  onError,
}: ItemEditorProps) {
  const isAccount = item.kind === "account";
  const [name, setName] = useState(item.name);
  const [icon, setIcon] = useState(item.icon);
  const [color, setColor] = useState(item.color || "s1");
  // Срок плана — период на главной: год целиком или месяц. Год — сумма
  // месяцев, месяц после плана на год — его двенадцатая часть
  const plans = plansOf(item);
  const planMonth = spanMonth(span);
  const planYear = !span.custom && span.step === "year" ? planMonth.slice(0, 4) : "";
  const planNow = planYear ? yearPlan(plans, planYear) : planAt(plans, planMonth);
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
  const [payoutId, setPayoutId] = useState(item.interest?.payoutId ?? "");
  const [until, setUntil] = useState(item.interest?.until ?? "");
  const [sheet, setSheet] = useState<Sheet>("");
  const withInterest = isAccount && hasInterest(type);
  const side = interestSide(type);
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
  const payout = payouts.find((other) => other.id === payoutId);
  // Откуда платить кредит — те же счета; платеж делится на проценты и долг
  const [payerId, setPayerId] = useState(item.interest?.payFromId ?? "");
  const payer = side === "debt" ? payouts.find((other) => other.id === payerId) : undefined;
  const [payment, setPayment] = useState(amountText(item.interest?.payment ?? 0, false));
  const [mode, setMode] = useState<"operation" | "reminder">(item.interest?.mode ?? "operation");
  // Статья процентов: общая или своя
  const [tileId, setTileId] = useState(item.interest?.itemId ?? "");
  const tiles = items.filter((other) => other.kind === (side === "debt" ? "expense" : "income") && !other.archived && !other.system);
  const ownTile = tiles.find((other) => other.id === tileId);
  const tile = interestItemOf(items, { ...item, accountType: type, interest: undefined });
  const tileName = tile && !tile.archived ? tile.name : t(side === "debt" ? "interest.expense" : "interest.income");
  // Примерно за месяц, до рубля: остаток × ставка / 12
  const base = Math.max((side === "debt" ? -1 : 1) * (parseAmount(amount) ?? 0), 0);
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
    return `${t(side === "debt" ? "item.interest.summaryExpense" : "item.interest.summaryIncome", {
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
            ...(side === "asset" && payout ? { payoutId: payout.id } : {}),
            ...(until ? { until } : {}),
            since: before?.since ?? today,
            ...(before?.last ? { last: before.last } : {}),
            ...(mode === "reminder" ? { mode } : {}),
            ...(payer ? { payFromId: payer.id, ...(paid ? { payment: paid } : {}) } : {}),
            ...(ownTile ? { itemId: ownTile.id } : {}),
          }
        : undefined;
    // План не трогали — месяцы остаются при своих, даже если они разные
    const planned =
      isAccount || parsed === parseAmount(amountText(planNow, false))
        ? item
        : withPlans(item, planYear ? withYearPlan(plans, planYear, parsed) : withMonthPlan(plans, planMonth, parsed));
    onSave(
      {
        ...planned,
        name: cleanName(name),
        icon,
        color: isAccount ? item.color : color,
        included,
        ...(isAccount ? { currency, accountType: type, interest } : {}),
        hint: hint.trim() || undefined,
      },
      isAccount ? parsed : undefined,
      memories !== known ? { before: known, after: memories } : undefined,
    );
  }
  // Под суммой: сколько в месяц или до какого месяца действует план
  function planNote(): string {
    const typed = parseAmount(amount) ?? 0;
    const rub = (kopeks: number) => money(Math.round(kopeks / 100) * 100, main);
    if (planYear)
      return typed === parseAmount(amountText(planNow, false)) && !evenYear(plans, planYear)
        ? t("item.plan.uneven")
        : t("item.plan.inMonth", { sum: rub(typed / 12) });
    // Первый план статьи действует и на прошлые месяцы
    if (!plans.some((plan) => plan.amount > 0)) return t("item.plan.first");
    const from = monthFrom(planMonth, planMonth.slice(0, 4));
    const next = plans.find((plan) => plan.month > planMonth && plan.amount !== typed);
    if (!next) return t("item.plan.onward", { from });
    return t("item.plan.until", { from, next: monthFrom(next.month, planMonth.slice(0, 4)), sum: rub(next.amount) });
  }
  function pickType(next: AccountType) {
    setType(next);
    setSheet("");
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
          <label className="item-editor-card item-editor-row">
            <span>
              <small>
                {isAccount
                  ? t("plate.balance")
                  : planYear
                    ? t("item.plan.year", { year: planYear })
                    : t("item.plan.month", { month: monthLabel(planMonth) })}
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
          {!isAccount && <p className="item-editor-note item-editor-plan">{planNote()}</p>}
          {isAccount && (
            <button
              type="button"
              className="item-editor-card item-editor-row item-editor-currency"
              aria-disabled={used}
              onClick={() =>
                used ? onError(t("item.currencyLocked")) : setCurrencySheet(true)
              }
            >
              <span>
                <small>{t("item.currency")}</small>
                <b>{currencyName(currency)}</b>
              </span>
              <em className="item-editor-sign" aria-hidden="true">
                {signOf(currency)}
              </em>
            </button>
          )}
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
                  {side === "debt" && (
                    <button type="button" className="item-editor-card item-editor-row" onClick={() => setSheet("payer")}>
                      <span>
                        <small>{t("item.interest.payFrom")}</small>
                        <b>{payer ? payer.name : t("item.interest.payFromNone")}</b>
                      </span>
                    </button>
                  )}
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
                      <small>{t(side === "debt" ? "item.interest.tileExpense" : "item.interest.tileIncome")}</small>
                      <b>{ownTile?.name ?? tileName}</b>
                    </span>
                  </button>
                  {side === "asset" && (
                    <button
                      type="button"
                      className="item-editor-card item-editor-row"
                      onClick={() => setSheet("payout")}
                    >
                      <span>
                        <small>{t("item.interest.payout")}</small>
                        <b>{payout ? payout.name : t("item.interest.payoutSame")}</b>
                      </span>
                    </button>
                  )}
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
                <small>{t("item.includeHint")}</small>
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
      {sheet === "payout" && (
        <BottomSheet title={t("item.interest.payout")} className="st-sheet" onClose={() => setSheet("")}>
          <div className="period-steps" role="radiogroup" aria-label={t("item.interest.payout")}>
            {[undefined, ...payouts].map((option) => (
              <button
                type="button"
                key={option?.id ?? "same"}
                role="radio"
                aria-checked={(option?.id ?? "") === (payout?.id ?? "")}
                className={(option?.id ?? "") === (payout?.id ?? "") ? "is-on" : ""}
                onClick={() => {
                  setPayoutId(option?.id ?? "");
                  setSheet("");
                }}
              >
                <span className="period-step-radio" />
                <span>
                  <strong>{option ? option.name : t("item.interest.payoutSame")}</strong>
                </span>
                <b className="st-cur">
                  <Icon name={option ? option.icon : icon} size={22} />
                </b>
              </button>
            ))}
          </div>
          <p className="st-sheet-note">{t("item.interest.payoutNote")}</p>
        </BottomSheet>
      )}
      {(sheet === "payer" || sheet === "tile") && (
        <PickSheet
          title={t(sheet === "payer" ? "item.interest.payFrom" : side === "debt" ? "item.interest.tileExpense" : "item.interest.tileIncome")}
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

// Счет оплаты или статья процентов: первая строка — без своего выбора
function PickSheet({
  title,
  none,
  noneIcon,
  note,
  options,
  value,
  onPick,
  onClose,
}: {
  title: string;
  none: string;
  noneIcon: string;
  note: string;
  options: FinanceItem[];
  value: string;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet title={title} className="st-sheet item-editor-pick" onClose={onClose}>
      <div className="period-steps" role="radiogroup" aria-label={title} data-scroll>
        {[{ id: "", name: none, icon: noneIcon }, ...options].map((option) => (
          <button
            type="button"
            key={option.id}
            role="radio"
            aria-checked={option.id === value}
            className={option.id === value ? "is-on" : ""}
            onClick={() => onPick(option.id)}
          >
            <span className="period-step-radio" />
            <span>
              <strong>{option.name}</strong>
            </span>
            <b className="st-cur">
              <Icon name={option.icon} size={22} />
            </b>
          </button>
        ))}
      </div>
      <p className="st-sheet-note">{note}</p>
    </BottomSheet>
  );
}
