import { useState, type CSSProperties, type FormEvent } from "react";
import { Check, ChevronRight, Pencil } from "lucide-react";
import {
  CATEGORY_COLORS,
  CURRENCIES,
  colorCss,
  currencyOf,
  iconMap,
  signOf,
  type Currency,
  type FinanceItem,
  type ItemKind,
} from "./data";
import { BottomSheet } from "./ui";
import "./item-editor.css";

// Карточка дохода, счета или расхода: цветной экран в цвете вида,
// значок в белом кольце, поля-карточки и внизу Отмена | Добавить.
const KIND_NAME: Record<ItemKind, string> = {
  income: "доход",
  account: "счет",
  expense: "расход",
};
const NEW_TITLE: Record<ItemKind, string> = {
  income: "Новый доход",
  account: "Новый счет",
  expense: "Новый расход",
};
const AMOUNT_LABEL: Record<ItemKind, string> = {
  income: "План в месяц",
  account: "Баланс",
  expense: "План в месяц",
};
const COLOR_NAMES: Record<string, string> = {
  s1: "Синий",
  s2: "Оранжевый",
  s3: "Изумрудный",
  s4: "Желтый",
  sky: "Голубой",
  s6: "Зеленый",
  s7: "Фиолетовый",
  s8: "Красный",
  brown: "Коричневый",
  graphite: "Графитовый",
};
// Группы окна выбора иконки. Иконки вне групп попадают в «Разное».
const ICON_GROUPS: Array<[string, string[]]> = [
  ["Деньги и работа", ["money", "wallet", "card", "bank", "coins", "dollar", "piggy", "percent", "calculator", "chart", "presentation", "work", "gem", "scale", "target"]],
  ["Еда и покупки", ["cart", "food", "cafe", "coffee", "croissant", "cookie", "pizza", "cocktail", "beer", "fridge", "gift", "shirt"]],
  ["Дом", ["home", "building", "sofa", "bed", "bath", "lamp", "electricity", "wrench", "hammer", "spray", "scissors", "key", "umbrella"]],
  ["Транспорт и поездки", ["car", "fuel", "transit", "bike", "truck", "plane", "boat", "luggage", "compass", "globe", "tent", "mountain"]],
  ["Здоровье и спорт", ["health", "hospital", "bandage", "heart", "dumbbell", "baby"]],
  ["Досуг и учеба", ["film", "music", "headphones", "game", "dice", "drama", "ticket", "camera", "palette", "book", "notebook", "study", "trees", "flower"]],
];
function iconGroups(kind: ItemKind): Array<[string, string[]]> {
  const used = new Set(ICON_GROUPS.flatMap(([, keys]) => keys));
  const groups = ICON_GROUPS.map(([title, keys]): [string, string[]] => [
    title,
    keys.filter((key) => iconMap[key]),
  ]);
  groups.push([
    "Разное",
    Object.keys(iconMap).filter((key) => !used.has(key)),
  ]);
  // У расходов деньги в конце: сверху то, на что чаще тратят.
  return kind === "expense" ? [...groups.slice(1), groups[0]] : groups;
}

const groupDigits = (value: string) =>
  value.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
// Сумма в поле: группы по три цифры, копейки после запятой,
// минус только у баланса счета (кредитки и долги).
function formatAmount(text: string, allowNegative: boolean): string {
  const negative = allowNegative && /^\s*[-−]/.test(text);
  const [whole, ...rest] = text.replace(/[^\d,.]/g, "").replace(".", ",").split(",");
  const digits = whole.replace(/^0+(?=\d)/, "").slice(0, 11);
  const cents = rest.length ? "," + rest.join("").slice(0, 2) : "";
  return (negative ? "−" : "") + groupDigits(digits) + (digits || !cents ? "" : "0") + cents;
}
function parseAmount(text: string): number | null {
  const normalized = text.replace(/\s/g, "").replace("−", "-").replace(",", ".");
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
          (Math.abs(kopeks) / 100).toFixed(kopeks % 100 ? 2 : 0).replace(".", ","),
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
      setError("Введите название");
      return;
    }
    const parsed = parseAmount(amount);
    if (parsed === null || (!isAccount && parsed < 0)) {
      setError(`Введите сумму до 999 999 999,99 ${signOf(isAccount ? currency : "RUB")}`);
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
          {isNew ? NEW_TITLE[kind] : `Изменить ${KIND_NAME[kind]}`}
        </h1>
        <button
          type="button"
          className="item-editor-icon"
          aria-label="Выбрать иконку"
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
            <small>Название</small>
            <input
              value={name}
              maxLength={60}
              placeholder="Введите название"
              autoComplete="off"
              onChange={(event) => {
                setName(event.target.value);
                setError("");
              }}
            />
          </label>
          <label className="item-editor-card">
            <small>{AMOUNT_LABEL[kind]}</small>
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
                  ? setError("У счета есть операции — валюту уже не сменить")
                  : setCurrencySheet(true)
              }
            >
              <span>
                <small>Валюта</small>
                <b>{CURRENCIES.find((entry) => entry.id === currency)?.name ?? currency}</b>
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
                <b>Учитывать в общем балансе</b>
                <small>Выключите для займов и долгов</small>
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
              <small id="item-color-label">Цвет</small>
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
                    aria-label={COLOR_NAMES[choice] || choice}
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
              Удалить {KIND_NAME[kind]}
            </button>
          )}
          <button type="button" className="item-editor-cancel" onClick={onCancel}>
            Отмена
          </button>
          <button type="submit" className="item-editor-save">
            {isNew ? "Добавить" : "Сохранить"}
          </button>
        </footer>
      </form>
      {currencySheet && (
        <BottomSheet title="Валюта счета" className="st-sheet" onClose={() => setCurrencySheet(false)}>
          <div className="period-steps" role="radiogroup" aria-label="Валюта счета">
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
                  <strong>{option.name}</strong>
                  <small>{option.id}</small>
                </span>
                <b className="st-cur">{option.sign}</b>
              </button>
            ))}
          </div>
          <p className="st-sheet-note">
            Валюту меняем, пока у счета нет операций. Курсов нет: итоги
            по этому счету идут отдельной строкой «Без пересчета».
          </p>
        </BottomSheet>
      )}
      {picker && (
        <BottomSheet
          title="Выберите иконку"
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
                        aria-label={`Иконка ${key}`}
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
