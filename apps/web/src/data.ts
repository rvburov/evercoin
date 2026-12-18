import type { LucideIcon } from "lucide-react";
import * as domain from "@evercoin/domain";
import { ledgerOf } from "./ledger";
import {
  Baby,
  Bath,
  BedDouble,
  Tent,
  Trees,
  Truck,
  Umbrella,
  Watch,
  Wrench,
  Zap,
  Scissors,
  Dog,
  Hospital,
  Lamp,
  Sofa,
  Refrigerator,
  CircleDollarSign,
  HandCoins,
  Headphones,
  PiggyBank,
  Ticket,
  Sailboat,
  Compass,
  Croissant,
  Cookie,
  Pizza,
  Gem,
  Palette,
  Mountain,
  KeyRound,
  Cloud,
  Luggage,
} from "lucide-react";
import {
  Banknote,
  BriefcaseBusiness,
  CreditCard,
  UserRound,
  Wallet,
  ShoppingCart,
  Sandwich,
  Radio,
  House,
  Fuel,
  CarFront,
  TramFront,
  Film,
  Globe2,
  GraduationCap,
  Monitor,
  Hammer,
  Speaker,
  Shirt,
  BriefcaseMedical,
  PawPrint,
  Gift,
  Calculator,
  Percent,
  Plane,
  AtSign,
  Bandage,
  Landmark,
  Presentation,
  Martini,
  SprayCan,
  Beer,
  Bike,
  BookOpen,
  Book,
  ChartNoAxesColumn,
  Camera,
  Building2,
  Coffee,
  Gamepad2,
  Scale,
  Dices,
  Drama,
  Dumbbell,
  Flower2,
  Utensils,
  Music,
  Smartphone,
  Heart,
  Star,
  Target,
} from "lucide-react";
import { hasText, language, locale, t, textIn, textOf, type Language } from "./i18n";

export type ItemKind = "income" | "account" | "expense";
// Валюта счета. Итоги главной, ленты и статистики — в основной валюте
// из настроек, другие валюты пересчитываются по курсу дня (state.rates).
export type Currency = "RUB" | "USD" | "EUR" | "GBP" | "CNY";
export const CURRENCIES: { id: Currency; sign: string }[] = [
  { id: "RUB", sign: "₽" },
  { id: "USD", sign: "$" },
  { id: "EUR", sign: "€" },
  { id: "GBP", sign: "£" },
  { id: "CNY", sign: "¥" },
];
// Название валюты на языке интерфейса
export const currencyName = (currency: string) =>
  isCurrency(currency) ? t(`currency.${currency}`) : currency;
export const isCurrency = (value: unknown): value is Currency =>
  CURRENCIES.some((entry) => entry.id === value);
export const signOf = (currency: string = "RUB") =>
  CURRENCIES.find((entry) => entry.id === currency)?.sign ?? currency;
// Что показывает статистика: кольцо и список расходов или доходов.
export type ReportKind = "expense" | "income";
export interface FinanceItem {
  id: string;
  kind: ItemKind;
  name: string;
  icon: string;
  // План в месяц, один для всех месяцев
  budget: number;
  opening: number;
  included: boolean;
  goal: boolean;
  archived?: boolean;
  // Цвет из палитры CATEGORY_COLORS: метка фильтра и панель поиска.
  color?: string;
  // Только у счета; нет — рубль.
  currency?: Currency;
  // Только у счета: тип и проценты
  accountType?: AccountType;
  interest?: InterestSettings;
  // Вид, срок, способ расчета, лимит карты, бумаги вложений
  terms?: domain.Terms;
  // Статья, которую завело приложение: проценты (одна на все вклады
  // и вложения, одна на все кредиты), рост и падение вложений
  system?: InterestSystem;
  // Подсказка помощнику своими словами, до 200 знаков
  hint?: string;
}
// Память помощника: магазин → расход, отправитель → доход, карта → счет
export interface Memory extends domain.MemoryEntry {
  // Момент сохранения (ISO): порядок «Новые»
  createdAt?: string;
}

// Тип счета; нет — текущий: так открываются счета, заведенные до типов
export type AccountType = "cash" | "current" | "deposit" | "investment" | "loan";
// Порядок окна «Тип счета» и иконка нового счета этого типа
export const ACCOUNT_TYPES: { id: AccountType; icon: string }[] = [
  { id: "cash", icon: "wallet" },
  { id: "current", icon: "card" },
  { id: "deposit", icon: "piggy" },
  { id: "investment", icon: "chart" },
  { id: "loan", icon: "bank" },
];
export const accountTypeOf = (item: Pick<FinanceItem, "accountType">): AccountType =>
  item.accountType ?? "current";
// Проценты бывают у вклада, вложений и кредита
export const hasInterest = (type: AccountType) =>
  type === "deposit" || type === "investment" || type === "loan";
// Вклад, вложения и выданный займ — проценты на плюс, доход; взяли — на долг, расход
export const sideOfItem = (item: Pick<FinanceItem, "accountType" | "terms">): domain.InterestSide =>
  domain.sideOf(accountTypeOf(item), item.terms);
export type InterestSystem = "interest" | "loan-interest" | "growth" | "loss";
const incomeSystem = (system: InterestSystem) => system === "interest" || system === "growth";
const SYSTEM_NAMES = { interest: "interest.income", "loan-interest": "interest.expense", growth: "interest.growth", loss: "interest.growth" } as const;
const systemOf = (side: domain.InterestSide): InterestSystem =>
  side === "debt" ? "loan-interest" : "interest";
// Проценты счета. Ставка — годовых в сотых долях процента (16,5 % = 1650)
export interface InterestSettings {
  rate: number;
  // Число месяца 1–31; в коротком месяце — последний день
  day: number;
  // 0 — расписание без процентов: рассрочка, день возврата, платеж по карте
  // Вклад и вложения: счет для процентов той же валюты; нет — этот же
  payoutId?: string;
  // Последний день начислений; нет — без срока
  until?: string;
  // С этого дня — только вперед: прошлые месяцы не досчитываются
  since: string;
  // Последнее начисление: удаленная операция не появится снова
  last?: string;
  // В этот день только напомнить; нет — приложение запишет само
  mode?: "reminder";
  // Кредит: счет, с которого платят, и платеж в месяц. Платеж делится:
  // проценты — расход, остальное — перевод на кредит
  payFromId?: string;
  payment?: number;
  // Своя статья процентов; нет — общая
  itemId?: string;
}
// Статья процентов счета: «Проценты» среди доходов или «Проценты
// по кредиту» среди расходов
export const interestItemOf = (items: readonly FinanceItem[], account: FinanceItem) =>
  ownInterestItem(items, account) ??
  items.find((item) => item.system === systemOf(sideOfItem(account)));
const ownInterestItem = (items: readonly FinanceItem[], account: FinanceItem) =>
  account.interest?.itemId
    ? items.find((item) => item.id === account.interest!.itemId && !item.archived)
    : undefined;
export const hasRate = (item: FinanceItem) =>
  item.kind === "account" &&
  !item.archived &&
  hasInterest(accountTypeOf(item)) &&
  domain.isRate(item.interest?.rate ?? 0);
// Есть расписание начислений или платежей, хотя бы и без процентов
export const hasRule = (item: FinanceItem) =>
  item.kind === "account" && !item.archived && hasInterest(accountTypeOf(item)) && item.interest !== undefined;
export const payRule = (interest: InterestSettings): domain.PayRule => ({
  rate: interest.rate,
  day: interest.day,
  since: interest.since,
  last: interest.last,
  until: interest.until,
  payment: interest.payment,
});
// Статьи процентов появляются сами у первого счета со ставкой; удаленная
// возвращается на главную. Без изменений — тот же массив
export function ensureInterestItems(items: FinanceItem[]): FinanceItem[] {
  return ensureSystem(items, new Set(items.filter((item) => hasRate(item) && !ownInterestItem(items, item)).map((item) => systemOf(sideOfItem(item)))));
}
export function ensureSystem(items: FinanceItem[], need: Iterable<InterestSystem>): FinanceItem[] {
  let result = items;
  for (const system of need) {
    const found = result.find((item) => item.system === system);
    if (found && !found.archived) continue;
    if (found) {
      result = result.map((item) => (item === found ? { ...item, archived: false, included: true } : item));
      continue;
    }
    const kind = incomeSystem(system) ? "income" : "expense";
    result = [
      ...result,
      {
        id: newId(),
        kind,
        name: t(SYSTEM_NAMES[system]),
        icon: system === "growth" || system === "loss" ? "chart" : "percent",
        budget: 0,
        opening: 0,
        included: true,
        goal: false,
        color: defaultColor(kind, result.filter((item) => item.kind === kind).length),
        system,
      },
    ];
  }
  return result;
}
// Начисление процентов по дням начисления до upTo включительно: вклад —
// доход «Проценты» на счет (или на счет для процентов), кредит — расход
// со счета кредита, долг растет. Без изменений — то же состояние
export function accrueInterest(state: FinanceState, upTo: string): FinanceState {
  const items = ensureInterestItems(state.items);
  const entries = [...state.entries];
  let changed = items !== state.items;
  const accounts = items.map((account) => {
    const rule = account.interest;
    if (!rule || !hasRate(account) || rule.mode === "reminder") return account;
    const after = rule.last ?? rule.since;
    const dates = domain.dueDates(payRule(rule), account.terms, after, upTo);
    if (!dates.length) return account;
    const side = sideOfItem(account);
    const tile = interestItemOf(items, account)!;
    const payout = items.find(
      (item) =>
        item.id === rule.payoutId &&
        item.kind === "account" &&
        !item.archived &&
        accountTypeOf(item) !== "loan" &&
        currencyOf(item) === currencyOf(account),
    );
    let from = after;
    for (const date of dates) {
      const amount = domain.payOn(account, entries, payRule(rule), account.terms, side, from, date).interest;
      from = date;
      if (!amount) continue;
      entries.push({
        id: newId(),
        sourceId: side === "debt" ? account.id : tile.id,
        targetId: side === "debt" ? tile.id : (payout?.id ?? account.id),
        amount,
        date,
        note: "",
        tags: [],
        repeat: null,
        origin: "interest",
      });
    }
    changed = true;
    return { ...account, interest: { ...rule, last: dates[dates.length - 1] } };
  });
  return changed ? { ...state, items: accounts, entries } : state;
}
export interface RepeatRule {
  every: number;
  unit: "day" | "week" | "month" | "year";
  until: string;
  // Неделя: дни, 1 — понедельник … 7 — воскресенье.
  days?: number[];
  // Месяц и год: дата, от которой считаются повторы.
  anchor?: string;
  // reminder — в день повтора только напомнить, за before дней
  mode?: "reminder";
  before?: number;
}
// Строка «Запланировано» (plans.ts): операция запишется сама в день date,
// напоминание только пришлет уведомление
export interface Plan {
  id: string;
  mode: "operation" | "reminder";
  // Напомнить за столько дней
  before: number;
  sourceId: string;
  targetId: string;
  // 0 — напоминание без суммы
  amount: number;
  targetAmount?: number;
  note: string;
  tags: string[];
  // Счет «Долги»: о чьем возврате
  who?: string;
  whoKind?: "org";
  // null — один раз
  repeat: RepeatRule | null;
  // Ближайшая дата
  date: string;
  // «09:00»; нет — время из настроек
  time?: string;
  // Эта дата записана или пропущена: уходит на сервер отметкой
  done?: string;
  // Операция книги с датой в будущем, которая и есть эта дата
  op?: string;
}
export interface Entry {
  id: string;
  sourceId: string;
  targetId: string;
  amount: number;
  // Перевод между счетами в разных валютах: сколько пришло на счет
  // в его валюте. amount — сколько списано в валюте счета-источника.
  targetAmount?: number;
  date: string;
  note: string;
  tags: string[];
  repeat: RepeatRule | null;
  // interest — проценты, которые приложение начислило само
  origin?: "assistant" | "interest";
  // Создана действующим повтором (на сервере): правка может изменить и его
  repeatOf?: string;
  // Магазин или отправитель и карта из SMS или фразы
  place?: string;
  card?: string;
  // Счет «Долги»: имя человека или организации
  who?: string;
  whoKind?: "org";
  // За какой счет: проценты займа, дивиденды вложений, потеря вклада
  forId?: string;
  // Правка операции повтора: только эта или эта и следующие. Уходит на сервер
  // с правкой, после ответа сервера пропадает
  scope?: EditScope;
  // Повтор этой операции в «Запланировано»
  planId?: string;
  // Связанные операции не должны закрывать другие напоминания автоматически.
  settled?: true;
  // Только до ответа сервера. Обе части платежа и дата идут одной командой.
  settlement?: { kind: "repeat" | "future" | "interest" | "partial"; id: string; date: string };
}
export type EditScope = "one" | "following";
export interface OperationDraft {
  sourceId: string;
  targetId: string;
  amount: string;
  // «Зачислено» при переводе между валютами.
  targetAmount?: string;
  date: string;
  note: string;
  tags: string[];
  repeat: RepeatRule | null;
  origin?: "assistant";
  who?: string;
  whoKind?: "org";
  forId?: string;
}
export type AlertKey =
  | "all"
  | "repeat"
  | "over"
  | "day"
  | "week"
  | "month"
  | "remind"
  | "sms";
export interface Preferences {
  // Кнопка в центре меню: помощник или «Добавить» без ИИ.
  center: "assistant" | "add";
  // Помощник: первое нажатие открывает чат и сразу начинает запись;
  // выключено — запись со второго нажатия, в чате.
  voiceOnOpen: boolean;
  // Что помощник делает только после «Подтвердить»; остальное — сразу,
  // с «Отменить». Действует для ИИ на сервере
  confirm: Record<ConfirmKey, boolean>;
  // Раздел «Для помощника» в карточках счетов, доходов и расходов.
  // Выключен — раздела нет, но запомненное работает
  memoryCards: boolean;
  // Сервис ИИ, на котором сейчас работает помощник.
  aiProvider: string;
  // Основная валюта: в ней итоги главной, ленты и статистики.
  currency: Currency;
  language: "ru" | "en";
  // С этим периодом открываются главная, лента и статистика.
  period: "week" | "month" | "year";
  startDate: string;
  // Время повторных операций, «09:00».
  repeatTime: string;
  // Итоги дня, недели и месяца и напоминание, «21:00»
  summaryTime: string;
  remindTime: string;
  colorOverspend: boolean;
  // Запланированные операции серым в ленте
  plannedInFeed: boolean;
  sounds: boolean;
  alerts: Record<AlertKey, boolean>;
  password: boolean;
  gracePeriod: boolean;
  biometric: boolean;
}
// Переписка с помощником хранится вместе с данными. Разделители дней
// строятся по дате сообщения.
export type ChatFact = [string, string, ("plus" | "minus")?];
// Фото или PDF сообщения: сами байты — на сервере, здесь id и размеры.
// src — только в демо: картинка прямо в сообщении, у PDF — пусто
export interface ChatFile {
  id: string;
  kind: "photo" | "pdf";
  name: string;
  size: number;
  w?: number;
  h?: number;
  src?: string;
  // Сервер удалил файл: осталась миниатюра или имя
  gone?: boolean;
}
export interface ChatMessage {
  id: string;
  // sms — SMS банка из импорта: по ней помощник записал операцию
  who: "me" | "bot" | "sms";
  date: string;
  time: string;
  // Момент сообщения (ISO) и порядок на сервере: по ним переписка
  // складывается с разных устройств
  at?: string;
  n?: number;
  text?: string;
  // Отправитель SMS банка
  sender?: string;
  file?: ChatFile;
  // Длительность записи, если сообщение надиктовано: «0:04».
  voice?: string;
  title?: string;
  facts?: ChatFact[];
  // Записанная операция: «Изменить» открывает ее.
  entryId?: string;
  // Помощник спросил, чего не хватает: следующий ответ дополняет черновик.
  ask?: ChatDraft;
  // Кнопки ответа агента: «Подтвердить» и «Отмена», «Отменить» или «Скачать».
  // state — что уже нажато: кнопки больше не показываются
  action?: ChatAction;
  // Найденные операции списком
  rows?: ChatRow[];
  // Карточка с блоками (вариант В, docs/ASSISTANT.md): статус, итог,
  // как понял, строки на объект, шаги, что мешает, варианты, кнопки
  card?: ChatCard;
}
export interface ChatAction {
  id: string;
  // list — найденные операции ответа: «Показать в ленте», ask — вопрос
  // об операции: ответ записывает ее без ИИ и запоминается
  kind: "confirm" | "undo" | "file" | "list" | "ask";
  state?: "done" | "cancelled" | "undone";
}
export type ChatCardStatus =
  | "ask"
  | "idea"
  | "wait"
  | "recorded"
  | "edited"
  | "deleted"
  | "done"
  | "cancelled"
  | "undone"
  | "refused";
// Строка на объект: операция (op), статья (item — ее круг) или группа
export interface ChatCardRow {
  op?: string;
  item?: string;
  name: string;
  sub?: string;
  was?: string;
  now?: string;
  tag?: "delete" | "archive" | "choose";
  sum?: string;
  // Та же сумма в основной валюте — серым под sum
  alt?: string;
  tone?: "plus" | "minus";
  // Полоса под строкой во всю ширину (0–1): доля плана или от большего; over — перерасход
  bar?: number;
  over?: boolean;
  // Полоса — занятая часть лимита карты
  limit?: boolean;
  // Счет в архиве — серым
  muted?: boolean;
  // Строка — метка: значок # вместо круга статьи; ask — магазин, о котором
  // помощник спрашивает каждый раз; fx — курс валюты
  glyph?: "tag" | "ask" | "fx";
}
// Вариант ответа: нажатие отправляет label, «…» в конце — в поле ввода.
// В выборе «Что мешает» value — что выбрано
export interface ChatOption {
  label: string;
  item?: string;
  value?: string;
  // Значок в круге счета: тип счета в вопросе «Какой это счет?»
  icon?: string;
  // «Другая статья…» — весь список с поиском: расходы, доходы, счета или
  // откуда пришли деньги (счета и доходы). value — магазин или карта
  pick?: PickKind;
}
export type PickKind = ItemKind | "source";
// Сумма с подписью: итог крупно и ячейка плашки периода
export interface ChatValue {
  label: string;
  value: string;
  tone?: "plus" | "minus";
}
export interface ChatChoose {
  key: string;
  text: string;
  groups: { title?: string; options: ChatOption[] }[];
}
export interface ChatOpen {
  to: "archive" | "home" | "memory";
  kind?: ItemKind;
}
export interface ChatCard {
  status?: ChatCardStatus;
  title?: string;
  sum?: string;
  tone?: "plus" | "minus";
  note?: string;
  cond?: string[];
  // Как посчитал: на чем основан свободный ответ
  basis?: string[];
  // Итог крупно и четыре суммы, как на плашке периода
  total?: ChatValue;
  plate?: ChatValue[];
  // Строка под строками: «Без пересчета: …»
  rest?: string;
  // Статья или счет карточки: «Изменить» открывает его карточку
  item?: string;
  rows?: ChatCardRow[];
  // «Показать все N в ленте»
  feed?: number;
  diff?: { label: string; was?: string; now: string }[];
  steps?: { title: string; sum?: string; tone?: "plus" | "minus"; sub?: string; move?: [string, string] }[];
  choose?: ChatChoose[];
  // Выбрано в «Что мешает»: ключ → value
  chosen?: Record<string, string>;
  options?: ChatOption[];
  rank?: {
    label: string;
    total: string;
    rows: { item?: string; name: string; sum: string; share: number; count?: number }[];
    rest?: string;
  };
  // Операция строкой, как в ленте, и план ее статьи — из книги
  op?: string;
  bar?: { item: string; month: string };
  stats?: { from: string; to: string; kind?: "expense" | "income" };
  // Одна кнопка на экран приложения: архив, папка на главной, «Что запомнил»
  open?: ChatOpen;
  button?: string;
  danger?: boolean;
  // Запись с фото: вторая кнопка — «Не записывать»
  skip?: boolean;
  // Запомнил из ответа: id записей памяти — строка «Запомнил: …»
  learned?: string[];
}
export interface ChatRow {
  id: string;
  date: string;
  title: string;
  sub: string;
  amount: string;
  tone?: "plus" | "minus";
}
export interface ChatDraft {
  kind: "expense" | "income" | "transfer";
  // 0 — суммы еще нет.
  amount: number;
  sourceId: string;
  targetId: string;
  date: string;
  // Магазин из фразы: статью для него помощник запомнит
  place?: string;
}
export interface FinanceState {
  version: 3;
  items: FinanceItem[];
  // Только то, что уже было: дата не позже сегодняшней
  entries: Entry[];
  // Операции книги с датой в будущем: в итоги и ленту не входят
  planned?: Entry[];
  // Повторы, разовые операции на потом и напоминания
  plans?: Plan[];
  preferences: Preferences;
  chat: ChatMessage[];
  // Метка → статья дохода или расхода, к которой она привязана
  // (подгруппа статьи). Метки нет в списке — общая
  tagItems?: Record<string, string>;
  // Что запомнил помощник (Memory.tsx, memory.ts)
  memories?: Memory[];
  // Курсы валют по дням: итоги в основной валюте. В демо — DEMO_RATES,
  // в приложении — с сервера; в localStorage не сохраняются
  rates?: domain.Rates;
}
// Курсы демо: примерные, один день — на любую дату
export const DEMO_RATES: domain.Rates = {
  dates: ["2026-01-01"],
  values: [{ USD: 1, RUB: 82.5, EUR: 0.92, GBP: 0.77, CNY: 6.67 }],
};
const ratesOf = (state: FinanceState) => state.rates ?? domain.NO_RATES;
// Статья метки по имени без учета регистра
export function boundItem(state: FinanceState, name: string): string | undefined {
  const map = state.tagItems;
  if (!map) return undefined;
  if (map[name]) return map[name];
  const key = name.trim().toLowerCase();
  for (const [tag, itemId] of Object.entries(map)) if (tag.trim().toLowerCase() === key) return itemId;
  return undefined;
}
// «Сегодня»: в демо — день демоданных, в приложении — дата устройства.
// Импорт today везде видит текущее значение.
export const DEMO_TODAY = "2026-11-25";
export let today = DEMO_TODAY;
export function setToday(date: string) {
  today = date;
}
export function localDate(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
export const iconMap: Record<string, LucideIcon> = {
  money: Banknote,
  work: BriefcaseBusiness,
  card: CreditCard,
  person: UserRound,
  wallet: Wallet,
  cart: ShoppingCart,
  cafe: Sandwich,
  radio: Radio,
  home: House,
  fuel: Fuel,
  car: CarFront,
  transit: TramFront,
  film: Film,
  globe: Globe2,
  study: GraduationCap,
  monitor: Monitor,
  hammer: Hammer,
  speaker: Speaker,
  shirt: Shirt,
  health: BriefcaseMedical,
  paw: PawPrint,
  gift: Gift,
  calculator: Calculator,
  percent: Percent,
  plane: Plane,
  at: AtSign,
  bandage: Bandage,
  bank: Landmark,
  presentation: Presentation,
  cocktail: Martini,
  spray: SprayCan,
  beer: Beer,
  bike: Bike,
  book: BookOpen,
  notebook: Book,
  chart: ChartNoAxesColumn,
  camera: Camera,
  building: Building2,
  coffee: Coffee,
  game: Gamepad2,
  scale: Scale,
  dice: Dices,
  drama: Drama,
  dumbbell: Dumbbell,
  flower: Flower2,
  food: Utensils,
  music: Music,
  phone: Smartphone,
  heart: Heart,
  star: Star,
  target: Target,
  baby: Baby,
  bath: Bath,
  bed: BedDouble,
  tent: Tent,
  trees: Trees,
  truck: Truck,
  umbrella: Umbrella,
  watch: Watch,
  wrench: Wrench,
  electricity: Zap,
  scissors: Scissors,
  dog: Dog,
  hospital: Hospital,
  lamp: Lamp,
  sofa: Sofa,
  fridge: Refrigerator,
  dollar: CircleDollarSign,
  coins: HandCoins,
  headphones: Headphones,
  piggy: PiggyBank,
  ticket: Ticket,
  boat: Sailboat,
  compass: Compass,
  croissant: Croissant,
  cookie: Cookie,
  pizza: Pizza,
  gem: Gem,
  palette: Palette,
  mountain: Mountain,
  key: KeyRound,
  cloud: Cloud,
  luggage: Luggage,
};
export const iconChoices = Object.keys(iconMap);
// Знак валюты: по-русски после числа («1 200 ₽»), по-английски перед ним («₽1,200»).
function withSign(number: string, negative: boolean, currency: string) {
  const minus = negative ? "-" : "";
  return language() === "en"
    ? `${minus}${signOf(currency)}${number}`
    : // Знак валюты не уходит на другую строку: неразрывный пробел
      `${minus}${number}\u00a0${signOf(currency)}`;
}
// Копейки — всегда две цифры: «213 061,40», не «213 061,4»
// Форматы Intl создаются долго, а суммы и даты на экране — тысячами:
// один формат на язык и вид
const formats = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
function numberFormat(digits: number): Intl.NumberFormat {
  const key = `n${digits}${locale()}`;
  let format = formats.get(key) as Intl.NumberFormat | undefined;
  if (!format)
    formats.set(
      key,
      (format = new Intl.NumberFormat(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })),
    );
  return format;
}
function dateFormat(withYear: boolean): Intl.DateTimeFormat {
  const key = `d${withYear ? "y" : ""}${locale()}`;
  let format = formats.get(key) as Intl.DateTimeFormat | undefined;
  if (!format)
    formats.set(
      key,
      (format = new Intl.DateTimeFormat(locale(), {
        day: "numeric",
        month: "long",
        ...(withYear ? { year: "numeric" as const } : {}),
      })),
    );
  return format;
}
export function money(kopeks: number, currency: string = "RUB"): string {
  const number = numberFormat(kopeks % 100 ? 2 : 0).format(Math.abs(kopeks) / 100);
  return withSign(number, kopeks < 0, currency);
}
// Плитки и итоги дня — до рубля, как плашка периода: проценты дают копейки
export function compactMoney(kopeks: number, currency: string = "RUB"): string {
  if (Math.abs(kopeks) < 100000000) return money(Math.round(kopeks / 100) * 100, currency);
  const thousands = numberFormat(0).format(Math.abs(kopeks) / 100000);
  return withSign(thousands + t("format.thousand"), kopeks < 0, currency);
}
export const currencyOf = (item?: FinanceItem): Currency => item?.currency ?? "RUB";
// Валюта операции — валюта ее счета: у дохода счет-получатель, у расхода
// и перевода — счет-источник.
export const entryCurrency = (byId: Map<string, FinanceItem>, entry: Entry) =>
  domain.entryCurrency(byId, entry) as Currency;
// Доходы и расходы, которые идут в итоги валюты: ее собственные и другие
// валюты, у которых есть курс. Переводы остаются — на доходы и расходы
// они не влияют.
export const entriesIn = (
  state: FinanceState,
  entries: Entry[],
  currency: Currency = state.preferences.currency,
): Entry[] => domain.entriesIn(state.items, entries, currency, ratesOf(state));
// Сумма операции в основной валюте по курсу дня операции; курса нет — undefined
export const amountIn = (
  state: FinanceState,
  byId: ReadonlyMap<string, FinanceItem>,
  entry: Entry,
  currency: Currency = state.preferences.currency,
) => domain.amountIn(byId, entry, currency, ratesOf(state));
// Сумма в основной валюте — серым под суммой в другой валюте: «1 031 ₽»,
// от 100 единиц до целых. Та же валюта или курса нет — undefined
export function altMoney(state: FinanceState, kopeks: number, currency: Currency, date?: string): string | undefined {
  const main = state.preferences.currency;
  if (currency === main) return undefined;
  const value = inMain(state, kopeks, currency, date);
  return value === undefined ? undefined : money(domain.altRound(value), main).replace("-", "−");
}
// Сумма в основной валюте по курсу дня; курса нет — undefined
export const inMain = (state: FinanceState, kopeks: number, currency: Currency, date?: string) =>
  domain.convert(kopeks, currency, state.preferences.currency, ratesOf(state), date);
// Сколько придет на счет в другой валюте по курсу дня; курса нет — undefined
export const atRate = (state: FinanceState, kopeks: number, from: Currency, to: Currency, date?: string) =>
  domain.convert(kopeks, from, to, ratesOf(state), date);
// Остатки, суммы статей и периоды — packages/domain, общие с сервером.
export { accountBalance, altRound, credited, entriesBetween, itemTotal } from "@evercoin/domain";
export const monthLabel = (period: string) =>
  new Intl.DateTimeFormat(locale(), { month: "long", year: "numeric" })
    .format(new Date(period + "-15T12:00:00"))
    .replace(" г.", "");
// Название месяца без года: «ноябрь», «November»
export const monthName = (period: string) =>
  new Intl.DateTimeFormat(locale(), { month: "long" }).format(new Date(period.slice(0, 7) + "-15T12:00:00"));
// Сумма без знака валюты: «1 200», «1,200»
// Доля в процентах: от 1% — целые, меньше — две значащие цифры
// («0,66%», «0,089%»), а не «<1%»: видно, насколько мала доля
export function sharePercent(part: number, total: number): string {
  const percent = total ? (part / total) * 100 : 0;
  const number = new Intl.NumberFormat(locale(), {
    ...(percent > 0 && percent < 1
      ? { maximumSignificantDigits: 2 }
      : { maximumFractionDigits: 0 }),
  }).format(percent);
  return `${number}%`;
}
export const plainAmount = (kopeks: number) =>
  new Intl.NumberFormat(locale(), {
    minimumFractionDigits: kopeks % 100 ? 2 : 0,
    maximumFractionDigits: kopeks % 100 ? 2 : 0,
  }).format(kopeks / 100);
export function dateLabel(date: string): string {
  const label = dateFormat(date.slice(0, 4) !== today.slice(0, 4))
    .format(new Date(date + "T12:00:00"))
    .replace(" г.", "");
  const yesterday = new Date(today + "T12:00:00Z");
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (date === today) return t("format.todayDate", { date: label });
  if (date === yesterday.toISOString().slice(0, 10)) return t("format.yesterdayDate", { date: label });
  return label;
}
export function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T12:00:00Z");
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
// UUID v4: сервер принимает id, созданные устройством.
export function newId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
// Общий баланс в валюте (основной по умолчанию): счета, включенные в расчет,
// другие валюты — по курсу дня; с датой — на конец этого дня. Считает индекс
// ledger.ts. Округляем по каждому счету, как domain.totalBalance и API.
export function totalBalance(
  state: FinanceState,
  date?: string,
  currency: Currency = state.preferences.currency,
): number {
  const ledger = ledgerOf(state.items, state.entries);
  let total = 0;
  const rates = ratesOf(state);
  for (const item of state.items) {
    if (item.kind !== "account" || !item.included) continue;
    total += domain.convert(ledger.balance(item.id, date), currencyOf(item), currency, rates, date) ?? 0;
  }
  return total;
}
// Операция по id: карточки помощника спрашивают о своей операции каждую
// отрисовку, а операций тысячи — словарь один на массив операций
const entryMaps = new WeakMap<Entry[], Map<string, Entry>>();
export function entryById(state: FinanceState, id: string): Entry | undefined {
  let map = entryMaps.get(state.entries);
  if (!map) entryMaps.set(state.entries, (map = new Map(state.entries.map((entry) => [entry.id, entry]))));
  return map.get(id) ?? state.planned?.find((entry) => entry.id === id);
}
// Остаток счета книги на конец дня (без даты — сейчас), по индексу ledger.ts.
// Счет с измененным на экране остатком считает accountBalance
export const balanceOf = (state: FinanceState, item: FinanceItem, date?: string) =>
  ledgerOf(state.items, state.entries).balance(item.id, date);
export function entriesForPeriod(entries: Entry[], period: string): Entry[] {
  return entries.filter((entry) => entry.date.startsWith(period));
}
// Доходы и расходы по операциям периода в валюте (основной по умолчанию):
// другие валюты — по курсу дня операции.
export const totals = (
  state: FinanceState,
  all: Entry[],
  currency: Currency = state.preferences.currency,
) => domain.totals(state.items, all, currency, ratesOf(state));
export function defaultDraft(): OperationDraft {
  return {
    sourceId: "card",
    targetId: "food",
    amount: "",
    date: today,
    note: "",
    tags: [],
    repeat: null,
  };
}

// Демо для посетителей — выдуманный человек: обычные доходы, счета
// и траты без настоящих банков, людей и долгов.
const incomeItems: Array<[string, string, number]> = [
  ["salary", "money", 95000],
  ["bonus", "money", 15000],
  ["freelance", "work", 10000],
  ["cashback", "coins", 1000],
  // Статья процентов по вкладам: заводится сама у счета со ставкой
  ["interest", "percent", 0],
];
// Остаток на 25 ноября; у карт и наличных начальный остаток подбирается
// под историю операций
const accountItems: Array<[string, string, number]> = [
  ["card", "card", 46300],
  ["cash", "wallet", 8500],
  ["savings", "piggy", 205000],
  ["credit-card", "card", -18400],
  ["deposit", "bank", 300000],
  ["loan", "bank", -250000],
];
// Типы демосчетов и проценты с июня: накопления — на них же, вклад —
// на карту, кредит — расход «Проценты по кредиту». Кредитку гасят целиком
// в льготный период — ставки нет
const demoAccounts: Record<string, Partial<Pick<FinanceItem, "accountType" | "interest" | "terms">>> = {
  card: { accountType: "current" },
  cash: { accountType: "cash" },
  savings: { accountType: "deposit", interest: { rate: 1200, day: 31, since: "2026-06-01" } },
  "credit-card": { accountType: "loan", terms: { view: "credit-card", limit: 10_000_000, grace: 55, cardRate: 2990, minShare: 500 } },
  deposit: { accountType: "deposit", interest: { rate: 1400, day: 25, payoutId: "card", since: "2026-06-01" } },
  loan: { accountType: "loan", interest: { rate: 1800, day: 15, since: "2026-06-01" } },
};
// Платеж по кредиту с карты 15 числа, ₽
const LOAN_PAYMENT = 12000;
// Расход: потрачено в ноябре и план в месяц, ₽
const expenseItems: Array<[string, string, number, number]> = [
  ["food", "cart", 21400, 25000],
  ["cafe", "cafe", 9800, 8000],
  ["connection", "radio", 0, 1200],
  ["home", "home", 7600, 8000],
  ["fuel", "fuel", 6400, 7000],
  ["service", "car", 0, 2500],
  ["transport", "transit", 1850, 3000],
  ["fun", "film", 3200, 4000],
  ["travel", "globe", 0, 6000],
  ["study", "study", 2900, 3000],
  ["programs", "monitor", 1290, 1500],
  ["household", "hammer", 2150, 2000],
  ["tech", "speaker", 0, 3000],
  ["clothes", "shirt", 4700, 5000],
  ["health", "health", 1600, 3000],
  ["sport", "dumbbell", 3500, 3500],
  ["beauty", "scissors", 1800, 2500],
  ["gifts", "gift", 2500, 2000],
  ["tax", "scale", 0, 0],
  // Статья процентов по кредитам: заводится сама у кредита со ставкой
  ["loan-interest", "percent", 0, 0],
];
// Палитра цветов категорий. Выбор цвета появится в настройках категории.
// Голубой sky вместо розового s5: розовый при дальтонизме сливался
// с изумрудным s3.
export const CATEGORY_COLORS = [
  "s1",
  "s2",
  "s3",
  "s4",
  "sky",
  "s6",
  "s7",
  "s8",
  "brown",
  "graphite",
];
export function colorCss(color?: string): string {
  if (color === "brown") return "var(--warn-ink)";
  if (color === "graphite") return "var(--fg-2)";
  if (color === "sky") return "var(--sky)";
  return `var(--${color && /^s[1-8]$/.test(color) ? color : "s1"})`;
}
// Цвет новой категории: доходы синие, счета желтые, расходы по кругу палитры.
export function defaultColor(kind: ItemKind, index: number): string {
  if (kind === "income") return "s1";
  if (kind === "account") return "s4";
  const order = ["s3", "s2", "s7", "s1", "sky", "s6", "s8", "s4", "brown", "graphite"];
  return order[index % order.length];
}
// Цвета демокатегорий: у крупных разные, чтобы соседние доли кольца
// не сливались; у источников дохода тоже, иначе кольцо доходов одноцветное.
const demoColors: Record<string, string> = {
  programs: "s7",
  // Красный в кольце путается с перерасходом.
  sport: "s4",
  bonus: "s3",
  freelance: "s4",
  cashback: "s2",
};
// Сколько раз за месяц бывает трата и в какие числа, если они постоянные.
const demoHabits: Record<string, { times: number; days?: number[] }> = {
  food: { times: 9 },
  cafe: { times: 8 },
  connection: { times: 1, days: [3] },
  home: { times: 1, days: [10] },
  fuel: { times: 3, days: [4, 12, 19] },
  service: { times: 1 },
  transport: { times: 5 },
  fun: { times: 3 },
  travel: { times: 2 },
  study: { times: 2 },
  programs: { times: 2, days: [2, 25] },
  household: { times: 3 },
  tech: { times: 1 },
  clothes: { times: 2 },
  health: { times: 2 },
  sport: { times: 1, days: [22] },
  beauty: { times: 1 },
  gifts: { times: 1 },
  tax: { times: 1 },
};
// Январь–октябрь: месяц, расходы, премия, подработка, ₽. Зарплата — 95 000
const demoMonths: Array<[string, number, number, number]> = [
  ["2026-01", 82000, 0, 0],
  ["2026-02", 77000, 0, 6000],
  ["2026-03", 86000, 15000, 0],
  ["2026-04", 89000, 0, 8000],
  ["2026-05", 84000, 0, 0],
  ["2026-06", 96000, 15000, 5000],
  ["2026-07", 105000, 0, 0],
  ["2026-08", 87000, 0, 7000],
  ["2026-09", 91000, 15000, 0],
  ["2026-10", 88000, 0, 9000],
];
const SALARY = 95000;
// Каждый месяц с зарплаты — в накопления, ₽
const SAVE = 15000;
// Траты, которых в ноябре нет, и крупные покупки отдельных месяцев, ₽.
const demoRegular: Record<string, number> = { connection: 1200, tech: 1500 };
const demoExtras: Record<string, Record<string, number>> = {
  "2026-04": { clothes: 6000 },
  "2026-07": { travel: 32000 },
  "2026-09": { tech: 14000 },
};
// Случайность с постоянным зерном: демоданные всегда одинаковые.
function seeded(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Демоистория: траты разнесены по дням января–ноября 2026, чтобы
// статистика по дням, неделям и месяцам выглядела как в жизни.
// Ноябрь сходится с суммами главной: явные операции 22–25 ноября из ленты,
// остаток — по 1–21 ноября.
function demoHistory(explicit: Entry[]): Entry[] {
  const rand = seeded(20261125);
  const generated: Entry[] = [];
  const pad = (value: number) => String(value).padStart(2, "0");
  const daysIn = (month: string) => {
    const [year, index] = month.split("-").map(Number);
    return new Date(Date.UTC(year, index, 0)).getUTCDate();
  };
  const push = (
    sourceId: string,
    targetId: string,
    amount: number,
    date: string,
  ) =>
    generated.push({
      id: `demo-${generated.length + 1}`,
      sourceId,
      targetId,
      amount,
      date,
      note: "",
      tags: [],
      repeat: null,
    });
  // Делит сумму на несколько трат в разрешенные дни; суммы кратны 10 ₽.
  function spread(total: number, id: string, month: string, allowed: number[]) {
    const habit = demoHabits[id] || { times: 1 };
    const fixed = habit.days?.filter((day) => allowed.includes(day)) || [];
    const pool = allowed.filter((day) => !fixed.includes(day));
    const count = Math.max(1, Math.min(habit.times, allowed.length));
    const days = [...fixed];
    while (days.length < count && pool.length)
      days.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
    const weights = days.map(() => 0.45 + rand() * 1.1);
    const sum = weights.reduce((value, weight) => value + weight, 0);
    let left = total;
    days.forEach((day, index) => {
      const part =
        index === days.length - 1
          ? left
          : Math.floor((total * weights[index]) / sum / 1000) * 1000;
      left -= part;
      if (part <= 0) return;
      const pick = rand();
      const account = pick < 0.72 ? "card" : pick < 0.9 ? "credit-card" : "cash";
      push(account, id, part, `${month}-${pad(day)}`);
    });
  }
  // Ноябрьские суммы категорий; порядок — как у операций ленты, затем
  // остальные категории главной.
  const expenseIds = new Set(expenseItems.map(([id]) => id));
  const november = new Map<string, number>();
  for (const entry of explicit)
    if (expenseIds.has(entry.targetId)) november.set(entry.targetId, 0);
  for (const [id, , amount] of expenseItems)
    if (amount > 0) november.set(id, amount * 100);
  const novemberDays = Array.from({ length: 21 }, (_, index) => index + 1).filter(
    (day) => day !== 6 && day !== 16,
  );
  for (const [id, amount] of november) {
    const done = domain.itemTotal(id, explicit);
    if (amount - done > 0) spread(amount - done, id, "2026-11", novemberDays);
  }
  // Январь–октябрь: доли категорий как в ноябре, с разбросом.
  for (const [month, expense, bonus, freelance] of demoMonths) {
    const raw = new Map<string, number>();
    for (const [id, amount] of november)
      raw.set(id, amount * (0.7 + rand() * 0.6));
    for (const [id, amount] of Object.entries({
      ...demoRegular,
      ...demoExtras[month],
    }))
      raw.set(id, (raw.get(id) || 0) + amount * 100);
    const rawSum = [...raw.values()].reduce((value, amount) => value + amount, 0);
    const quiet = new Set([
      2 + Math.floor(rand() * 9),
      12 + Math.floor(rand() * 8),
      21 + Math.floor(rand() * 7),
    ]);
    const allowed = Array.from({ length: daysIn(month) }, (_, index) => index + 1).filter(
      (day) => !quiet.has(day),
    );
    let assigned = 0;
    const ids = [...raw.keys()];
    ids.forEach((id, index) => {
      const amount =
        index === ids.length - 1
          ? expense * 100 - assigned
          : Math.floor(((raw.get(id) || 0) * expense * 100) / rawSum / 1000) * 1000;
      assigned += amount;
      spread(amount, id, month, allowed);
    });
    const first = Math.round((SALARY * 0.6) / 100) * 100;
    push("salary", "card", first * 100, `${month}-05`);
    push("card", "savings", SAVE * 100, `${month}-05`);
    push("salary", "card", (SALARY - first) * 100, `${month}-20`);
    if (bonus) push("bonus", "card", bonus * 100, `${month}-25`);
    if (freelance) push("freelance", "card", freelance * 100, `${month}-14`);
    // Кэшбэк приходит на карту в конце месяца
    push("cashback", "card", Math.round(expense * (0.008 + rand() * 0.006)) * 100, `${month}-28`);
    // Кредитку гасят с карты целиком
    const owed = generated
      .filter((entry) => entry.date.startsWith(month) && entry.sourceId === "credit-card")
      .reduce((total, entry) => total + entry.amount, 0);
    if (owed) push("card", "credit-card", owed, `${month}-27`);
    push("card", "loan", LOAN_PAYMENT * 100, `${month}-15`);
  }
  // Наличные снимают с карты первого числа — сколько за месяц уйдет наличными
  const cash = new Map<string, number>();
  for (const entry of [...explicit, ...generated])
    if (entry.sourceId === "cash")
      cash.set(entry.date.slice(0, 7), (cash.get(entry.date.slice(0, 7)) || 0) + entry.amount);
  for (const [month, spent] of cash)
    push("card", "cash", Math.max(50000, Math.round(spent / 50000) * 50000), `${month}-01`);
  return generated;
}
// Выдуманные магазины демо: статья → как их пишет банк
const demoPlaces: Record<string, string[]> = {
  food: ["PRODUKTY U DOMA", "RYNOK", "SVEZHIY HLEB", "FERMA", "OVOSHI 24"],
  cafe: ["KOFE I TOCHKA", "STOLOVAYA 5", "PEKARNYA", "PIZZA NA UGLU", "CHAYHANA", "BLINY"],
  fuel: ["AZS SEVER", "AZS 12"],
  health: ["APTEKA 1", "KLINIKA"],
  transport: ["METRO", "TAXI"],
  household: ["HOZMAG"],
  clothes: ["OBUV"],
  salary: ["OOO PRIMER"],
};
// Название для человека — в строках demo.memory.places
const demoMemory = (itemId: string, place: string, index: number): Memory => ({
  id: `memory-${itemId}-${index}`,
  kind: itemId === "salary" ? "income" : "expense",
  name: textOf(`demo.memory.places.${place.replace(/ /g, "_")}`),
  names: [place],
  itemId,
  ask: false,
  manual: false,
  createdAt: new Date(Date.UTC(2026, 8, 1 + index * 3)).toISOString(),
});
function demoMemories(): Memory[] {
  const own = (entry: Partial<Memory> & Pick<Memory, "id" | "kind" | "name">): Memory => ({
    names: [],
    itemId: null,
    ask: false,
    manual: true,
    createdAt: "2026-10-01T09:00:00.000Z",
    ...entry,
  });
  return [
    own({ id: "memory-card", kind: "account", name: "MIR-0001", names: ["MIR-0001"], itemId: "card", manual: false }),
    own({ id: "memory-card-2", kind: "account", name: "VISA-0002", names: ["VISA-0002"], itemId: "credit-card", manual: false }),
    ...Object.entries(demoPlaces).flatMap(([itemId, places]) => places.map((place, index) => demoMemory(itemId, place, index))),
    own({ id: "memory-coffee", kind: "expense", name: t("demo.memory.word"), itemId: "cafe" }),
    own({ id: "memory-market", kind: "expense", name: t("demo.memory.market"), names: ["MARKET"], ask: true }),
  ];
}
export function createInitialState(): FinanceState {
  const items: FinanceItem[] = [
    ...incomeItems.map(([id, icon, budget]) => ({
      id,
      name: textOf(`demo.item.${id}`),
      icon,
      budget: budget * 100,
      kind: "income" as const,
      opening: 0,
      included: true,
      goal: false,
      color: demoColors[id] || defaultColor("income", 0),
    })),
    ...accountItems.map(([id, icon, balance]) => ({
      id,
      name: textOf(`demo.item.${id}`),
      icon,
      budget: 0,
      kind: "account" as const,
      opening: balance * 100,
      included: true,
      goal: false,
      color: defaultColor("account", 0),
      ...demoAccounts[id],
      ...(id === "card" ? { hint: t("demo.memory.hintCard") } : {}),
    })),
    ...expenseItems.map(([id, icon, , budget], index) => ({
      id,
      name: textOf(`demo.item.${id}`),
      icon,
      budget: budget * 100,
      kind: "expense" as const,
      opening: 0,
      included: true,
      goal: false,
      color: demoColors[id] || defaultColor("expense", index),
      ...(id === "cafe" ? { hint: t("demo.memory.hintCafe") } : {}),
    })),
  ];
  const expenseEntry = (
    id: string,
    targetId: string,
    amount: number,
    date: string,
    sourceId = "card",
  ): Entry => ({
    id,
    sourceId,
    targetId,
    amount: amount * 100,
    date,
    note: "",
    tags: [],
    repeat: null,
  });
  const entries: Entry[] = [
    expenseEntry("e1", "programs", 299, today),
    expenseEntry("e2", "cafe", 370, today),
    { ...expenseEntry("e3", "food", 1860, today), place: "PRODUKTY U DOMA" },
    expenseEntry("e4", "transport", 650, "2026-11-24", "cash"),
    expenseEntry("e5", "fuel", 2900, "2026-11-24"),
    expenseEntry("e6", "cafe", 1450, "2026-11-24", "credit-card"),
    expenseEntry("e7", "cafe", 520, "2026-11-23"),
    expenseEntry("e8", "fun", 900, "2026-11-23"),
    expenseEntry("e9", "sport", 3500, "2026-11-22"),
    expenseEntry("e10", "health", 640, "2026-11-22"),
    expenseEntry("e11", "food", 2280, "2026-11-22"),
  ];
  const income = (id: string, sourceId: string, amount: number, date: string): Entry => ({
    id,
    sourceId,
    targetId: "card",
    amount: amount * 100,
    date,
    note: "",
    tags: [],
    repeat: null,
  });
  entries.push(
    income("income1", "salary", 57000, "2026-11-05"),
    income("income3", "salary", 38000, "2026-11-20"),
    income("income2", "bonus", 15000, today),
    // Подработка за ноябрь пришла не вся: на главной видна волна плана
    income("income4", "freelance", 4000, "2026-11-14"),
    { ...income("save1", "card", 15000, "2026-11-05"), targetId: "savings" },
    { ...income("loan1", "card", LOAN_PAYMENT, "2026-11-15"), targetId: "loan" },
  );
  entries.push(...demoHistory(entries));
  // Магазин и карта — как из SMS: по ним видно, что запомнил помощник
  const shops = seeded(7);
  for (const entry of entries) {
    const places = demoPlaces[entry.sourceId === "salary" ? "salary" : entry.targetId];
    // Частые — чаще: первое место списка выпадает в половине случаев
    if (places && !entry.place) entry.place = places[Math.floor(shops() ** 1.6 * places.length)];
    if (entry.sourceId === "card" || entry.sourceId === "credit-card") entry.card = entry.sourceId === "card" ? "MIR-0001" : "VISA-0002";
  }
  entries.sort((left, right) => left.date.localeCompare(right.date));
  // Остаток счета на сегодня — как в списке выше: начальный подбирается
  for (const account of items) {
    if (account.kind === "account")
      account.opening -= domain.accountBalance({ ...account, opening: 0 }, entries);
    if (account.id === "interest" || account.id === "loan-interest") account.system = account.id as InterestSystem;
  }
  // Демо: повторные операции — зарплата, перевод в накопления, ЖКХ,
  // подписка, спортзал и раз в год обслуживание машины.
  const repeat = (entry: Entry | undefined, rule: Omit<RepeatRule, "until">) => {
    if (entry) entry.repeat = { ...rule, until: "" };
  };
  const on = (targetId: string, date: string) =>
    entries.find((entry) => entry.targetId === targetId && entry.date === date);
  const monthly = (anchor: string) => ({ every: 1, unit: "month" as const, anchor });
  repeat(
    entries.find((entry) => entry.id === "income1"),
    monthly("2026-11-05"),
  );
  repeat(
    entries.find((entry) => entry.id === "save1"),
    monthly("2026-11-05"),
  );
  // ЖКХ — напоминанием: сумма каждый раз своя
  repeat(on("home", "2026-11-10"), { ...monthly("2026-11-10"), mode: "reminder", before: 0 });
  repeat(
    entries.find((entry) => entry.id === "e9"),
    monthly("2026-11-22"),
  );
  repeat(
    entries.find((entry) => entry.id === "e1"),
    monthly(today),
  );
  const service = entries.filter((entry) => entry.targetId === "service").pop();
  if (service) repeat(service, { every: 1, unit: "year", anchor: service.date });
  // Проценты с июня. Остаток счетов без ставки — снова как в списке выше:
  // на карту пришли проценты вклада
  const accrued = accrueInterest(
    { version: 3, items, entries, preferences: defaultPreferences(), chat: [] },
    today,
  );
  const target = new Map(accountItems.map(([id, , balance]) => [id, balance * 100]));
  const finalItems = accrued.items.map((item) =>
    // Кредит: платеж с карты, в день платежа — напоминание
    item.id === "loan" && item.interest
      ? {
          ...item,
          terms: { view: "bank-loan" as const, sum: 25_000_000, method: "annuity" as const },
          interest: { ...item.interest, mode: "reminder" as const, payFromId: "card", payment: LOAN_PAYMENT * 100 },
        }
      : item.kind === "account" && !item.interest && target.has(item.id)
      ? {
          ...item,
          opening: target.get(item.id)! - domain.accountBalance({ ...item, opening: 0 }, accrued.entries),
        }
      : item,
  );
  const finalEntries = [...accrued.entries].sort((left, right) => left.date.localeCompare(right.date));
  const plans = plansFrom(finalEntries);
  return {
    version: 3,
    items: finalItems,
    entries: finalEntries,
    plans: [
      ...plans,
      {
        id: "plan-insurance",
        mode: "reminder",
        before: 3,
        sourceId: "card",
        targetId: "service",
        amount: 0,
        note: t("demo.insurance"),
        tags: [],
        repeat: null,
        date: "2026-12-24",
      },
    ],
    // В демо раздел «Для помощника» виден сразу
    preferences: { ...defaultPreferences(), memoryCards: true },
    chat: demoChat(finalEntries),
    memories: demoMemories(),
    rates: DEMO_RATES,
  };
}

// Повтор операции — строка «Запланировано»: ближайшая дата после сегодня.
// Операция и повтор связаны: entry.planId
export function planFrom(entry: Entry, id: string): Plan | undefined {
  if (!entry.repeat) return undefined;
  const { mode, before, ...repeat } = entry.repeat;
  const date = domain.dateAfter(entry.date, repeat, entry.date, domain.addDays(today, 1));
  if (!date) return undefined;
  return {
    id,
    mode: mode ?? "operation",
    before: before ?? 0,
    sourceId: entry.sourceId,
    targetId: entry.targetId,
    amount: entry.amount,
    ...(entry.targetAmount === undefined ? {} : { targetAmount: entry.targetAmount }),
    note: entry.note,
    tags: entry.tags,
    ...(entry.who ? { who: entry.who, ...(entry.whoKind ? { whoKind: entry.whoKind } : {}) } : {}),
    repeat,
    date,
  };
}
function plansFrom(entries: Entry[]): Plan[] {
  return entries.flatMap((entry) => {
    const plan = planFrom(entry, `plan-${entry.id}`);
    if (!plan) return [];
    entry.planId = plan.id;
    return [plan];
  });
}

// Шаблон главной: доходы, счета и расходы с операциями или остатком
// остаются, пустые заменяются шаблоном. Совпадающие по названию
// не дублируются.
export function applyTemplate(
  state: FinanceState,
  template: Record<ItemKind, Array<[string, string]>>,
): FinanceState {
  const used = new Set(
    state.entries.flatMap((entry) => [entry.sourceId, entry.targetId]),
  );
  const kept = state.items.filter(
    (item) => item.archived || used.has(item.id) || item.opening !== 0,
  );
  // Статья процентов остается, пока у оставшегося счета есть ставка
  const needed = new Set<InterestSystem>(
    kept.filter(hasRate).map((item) => systemOf(sideOfItem(item))),
  );
  const linked = new Set([
    ...kept.flatMap((item) => [item.interest?.payFromId, item.interest?.itemId]),
    ...(state.plans ?? []).flatMap((plan) => [plan.sourceId, plan.targetId]),
  ]);
  const keep = state.items.filter(
    (item) => kept.includes(item) || linked.has(item.id) || (item.system !== undefined && needed.has(item.system)),
  );
  const names = new Set(
    keep
      .filter((item) => !item.archived)
      .map((item) => `${item.kind}:${item.name.toLowerCase()}`),
  );
  const added: FinanceItem[] = [];
  for (const kind of ["income", "account", "expense"] as const)
    for (const [name, icon] of template[kind]) {
      if (names.has(`${kind}:${name.toLowerCase()}`)) continue;
      const index = [...keep, ...added].filter((item) => item.kind === kind).length;
      added.push({
        id: newId(),
        kind,
        name,
        icon: iconMap[icon] ? icon : "star",
        budget: 0,
        opening: 0,
        included: true,
        goal: false,
        color: defaultColor(kind, index),
      });
    }
  return { ...state, items: [...keep, ...added] };
}

// Действия помощника, для которых можно включить «Подтвердить»
export const CONFIRM_KEYS = [
  "record",
  "editOne",
  "editMany",
  "deleteOps",
  "itemNew",
  "itemEdit",
  "itemDelete",
  "tagEdit",
  "tagMerge",
  "repeat",
  "settings",
  "template",
] as const;
export type ConfirmKey = (typeof CONFIRM_KEYS)[number];
// Как на сервере: удаления, правка пачкой, слияние меток и шаблон
export const DEFAULT_CONFIRM: Record<ConfirmKey, boolean> = {
  record: false,
  editOne: false,
  editMany: true,
  deleteOps: true,
  itemNew: false,
  itemEdit: false,
  itemDelete: true,
  tagEdit: false,
  tagMerge: true,
  repeat: false,
  settings: false,
  template: true,
};

export function defaultPreferences(): Preferences {
  return {
    center: "assistant",
    voiceOnOpen: true,
    confirm: { ...DEFAULT_CONFIRM },
    memoryCards: false,
    aiProvider: "openai",
    currency: "RUB",
    // Новое демо — на языке браузера или последнем выбранном
    language: language(),
    period: "month",
    startDate: "2025-01-01",
    repeatTime: "09:00",
    summaryTime: "21:00",
    remindTime: "21:00",
    colorOverspend: true,
    plannedInFeed: false,
    sounds: false,
    alerts: {
      all: true,
      repeat: true,
      over: true,
      day: false,
      week: true,
      month: true,
      remind: false,
      sms: true,
    },
    password: false,
    gracePeriod: true,
    biometric: true,
  };
}

// Демо: переписка за вчера и сегодня. Записи помощника — настоящие
// операции из демоданных, «Изменить» открывает их.
const item = (id: string) => textOf(`demo.item.${id}`);
function demoChat(entries: Entry[]): ChatMessage[] {
  const yesterday = "2026-11-24";
  const cafe = entries
    .filter(
      (entry) =>
        entry.targetId === "cafe" &&
        entry.date >= "2026-11-01" &&
        entry.date <= yesterday,
    )
    .reduce((total, entry) => total + entry.amount, 0);
  const plan = 800000;
  return [
    {
      id: "h1",
      who: "me",
      date: yesterday,
      time: "19:40",
      voice: "0:04",
      text: t("demo.chat.fuel"),
    },
    {
      id: "h2",
      who: "bot",
      date: yesterday,
      time: "19:40",
      title: t("assistant.recorded.expense"),
      facts: [
        [t("fact.amount"), "−" + money(290000), "minus"],
        [t("fact.expense"), item("fuel")],
        [t("fact.fromAccount"), item("card")],
        [t("fact.date"), new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long" }).format(new Date(2026, 10, 24))],
      ],
      entryId: "e5",
    },
    {
      id: "h3",
      who: "me",
      date: yesterday,
      time: "21:12",
      text: t("demo.chat.cafeQuestion"),
    },
    {
      id: "h4",
      who: "bot",
      date: yesterday,
      time: "21:12",
      title: t("demo.chat.cafeTitle", { name: item("cafe") }),
      card: { bar: { item: "cafe", month: "2026-11" }, stats: { from: "2026-11-01", to: "2026-11-30", kind: "expense" } },
      facts: [
        [t("fact.spent"), money(cafe)],
        [t("fact.plan"), money(plan)],
        cafe > plan
          ? [t("fact.overPlan"), money(cafe - plan), "minus"]
          : [t("fact.left"), money(plan - cafe), "plus"],
      ],
    },
    {
      id: "h5",
      who: "me",
      date: today,
      time: "09:15",
      voice: "0:03",
      text: t("demo.chat.bonus"),
    },
    {
      id: "h6",
      who: "bot",
      date: today,
      time: "09:15",
      title: t("assistant.recorded.income"),
      facts: [
        [t("fact.amount"), "+" + money(1500000), "plus"],
        [t("fact.income"), item("bonus")],
        [t("fact.toAccount"), item("card")],
        [t("fact.date"), dateLabel(today)],
      ],
      entryId: "income2",
    },
    // SMS банка из импорта: сама SMS, под ней — что записал помощник
    {
      id: "sms-demo-1",
      who: "sms",
      date: today,
      time: "12:40",
      sender: "900",
      text: t("demo.chat.smsPurchase"),
    },
    {
      id: "sms-demo-1-recorded",
      who: "bot",
      date: today,
      time: "12:40",
      title: t("demo.chat.smsRecorded"),
      card: { status: "recorded", op: "e3", learned: ["memory-food-0"] },
      facts: [
        [t("fact.amount"), "−" + money(186000), "minus"],
        [t("fact.expense"), item("food")],
        [t("fact.fromAccount"), item("card")],
        [t("fact.date"), dateLabel(today)],
      ],
      entryId: "e3",
    },
    {
      id: "sms-demo-2",
      who: "sms",
      date: today,
      time: "13:05",
      sender: "900",
      text: t("demo.chat.smsCode"),
    },
    {
      id: "sms-demo-2-skipped",
      who: "bot",
      date: today,
      time: "13:05",
      text: t("sms.skipped.code"),
    },
  ];
}
const demoTexts = [
  "demo.memory.hintCard",
  "demo.memory.hintCafe",
  "demo.memory.word",
  "demo.memory.market",
  "demo.insurance",
  ...Object.values(demoPlaces).flat().map((place) => `demo.memory.places.${place.replace(/ /g, "_")}`),
];
// Демо на другом языке: названия статей и переписка-пример переводятся,
// если пользователь их не менял. Язык интерфейса уже переключен
export function relabelDemo(state: FinanceState, from: Language): FinanceState {
  const items = state.items.map((entry) => {
    const key = `demo.item.${entry.id}`;
    return hasText(key) && entry.name === textIn(from, key) ? { ...entry, name: textOf(key) } : entry;
  });
  const fresh = new Map(demoChat(state.entries).map((message) => [message.id, message]));
  const chat = state.chat.map((message) => fresh.get(message.id) ?? message);
  // Подсказки и магазины демо — тоже, пока человек их не изменил
  const before = new Map<string, string>();
  const collect = (lang: Language) => demoTexts.map((key) => textIn(lang, key));
  collect(from).forEach((text, index) => before.set(text, textOf(demoTexts[index]!)));
  const memories = state.memories?.map((entry) => {
    const name = entry.id.startsWith("memory-") ? before.get(entry.name) : undefined;
    return name ? { ...entry, name } : entry;
  });
  return {
    ...state,
    plans: state.plans?.map((plan) => (before.has(plan.note) ? { ...plan, note: before.get(plan.note)! } : plan)),
    items: items.map((entry) => (entry.hint && before.has(entry.hint) ? { ...entry, hint: before.get(entry.hint)! } : entry)),
    chat,
    ...(memories ? { memories } : {}),
  };
}
// v9 — типы счетов и проценты: старое демо в браузере сбрасывается
const storageKey = "evercoin-screenshot-mockup-v9";
export function loadState(): FinanceState {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(storageKey) || "null",
    );
    const state = value as FinanceState | null;
    if (
      state?.version !== 3 ||
      !Array.isArray(state.items) ||
      !Array.isArray(state.entries) ||
      !Array.isArray(state.chat) ||
      !state.preferences ||
      !["assistant", "add"].includes(state.preferences.center) ||
      typeof state.preferences.alerts !== "object" ||
      typeof state.preferences.repeatTime !== "string"
    )
      return createInitialState();
    const ids = new Set(state.items.map((item) => item.id));
    if (
      !state.items.every(
        (item) =>
          typeof item.id === "string" &&
          typeof item.name === "string" &&
          ["income", "account", "expense"].includes(item.kind) &&
          !!iconMap[item.icon] &&
          Number.isSafeInteger(item.opening) &&
          Number.isSafeInteger(item.budget) &&
          item.budget >= 0 &&
          (item.currency === undefined || isCurrency(item.currency)),
      )
    )
      return createInitialState();
    if (
      !state.entries.every(
        (entry) =>
          Number.isSafeInteger(entry.amount) &&
          entry.amount > 0 &&
          (entry.targetAmount === undefined ||
            (Number.isSafeInteger(entry.targetAmount) && entry.targetAmount > 0)) &&
          ids.has(entry.sourceId) &&
          ids.has(entry.targetId) &&
          typeof entry.date === "string" &&
          isValidDate(entry.date) &&
          typeof entry.note === "string" &&
          Array.isArray(entry.tags) &&
          (entry.repeat === null ||
            (["day", "week", "month", "year"].includes(entry.repeat.unit) &&
              Number.isSafeInteger(entry.repeat.every) &&
              entry.repeat.every >= 1)),
      )
    )
      return createInitialState();
    if (!isCurrency(state.preferences.currency)) state.preferences.currency = "RUB";
    const tagItems = state.tagItems as unknown;
    if (
      tagItems !== undefined &&
      (typeof tagItems !== "object" ||
        tagItems === null ||
        Object.values(tagItems).some((itemId) => typeof itemId !== "string"))
    )
      delete state.tagItems;
    // Сохранено до «Запланировано»: повторы были только у операций
    if (
      !Array.isArray(state.plans) ||
      !state.plans.every((plan) => ids.has(plan.sourceId) && ids.has(plan.targetId) && isValidDate(plan.date) && Array.isArray(plan.tags))
    )
      state.plans = plansFrom(state.entries);
    if (typeof state.preferences.plannedInFeed !== "boolean") state.preferences.plannedInFeed = false;
    // Сохранено до настройки «Запись с первого нажатия»
    if (typeof state.preferences.voiceOnOpen !== "boolean") state.preferences.voiceOnOpen = true;
    if (typeof state.preferences.memoryCards !== "boolean") state.preferences.memoryCards = true;
    if (!Array.isArray(state.memories)) state.memories = demoMemories();
    state.preferences.confirm = { ...DEFAULT_CONFIRM, ...state.preferences.confirm };
    if (typeof state.preferences.alerts.sms !== "boolean") state.preferences.alerts.sms = true;
    if (typeof state.preferences.summaryTime !== "string") state.preferences.summaryTime = "21:00";
    if (typeof state.preferences.remindTime !== "string") state.preferences.remindTime = "21:00";
    return { ...state, rates: DEMO_RATES };
  } catch {
    return createInitialState();
  }
}
export function saveState(state: FinanceState): boolean {
  try {
    // Курсы не храним: в демо они постоянные
    const { rates: _rates, ...rest } = state;
    localStorage.setItem(storageKey, JSON.stringify(rest));
    return true;
  } catch {
    return false;
  }
}
