// Помощник: кнопка в центре меню начинает запись, второе нажатие
// останавливает ее и отправляет текстом. Помощник сразу записывает
// операцию и отвечает в чате «ключ: значение», «Изменить» открывает ее.
// Если данных не хватает — спрашивает. В приложении переписка хранится
// в аккаунте: старая догружается страницами, поиск и период — на сервере.
// В демо — в браузере.
// С учетом на сервере фразу разбирает ИИ-агент на сервере (props.server):
// ищет и считает, меняет учет с «Отменить», удаление и правку пачкой —
// после «Подтвердить». В демо и макете — простые правила разбора.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowUp,
  CalendarDays,
  Check,
  CircleAlert,
  CircleHelp,
  Download,
  KeyRound,
  MessageSquareText,
  Mic,
  Pencil,
  Search,
  Undo2,
  X,
} from "lucide-react";
import { ApiError, type AssistantAnswer } from "./api";
import {
  accountBalance,
  accountTypeOf,
  dateLabel,
  currencyOf,
  entriesBetween,
  entriesIn,
  itemTotal,
  money,
  monthName,
  newId,
  today,
  totalBalance,
  totals,
  type ChatAction,
  type ChatCard,
  type ChatDraft,
  type ChatFact,
  type ChatMessage,
  type ChatOption,
  type Entry,
  type FinanceItem,
  type FinanceState,
} from "./data";
import { dayMonth } from "./OperationSheets";
import { PeriodSheet, type SheetKind } from "./PeriodPlate";
import { NO_SEARCH, clockOf, searchLocal, searching, type ChatSearch } from "./chat";
import { capital, monthRange, rangeLabel, shiftDays, spanFor, spanRange, type Span } from "./period";
import { QUESTION, complete, findItems, live, normalize, parse } from "./phrases";
import "./assistant.css";
import { CardBody, CardFoot, cardAfter, cardFor, type CardAct } from "./AssistantCard";
import { language, t } from "./i18n";
import { BottomSheet } from "./ui";
import { scrollScreen } from "./zoom";

type Action = "connect" | "add" | "manual";
type Reply = Pick<ChatMessage, "title" | "text" | "facts" | "entryId" | "ask" | "card">;

// Распознавание речи браузера: Chrome и Safari, нужен доступ к микрофону.
interface SpeechEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
// Если браузер не распознает речь, отправляется пример — с подсказкой.
const demoPhrase = () => t("assistant.demoPhrase");

// Месяц в вопросе: «в ноябре», «за март». Май — отдельно, чтобы
// «маме» и «магазин» не стали маем.
// Демо понимает и английские фразы: язык переписки может смениться.
const MONTH_PATTERNS = [
  /январ|january|\bjan\b/,
  /феврал|february|\bfeb\b/,
  /(^|[^а-я])март|march|\bmar\b/,
  /апрел|april|\bapr\b/,
  /(^|[^а-я])ма[йяе](?![а-я])|\bin may\b/,
  /июн|june|\bjun\b/,
  /июл|july|\bjul\b/,
  /август|august|\baug\b/,
  /сентябр|september|\bsep\b/,
  /октябр|october|\boct\b/,
  /ноябр|november|\bnov\b/,
  /декабр|december|\bdec\b/,
];
// Варианты ответа на уточнение: статьи или счета, которыми пользуются
// чаще, до шести, и «Другое…»
function choices(state: FinanceState, kind: "income" | "account" | "expense"): ChatOption[] {
  const live = state.items.filter((item) => item.kind === kind && !item.archived);
  const used = (id: string) => state.entries.filter((entry) => entry.sourceId === id || entry.targetId === id).length;
  const top = [...live].sort((a, b) => used(b.id) - used(a.id)).slice(0, 6);
  return [
    ...top.map((item) => ({ label: item.name, item: item.id })),
    ...(live.length > top.length ? [{ label: t("assistant.card.other") }] : []),
  ];
}

// Чего не хватает — спрашиваем, хватает всего — записываем.
function respond(
  draft: ChatDraft,
  state: FinanceState,
): { reply: Reply; entry?: Entry } {
  const sum = draft.amount ? money(draft.amount) : "";
  const ask = (text: string, kind?: "income" | "account" | "expense") => {
    const options = kind ? choices(state, kind) : [];
    return { reply: { text, ask: draft, card: { status: "ask" as const, ...(options.length ? { options } : {}) } } };
  };
  if (!draft.amount)
    return ask(
      draft.kind === "income"
        ? t("assistant.askIncome")
        : draft.kind === "transfer"
          ? t("assistant.askTransfer")
          : t("assistant.askExpense"),
    );
  if (draft.kind === "expense" && !draft.targetId)
    return ask(t("assistant.askCategory", { sum }), "expense");
  if (draft.kind === "income" && !draft.sourceId) return ask(t("assistant.askSource"), "income");
  if (!draft.sourceId)
    return ask(
      draft.kind === "transfer"
        ? t("assistant.askFromTransfer", { sum })
        : t("assistant.askFrom", { sum }),
      "account",
    );
  if (!draft.targetId)
    return ask(
      draft.kind === "transfer"
        ? t("assistant.askToTransfer", { sum })
        : t("assistant.askTo", { sum }),
      "account",
    );
  const name = (id: string) =>
    state.items.find((item) => item.id === id)?.name || "";
  const entry: Entry = {
    id: newId(),
    sourceId: draft.sourceId,
    targetId: draft.targetId,
    amount: draft.amount,
    date: draft.date,
    note: "",
    tags: [],
    repeat: null,
    origin: "assistant",
  };
  const date: ChatFact = [t("fact.date"), dateLabel(draft.date)];
  const facts: ChatFact[] =
    draft.kind === "income"
      ? [
          [t("fact.amount"), "+" + sum, "plus"],
          [t("fact.income"), name(draft.sourceId)],
          [t("fact.toAccount"), name(draft.targetId)],
          date,
        ]
      : draft.kind === "transfer"
        ? [
            [t("fact.amount"), sum],
            [t("fact.fromAccount"), name(draft.sourceId)],
            [t("fact.toAccount"), name(draft.targetId)],
            date,
          ]
        : [
            [t("fact.amount"), "−" + sum, "minus"],
            [t("fact.expense"), name(draft.targetId)],
            [t("fact.fromAccount"), name(draft.sourceId)],
            date,
          ];
  const title = t(`assistant.recorded.${draft.kind}`);
  return { reply: { title, facts, entryId: entry.id, card: { status: "recorded", op: entry.id } }, entry };
}

// Вопрос о деньгах: за месяц из вопроса или за текущий.
function answer(text: string, state: FinanceState): Reply {
  const lower = normalize(text);
  if (/баланс|остат|осталось на|на счете|на карте|balance|left on|on (the |my )?card/.test(lower)) {
    const account = findItems(live(state, "account"), lower)[0];
    const main = state.preferences.currency;
    // Строка счета, как у помощника на сервере: тип, ставка, остаток
    const row = (item: FinanceItem) => {
      const balance = accountBalance(item, state.entries);
      const type = accountTypeOf(item);
      const rate = item.interest?.rate ? `${(item.interest.rate / 100).toLocaleString(language() === "en" ? "en-GB" : "ru-RU")}%` : "";
      return {
        item: item.id,
        name: item.name,
        sub: [t(`assistant.card.types.${type}`), rate, currencyOf(item) !== main ? currencyOf(item) : ""].filter(Boolean).join(" · "),
        sum: `${balance < 0 ? "−" : ""}${money(Math.abs(balance), currencyOf(item))}`,
        ...(balance < 0 ? { tone: "minus" as const } : {}),
      };
    };
    if (account) {
      const balance = accountBalance(account, state.entries);
      const value = `${balance < 0 ? "−" : ""}${money(Math.abs(balance), currencyOf(account))}`;
      return {
        title: `${account.name}: ${value}`,
        card: { total: { label: t("assistant.card.balanceOf", { name: account.name }), value }, rows: [row(account)] },
      };
    }
    const accounts = live(state, "account").sort((a, b) => accountBalance(b, state.entries) - accountBalance(a, state.entries));
    const own = accounts.filter((item) => currencyOf(item) === main);
    const others = accounts.filter((item) => currencyOf(item) !== main);
    const total = totalBalance(state);
    const value = `${total < 0 ? "−" : ""}${money(Math.abs(total), main)}`;
    return {
      title: `${t("assistant.card.balanceToday")}: ${value}`,
      card: {
        total: { label: t("assistant.card.balanceToday"), value, ...(total < 0 ? { tone: "minus" as const } : {}) },
        rows: own.map(row),
        ...(others.length ? { rest: t("plate.other", { text: others.map((item) => `${row(item).sum} · ${item.name}`).join("; ") }) } : {}),
      },
    };
  }
  const found = MONTH_PATTERNS.findIndex((pattern) => pattern.test(lower));
  const index = found >= 0 ? found : Number(today.slice(5, 7)) - 1;
  const year = Number(today.slice(0, 4)) - (index + 1 > Number(today.slice(5, 7)) ? 1 : 0);
  const month = `${year}-${String(index + 1).padStart(2, "0")}`;
  const range = monthRange(month);
  const entries = entriesIn(state, entriesBetween(state.entries, range));
  const stats = { from: range[0], to: range[1] };
  // На что ушло больше всего — список с долями, как в статистике
  if (/больше всего|на что (ушло|ушли|потратил)|куда ушл|топ|most|biggest|\btop\b/.test(lower)) {
    const sums = state.items
      .filter((entry) => entry.kind === "expense")
      .map((entry) => ({ item: entry, amount: itemTotal(entry.id, entries) }))
      .filter((row) => row.amount > 0)
      .sort((a, b) => b.amount - a.amount);
    const total = sums.reduce((value, row) => value + row.amount, 0);
    if (sums.length > 1 && total) {
      const rest = sums.slice(5);
      const first = sums[0]!;
      return {
        text: t("assistant.card.rankSay", { name: first.item.name, percent: Math.round((first.amount / total) * 100) }),
        card: {
          rank: {
            label: t("assistant.card.rankLabel", { month: monthName(month) }),
            total: money(total),
            rows: sums.slice(0, 5).map((row) => ({ item: row.item.id, name: row.item.name, sum: money(row.amount), share: row.amount / total })),
            ...(rest.length
              ? { rest: t("assistant.card.rankRest", { count: rest.length, sum: money(rest.reduce((value, row) => value + row.amount, 0)) }) }
              : {}),
          },
          stats: { ...stats, kind: "expense" },
        },
      };
    }
  }
  const item = findItems(
    state.items.filter((entry) => entry.kind !== "account" && !entry.archived),
    lower,
  )[0];
  if (item) {
    const own = entries.filter((entry) => (item.kind === "income" ? entry.sourceId : entry.targetId) === item.id);
    const spent = item.kind === "income" ? own.reduce((total, entry) => total + entry.amount, 0) : itemTotal(item.id, entries);
    const label = `${item.name} · ${monthName(month)}`;
    // Шаблон «Итог по статье»: сумма крупно, число операций, план полосой
    return {
      title: `${label}: ${money(spent)}`,
      card: {
        total: { label, value: money(spent) },
        note: [t("assistant.card.ops", { count: own.length }), ...(item.budget ? [t("assistant.card.plan", { sum: money(item.budget) })] : [])].join(" · "),
        ...(item.budget ? { bar: { item: item.id, month } } : {}),
        stats: { ...stats, kind: item.kind === "income" ? "income" : "expense" },
      },
    };
  }
  // Итог за период — четыре суммы, как на плашке
  const { income, expense } = totals(state, entries);
  const net = income - expense;
  const balance = totalBalance(state, range[1]);
  const title = capital(`${monthName(month)} ${year}`);
  return {
    title,
    card: {
      title,
      plate: [
        { label: t("plate.balance"), value: `${balance < 0 ? "−" : ""}${money(Math.abs(balance))}`, ...(balance < 0 ? { tone: "minus" as const } : {}) },
        { label: t("plate.income"), value: "+" + money(income), tone: "plus" },
        { label: t("plate.expense"), value: "−" + money(expense), tone: "minus" },
        { label: t("plate.total"), value: (net < 0 ? "−" : "+") + money(Math.abs(net)), tone: net < 0 ? "minus" : "plus" },
      ],
      stats,
    },
  };
}

// Ответ на сообщение: продолжение уточнения, вопрос или новая операция.
function reply(state: FinanceState, text: string): { reply: Reply; entry?: Entry } {
  const lower = normalize(text);
  const previous = [...state.chat].reverse().find((msg) => msg.who === "bot");
  if (previous?.ask) {
    const next = complete(previous.ask, text, state);
    if (JSON.stringify(next) !== JSON.stringify(previous.ask))
      return respond(next, state);
  }
  if (QUESTION.test(lower)) return { reply: answer(text, state) };
  const draft = parse(text, state);
  if (!draft.amount && !draft.sourceId && !draft.targetId)
    return {
      reply: {
        text: t("assistant.notUnderstood"),
      },
    };
  return respond(draft, state);
}

const clock = () => clockOf(new Date());
// Дата, время и момент нового сообщения: по моменту переписка
// складывается с разных устройств
function stamp(): Pick<ChatMessage, "date" | "time" | "at"> {
  const now = new Date();
  return { date: today, time: clockOf(now), at: now.toISOString() };
}
const duration = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
const dayName = (date: string) =>
  date === today ? t("composer.today") : date === shiftDays(today, -1) ? t("composer.yesterday") : dayMonth(date);

// Высоты столбиков волны записи.
const WAVE = [
  6, 10, 16, 22, 14, 8, 18, 26, 20, 12, 7, 14, 24, 28, 18, 10, 6, 12, 20, 16, 9,
  5, 11, 19, 24, 15, 8,
];

// Демо: ИИ недоступен — нет ключа или кончился лимит на ключах
// администратора. Помощник сразу говорит, что можно сделать.
interface Alert {
  kind: "key" | "limit";
  title: string;
  text: string;
  actions: Action[];
}
const alerts = (): Record<"nokey" | "limit", Alert> => ({
  nokey: {
    kind: "key",
    title: t("app.needAiTitle"),
    text: t("assistant.demoNoKey"),
    actions: ["connect", "add"],
  },
  limit: {
    kind: "limit",
    title: t("assistant.demoLimitTitle"),
    text: t("assistant.demoLimitText"),
    actions: ["manual", "connect"],
  },
});

function Bubble({
  msg,
  state,
  busy,
  onEdit,
  onEditItem,
  onAct,
  onOption,
  onFeed,
  onStats,
  fileUrl,
}: {
  msg: ChatMessage;
  state: FinanceState;
  busy: boolean;
  onEdit: (entryId: string) => void;
  onEditItem?: (itemId: string) => void;
  // Кнопки агента: «Подтвердить», «Отмена», «Отменить»
  onAct?: (msg: ChatMessage, what: CardAct, choices?: Record<string, string>) => void;
  onOption: (option: ChatOption) => void;
  onFeed?: (msg: ChatMessage) => void;
  onStats?: (stats: NonNullable<ChatCard["stats"]>) => void;
  fileUrl?: (actionId: string) => string;
}) {
  if (msg.who === "me")
    return (
      <div className="as-me">
        <p>{msg.text}</p>
        <span className="as-meta">
          {msg.voice && (
            <>
              <Mic aria-label={t("assistant.byVoice")} />
              {msg.voice} ·
            </>
          )}{" "}
          {msg.time}
        </span>
      </div>
    );
  // SMS банка из импорта: под ней ответ помощника
  if (msg.who === "sms")
    return (
      <div className="as-sms">
        <p className="as-sms-from">
          <MessageSquareText aria-hidden="true" />
          {msg.sender ? t("sms.from", { sender: msg.sender }) : "SMS"}
        </p>
        <p className="as-sms-text">{msg.text}</p>
        <span className="as-meta">{msg.time}</span>
      </div>
    );
  const action = msg.action;
  const open = action && !action.state;
  const card = cardFor(msg, state);
  if (card)
    return (
      <div className={`as-bot as-card ${open && action.kind === "confirm" ? "is-wait" : ""}`}>
        <CardBody
          msg={msg}
          card={card}
          state={state}
          open={Boolean(open && action.kind === "confirm")}
          busy={busy}
          onEdit={onEdit}
          onAct={onAct}
          onOption={onOption}
          onFeed={onFeed}
          onStats={onStats}
        />
        {msg.rows && <FoundRows msg={msg} onEdit={onEdit} />}
        <CardFoot msg={msg} card={card} state={state} onEdit={onEdit} onEditItem={onEditItem} onAct={onAct} />
      </div>
    );
  return (
    <div className={`as-bot ${msg.facts || msg.rows ? "has-facts" : ""} ${action?.kind === "confirm" ? "is-confirm" : ""}`}>
      {msg.title && (
        <p className="as-bot-title">
          {(msg.entryId || action?.kind === "undo") && (
            <span className="as-ok" aria-hidden="true">
              <Check />
            </span>
          )}
          {msg.title}
        </p>
      )}
      {msg.text && <p className="as-bot-text">{msg.text}</p>}
      {msg.facts && (
        <dl className="as-facts">
          {msg.facts.map(([key, value, tone]) => (
            <div key={key}>
              <dt>{key}:</dt>
              <dd className={tone ? "is-" + tone : ""}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {msg.rows && <FoundRows msg={msg} onEdit={onEdit} />}
      {open && action.kind === "confirm" && onAct && (
        <div className="as-actions">
          <button type="button" className="as-act is-main" onClick={() => onAct(msg, "confirm")}>
            {t("assistant.confirm")}
          </button>
          <button type="button" className="as-act" onClick={() => onAct(msg, "cancel")}>
            {t("common.cancel")}
          </button>
        </div>
      )}
      {action?.kind === "file" && fileUrl && (
        <div className="as-actions">
          <a className="as-act is-main" href={fileUrl(action.id)} download>
            <Download aria-hidden="true" />
            {t("assistant.download")}
          </a>
        </div>
      )}
      {action?.kind === "confirm" && action.state && (
        <p className="as-act-state">{t(action.state === "cancelled" ? "assistant.stateCancelled" : "assistant.stateConfirmed")}</p>
      )}
      <div className={`as-bot-foot ${msg.entryId || (open && action.kind === "undo") ? "has-edit" : ""}`}>
        {msg.entryId && action?.state !== "undone" && (
          <button
            type="button"
            className="as-edit"
            onClick={() => onEdit(msg.entryId!)}
          >
            <Pencil aria-hidden="true" />
            {t("assistant.edit")}
          </button>
        )}
        {open && action.kind === "undo" && onAct && (
          <button type="button" className="as-edit as-undo" onClick={() => onAct(msg, "undo")}>
            <Undo2 aria-hidden="true" />
            {t("assistant.undo")}
          </button>
        )}
        {action?.state === "undone" && <span className="as-act-state">{t("assistant.stateUndone")}</span>}
        <span className="as-time">{msg.time}</span>
      </div>
    </div>
  );
}

// Найденные операции списком: нажатие открывает операцию
function FoundRows({ msg, onEdit }: { msg: ChatMessage; onEdit: (entryId: string) => void }) {
  return (
    <ul className="as-rows">
      {(msg.rows ?? []).map((row) => (
        <li key={row.id}>
          <button type="button" onClick={() => onEdit(row.id)}>
            <span className="as-row-main">
              <b>{row.title}</b>
              <small>
                {dayMonth(row.date)}
                {row.sub ? ` · ${row.sub}` : ""}
              </small>
            </span>
            <span className={`as-row-sum ${row.tone ? "is-" + row.tone : ""}`}>{row.amount}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// Ответ агента — сообщение в переписке с кнопками
function fromAnswer(answer: AssistantAnswer): ChatMessage {
  const action: ChatAction | undefined = !answer.actionId
    ? undefined
    : answer.kind === "confirm"
      ? { id: answer.actionId, kind: "confirm" }
      : answer.kind === "file"
        ? { id: answer.actionId, kind: "file" }
        : answer.undo
          ? { id: answer.actionId, kind: "undo" }
          : { id: answer.actionId, kind: "list" };
  return {
    id: newId(),
    who: "bot",
    ...stamp(),
    ...(answer.title ? { title: answer.title } : {}),
    ...(answer.text ? { text: answer.text } : {}),
    ...(answer.facts?.length ? { facts: answer.facts } : {}),
    ...(answer.operationId ? { entryId: answer.operationId } : {}),
    ...(action ? { action } : {}),
    ...(answer.rows?.length ? { rows: answer.rows } : {}),
    ...(answer.card ? { card: answer.card } : {}),
  };
}

// Что умеет помощник: примеры по группам, нажатие подставляет фразу в поле
const SKILL_GROUPS = ["record", "ask", "items", "bulk", "repeat", "export"] as const;

function SkillsSheet({
  server,
  onPick,
  onClose,
}: {
  server: boolean;
  onPick: (text: string) => void;
  onClose: () => void;
}) {
  // В демо работают только запись и вопросы о суммах
  const groups = server ? SKILL_GROUPS : (["record", "askDemo"] as const);
  return (
    <BottomSheet title={t("assistant.skills.title")} className="as-skills" onClose={onClose}>
      <div className="as-skills-list" data-scroll>
        {groups.map((group) => (
          <section key={group}>
            <h3>{t(`assistant.skills.${group}`)}</h3>
            {([1, 2, 3] as const).map((number, index) => {
              const example = t(`assistant.skills.${group}${number}`);
              return (
                <button type="button" key={index} onClick={() => onPick(example)}>
                  «{example}»
                </button>
              );
            })}
          </section>
        ))}
        <p className="as-skills-note">{t(server ? "assistant.skills.never" : "assistant.skills.demo")}</p>
      </div>
    </BottomSheet>
  );
}

// Переписка для ИИ: что писал человек и что ответил помощник
type History = { role: "user" | "assistant"; text: string }[];

// Ответ бота одной строкой: «Записал расход. Сумма: −5 000 ₽; Расход: Продукты»
function asText(msg: ChatMessage): string {
  if (msg.who === "sms") return t("sms.quote", { sender: msg.sender || "SMS", text: msg.text ?? "" }).slice(0, 600);
  const facts = (msg.facts ?? []).map(([key, value]) => `${key}: ${value}`).join("; ");
  const card = msg.card;
  const rank = card?.rank ? `${card.rank.label}: ${card.rank.total}; ${card.rank.rows.map((row) => `${row.name}: ${row.sum}`).join("; ")}` : "";
  const options = card?.options?.length ? card.options.map((option) => option.label).join(" / ") : "";
  // Шаблон ответа: итог, плашка и строки — чтобы ИИ понял «а в ноябре?»
  const total = card?.total ? `${card.total.label}: ${card.total.value}` : "";
  const plate = card?.plate?.length ? card.plate.map((cell) => `${cell.label}: ${cell.value}`).join("; ") : "";
  const rows = card?.rows?.length && !card.status ? card.rows.slice(0, 5).map((row) => `${row.name}${row.sum ? `: ${row.sum}` : ""}`).join("; ") : "";
  return [card?.title && card.title !== msg.title ? card.title : "", msg.title, total, plate, rows, msg.text, facts, rank, options]
    .filter(Boolean)
    .join(". ")
    .slice(0, 600);
}

export interface AssistantServer {
  ask: (text: string, history: History) => Promise<AssistantAnswer>;
  // Переписка в аккаунте: страница раньше before или поиск
  page: (search: ChatSearch, before?: ChatMessage) => Promise<{ messages: ChatMessage[]; more: boolean }>;
  // Чат открыт: новые SMS и ответы с сервера
  poll: () => void;
  // Кнопки под ответом агента и файл выгрузки
  act: (actionId: string, what: CardAct, choices?: Record<string, string>) => Promise<AssistantAnswer>;
  // «Показать в ленте»: операции из карточки
  operations: (actionId: string) => Promise<string[]>;
  fileUrl: (actionId: string) => string;
  // Агент изменил учет: подтянуть с сервера; settings — и настройки
  onChanged: (settings: boolean) => Promise<void>;
  // Голос распознает сервер (есть ключ ChatGPT), иначе — браузер
  voice: boolean;
  transcribe: (audio: Blob, seconds: number) => Promise<string>;
  // Нет ключа или лимит: true — ошибку показали карточкой
  onBlocked: (error: unknown) => boolean;
  // Карточка вместо демо-текста: свой для администратора, участника и лимита
  alert?: Alert;
}

// Формат записи, который понимает браузер: Safari — mp4, Chrome и Firefox — webm
function recorderType(): string {
  const Recorder = (window as Window & { MediaRecorder?: typeof MediaRecorder }).MediaRecorder;
  if (!Recorder) return "";
  return ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"].find((type) => Recorder.isTypeSupported(type)) ?? "";
}

interface Props {
  // Учет на сервере: фразы разбирает ИИ
  server?: AssistantServer;
  state: FinanceState;
  recording: boolean;
  // Растет при каждом втором нажатии на кнопку в меню: запись уходит.
  voiceSent: number;
  // Демо: ИИ недоступен — нет ключа или кончился лимит.
  blocked: "" | "nokey" | "limit";
  onChange: (change: (state: FinanceState) => FinanceState) => void;
  onCancel: () => void;
  onEdit: (entryId: string) => void;
  // Карточка нового счета или статьи
  onEditItem?: (itemId: string) => void;
  onConnect: () => void;
  onUseAdd: () => void;
  onManual: () => void;
  // «Показать в ленте» и «Открыть статистику» из карточки
  onShowFeed: (ids: string[]) => void;
  onOpenStats: (stats: NonNullable<ChatCard["stats"]>) => void;
  notify: (message: string) => void;
}

export default function Assistant({
  server,
  state,
  recording,
  voiceSent,
  blocked,
  onChange,
  onCancel,
  onEdit,
  onEditItem,
  onConnect,
  onUseAdd,
  onManual,
  onShowFeed,
  onOpenStats,
  notify,
}: Props) {
  const [text, setText] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [openedAt] = useState(clock);
  const [skills, setSkills] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const recognition = useRef<Recognition | null>(null);
  const heard = useRef("");
  const failed = useRef(false);
  const elapsed = useRef(0);
  const first = useRef(true);
  // Запись звука для распознавания на сервере
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  // props.server создается заново при каждой отрисовке App: в эффектах — ссылка
  const serverRef = useRef(server);
  serverRef.current = server;
  const hasServer = Boolean(server);
  // Поиск по переписке: строка, вид сообщений, свой период
  const [search, setSearch] = useState<ChatSearch>(NO_SEARCH);
  const [findOpen, setFindOpen] = useState(false);
  const [periodSheet, setPeriodSheet] = useState<SheetKind>("none");
  const finding = searching(search);
  // Найденное на сервере; null — ищется
  const [found, setFound] = useState<{ messages: ChatMessage[]; more: boolean } | null>(null);
  // Переписка раньше той, что помнит устройство, — страницами с сервера
  const [older, setOlder] = useState<ChatMessage[]>([]);
  const [olderMore, setOlderMore] = useState(hasServer);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const earlierRef = useRef<HTMLButtonElement>(null);
  // Расстояние от низа до прокрутки до догрузки: после нее экран стоит на месте
  const keepFromEnd = useRef<number | null>(null);

  function stopStream() {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  }

  // ИИ на сервере: ответ приходит, когда операция уже записана
  async function sendToServer(api: AssistantServer, message: string) {
    const history: History = state.chat.slice(-8).map((msg) =>
      msg.who === "me" ? { role: "user", text: (msg.text ?? "").slice(0, 600) } : { role: "assistant", text: asText(msg) },
    );
    try {
      const answer = await api.ask(message, history);
      if (answer.undo || answer.operationId) await api.onChanged(Boolean(answer.settings)).catch(() => undefined);
      onChange((current) => ({ ...current, chat: [...current.chat, fromAnswer(answer)] }));
    } catch (error) {
      if (!api.onBlocked(error))
        onChange((current) => ({
          ...current,
          chat: [
            ...current.chat,
            {
              id: newId(),
              who: "bot",
              ...stamp(),
              text: error instanceof Error ? error.message : t("common.tryAgain"),
            },
          ],
        }));
    } finally {
      setWaiting(false);
    }
  }

  // «Подтвердить», «Отмена» и «Отменить»: кнопки гаснут сразу. Карточка
  // с блоками меняет статус на месте, прежняя — ответ новым сообщением
  const acting = useRef(false);
  const [busy, setBusy] = useState(false);
  async function act(msg: ChatMessage, what: CardAct, choices?: Record<string, string>) {
    if (!server || !msg.action || acting.current) return;
    acting.current = true;
    setBusy(true);
    const pressed: ChatAction["state"] = what === "confirm" ? "done" : what === "cancel" ? "cancelled" : "undone";
    const card = cardFor(msg, state);
    // Запись до «Отменить»: итог карточки — статья и сумма
    const entry = card?.op ? state.entries.find((item) => item.id === card.op) : undefined;
    const before = entry ? { title: msg.title ?? "", sum: msg.facts?.[0]?.[1] ?? money(entry.amount) } : undefined;
    const mark = (list: FinanceState) => ({
      ...list,
      chat: list.chat.map((item) => (item.id === msg.id && item.action ? { ...item, action: { ...item.action, state: pressed } } : item)),
    });
    // С блоками «Подтвердить» ждет ответа: карточка меняется, когда сделано
    if (!card || what !== "confirm") onChange(mark);
    setWaiting(what !== "cancel" && !card);
    try {
      const answer = await server.act(msg.action.id, what, choices);
      if (what !== "cancel") await server.onChanged(Boolean(answer.settings)).catch(() => undefined);
      if (card && answer.card) {
        const next = cardAfter(card, what, answer.card, before);
        const done = what === "confirm" && answer.kind === "done";
        onChange((list) => ({
          ...list,
          chat: list.chat.map((item) =>
            item.id !== msg.id
              ? item
              : {
                  ...item,
                  card: next,
                  ...(done && answer.title ? { title: answer.title } : {}),
                  ...(done && answer.facts?.length ? { facts: answer.facts } : {}),
                  ...(done && answer.operationId ? { entryId: answer.operationId } : {}),
                  action:
                    done && answer.actionId && answer.undo
                      ? { id: answer.actionId, kind: "undo" as const }
                      : { ...msg.action!, state: what === "confirm" ? "cancelled" : pressed },
                },
          ),
        }));
      } else onChange((list) => ({ ...mark(list), chat: [...mark(list).chat, fromAnswer(answer)] }));
    } catch (error) {
      // Не получилось — кнопки возвращаются
      onChange((list) => ({
        ...list,
        chat: list.chat.map((item) => (item.id === msg.id && item.action ? { ...item, action: { id: item.action.id, kind: item.action.kind } } : item)),
      }));
      notify(error instanceof Error ? error.message : t("common.tryAgain"));
    } finally {
      acting.current = false;
      setBusy(false);
      setWaiting(false);
    }
  }

  // Вариант ответа: нажатие отправляет, «…» в конце — подставляет в поле
  function pickOption(option: ChatOption) {
    if (option.label.endsWith("…")) {
      setText(option.label === t("assistant.card.other") ? "" : option.label.slice(0, -1).trimEnd() + " ");
      field.current?.focus();
      return;
    }
    send(option.label);
  }

  // «Показать в ленте»: операции карточки — с сервера по действию
  async function showFeed(msg: ChatMessage) {
    if (!server || !msg.action) return;
    try {
      onShowFeed(await server.operations(msg.action.id));
    } catch {
      notify(t("assistant.card.feedFailed"));
    }
  }

  function send(raw: string, voice?: string) {
    const message = raw.trim();
    if (!message) return;
    const mine: ChatMessage = {
      id: newId(),
      who: "me",
      ...stamp(),
      text: message,
      ...(voice ? { voice } : {}),
    };
    onChange((current) => ({ ...current, chat: [...current.chat, mine] }));
    setWaiting(true);
    if (server) {
      void sendToServer(server, message);
      return;
    }
    // Демо: ответ приходит через секунду, операция уже записана.
    window.setTimeout(() => {
      onChange((current) => {
        const result = reply(current, message);
        return {
          ...current,
          entries: result.entry ? [result.entry, ...current.entries] : current.entries,
          chat: [
            ...current.chat,
            { ...result.reply, id: newId(), who: "bot", ...stamp() },
          ],
        };
      });
      setWaiting(false);
    }, 900);
  }

  // Чат открыт: новые SMS и ответы с сервера — сразу и раз в 10 секунд
  useEffect(() => {
    if (!hasServer) return;
    serverRef.current?.poll();
    const timer = window.setInterval(() => serverRef.current?.poll(), 10_000);
    return () => window.clearInterval(timer);
  }, [hasServer]);

  // Поиск в приложении — на сервере, через 0,3 с после ввода
  useEffect(() => {
    setFound(null);
    if (!finding || !hasServer) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      serverRef.current
        ?.page(search)
        .then((page) => !stale && setFound(page))
        .catch(() => {
          if (stale) return;
          setFound({ messages: [], more: false });
          notify(t("assistant.find.failed"));
        });
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
    // notify и page не меняют поиск
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, finding, hasServer]);

  // Началась запись — поиск закрывается: видно поле записи и ответ
  useEffect(() => {
    if (!recording) return;
    setSearch(NO_SEARCH);
    setFindOpen(false);
  }, [recording]);

  // Escape закрывает панель поиска, а не экран
  useEffect(() => {
    if (!findOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setFindOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [findOpen]);

  // Раньше: следующая страница переписки или найденного
  const loadingRef = useRef(false);
  async function loadEarlier() {
    const api = serverRef.current;
    if (!api || loadingRef.current) return;
    const list = finding ? (found?.messages ?? []) : shownChat;
    const root = document.getElementById("root");
    loadingRef.current = true;
    setLoadingEarlier(true);
    try {
      const page = await api.page(finding ? search : NO_SEARCH, list[0]);
      keepFromEnd.current = root ? root.scrollHeight - root.scrollTop : null;
      if (finding) {
        const have = new Set(list.map((msg) => msg.id));
        setFound({ messages: [...page.messages.filter((msg) => !have.has(msg.id)), ...list], more: page.more });
      } else {
        const have = new Set([...older, ...state.chat].map((msg) => msg.id));
        setOlder([...page.messages.filter((msg) => !have.has(msg.id)), ...older]);
        setOlderMore(page.more);
      }
    } catch {
      notify(t("assistant.find.failed"));
    } finally {
      loadingRef.current = false;
      setLoadingEarlier(false);
    }
  }
  const loadEarlierRef = useRef(loadEarlier);
  loadEarlierRef.current = loadEarlier;

  // Догрузили раньше — экран остается на том же сообщении
  useLayoutEffect(() => {
    const root = document.getElementById("root");
    if (keepFromEnd.current === null || !root) return;
    root.scrollTop = root.scrollHeight - keepFromEnd.current;
    keepFromEnd.current = null;
  }, [older, found]);

  // Долистали до верха — следующая страница сама. Сразу после открытия
  // не срабатывает: экран еще не прокручен к последнему сообщению
  const canEarlier = hasServer && (finding ? Boolean(found?.more) : olderMore);
  useEffect(() => {
    const node = earlierRef.current;
    if (!canEarlier || !node || typeof IntersectionObserver === "undefined") return;
    let armed = false;
    const arm = window.setTimeout(() => (armed = true), 800);
    const observer = new IntersectionObserver(
      (items) => {
        if (armed && items.some((item) => item.isIntersecting)) void loadEarlierRef.current();
      },
      { root: document.getElementById("root"), rootMargin: "300px 0px 0px 0px" },
    );
    observer.observe(node);
    return () => {
      window.clearTimeout(arm);
      observer.disconnect();
    };
  }, [canEarlier, finding]);

  // Запись: таймер и распознавание речи, если браузер умеет.
  useEffect(() => {
    if (!recording) return;
    setSeconds(0);
    elapsed.current = 0;
    heard.current = "";
    failed.current = false;
    chunks.current = [];
    const timer = setInterval(() => {
      elapsed.current += 1;
      setSeconds(elapsed.current);
    }, 1000);
    const type = server?.voice ? recorderType() : "";
    if (type && navigator.mediaDevices?.getUserMedia) {
      let cancelled = false;
      navigator.mediaDevices
        .getUserMedia({ audio: true })
        .then((media) => {
          if (cancelled) return media.getTracks().forEach((track) => track.stop());
          stream.current = media;
          const rec = new MediaRecorder(media, { mimeType: type });
          rec.ondataavailable = (event) => {
            if (event.data.size) chunks.current.push(event.data);
          };
          rec.start();
          recorder.current = rec;
        })
        .catch(() => {
          failed.current = true;
          notify(t("assistant.noMic"));
        });
      return () => {
        cancelled = true;
        clearInterval(timer);
      };
    }
    const speech = window as SpeechWindow;
    const Speech = speech.SpeechRecognition || speech.webkitSpeechRecognition;
    if (Speech)
      try {
        const listener = new Speech();
        listener.lang = language() === "en" ? "en-GB" : "ru-RU";
        listener.continuous = true;
        listener.interimResults = false;
        listener.onresult = (event) => {
          heard.current = Array.from(event.results)
            .map((result) => result[0]?.transcript || "")
            .join(" ")
            .trim();
        };
        listener.onerror = () => {
          failed.current = true;
        };
        listener.start();
        recognition.current = listener;
      } catch {
        failed.current = true;
      }
    else failed.current = true;
    return () => clearInterval(timer);
  }, [recording]);

  // Второе нажатие на кнопку в меню: запись уходит текстом.
  useEffect(() => {
    if (!voiceSent) return;
    const voice = duration(Math.max(1, elapsed.current));
    const rec = recorder.current;
    if (rec && server) {
      recorder.current = null;
      const api = server;
      const seconds = Math.max(1, elapsed.current);
      rec.onstop = () => {
        stopStream();
        const audio = new Blob(chunks.current, { type: rec.mimeType.split(";")[0] });
        chunks.current = [];
        if (audio.size < 500) return notify(t("assistant.notHeard"));
        setWaiting(true);
        api
          .transcribe(audio, seconds)
          .then((text) => {
            setWaiting(false);
            if (text.trim()) send(text, voice);
            else notify(t("assistant.notHeard"));
          })
          .catch((error: unknown) => {
            setWaiting(false);
            if (!api.onBlocked(error)) notify(error instanceof ApiError ? error.message : t("assistant.voiceFailed"));
          });
      };
      rec.stop();
      return;
    }
    const listener = recognition.current;
    recognition.current = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (heard.current) send(heard.current, voice);
      else if (failed.current && server)
        notify(t("assistant.noSpeech"));
      else if (failed.current) {
        notify(t("assistant.sentSample"));
        send(demoPhrase(), voice);
      } else notify(t("assistant.notHeard"));
    };
    if (listener) {
      listener.onend = finish;
      listener.stop();
      window.setTimeout(finish, 1500);
    } else finish();
  }, [voiceSent]);

  // Уход с экрана останавливает запись.
  useEffect(
    () => () => {
      recognition.current?.abort();
      recognition.current = null;
      if (recorder.current) {
        recorder.current.onstop = null;
        recorder.current.stop();
        recorder.current = null;
      }
      stopStream();
    },
    [],
  );

  // Новое сообщение — чат листается вниз, к нему.
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const toEnd = () => scrollScreen("end", !first.current && !reduced);
    toEnd();
    if (first.current) document.fonts?.ready.then(toEnd);
    first.current = false;
  }, [state.chat.length, waiting, recording]);
  // Новый поиск и его конец — внизу найденного, как в чате
  useEffect(() => {
    if (keepFromEnd.current === null) scrollScreen("end");
  }, [search, found === null]);

  // Переписка: догруженное раньше и то, что помнит устройство. Новому
  // участнику без ключа — подсказка и SMS банка из импорта: они ждут
  // разбора, но видно, что пришло
  const known = new Set(state.chat.map((msg) => msg.id));
  const fullChat = [...older.filter((msg) => !known.has(msg.id)), ...state.chat];
  const shownChat = blocked === "nokey" ? fullChat.filter((item) => item.id.startsWith("sms-")) : fullChat;
  const results = finding ? (hasServer ? (found?.messages ?? []) : searchLocal(state.chat, search)) : null;

  const lines: ReactNode[] = [];
  let day = "";
  if (canEarlier)
    lines.push(
      <button
        key="earlier"
        ref={earlierRef}
        type="button"
        className="as-earlier"
        disabled={loadingEarlier}
        onClick={() => void loadEarlier()}
      >
        {loadingEarlier ? t("assistant.find.loading") : t("assistant.find.earlier")}
      </button>,
    );
  if (results && !results.length)
    lines.push(
      <p key="none" className="as-none" role="status">
        {found === null && hasServer ? t("assistant.find.loading") : t("assistant.find.none")}
      </p>,
    );
  for (const msg of results ?? shownChat) {
    if (msg.date !== day) {
      day = msg.date;
      lines.push(
        <p key={"day-" + day} className="as-day">
          {dayName(day)}
        </p>,
      );
    }
    lines.push(
      <Bubble
        key={msg.id}
        msg={msg}
        state={state}
        busy={busy}
        onEdit={onEdit}
        onEditItem={onEditItem}
        onAct={server ? act : undefined}
        onOption={pickOption}
        onFeed={server ? showFeed : undefined}
        onStats={onOpenStats}
        fileUrl={server?.fileUrl}
      />,
    );
  }
  if (blocked && !finding) {
    const alert = server?.alert ?? alerts()[blocked];
    if (day !== today)
      lines.push(
        <p key="day-alert" className="as-day">
          {t("composer.today")}
        </p>,
      );
    lines.push(
      <div key="alert" className="as-bot as-alert">
        <p className="as-bot-title">
          <span className={`as-ok is-${alert.kind}`} aria-hidden="true">
            {alert.kind === "key" ? <KeyRound /> : <CircleAlert />}
          </span>
          {alert.title}
        </p>
        <p className="as-bot-text">{alert.text}</p>
        <div className="as-actions">
          {alert.actions.map((action, index) => (
            <button
              type="button"
              key={action}
              className={`as-act ${index ? "" : "is-main"}`}
              onClick={() =>
                action === "connect"
                  ? onConnect()
                  : action === "add"
                    ? onUseAdd()
                    : onManual()
              }
            >
              {t(`assistant.action.${action}`)}
            </button>
          ))}
        </div>
        <div className="as-bot-foot">
          <span className="as-time">{openedAt}</span>
        </div>
      </div>,
    );
  }
  if (waiting && !finding)
    lines.push(
      <div key="wait" className="as-bot as-wait" role="status">
        <span className="as-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        {t("assistant.recording")}
      </div>,
    );

  const KINDS = [
    ["all", t("assistant.find.all")],
    ["sms", t("assistant.find.sms")],
    ["me", t("assistant.find.me")],
    ["bot", t("assistant.find.bot")],
  ] as const;
  const kindName = KINDS.find(([id]) => id === search.kind)?.[1] ?? "";
  // Окно «Период»: выбранный период или текущий месяц
  const span: Span = search.range
    ? { step: "day", anchor: search.range[0], custom: search.range }
    : spanFor("month");

  return (
    <section className={`as ${finding ? "is-finding" : ""}`}>
      <header className="as-top">
        <div className="screen-topbar">
          <span />
          <h1>{t("nav.assistant")}</h1>
          <button
            type="button"
            className="icon-button as-help"
            aria-label={t("assistant.skills.title")}
            onClick={() => setSkills(true)}
          >
            <CircleHelp aria-hidden="true" />
          </button>
        </div>
        {/* Поиск как в ленте: строка, панель с видом сообщений, календарь */}
        <div className="as-find">
          <div className="as-find-box">
            <Search className="as-find-icon" aria-hidden="true" />
            <input
              type="search"
              aria-label={t("assistant.find.label")}
              placeholder={t("assistant.find.label")}
              enterKeyHint="search"
              value={search.q}
              onFocus={() => setFindOpen(true)}
              onChange={(event) => setSearch({ ...search, q: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Enter") setFindOpen(false);
              }}
            />
            {search.q && (
              <button
                type="button"
                className="as-find-clear"
                aria-label={t("assistant.find.clear")}
                onClick={() => setSearch({ ...search, q: "" })}
              >
                <X aria-hidden="true" />
              </button>
            )}
          </div>
          <button
            type="button"
            className={`icon-button as-find-cal ${search.range ? "is-on" : ""}`}
            aria-label={t("assistant.find.period")}
            onClick={() => {
              setFindOpen(false);
              setPeriodSheet("period");
            }}
          >
            <CalendarDays aria-hidden="true" />
          </button>
          {findOpen && (
            <div className="as-find-panel" role="dialog" aria-label={t("assistant.find.label")}>
              <p className="as-find-label">{t("assistant.find.kind")}</p>
              <div className="as-find-kinds" role="radiogroup" aria-label={t("assistant.find.kind")}>
                {KINDS.map(([id, label]) => (
                  <button
                    type="button"
                    key={id}
                    role="radio"
                    aria-checked={search.kind === id}
                    className={search.kind === id ? "is-on" : ""}
                    onClick={() => setSearch({ ...search, kind: id })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="as-find-actions">
                <button
                  type="button"
                  className="as-find-reset"
                  onClick={() => {
                    setSearch(NO_SEARCH);
                    setFindOpen(false);
                  }}
                >
                  {t("common.reset")}
                </button>
                <button type="button" className="as-find-apply" onClick={() => setFindOpen(false)}>
                  {t("assistant.find.show")}
                </button>
              </div>
            </div>
          )}
        </div>
        {!findOpen && (search.kind !== "all" || search.range) && (
          <div className="as-find-chips">
            {search.kind !== "all" && (
              <button
                type="button"
                className="as-find-chip"
                aria-label={t("assistant.find.removeKind", { kind: kindName })}
                onClick={() => setSearch({ ...search, kind: "all" })}
              >
                {kindName}
                <X aria-hidden="true" />
              </button>
            )}
            {search.range && (
              <button
                type="button"
                className="as-find-chip"
                aria-label={t("assistant.find.removePeriod", { period: rangeLabel(search.range) })}
                onClick={() => setSearch({ ...search, range: null })}
              >
                {rangeLabel(search.range)}
                <X aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </header>
      {findOpen && <div className="as-find-dim" onClick={() => setFindOpen(false)} />}
      {periodSheet !== "none" && (
        <PeriodSheet
          kind={periodSheet}
          span={span}
          onSpan={(next) => setSearch({ ...search, range: spanRange(next) })}
          onKind={setPeriodSheet}
        />
      )}
      {skills && (
        <SkillsSheet
          server={Boolean(server)}
          onClose={() => setSkills(false)}
          onPick={(example) => {
            setSkills(false);
            if (blocked) return;
            setText(example);
            window.setTimeout(() => field.current?.focus(), 0);
          }}
        />
      )}
      <div className="as-chat" aria-live="polite">
        {lines}
      </div>
      {/* В поиске поле ввода не нужно: видно найденное до низа экрана */}
      {!finding && (
      <div className="as-dock">
        {recording ? (
          <div className="as-rec" role="status">
            <span className="as-rec-dot" aria-hidden="true" />
            <span className="as-rec-time">{duration(seconds)}</span>
            <span className="as-wave" aria-hidden="true">
              {WAVE.map((height, index) => (
                <i key={index} style={{ height }} />
              ))}
            </span>
            <button
              type="button"
              className="as-rec-cancel"
              onClick={() => {
                recognition.current?.abort();
                recognition.current = null;
                if (recorder.current) {
                  recorder.current.onstop = null;
                  recorder.current.stop();
                  recorder.current = null;
                }
                stopStream();
                onCancel();
              }}
            >
              {t("common.cancel")}
            </button>
          </div>
        ) : (
          <form
            className={`as-field ${blocked ? "is-off" : ""}`}
            onSubmit={(event) => {
              event.preventDefault();
              if (!text.trim()) return;
              send(text);
              setText("");
            }}
          >
            <input
              ref={field}
              aria-label={t("assistant.messageLabel")}
              placeholder={
                blocked === "nokey"
                  ? t("assistant.connectFirst")
                  : blocked === "limit"
                    ? server
                      ? t("assistant.limitThisMonth")
                      : t("assistant.waitsDemo")
                    : t("assistant.writeMessage")
              }
              disabled={Boolean(blocked)}
              enterKeyHint="send"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <button
              type="submit"
              className={`as-send ${text.trim() ? "is-on" : ""}`}
              aria-label={t("nav.send")}
              disabled={!text.trim()}
            >
              <ArrowUp aria-hidden="true" />
            </button>
          </form>
        )}
      </div>
      )}
    </section>
  );
}
