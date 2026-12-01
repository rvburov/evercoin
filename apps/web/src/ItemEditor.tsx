import { useState, type CSSProperties, type FormEvent } from "react";
import { Check, ChevronRight, Pencil } from "lucide-react";
import {
  CATEGORY_COLORS,
  CURRENCIES,
  currencyName,
  colorCss,
  currencyOf,
  iconMap,
  money,
  signOf,
  type Currency,
  type FinanceItem,
  type ItemKind,
} from "./data";
import { BottomSheet } from "./ui";
import "./item-editor.css";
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
function formatAmount(text: string, allowNegative: boolean): string {
  const negative = allowNegative && /^\s*[-−]/.test(text);
  const mark = decimalMark();
  const cleaned =
    mark === "." ? text.replace(/[^\d.]/g, "") : text.replace(/[^\d,.]/g, "").replace(".", ",");
  const [whole, ...rest] = cleaned.split(mark);
  const digits = whole.replace(/^0+(?=\d)/, "").slice(0, 11);
  const cents = rest.length ? mark + rest.join("").slice(0, 2) : "";
  return (negative ? "−" : "") + groupDigits(digits) + (digits || !cents ? "" : "0") + cents;
}
function parseAmount(text: string): number | null {
  const compact = text.replace(/\s/g, "").replace("−", "-");
  const normalized = decimalMark() === "." ? compact.replace(/,/g, "") : compact.replace(",", ".");
  if (!normalized || normalized === "-") return 0;
  if (!/^-?\d+(\.\d{0,2})?$/.test(normalized)) return null;
  const amount = Math.round(Number(normalized) * 100);
  return Number.isSafeInteger(amount) && Math.abs(amount) <= 99999999999
    ? amount
    : null;
}
const amountText = (kopeks: number, allowNegative: boolean) =>
  kopeks
    ? formatAmount(
        (kopeks < 0 ? "-" : "") +
          (Math.abs(kopeks) / 100).toFixed(kopeks % 100 ? 2 : 0).replace(".", decimalMark()),
        allowNegative,
      )
    : "";

interface ItemEditorProps {
  item: FinanceItem;
  balance: number;
  isNew: boolean;
  // У счета есть операции: валюту сменить нельзя, суммы уже в ней.
  used?: boolean;
  onSave: (item: FinanceItem, desiredBalance?: number) => void;
  onDelete: () => void;
  onCancel: () => void;
}

export default function ItemEditor({
  item,
  balance,
  isNew,
  used = false,
  onSave,
  onDelete,
  onCancel,
}: ItemEditorProps) {
  const isAccount = item.kind === "account";
  const [name, setName] = useState(item.name);
  const [icon, setIcon] = useState(item.icon);
  const [color, setColor] = useState(item.color || "s1");
  const [amount, setAmount] = useState(
    amountText(isAccount ? balance : item.budget, isAccount),
  );
  const [included, setIncluded] = useState(item.included);
  const [currency, setCurrency] = useState<Currency>(currencyOf(item));
  const [picker, setPicker] = useState(false);
  const [currencySheet, setCurrencySheet] = useState(false);
  const [error, setError] = useState("");
  const SelectedIcon = iconMap[icon] || iconMap.money;
  const kind = item.kind;
  const vars = {
    "--ic": isAccount ? "var(--account)" : colorCss(color),
  } as CSSProperties;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) {
      setError(t("item.enterName"));
      return;
    }
    const parsed = parseAmount(amount);
    if (parsed === null || (!isAccount && parsed < 0)) {
      setError(t("item.amountMax", { max: money(99999999999, isAccount ? currency : "RUB") }));
      return;
    }
    onSave(
      {
        ...item,
        name: name.trim(),
        icon,
        color: isAccount ? item.color : color,
        included,
        budget: isAccount ? item.budget : parsed,
        ...(isAccount ? { currency } : {}),
      },
      isAccount ? parsed : undefined,
    );
  }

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
              maxLength={60}
              placeholder={t("item.enterName")}
              autoComplete="off"
              onChange={(event) => {
                setName(event.target.value);
                setError("");
              }}
            />
          </label>
          <label className="item-editor-card">
            <small>{isAccount ? t("plate.balance") : t("item.monthlyPlan")}</small>
            <span className="item-editor-amount">
              <input
                inputMode={isAccount ? "text" : "decimal"}
                value={amount}
                placeholder="0"
                autoComplete="off"
                onChange={(event) => {
                  setAmount(formatAmount(event.target.value, isAccount));
                  setError("");
                }}
              />
              <em>{signOf(isAccount ? currency : "RUB")}</em>
            </span>
          </label>
          {isAccount && (
            <button
              type="button"
              className="item-editor-card item-editor-currency"
              aria-disabled={used}
              onClick={() =>
                used
                  ? setError(t("item.currencyLocked"))
                  : setCurrencySheet(true)
              }
            >
              <span>
                <small>{t("item.currency")}</small>
                <b>{currencyName(currency)}</b>
              </span>
              <em>{signOf(currency)}</em>
              {!used && <ChevronRight aria-hidden="true" />}
            </button>
          )}
          {isAccount ? (
            <button
              type="button"
              className="item-editor-card item-editor-toggle"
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
        </div>
        <footer className="item-editor-actions">
          {error && (
            <p className="item-editor-error" role="alert">
              {error}
            </p>
          )}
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
                  setError("");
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
