import type { LucideIcon } from "lucide-react";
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
// Валюта счета. Курсов нет: итоги считаются по каждой валюте отдельно,
// главная, лента и статистика показывают основную валюту из настроек.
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
  budget: number;
  opening: number;
  included: boolean;
  goal: boolean;
  archived?: boolean;
  // Цвет из палитры CATEGORY_COLORS: метка фильтра и панель поиска.
  color?: string;
  // Только у счета; нет — рубль.
  currency?: Currency;
}
export interface RepeatRule {
  every: number;
  unit: "day" | "week" | "month" | "year";
  until: string;
  // Неделя: дни, 1 — понедельник … 7 — воскресенье.
  days?: number[];
  // Месяц и год: дата, от которой считаются повторы.
  anchor?: string;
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
  origin?: "assistant";
}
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
}
export type AlertKey =
  | "all"
  | "repeat"
  | "over"
  | "day"
  | "week"
  | "month"
  | "remind";
export interface Preferences {
  // Кнопка в центре меню: помощник или «Добавить» без ИИ.
  center: "assistant" | "add";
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
  colorOverspend: boolean;
  sounds: boolean;
  alerts: Record<AlertKey, boolean>;
  password: boolean;
  gracePeriod: boolean;
  biometric: boolean;
}
// Переписка с помощником хранится вместе с данными. Разделители дней
// строятся по дате сообщения.
export type ChatFact = [string, string, ("plus" | "minus")?];
export interface ChatMessage {
  id: string;
  who: "me" | "bot";
  date: string;
  time: string;
  text?: string;
  // Длительность записи, если сообщение надиктовано: «0:04».
  voice?: string;
  title?: string;
  facts?: ChatFact[];
  // Записанная операция: «Изменить» открывает ее.
  entryId?: string;
  // Помощник спросил, чего не хватает: следующий ответ дополняет черновик.
  ask?: ChatDraft;
}
export interface ChatDraft {
  kind: "expense" | "income" | "transfer";
  // 0 — суммы еще нет.
  amount: number;
  sourceId: string;
  targetId: string;
  date: string;
}
export interface FinanceState {
  version: 3;
  items: FinanceItem[];
  entries: Entry[];
  preferences: Preferences;
  chat: ChatMessage[];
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
    : `${minus}${number} ${signOf(currency)}`;
}
export function money(kopeks: number, currency: string = "RUB"): string {
  const number = new Intl.NumberFormat(locale(), {
    maximumFractionDigits: kopeks % 100 ? 2 : 0,
  }).format(Math.abs(kopeks) / 100);
  return withSign(number, kopeks < 0, currency);
}
export function compactMoney(kopeks: number, currency: string = "RUB"): string {
  if (Math.abs(kopeks) < 100000000) return money(kopeks, currency);
  const thousands = new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(
    Math.abs(kopeks) / 100000,
  );
  return withSign(thousands + t("format.thousand"), kopeks < 0, currency);
}
export const currencyOf = (item?: FinanceItem): Currency => item?.currency ?? "RUB";
// Валюта операции — валюта ее счета: у дохода счет-получатель, у расхода
// и перевода — счет-источник.
export function entryCurrency(byId: Map<string, FinanceItem>, entry: Entry): Currency {
  const source = byId.get(entry.sourceId);
  return currencyOf(source?.kind === "account" ? source : byId.get(entry.targetId));
}
// Доходы и расходы одной валюты: в итоги и планы идут только они.
// Переводы остаются — на доходы и расходы они не влияют.
export function entriesIn(
  state: FinanceState,
  entries: Entry[],
  currency: Currency = state.preferences.currency,
): Entry[] {
  const byId = new Map(state.items.map((item) => [item.id, item]));
  return entries.filter((entry) => {
    const source = byId.get(entry.sourceId);
    const target = byId.get(entry.targetId);
    if (source?.kind === "account" && target?.kind === "account") return true;
    return entryCurrency(byId, entry) === currency;
  });
}
// Перевод между счетами в разных валютах: на счет приходит targetAmount.
export const credited = (entry: Entry) => entry.targetAmount ?? entry.amount;
export const monthLabel = (period: string) =>
  new Intl.DateTimeFormat(locale(), { month: "long", year: "numeric" })
    .format(new Date(period + "-15T12:00:00"))
    .replace(" г.", "");
// Название месяца без года: «ноябрь», «November»
export const monthName = (period: string) =>
  new Intl.DateTimeFormat(locale(), { month: "long" }).format(new Date(period.slice(0, 7) + "-15T12:00:00"));
// Сумма без знака валюты: «1 200», «1,200»
export const plainAmount = (kopeks: number) =>
  new Intl.NumberFormat(locale(), { maximumFractionDigits: kopeks % 100 ? 2 : 0 }).format(kopeks / 100);
export function dateLabel(date: string): string {
  const label = new Intl.DateTimeFormat(locale(), {
    day: "numeric",
    month: "long",
    ...(date.slice(0, 4) === today.slice(0, 4)
      ? {}
      : { year: "numeric" as const }),
  })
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
export function itemTotal(id: string, entries: Entry[]): number {
  return entries.reduce(
    (total, entry) => total + (entry.targetId === id ? entry.amount : 0),
    0,
  );
}
export function accountBalance(item: FinanceItem, entries: Entry[]): number {
  return (
    item.opening +
    entries.reduce(
      (total, entry) =>
        total +
        (entry.targetId === item.id ? credited(entry) : 0) -
        (entry.sourceId === item.id ? entry.amount : 0),
      0,
    )
  );
}
// Остаток на счетах одной валюты, включенных в расчет; с датой — на конец этого дня.
export function totalBalance(
  state: FinanceState,
  date?: string,
  currency: Currency = state.preferences.currency,
): number {
  const entries = date
    ? state.entries.filter((entry) => entry.date <= date)
    : state.entries;
  return state.items
    .filter(
      (item) =>
        item.kind === "account" &&
        item.included &&
        !item.archived &&
        currencyOf(item) === currency,
    )
    .reduce((total, item) => total + accountBalance(item, entries), 0);
}
export function entriesForPeriod(entries: Entry[], period: string): Entry[] {
  return entries.filter((entry) => entry.date.startsWith(period));
}
export function entriesBetween(
  entries: Entry[],
  [start, end]: [string, string],
): Entry[] {
  return entries.filter((entry) => entry.date >= start && entry.date <= end);
}
// Доходы и расходы по операциям периода в одной валюте.
export function totals(
  state: FinanceState,
  all: Entry[],
  currency: Currency = state.preferences.currency,
) {
  const byId = new Map(state.items.map((item) => [item.id, item]));
  const entries = entriesIn(state, all, currency);
  const income = entries
    .filter((entry) => byId.get(entry.sourceId)?.kind === "income")
    .reduce((total, entry) => total + entry.amount, 0);
  const expense = entries
    .filter((entry) => byId.get(entry.targetId)?.kind === "expense")
    .reduce((total, entry) => total + entry.amount, 0);
  return { income, expense };
}
// Счета в других валютах: остаток и движение без пересчета в основную.
// Пусто, если все счета в основной валюте.
export function otherCurrencies(state: FinanceState, entries: Entry[], date?: string) {
  const main = state.preferences.currency;
  const used = new Set(
    state.items
      .filter((item) => item.kind === "account" && !item.archived && currencyOf(item) !== main)
      .map((item) => currencyOf(item)),
  );
  return CURRENCIES.filter((entry) => used.has(entry.id)).map(({ id }) => ({
    currency: id,
    balance: totalBalance(state, date, id),
    ...totals(state, entries, id),
  }));
}
// «1 200 $ · расход −20 $» — строка под итогами
export function otherCurrenciesText(
  list: ReturnType<typeof otherCurrencies>,
  withBalance = true,
): string {
  return list
    .map(({ currency, balance, income, expense }) =>
      [
        withBalance ? money(balance, currency).replace(/^-/, "−") : "",
        income ? t("format.otherIncome", { sum: money(income, currency) }) : "",
        expense ? t("format.otherExpense", { sum: money(expense, currency) }) : "",
      ]
        .filter(Boolean)
        .join(" · "),
    )
    .filter(Boolean)
    .join("; ");
}
export function defaultDraft(): OperationDraft {
  return {
    sourceId: "sber",
    targetId: "food",
    amount: "",
    date: today,
    note: "",
    tags: [],
    repeat: null,
  };
}

const incomeItems: Array<[string, string, number]> = [
  ["salary", "money", 150000],
  ["bonus", "money", 40000],
  ["freelance", "money", 0],
  ["loan-income", "money", 10000],
];
const accountItems: Array<[string, string, number]> = [
  ["sber", "card", -1208000],
  ["vtb", "card", -76340],
  ["tbank", "card", -2950],
  ["ozon", "wallet", -5600],
  ["loan", "money", 500000],
  ["macbook", "money", -130000],
  ["mom-debt", "person", -300000],
];
const expenseItems: Array<[string, string, number, number]> = [
  ["food", "cart", 24170, 14000],
  ["cafe", "cafe", 18880, 12000],
  ["connection", "radio", 0, 1920],
  ["home", "home", 13100, 6500],
  ["fuel", "fuel", 9570, 3000],
  ["service", "car", 1980, 5425],
  ["transport", "transit", 0, 2400],
  ["fun", "film", 6800, 2000],
  ["travel", "globe", 0, 8333],
  ["study", "study", 0, 100],
  ["programs", "monitor", 25270, 1934],
  ["household", "hammer", 5810, 1200],
  ["tech", "speaker", 2560, 1000],
  ["clothes", "shirt", 0, 2000],
  ["health", "health", 3000, 2000],
  ["cat", "paw", 1090, 2000],
  ["polina", "person", 42040, 8000],
  ["mom", "person", 0, 500],
  ["dad", "person", 0, 500],
  ["gifts", "gift", 5000, 1000],
  ["credit", "calculator", 13900, 3100],
  ["tax", "percent", 820, 0],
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
  polina: "s4",
  credit: "brown",
  bonus: "s3",
  freelance: "s4",
  "loan-income": "s2",
};
// Сколько раз за месяц бывает трата и в какие числа, если они постоянные.
const demoHabits: Record<string, { times: number; days?: number[] }> = {
  food: { times: 9 },
  cafe: { times: 12 },
  connection: { times: 1, days: [3] },
  home: { times: 1, days: [10] },
  fuel: { times: 3, days: [4, 12, 19] },
  service: { times: 1 },
  transport: { times: 5 },
  fun: { times: 3 },
  travel: { times: 2 },
  study: { times: 1 },
  programs: { times: 3, days: [2, 9, 17] },
  household: { times: 3 },
  tech: { times: 1 },
  clothes: { times: 2 },
  health: { times: 2 },
  cat: { times: 2 },
  polina: { times: 3, days: [1, 8, 15] },
  mom: { times: 1 },
  dad: { times: 1 },
  gifts: { times: 1 },
  credit: { times: 1, days: [20] },
  tax: { times: 1 },
};
// Январь–октябрь: месяц, расходы, доходы, из них премия и подработка, ₽.
const demoMonths: Array<[string, number, number, number, number]> = [
  ["2026-01", 168000, 120000, 0, 0],
  ["2026-02", 152000, 120000, 0, 0],
  ["2026-03", 171000, 132000, 12000, 0],
  ["2026-04", 176000, 125000, 0, 0],
  ["2026-05", 189000, 128000, 0, 8000],
  ["2026-06", 194000, 140000, 15000, 0],
  ["2026-07", 201000, 125000, 0, 6000],
  ["2026-08", 185000, 130000, 10000, 0],
  ["2026-09", 198000, 127000, 18000, 0],
  ["2026-10", 210000, 125000, 20000, 0],
];
// Траты, которых в ноябре нет, и крупные покупки отдельных месяцев, ₽.
const demoRegular: Record<string, number> = { connection: 1920, transport: 2400 };
const demoExtras: Record<string, Record<string, number>> = {
  "2026-04": { clothes: 7500 },
  "2026-07": { travel: 38000 },
  "2026-09": { clothes: 6200 },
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
      if (part > 0) push("sber", id, part, `${month}-${pad(day)}`);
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
    const done = itemTotal(id, explicit);
    if (amount - done > 0) spread(amount - done, id, "2026-11", novemberDays);
  }
  // Январь–октябрь: доли категорий как в ноябре, с разбросом.
  for (const [month, expense, income, bonus, freelance] of demoMonths) {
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
    const salary = income - bonus - freelance;
    const first = Math.round((salary * 0.6) / 100) * 100;
    push("salary", "sber", first * 100, `${month}-05`);
    push("salary", "sber", (salary - first) * 100, `${month}-20`);
    if (bonus) push("bonus", "sber", bonus * 100, `${month}-25`);
    if (freelance) push("freelance", "sber", freelance * 100, `${month}-14`);
  }
  return generated;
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
    })),
  ];
  const expenseEntry = (
    id: string,
    targetId: string,
    amount: number,
    date: string,
    note = "",
    tags: string[] = [],
  ): Entry => ({
    id,
    sourceId: "sber",
    targetId,
    amount: amount * 100,
    date,
    note,
    tags,
    repeat: null,
  });
  const entries: Entry[] = [
    expenseEntry("e1", "programs", 1190, today),
    expenseEntry("e2", "cafe", 370, today),
    expenseEntry("e3", "cafe", 660, today),
    expenseEntry("e4", "programs", 3000, "2026-11-24"),
    expenseEntry("e5", "fuel", 2940, "2026-11-24"),
    expenseEntry("e6", "cafe", 1820, "2026-11-24"),
    expenseEntry("e7", "cafe", 640, "2026-11-23"),
    expenseEntry("e8", "cafe", 380, "2026-11-23"),
    expenseEntry("e9", "polina", 1000, "2026-11-22"),
    expenseEntry("e10", "credit", 500, "2026-11-22"),
    expenseEntry("e11", "food", 2280, "2026-11-22"),
  ];
  entries.push({
    id: "income1",
    sourceId: "salary",
    targetId: "sber",
    amount: 6250000,
    date: "2026-11-05",
    note: "",
    tags: [],
    repeat: null,
  });
  entries.push({
    id: "income2",
    sourceId: "bonus",
    targetId: "sber",
    amount: 2500000,
    date: today,
    note: "",
    tags: [],
    repeat: null,
  });
  entries.push(...demoHistory(entries));
  entries.sort((left, right) => left.date.localeCompare(right.date));
  const sber = items.find((item) => item.id === "sber")!;
  sber.opening -= accountBalance({ ...sber, opening: 0 }, entries);
  // Демо: повторные операции — зарплата, ЖКХ, кредит, Полина, программы
  // и раз в год обслуживание машины. Повторы считаются от этих операций.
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
  repeat(on("home", "2026-11-10"), monthly("2026-11-10"));
  repeat(on("credit", "2026-11-20"), monthly("2026-11-20"));
  repeat(
    entries.find((entry) => entry.id === "e9"),
    { every: 1, unit: "week", days: [7] },
  );
  repeat(
    entries.find((entry) => entry.id === "e1"),
    monthly(today),
  );
  const service = entries.filter((entry) => entry.targetId === "service").pop();
  if (service) repeat(service, { every: 1, unit: "year", anchor: service.date });
  return {
    version: 3,
    items,
    entries,
    preferences: defaultPreferences(),
    chat: demoChat(entries),
  };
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
  const keep = state.items.filter(
    (item) => item.archived || used.has(item.id) || item.opening !== 0,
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

export function defaultPreferences(): Preferences {
  return {
    center: "assistant",
    aiProvider: "openai",
    currency: "RUB",
    // Новое демо — на языке браузера или последнем выбранном
    language: language(),
    period: "month",
    startDate: "2025-01-01",
    repeatTime: "09:00",
    colorOverspend: true,
    sounds: false,
    alerts: {
      all: true,
      repeat: true,
      over: true,
      day: false,
      week: true,
      month: true,
      remind: false,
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
  const plan = 1200000;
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
        [t("fact.amount"), "−" + money(294000), "minus"],
        [t("fact.expense"), item("fuel")],
        [t("fact.fromAccount"), item("sber")],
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
        [t("fact.amount"), "+" + money(2500000), "plus"],
        [t("fact.income"), item("bonus")],
        [t("fact.toAccount"), item("sber")],
        [t("fact.date"), dateLabel(today)],
      ],
      entryId: "income2",
    },
  ];
}
// Демо на другом языке: названия статей и переписка-пример переводятся,
// если пользователь их не менял. Язык интерфейса уже переключен
export function relabelDemo(state: FinanceState, from: Language): FinanceState {
  const items = state.items.map((entry) => {
    const key = `demo.item.${entry.id}`;
    return hasText(key) && entry.name === textIn(from, key) ? { ...entry, name: textOf(key) } : entry;
  });
  const fresh = new Map(demoChat(state.entries).map((message) => [message.id, message]));
  const chat = state.chat.map((message) => fresh.get(message.id) ?? message);
  return { ...state, items, chat };
}
const storageKey = "evercoin-screenshot-mockup-v6";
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
    return state;
  } catch {
    return createInitialState();
  }
}
export function saveState(state: FinanceState): boolean {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
