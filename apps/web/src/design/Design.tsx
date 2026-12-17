// Система дизайна Evercoin — витрина. Все показано настоящими стилями
// и компонентами приложения: поменялся экран — поменялась и витрина.
// Основа берется прямо из shared/design-tokens/tokens.json.
// Правила работы — docs/DESIGN.md.
import { useState, type CSSProperties, type ReactNode } from "react";
import {
  ArrowUp,
  Briefcase,
  Check,
  Delete,
  MessageCircle,
  Paperclip,
  Plus,
  Repeat2,
  ShoppingCart,
  Wallet,
  X,
} from "lucide-react";
import tokens from "../../../../shared/design-tokens/tokens.json";
import { AppIcon, BottomSheet, Icon, ScreenHeader, ActionSheet, Toast } from "../ui";
import { TourBubble } from "../Tour";
import Home, { FoldLine, WaveFill } from "../Home";
import Feed from "../Feed";
import ItemEditor from "../ItemEditor";
import Stats from "../Stats";
import { PeriodPlate } from "../PeriodPlate";
// Раньше карточек: их стили уточняют общие стили переписки
import "../assistant.css";
import { CardBody, CardFoot } from "../AssistantCard";
import { Bubble, type BubbleActions } from "../ChatBubble";
import { FileLine } from "../ChatPhoto";
import { ChatDown } from "../ChatDown";
import { LearnedLine, MemorySection } from "../Memory";
import { ReminderCards } from "../PlanSheets";
import { PickField } from "../OperationSheets";
import AccountScreen, { type AccountActions } from "../AccountScreen";
import { createInitialState, DEMO_TODAY, setToday, type ChatMessage, type Entry, type FinanceItem, type ItemKind } from "../data";
import { spanFor, type Span } from "../period";
import "../period.css";
import "../feed.css";
import "../operation.css";
import "../stats.css";
import "../settings.css";
import "../item-editor.css";
import "../memory.css";

setToday(DEMO_TODAY);
const noop = () => {};
const PICKED = createInitialState().items.find((item) => item.id === "cafe");
// Фото-образец: рисунок, а не чей-то чек
const PHOTO_SAMPLE = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="560"><rect width="420" height="560" fill="#8a6a4c"/><g transform="rotate(-3 210 280)" font-family="monospace" font-size="22" fill="#26302a"><rect x="60" y="40" width="300" height="470" fill="#fbfaf4"/><text x="210" y="100" font-size="30" font-weight="700" text-anchor="middle">КОФЕЙНЯ</text><text x="85" y="180">Капучино</text><text x="335" y="180" text-anchor="end">290</text><text x="85" y="220">Сырники</text><text x="335" y="220" text-anchor="end">580</text><text x="85" y="300" font-weight="700">ИТОГО</text><text x="335" y="300" font-weight="700" text-anchor="end">870,00</text></g></svg>`,
)}`;
const PHOTO_MESSAGE: ChatMessage = {
  id: "photo", who: "me", date: DEMO_TODAY, time: "13:44", text: "обед",
  file: { id: "photo", kind: "photo", name: "", size: 300_000, w: 420, h: 560, src: PHOTO_SAMPLE },
};
const PDF_MESSAGE: ChatMessage = {
  id: "pdf", who: "me", date: DEMO_TODAY, time: "13:46",
  file: { id: "pdf", kind: "pdf", name: "Выписка за ноябрь.pdf", size: 245_760, src: "" },
};
const PDF_ANSWER: ChatMessage = {
  id: "pdf-answer", who: "bot", date: DEMO_TODAY, time: "13:46",
  title: "9 операций из файла",
  text: "В файле 12 операций. 9 новых, 3 уже записаны — их пропущу.",
  action: { id: "pdf-answer", kind: "confirm" },
  card: {
    status: "wait",
    title: "9 операций из файла",
    cond: ["Карта", "1–30 ноября"],
    rows: [
      { item: "food", name: "Продукты", sub: "4 операции", sum: "−6 140,50 ₽", tone: "minus" },
      { item: "cafe", name: "Кафе", sub: "3 операции", sum: "−1 450 ₽", tone: "minus" },
      { item: "transport", name: "Транспорт", sub: "2 операции", sum: "−130 ₽", tone: "minus" },
    ],
    button: "Записать 9",
    skip: true,
  },
};
const PHOTO_ACTIONS: BubbleActions = { onEdit: noop, onOption: noop, onStats: noop, onOpen: noop, onMemory: noop, onPhoto: noop };
const PDF_ACTIONS: BubbleActions = { ...PHOTO_ACTIONS, onAct: noop };
// Напоминание из демо, день которого наступил
const remindState = () => {
  const state = createInitialState();
  const plan = state.plans?.find((entry) => entry.mode === "reminder" && entry.amount > 0);
  return { ...state, items: state.items.map((item) => ({ ...item, interest: undefined })), plans: plan ? [{ ...plan, date: DEMO_TODAY, before: 0 }] : [] };
};

const SECTIONS = [
  ["principles", "Принципы"],
  ["color", "Цвета"],
  ["roles", "Роли цвета"],
  ["type", "Шрифты"],
  ["space", "Размеры и формы"],
  ["circle", "Круг значка"],
  ["tile", "Плитка"],
  ["buttons", "Кнопки"],
  ["controls", "Переключатели"],
  ["toast", "Сообщения"],
  ["answers", "Ответы помощника"],
  ["photo", "Фото и файлы"],
  ["memory", "Память помощника"],
  ["plan", "План статьи"],
  ["account", "Экран счета"],
  ["down", "Вниз в чате"],
  ["plate", "Плашка периода"],
  ["folder", "Папка"],
  ["header", "Шапка и лист"],
  ["sheets", "Окна"],
  ["tour", "Показ на экране"],
  ["screens", "Экраны"],
  ["process", "Как делать новое"],
] as const;

// Карточки помощника на длинных названиях и крупных суммах
const answer = (id: string, rest: Partial<ChatMessage>): ChatMessage => ({ id, who: "bot", date: DEMO_TODAY, time: "16:14", ...rest });
// Демо-книга со счетами всех видов: долги по именам, займ, вклад, вложения
const ANSWER_BOOK = (() => {
  const state = createInitialState();
  const account = (id: string, name: string, icon: string, rest: Partial<FinanceItem>): FinanceItem =>
    ({ id, name, icon, kind: "account", budget: 0, opening: 0, included: true, goal: false, currency: "RUB", ...rest });
  const entry = (id: string, sourceId: string, targetId: string, amount: number, rest: Partial<Entry> = {}): Entry =>
    ({ id, sourceId, targetId, amount, date: DEMO_TODAY, note: "", tags: [], repeat: null, ...rest });
  state.items.push(
    account("debts", "Долги", "notebook", { accountType: "loan", terms: { view: "debts" } }),
    account("invest", "Инвестиции", "chart", { accountType: "investment", opening: 26_190_000, terms: { put: 24_000_000, remindDay: 25 } }),
    account("term-deposit", "Вклад «Осень»", "piggy", {
      accountType: "deposit", opening: 30_356_700, interest: { rate: 1400, day: 1, since: "2026-10-01", last: "2026-11-01", until: "2027-04-01" },
      terms: { sum: 30_000_000, start: "2026-10-01", term: { count: 6, unit: "month" }, before: 3 },
    }),
    { ...account("growth", "Вложения", "chart", {}), kind: "income", currency: undefined, system: "growth" },
  );
  state.entries.push(
    entry("buy", "credit-card", "food", 186_000),
    entry("gave", "card", "debts", 500_000, { who: "Антон", date: "2026-11-12" }),
    entry("gave-2", "card", "debts", 120_000, { who: "Марина", date: "2026-11-18" }),
    entry("took", "debts", "card", 150_000, { who: "Ольга", date: "2026-11-20" }),
    entry("back", "debts", "card", 200_000, { who: "Антон" }),
    entry("up", "growth", "invest", 650_000, { forId: "invest" }),
  );
  return state;
})();
const ACCOUNT_ACTIONS: AccountActions = {
  onBack: () => {}, onEdit: () => {}, onFeed: () => {}, onDraft: () => {}, onPay: () => {}, onRemind: () => {}, onSplit: () => {}, onMove: () => {}, onError: () => {},
  onChange: () => Promise.resolve(false),
};
const ACCOUNT_SCREENS: [string, string][] = [
  ["credit-card", "Кредитная карта: доступно, долг и лимит одной полосой"],
  ["loan", "Кредит: долг, ближайший платеж"],
  ["debts", "Долги: имена внутри одного счета"],
  ["term-deposit", "Вклад: проценты и день, когда заканчивается"],
  ["invest", "Вложения: вложено, сейчас, прибыль"],
];
const ANSWERS: [string, ChatMessage, string?][] = [
  [
    "SMS и ответ — одна карточка; после «Записать» меняется она же",
    answer("sms-1", {
      text: "Записать покупку в Перекрестке?",
      card: {
        status: "wait",
        title: "Расход из SMS",
        rows: [{ item: "food", name: "Продукты", sub: "Карта · 14 декабря", sum: "−348,98 ₽", tone: "minus" }],
        button: "Записать",
      },
      action: { id: "1", kind: "confirm" },
    }),
    "Счет карты MIR-0001 16:14 Покупка 348.98р Перекресток Баланс: 25 846.68р",
  ],
  [
    "Деньги от человека, который должен: первым — «Вернули долг»",
    answer("sms-debt", {
      text: "Пришло 2 000 ₽: Антон К. Антон – долг вам 5 000 ₽. Это возврат долга?",
      card: { status: "ask", options: [{ label: "Вернули долг", value: "back" }, { label: "Это доход", value: "income" }, { label: "Другое…", pick: "source" }, { label: "Не записывать" }] },
    }),
    "СЧЁТ0001 13:02 Перевод 2000р от Антон К. Баланс: 43 300р",
  ],
  [
    "Долг записан: имя вместо «Перевод», в конце — сколько осталось",
    answer("debt-back", { text: "Вам теперь должны 3 000 ₽.", card: { status: "recorded", title: "Вернули долг · Антон", op: "back" } }),
  ],
  [
    "Покупка по кредитке: под записью — сколько осталось от лимита",
    answer("sms-limit", { card: { status: "recorded", op: "buy" } }),
    "MIR-0002 13:02 Покупка 1 860р PRODUKTY U DOMA Баланс: 79 740р",
  ],
  [
    "Сколько доступно на кредитке: полоса — занятая часть лимита, цвет счета",
    answer("limit", {
      card: {
        total: { label: "Кредитная карта · доступно", value: "79 740 ₽" },
        rows: [{ item: "credit-card", name: "Занято", sub: "лимит 100 000 ₽", sum: "20 260 ₽", bar: 0.203, limit: true }],
        rest: "Чтобы не платить проценты, внесите 20 260 ₽ до 25 декабря",
      },
    }),
  ],
  [
    "Стоимость вложений: вопрос в день напоминания, в ответ — сумма",
    answer("value-ask", {
      text: "Пора обновить стоимость счета «Инвестиции». Сейчас записано 261 900 ₽. Сколько он стоит?",
      card: { status: "ask", options: [{ label: "Не изменилась", value: "same" }, { label: "Напомнить завтра", value: "tomorrow" }] },
    }),
  ],
  [
    "Стоимость обновлена: разница — доход или расход «Вложения»",
    answer("value", {
      text: "Теперь 268 400 ₽, прибыль 28 400 ₽.",
      card: { status: "recorded", title: "Обновил стоимость", rows: [{ op: "up", item: "invest", name: "Инвестиции", sub: "Доход «Вложения»", sum: "+6 500 ₽", tone: "plus" }] },
    }),
  ],
  [
    "Доли: сумма и процент под полосой, итог один раз, без копеек",
    answer("rank", {
      card: {
        rank: {
          label: "Всего",
          total: "21 525 562 ₽",
          rows: [
            { name: "Продукты первой необходимости", sum: "15 286 773 ₽", share: 0.71 },
            { name: "На личные расходы", sum: "532 020 ₽", share: 0.02 },
          ],
          rest: "Еще 56 меток — 5 706 769 ₽",
        },
      },
    }),
  ],
  [
    "Метки по числу операций",
    answer("groups", {
      card: {
        title: "20 меток",
        cond: ["до 10 операций", "за все время"],
        rows: [
          { glyph: "tag", name: "Подписки на музыку и кино", sub: "Связь · 1 290 ₽", sum: "9 операций" },
          { glyph: "tag", name: "Парковка", sub: "Транспорт · 1 850 ₽", sum: "1 операция" },
        ],
      },
    }),
  ],
  [
    "Итог крупно: сумма справа вверху, длинная подпись переносится; полоса — во всю ширину строки",
    answer("spendable", {
      card: {
        total: { label: "Осталось по планам · ноябрь", value: "21 300 ₽" },
        note: "6 дней с сегодня · по 3 550 ₽ в день",
        rows: [
          { item: "cafe", name: "Кафе и рестораны", sub: "9 800 из 8 000 ₽", sum: "−1 800 ₽", tone: "minus", bar: 1, over: true },
          { item: "food", name: "Продукты", sub: "21 400 из 25 000 ₽", sum: "3 600 ₽", bar: 0.86 },
        ],
        rest: "Еще 11 статей — 19 500 ₽",
      },
    }),
  ],
  [
    "Список со входом в приложение: одна кнопка «Открыть архив»",
    answer("archive", {
      card: {
        title: "В архиве · 2 счета",
        note: "У одного остаток не ноль: 1 200 ₽",
        rows: [
          { item: "credit-card", name: "Старая кредитка", sub: "последняя операция 12 ноября", sum: "1 200 ₽" },
          { item: "savings", name: "Копилка на отпуск", sub: "последняя операция 2 августа", sum: "0 ₽" },
        ],
        open: { to: "archive", kind: "account" },
      },
    }),
  ],
  [
    "Курсы: значок валюты вместо круга статьи",
    answer("rates", {
      card: { title: "Курсы · 25 ноября", rows: [{ glyph: "fx", name: "Доллар", sub: "месяц назад 81,40 ₽", sum: "82,50 ₽" }] },
    }),
  ],
  [
    "Итог за период: четыре суммы по две в ряд",
    answer("plate", {
      card: {
        title: "Декабрь",
        plate: [
          { label: "Баланс", value: "−1 668 452,37 ₽", tone: "minus" },
          { label: "Доход", value: "+116 321,50 ₽", tone: "plus" },
          { label: "Расход", value: "−93 837,09 ₽", tone: "minus" },
          { label: "Итог", value: "+22 484,41 ₽", tone: "plus" },
        ],
      },
    }),
  ],
];

function Section({ id, title, lead, children }: { id: string; title: string; lead?: string; children: ReactNode }) {
  return (
    <section className="ds-section" id={id}>
      <h2>{title}</h2>
      {lead && <p className="ds-lead">{lead}</p>}
      {children}
    </section>
  );
}

// Правила рядом с образцом: «так» и «не так»
function Rules({ yes, no }: { yes: string[]; no?: string[] }) {
  return (
    <div className="ds-rules">
      <ul className="ds-yes">
        {yes.map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ul>
      {no && (
        <ul className="ds-no">
          {no.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Specimen({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <figure className={`ds-specimen ${wide ? "is-wide" : ""}`}>
      <div className="ds-specimen-body">{children}</div>
      <figcaption>{label}</figcaption>
    </figure>
  );
}

function Swatch({ name, note }: { name: string; note?: string }) {
  const value =
    (tokens.color as Record<string, string>)[name] ??
    `→ ${(tokens.alias as Record<string, string>)[name] ?? "смесь"}`;
  return (
    <div className="ds-swatch">
      <span style={{ background: `var(--${name})` }} />
      <b>--{name}</b>
      <code>{value}</code>
      {note && <small>{note}</small>}
    </div>
  );
}

// Смысл цветов: роль → токен. Остальные цвета — служебные
const ROLES: [string, string][] = [
  ["income", "Доходы: круги, суммы, поле на главной"],
  ["account", "Счета: круги и поле"],
  ["positive", "Расход в пределах бюджета"],
  ["expense", "Перерасход, ошибки, удаление"],
  ["idle", "Пустая категория, доход без поступлений"],
  ["accent", "Шапки, плашка периода, главные кнопки"],
];

const CIRCLES: { cls: string; label: string; icon: ReactNode; wave?: number }[] = [
  { cls: "income", label: "Доход: план выполнен", icon: <Briefcase /> },
  { cls: "income-fill", label: "Доход: часть плана", icon: <Briefcase />, wave: 45 },
  { cls: "idle", label: "Пусто", icon: <Briefcase /> },
  { cls: "account", label: "Счет", icon: <Wallet /> },
  { cls: "expense under", label: "Расход: доля бюджета", icon: <ShoppingCart />, wave: 60 },
  { cls: "expense under is-full", label: "Расход: бюджет исчерпан", icon: <ShoppingCart /> },
  { cls: "expense over", label: "Перерасход", icon: <ShoppingCart /> },
];

function Phone({ title, children }: { title: string; children: ReactNode }) {
  return (
    <figure className="ds-phone-wrap">
      <div className="ds-phone">{children}</div>
      <figcaption>{title}</figcaption>
    </figure>
  );
}

function Screens() {
  const [state] = useState(createInitialState);
  const [span, setSpan] = useState<Span>(() => spanFor("month"));
  const [filter, setFilter] = useState<string | null>(null);
  const [fold, setFold] = useState<ItemKind | null>(null);
  return (
    <div className="ds-phones">
      <Phone title="Главная">
        <Home
          state={state}
          span={span}
          onSpan={setSpan}
          editing={false}
          onAccount={noop} onFeed={noop}
          onStats={noop}
          onEditor={noop}
          onAdd={noop}
          onRemove={noop}
          onDone={noop}
          onEditMode={noop}
          onOrder={noop}
          onDraft={noop}
          notify={noop}
          fold={fold}
          onFold={setFold}
          onArchive={noop}
        />
      </Phone>
      <Phone title="Лента">
        <Feed
          state={state}
          span={span}
          filterId={filter}
          onFilter={setFilter}
          onSpan={setSpan}
          onSelectEntry={noop}
          onDeleteEntry={noop}
        />
      </Phone>
      <Phone title="Статистика">
        <Stats state={state} span={span} onSpan={setSpan} initialKind="expense" />
      </Phone>
    </div>
  );
}

export default function Design() {
  const [sheet, setSheet] = useState<"none" | "bottom" | "action">("none");
  const [toggle, setToggle] = useState(true);
  const [seg, setSeg] = useState("today");
  const [span, setSpan] = useState<Span>(() => spanFor("month"));
  return (
    <div className="ds">
      <header className="ds-hero">
        <AppIcon size={56} />
        <div>
          <h1>Evercoin — система дизайна</h1>
          <p>
            Стандарт для макетов и приложения. Все на этой странице нарисовано настоящими стилями
            и компонентами сайта: витрина не может разойтись с приложением. Правила работы —{" "}
            <code>docs/DESIGN.md</code>, исходник страницы — <code>apps/web/src/design/</code>.
          </p>
        </div>
      </header>
      <nav className="ds-nav" aria-label="Разделы">
        {SECTIONS.map(([id, title]) => (
          <a key={id} href={`#${id}`}>
            {title}
          </a>
        ))}
      </nav>

      <Section id="principles" title="Принципы">
        <ol className="ds-principles">
          <li><b>Минимально и компактно.</b> Мобильный экран 360–430 px, ничего лишнего: без новостей, рекламы и украшений.</li>
          <li><b>Цвет — это смысл.</b> Синий — доход, желтый — счет, зеленый — в пределах бюджета, красный — перерасход, серый — пусто. Цвет не используется «для красоты».</li>
          <li><b>Одно — один вид.</b> Круг значка, окно снизу, календарь, плашка периода выглядят одинаково на всех экранах.</li>
          <li><b>Только токены.</b> В CSS и компонентах — <code>var(--...)</code>, своих hex и px-шрифтов нет.</li>
          <li><b>Папки.</b> Экран — стопка вложенных папок: зеленая шапка или плашка, под ней светлый лист со скругленным верхом.</li>
          <li><b>Доступно.</b> Видимый фокус, подписи у кнопок-значков и полей, «уменьшить движение» останавливает украшения, пара «синий/красный» различима при дальтонизме.</li>
        </ol>
      </Section>

      <Section id="color" title="Цвета" lead="Палитра из shared/design-tokens/tokens.json (дизайн-система AI Capper). Значения ниже читаются из этого файла.">
        <div className="ds-swatches">
          {Object.keys(tokens.color).map((name) => (
            <Swatch key={name} name={name} />
          ))}
        </div>
        <Rules
          yes={["Новый цвет — сначала в tokens.json, затем pnpm --filter @evercoin/web gen:tokens", "Поверхности: --bg, --surface, --surface-2/3; текст: --fg, --fg-2, --fg-3; линии: --line"]}
          no={["hex, rgb и именованные цвета в компонентах и CSS экранов", "Правка src/tokens.css руками — CI сверяет его с tokens.json"]}
        />
      </Section>

      <Section id="roles" title="Роли цвета" lead="Экраны берут не цвет палитры, а роль. Роли — alias и mix в tokens.json.">
        <div className="ds-swatches">
          {ROLES.map(([name, note]) => (
            <Swatch key={name} name={name} note={note} />
          ))}
        </div>
        <Rules
          yes={["Суммы текстом — темный вариант роли: --income-ink, --account-ink, --positive-ink, --expense-ink", "Мягкий фон плашек — --*-soft"]}
          no={["Зеленый --positive для дохода или синий для расхода", "Красный не для перерасхода и ошибок"]}
        />
      </Section>

      <Section id="type" title="Шрифты" lead="Текст — Golos Text, заголовки и крупные суммы — Geologica. Начертания 400–600.">
        <div className="ds-type">
          {Object.entries(tokens.fontSize)
            .reverse()
            .map(([name, size]) => (
              <div key={name} className="ds-type-row">
                <code>--fs-{name}</code>
                <small>{size}</small>
                <span
                  style={{
                    fontSize: `var(--fs-${name})`,
                    fontFamily: name === "amount" || name.includes("xl") ? "var(--font-display)" : undefined,
                    fontWeight: name === "amount" ? 600 : 400,
                  }}
                >
                  {name === "amount" ? "25 000 ₽" : "Продукты и кафе"}
                </span>
              </div>
            ))}
        </div>
        <Rules
          yes={["Размер — только шкала --fs-*", "Длинные названия обрезаются многоточием, строка не растет", "Суммы с валютой: «25 000 ₽», через помощники src/data.ts"]}
          no={["Букву «е» с двумя точками — пишем «е»", "Жирнее 600, курсив, подчеркивание кроме ссылок"]}
        />
      </Section>

      <Section id="space" title="Размеры и формы">
        <div className="ds-grid">
          <Specimen label="Круг --c: 50 px, ниже 700 px высоты — 44 px">
            <span className="circle-icon account"><Wallet /></span>
          </Specimen>
          <Specimen label="Лист: скругление 22 px сверху">
            <span className="ds-shape" style={{ borderRadius: "22px 22px 0 0" }} />
          </Specimen>
          <Specimen label="Блок, карточка: 16–18 px">
            <span className="ds-shape" style={{ borderRadius: 16 }} />
          </Specimen>
          <Specimen label="Кнопка-капсула: 999 px">
            <span className="ds-shape" style={{ borderRadius: 999, height: 40 }} />
          </Specimen>
        </div>
        <Rules
          yes={["Касание — не меньше 44 × 44 px", "Проверяем 360, 375, 390 и 430 px, safe area и открытую клавиатуру", "Тени мягкие и в цвете предмета (--orb у кругов)"]}
          no={["Горизонтальная прокрутка страницы", "Полосы прокрутки и серые полосы под шапкой"]}
        />
      </Section>

      <Section id="circle" title="Круг значка" lead="Один вид — «объем»: свет сверху и мягкая тень в цвете круга. Везде: главная, лента, статистика, окно операции, повторы, шаблоны, помощник.">
        <div className="ds-grid">
          {CIRCLES.map((circle) => (
            <Specimen key={circle.label} label={circle.label}>
              <span className={`circle-icon ${circle.cls}`}>
                {circle.wave !== undefined && <WaveFill level={circle.wave} />}
                {circle.icon}
              </span>
            </Specimen>
          ))}
          <Specimen label="Плюсик — добавить">
            <span className="circle-icon add-circle" style={{ color: "var(--accent)" }}><Plus size={27} /></span>
          </Specimen>
        </div>
        <Rules
          yes={["Заполнение — доля плана волной; при «уменьшить движение» волна стоит", "Значок lucide-react, контурный, через Icon из src/ui.tsx"]}
          no={["Плоский круг без света и тени", "Свой размер круга вне --c"]}
        />
      </Section>

      <Section id="tile" title="Плитка" lead="Название — круг — сумма — бюджет. Четыре в ряд, строки фиксированной высоты.">
        <div className="ds-tiles income-band band">
          {[
            ["Зарплата", "briefcase", "income", "120 000 ₽", "120 000 ₽"],
            ["Подработка", "briefcase", "idle", "0 ₽", "15 000 ₽"],
          ].map(([name, icon, cls, value, budget]) => (
            <div className="finance-tile" key={name}>
              <span className="tile-button">
                <span className="tile-name">{name}</span>
                <span className={`circle-icon ${cls}`}><Icon name={icon} size={30} /></span>
                <span className="tile-value income-value">{value}</span>
                <span className="tile-budget">{budget}</span>
              </span>
            </div>
          ))}
          <div className="finance-tile">
            <span className="tile-button">
              <span className="tile-name">Продукты с очень длинным названием</span>
              <span className="circle-icon expense over"><ShoppingCart /></span>
              <span className="tile-value over-value">32 400 ₽</span>
              <span className="tile-budget">25 000 ₽</span>
            </span>
          </div>
          <div className="finance-tile add-tile">
            <span className="tile-button">
              <span className="tile-name">Доходы</span>
              <span className="circle-icon add-circle"><Plus size={27} /></span>
            </span>
          </div>
        </div>
        <div className="ds-tiles account-band band has-alt">
          {[
            ["Карта", "56 200 ₽", " "],
            ["Доллары", "56,94 $", "4 696 ₽"],
          ].map(([name, value, alt]) => (
            <div className="finance-tile" key={name}>
              <span className="tile-button">
                <span className="tile-name">{name}</span>
                <span className="circle-icon account"><Wallet /></span>
                <span className="tile-value account-value">{value}</span>
                <span className="tile-budget">{alt}</span>
              </span>
            </div>
          ))}
        </div>
        <Rules
          yes={[
            "Сумма в цвете роли, бюджет серым --fg-3",
            "Последняя плитка поля — плюсик с названием поля",
            "Сумма в другой валюте — ниже серым та же сумма в основной (--fg-3, --fs-xs): плитка счета, лента, окно операции, повторы, помощник",
          ]}
          no={["Знак «≈» и строка курса под суммами", "Отдельная строка «Без пересчета»: итоги — в основной валюте по курсу"]}
        />
      </Section>

      <Section id="buttons" title="Кнопки">
        <div className="ds-grid">
          <Specimen label="Пара внизу: Отмена | Добавить" wide>
            <footer className="op-actions ds-static">
              <button type="button" className="op-cancel">Отмена</button>
              <button type="button" className="op-add">Добавить</button>
            </footer>
          </Specimen>
          <Specimen label="Выбранная и обычная кнопка-инструмент" wide>
            <div className="op-tools ds-static">
              <button type="button" className="op-tool is-on"><MessageCircle aria-hidden="true" /><span>Обед с командой</span></button>
              <button type="button" className="op-tool"><Repeat2 aria-hidden="true" /><span>Повтор</span></button>
            </div>
          </Specimen>
          <Specimen label="Кнопка-островок внизу экрана: «Добавить операцию» в «Запланировано»" wide>
            <footer className="st-float ds-static" style={{ width: "100%" }}>
              <button type="button" className="st-primary">Добавить операцию</button>
            </footer>
          </Specimen>
          <Specimen label="Напоминание над лентой: записать или пропустить" wide>
            <div style={{ width: "100%", padding: "1px 0 12px", borderRadius: 20, background: "var(--accent)" }}>
              <ReminderCards state={remindState()} onRecord={noop} onSkip={noop} onRecordInterest={noop} onSkipInterest={noop} />
            </div>
          </Specimen>
          <Specimen label="Перевод между валютами: две суммы рядом, выбранная в зеленой рамке" wide>
            <div className="op-amount op-fx ds-static">
              <div className="op-fx-pair">
                <button type="button" className="op-fx-row is-on"><small>Списано</small><output>10 000 <span>₽</span></output></button>
                <button type="button" className="op-fx-row"><small>Зачислено</small><output>121,21 <span>$</span></output></button>
              </div>
              <small>Курс 82,5 ₽ за 1 $</small>
            </div>
          </Specimen>
          <Specimen label="Цифры: три столбца во всю ширину" wide>
            <div className="op-keys ds-static">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", ",", "0", "back"].map((key) => (
                <button type="button" key={key} aria-label={key === "back" ? "Стереть" : key}>
                  {key === "back" ? <Delete aria-hidden="true" /> : key}
                </button>
              ))}
            </div>
          </Specimen>
        </div>
        <Rules
          yes={["Главное действие — зеленая --accent справа, отмена — серая слева, равной ширины", "Подпись — глагол, в одну строку; две кнопки рядом — по одному слову", "Кнопка-значок — с aria-label", "Главное действие экрана-списка — кнопка-островок внизу: висит без подложки, с тенью нижнего меню, список докручивается выше нее"]}
          no={["Крестик и галочка вместо Отмена | Готово", "Больше одной зеленой кнопки на экране"]}
        />
      </Section>

      <Section id="controls" title="Переключатели">
        <div className="ds-grid">
          <Specimen label="Сегменты: Вчера | Сегодня | Дата" wide>
            <div className="op-seg op-dates ds-static" role="radiogroup" aria-label="Дата">
              {[["yesterday", "Вчера"], ["today", "Сегодня"], ["other", "Дата"]].map(([id, label]) => (
                <button type="button" key={id} role="radio" aria-checked={seg === id} className={seg === id ? "is-on" : ""} onClick={() => setSeg(id)}>
                  {label}
                </button>
              ))}
            </div>
          </Specimen>
          <Specimen label="Вкл / выкл">
            <button type="button" className={`ds-switch ${toggle ? "is-on" : ""}`} role="switch" aria-checked={toggle} aria-label="Пример" onClick={() => setToggle(!toggle)}>
              <span />
            </button>
          </Specimen>
          <Specimen label="Флажок метки">
            <span className="ds-check"><Check size={16} /></span>
          </Specimen>
          <Specimen label="Поле выбора: список — окном снизу, без системного select" wide>
            <PickField label="Статья" item={PICKED} empty="Общая" onClick={noop} />
          </Specimen>
        </div>
      </Section>

      <Section id="toast" title="Сообщения" lead="Все сообщения и ошибки — один белый островок снизу, как нижнее меню (Toast, useToast в src/ui.tsx): значок в круге слева, текст слева. Исчезает сам; ошибка — красный значок и role=alert. Подтверждения, которые и так видны на экране, не показываем.">
        <div className="ds-toasts">
          <Toast className="ds-static" text="Операция удалена" undo={() => {}} />
          <Toast className="ds-static" text="Нет связи с сервером" alert />
          <Toast className="ds-static" text="Поставьте приложение на экран «Домой», чтобы получать уведомления" />
        </div>
        <Rules
          yes={["Удаление — сразу, с «Отменить», а не окно «Вы уверены?»", "Подсказка к строке — мелким текстом в самой строке"]}
          no={["Всплывающие окна посреди экрана, цветные плашки ошибок", "Плашка «Сохранено» и подсказки по нажатию на строку"]}
        />
      </Section>

      <Section id="answers" title="Ответы помощника" lead="Карточки с блоками (AssistantCard.tsx, стандарт — docs/ASSISTANT.md). Одно правило на все виды: сумма всегда целиком, длинное название переносится, ничего не обрезается и не выходит за край.">
        <div className="ds-grid">
          {ANSWERS.map(([label, msg, sms]) => (
            <Specimen key={msg.id} label={label} wide>
              <div className={`as-bot as-card ds-answer ${sms ? "has-sms" : ""} ${sms && msg.card?.status !== "recorded" ? "is-wait" : ""}`}>
                {sms && (
                  <div className="as-sms">
                    <p className="as-sms-from">SMS</p>
                    <p className="as-sms-text">{sms}</p>
                  </div>
                )}
                <CardBody msg={msg} card={msg.card!} state={ANSWER_BOOK} open={msg.action?.kind === "confirm"} busy={false} onEdit={noop} onAct={noop} onOption={noop} onOpen={noop} />
                <CardFoot msg={msg} card={msg.card!} state={ANSWER_BOOK} onEdit={noop} />
              </div>
            </Specimen>
          ))}
        </div>
        <Rules
          yes={["Одна SMS — одна карточка: текст SMS сверху на сером, ответ под ним", "Метка — серый круг с #, а не круг статьи", "«Отмена» на вопрос закрывает его и ничего не удаляет"]}
          no={["Многоточие в названии или сумме", "Второй ответ на ту же SMS", "Один итог дважды: в заголовке и крупно"]}
        />
      </Section>

      <Section id="photo" title="Фото и файлы" lead="Скрепка слева в поле открывает меню телефона: медиатека, камера, файлы. Фото видно до отправки, в чате — миниатюра 200 px, целиком — по нажатию. PDF — строка с именем и размером, нажатие скачивает (ChatPhoto.tsx, photo.ts).">
        <div className="ds-grid">
          <Specimen label="Выбрано: крестик убирает, подпись не обязательна" wide>
            <div className="as-field has-photo">
              <div className="as-pick">
                <span>
                  <img src={PHOTO_SAMPLE} alt="Фото" />
                  <button type="button" aria-label="Убрать фото"><X /></button>
                </span>
              </div>
              <button type="button" className="as-clip" aria-label="Прикрепить фото"><Paperclip /></button>
              <textarea rows={1} readOnly placeholder="Подпись — не обязательно" aria-label="Подпись" />
              <button type="button" className="as-send is-on" aria-label="Отправить"><ArrowUp /></button>
            </div>
          </Specimen>
          <Specimen label="В чате">
            <Bubble msg={PHOTO_MESSAGE} state={ANSWER_BOOK} busy={false} actions={PHOTO_ACTIONS} />
          </Specimen>
          <Specimen label="PDF над полем" wide>
            <div className="as-field has-photo">
              <div className="as-pick">
                <span className="is-file as-file">
                  <FileLine file={PDF_MESSAGE.file!} />
                  <button type="button" aria-label="Убрать файл"><X /></button>
                </span>
              </div>
              <button type="button" className="as-clip" aria-label="Прикрепить фото или PDF"><Paperclip /></button>
              <textarea rows={1} readOnly placeholder="Подпись — не обязательно" aria-label="Подпись" />
              <button type="button" className="as-send is-on" aria-label="Отправить"><ArrowUp /></button>
            </div>
          </Specimen>
          <Specimen label="Через 30 дней сервер удаляет файл: имя остается">
            <Bubble msg={{ ...PDF_MESSAGE, id: "pdf-gone", file: { ...PDF_MESSAGE.file!, gone: true } }} state={ANSWER_BOOK} busy={false} actions={PHOTO_ACTIONS} />
          </Specimen>
          <Specimen label="PDF в чате и одна карточка на весь файл" wide>
            <div style={{ display: "grid", gap: 8 }}>
              <Bubble msg={PDF_MESSAGE} state={ANSWER_BOOK} busy={false} actions={PHOTO_ACTIONS} />
              <Bubble msg={PDF_ANSWER} state={ANSWER_BOOK} busy={false} actions={PDF_ACTIONS} />
            </div>
          </Specimen>
        </div>
        <Rules
          yes={["Запись с фото — только после «Записать», рядом «Не записывать»", "Телефон сжимает фото до 300 КБ, место съемки не отправляется", "Высота миниатюры известна заранее: чат не прыгает", "Выписка — одна карточка на весь файл; записанное раньше пропускается"]}
          no={["Вторая кнопка для камеры", "Полное фото в ленте сообщений"]}
        />
      </Section>

      <Section id="memory" title="Память помощника" lead="Какой магазин к какой статье и какая карта к какому счету (Memory.tsx). Один список: в карточке статьи, в Настройках → «Помощник» → «Что запомнил» и строкой «Запомнил» под ответом.">
        <div className="ds-grid">
          {["cafe", "card"].map((id) => {
            const item = ANSWER_BOOK.items.find((row) => row.id === id)!;
            return (
              <Specimen key={id} label={id === "card" ? "Счет: карты и названия" : "Расход: три частых магазина, остальные — «Еще N»"} wide>
                <div className={`item-editor ds-memory kind-${item.kind}`}>
                  <MemorySection state={ANSWER_BOOK} item={item} hint={item.hint ?? ""} onHint={noop} onChange={noop} onMore={noop} />
                </div>
              </Specimen>
            );
          })}
          <Specimen label="Под ответом: что запомнил, нажатие открывает запись" wide>
            <LearnedLine ids={["memory-food-0"]} state={ANSWER_BOOK} onOpen={noop} />
          </Specimen>
        </div>
        <Rules
          yes={["Запоминаем только ответы, правки и то, что добавил человек", "Один магазин — одна статья: повтор предлагает перенести", "Магазинов много — в карточке частые, весь список отдельно с поиском"]}
          no={["Запоминать догадки ИИ", "Менять прошлые операции вслед за памятью"]}
        />
      </Section>

      <Section id="plan" title="План статьи" lead="Срок плана — период на главной (ItemEditor.tsx): открыт месяц — план на месяц, открыт год — план на год. Под суммой — что это значит для месяцев.">
        <div className="ds-grid">
          {(["month", "year"] as const).map((step) => (
            <Specimen key={step} label={step === "year" ? "На главной год: поровну на 12 месяцев" : "На главной месяц: с него и дальше"} wide>
              <div className="ds-plan">
                <ItemEditor
                  item={ANSWER_BOOK.items.find((row) => row.id === "travel")!}
                  items={ANSWER_BOOK.items}
                  balance={0}
                  isNew={false}
                  span={{ step, anchor: DEMO_TODAY, custom: null }}
                  onSave={noop}
                  onDelete={noop}
                  onCancel={noop}
                  onError={noop}
                />
              </div>
            </Specimen>
          ))}
        </div>
        <Rules
          yes={["Год — сумма планов своих месяцев", "Месяц в подписи назван: в карточке плашки периода нет"]}
          no={["Переключатель срока в карточке", "Менять прошлые месяцы вместе с текущим"]}
        />
      </Section>

      <Section id="account" title="Экран счета" lead="Нажатие на кредит, карту, долги, вклад или вложения открывает экран счета (AccountScreen.tsx): главное число и полоса, ближайшее событие, строки с подробностями, снизу одна-две кнопки. Поля условий — AccountFields.tsx, расчеты — packages/domain.">
        <div className="ds-phones">
          {ACCOUNT_SCREENS.map(([id, title]) => (
            <Phone key={id} title={title}>
              <AccountScreen state={ANSWER_BOOK} account={ANSWER_BOOK.items.find((item) => item.id === id)!} {...ACCOUNT_ACTIONS} />
            </Phone>
          ))}
        </div>
        <Rules
          yes={["Одно число крупно: доступно, долг, остаток", "Под суммой на главной — только лимит кредитки", "Имя — круг с первой буквой"]}
          no={["Счет на каждого, кто занял до зарплаты", "Окно-предупреждение перед обычным действием"]}
        />
      </Section>

      <Section id="down" title="Вниз в чате" lead="Видна, когда человек листает старые сообщения (ChatDown.tsx). Зеленое свечение, под мышью и пальцем сильнее. Справа над полем ввода, 44 px; новые сообщения чат с места не сдвигают, их число — над стрелкой.">
        <div className="ds-grid">
          <Specimen label="Читает старое">
            <div className="ds-down">
              <ChatDown fresh={0} onClick={noop} />
            </div>
          </Specimen>
          <Specimen label="Пришли новые: 3 и больше 99">
            <div className="ds-down">
              <ChatDown fresh={3} onClick={noop} />
              <ChatDown fresh={120} onClick={noop} />
            </div>
          </Specimen>
        </div>
        <Rules
          yes={["Внизу чата кнопки нет", "Свое сообщение и запись голоса сами листают вниз"]}
          no={["Листать чат к новому, пока человек читает старое"]}
        />
      </Section>

      <Section id="plate" title="Плашка периода" lead="Одна на главной, в ленте и статистике: период крупно, стрелки, четыре суммы Баланс | Доход | Расход | Итог. Нажатие — «Листать по».">
        <div className="ds-plate">
          <PeriodPlate span={span} onSpan={setSpan} balance={18543000} income={14500000} expense={9820000} />
        </div>
      </Section>

      <Section id="folder" title="Папка" lead="Поле экрана — папка: вкладка с названием от левого края, пологая волна, тень передней папки на заднюю. Живой образец — главная в разделе «Экраны»: доходы на голубом, счета на кремовом, расходы на белом.">
        <div className="ds-folds">
          <div className="ds-fold income-band">
            <FoldLine kind="income" count={5} value={11756700} plan={12100000} currency="RUB" />
          </div>
          <div className="ds-fold account-band">
            <FoldLine kind="account" count={6} value={27484000} plan={0} currency="RUB" />
          </div>
          <div className="ds-fold expense-band">
            <FoldLine kind="expense" count={20} value={7500000} plan={9020000} currency="RUB" />
          </div>
        </div>
        <Rules
          yes={[
            "Вкладки одной ширины",
            "FolderTab из src/ui.tsx, волну и тень рисует CSS .band-tab",
            "Главная: вкладка или строка свернутой папки открывает ее во всю высоту, плитки рядами по 4 листаются вверх-вниз; остальные папки на своих местах — строкой FoldLine: число статей и сумма",
            "Вкладка открытой папки — снова все папки в один ряд; открытая папка запоминается на устройстве",
            "Переход между папками плавный (useFoldMotion, 0,38 с): папки едут сдвигом со старых мест, передняя накрывает заднюю, прежние плитки бледнеют, новые проступают рядами; при переносе — 0,22 с. Показываем и при «уменьшить движение»",
            "Перенос: палец держат над строкой папки — она открывается, папка-источник сворачивается",
            "Строки внизу на одной высоте над нижним меню и над «Готово»",
          ]}
          no={["Отдельная кнопка «Свернуть все» или «Все папки»", "Поджимать нижние папки под короткий список"]}
        />
      </Section>

      <Section id="header" title="Шапка и лист" lead="Шапки экранов зеленые, под шапкой светлый лист со скругленным верхом, углы закреплены вместе с шапкой.">
        <div className="ds-header">
          <ScreenHeader title="Настройки" onBack={noop} />
          <div className="ds-sheet-body">Содержимое экрана</div>
        </div>
      </Section>

      <Section id="sheets" title="Окна" lead="Все окна — снизу, без крестика: закрываются выбором, свайпом вниз, нажатием вне окна или Escape.">
        <div className="ds-row">
          <button type="button" className="op-add ds-btn" onClick={() => setSheet("bottom")}>Окно снизу</button>
          <button type="button" className="op-cancel ds-btn" onClick={() => setSheet("action")}>Меню действий</button>
        </div>
        <Rules yes={["BottomSheet и ActionSheet из src/ui.tsx", "Календарь везде одинаковый: 6 строк, соседние месяцы серые"]} no={["Окна по центру экрана, крестик закрытия"]} />
        {sheet === "bottom" && (
          <BottomSheet title="Листать по" onClose={() => setSheet("none")}>
            <div className="ds-sheet-demo">
              {["День", "Неделя", "Месяц", "Год"].map((label) => (
                <button type="button" key={label} className="sheet-option" onClick={() => setSheet("none")}>
                  {label}
                </button>
              ))}
            </div>
          </BottomSheet>
        )}
        {sheet === "action" && (
          <ActionSheet title="Операция" onClose={() => setSheet("none")}>
            <button type="button" className="sheet-option" onClick={() => setSheet("none")}>Изменить</button>
            <button type="button" className="sheet-option destructive" onClick={() => setSheet("none")}>Удалить</button>
          </ActionSheet>
        )}
      </Section>

      <Section id="tour" title="Показ на экране" lead="«Помощь» и первый вход на главную, в ленту и статистику: все затемнено, место подсвечено белым контуром, палец и пунктирная стрелка показывают жест, подсказка — с другой стороны от места. Tour и TourBubble из src/Tour.tsx, шаги — src/tours.ts.">
        <div className="ds-grid">
          <Specimen label="Подсказка показа: заголовок, «1 из 3», что сделать, Закрыть | Далее" wide>
            <TourBubble
              step={{ title: "Записать доход", text: "Зажмите доход и ведите на счет. Отпустите — откроется окно: наберите сумму и нажмите «Добавить»." }}
              number={1}
              count={3}
              autoFocus={false}
              style={{ position: "static", transform: "none", width: "100%", boxShadow: "var(--float-shadow)" }}
            />
          </Specimen>
        </div>
        <Rules
          yes={["Одна мысль на шаг, текст — что сделать пальцем", "Пока идет показ, экран не нажимается и ничего не записывается", "При «уменьшить движение» палец стоит, стрелка видна"]}
          no={["Подсказки посреди экрана без подсветки места", "Показ при первом входе больше одного раза"]}
        />
      </Section>

      <Section id="screens" title="Экраны" lead="Живые экраны на демоданных — те же компоненты, что в приложении. Полный кликабельный макет — mockup/index.html, согласованный вид — mockup/evercoin-mockup.png.">
        <Screens />
        <p className="ds-links">
          <a href="index.html">Открыть кликабельный макет</a> · <a href="evercoin-mockup.png">Согласованный вид всех экранов (PNG)</a>
        </p>
      </Section>

      <Section id="process" title="Как делать новое">
        <ol className="ds-principles">
          <li>Найти готовый блок на этой странице и взять его компонент и классы.</li>
          <li>Нет подходящего — сначала добавить блок сюда (<code>src/design/Design.tsx</code>), согласовать, потом ставить на экран.</li>
          <li>Нужен новый цвет или размер — в <code>tokens.json</code>, не в CSS экрана.</li>
          <li>Тексты — в <code>shared/strings/ru.json</code> и <code>en.json</code>.</li>
          <li>Проверить 360–430 px, затем <code>pnpm build:mockup</code> и скопировать оба файла в <code>mockup/</code>.</li>
        </ol>
      </Section>
      <footer className="ds-foot" style={{ "--c": "50px" } as CSSProperties}>Evercoin · система дизайна · источник правды — код приложения</footer>
    </div>
  );
}
