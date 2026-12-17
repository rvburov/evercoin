// Поля карточек: суммы и ставки в тексте, выбор счета или статьи из списка
import { MAX_RATE, isBalance } from "@evercoin/domain";
import type { FinanceItem } from "./data";
import { language } from "./i18n";
import { BottomSheet, Icon } from "./ui";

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
export function rateText(rate: number): string {
  if (!rate) return "";
  const whole = Math.floor(rate / 100);
  const part = rate % 100;
  return part ? `${whole}${decimalMark()}${String(part).padStart(2, "0").replace(/0$/, "")}` : `${whole}`;
}
// Набор ставки: до трех цифр, запятая и две цифры после нее
export function formatRate(text: string): string {
  const [whole, ...rest] = text.replace(/[^\d.,]/g, "").split(/[.,]/);
  const digits = whole.replace(/^0+(?=\d)/, "").slice(0, 3);
  return rest.length ? `${digits || "0"}${decimalMark()}${rest.join("").slice(0, 2)}` : digits;
}
export function parseRate(text: string): number | null {
  if (!text.trim()) return 0;
  const value = Math.round(Number(text.replace(",", ".")) * 100);
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_RATE ? value : null;
}
// Счет оплаты или статья процентов: первая строка — без своего выбора
export function PickSheet({
  title,
  none,
  noneIcon = "money",
  note,
  options,
  value,
  onPick,
  onClose,
}: {
  title: string;
  // Строка «не выбран»; нет — выбор обязателен
  none?: string;
  noneIcon?: string;
  note?: string;
  options: FinanceItem[];
  value: string;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet title={title} className="st-sheet item-editor-pick" onClose={onClose}>
      <div className="period-steps" role="radiogroup" aria-label={title} data-scroll>
        {[...(none ? [{ id: "", name: none, icon: noneIcon }] : []), ...options].map((option) => (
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
      {note && <p className="st-sheet-note">{note}</p>}
    </BottomSheet>
  );
}
