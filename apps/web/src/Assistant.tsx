// Помощник: кнопка в центре меню начинает запись, второе нажатие
// останавливает ее и отправляет текстом. Помощник сразу записывает
// операцию и отвечает в чате «ключ: значение», «Изменить» открывает ее.
// Если данных не хватает — спрашивает. В приложении переписка хранится
// в аккаунте: старая догружается страницами, поиск и период — на сервере.
// В демо — в браузере.
// С учетом на сервере фразу разбирает ИИ-агент на сервере (props.server):
// ищет и считает, меняет учет с «Отменить», удаление и правку пачкой —
// после «Подтвердить». В демо и макете — простые правила разбора.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowUp,
  CalendarDays,
  CircleAlert,
  CircleHelp,
  KeyRound,
  Paperclip,
  Search,
  X,
} from "lucide-react";
import { ApiError, type AssistantAnswer } from "./api";
import {
  balanceOf,
  entryById,
  accountTypeOf,
  dateLabel,
  altMoney,
  amountIn,
  currencyOf,
  inMain,
  entriesBetween,
  entriesIn,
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
  type ChatFile,
  type ChatMessage,
  type ChatOption,
  type Entry,
  type FinanceItem,
  type FinanceState,
  type Memory,
} from "./data";
import { ItemPickSheet } from "./OperationSheets";
import { EntryWindow } from "./Memory";
import { exactPlace, withLesson } from "./memory";
import { PeriodSheet, type SheetKind } from "./PeriodPlate";
import {
  CHAT_KEEP,
  type ChatSearch,
  clockOf,
  foldSms,
  isRefusal,
  NO_SEARCH,
  openQuestion,
  searching,
  searchLocal,
} from "./chat";
import { capital, monthRange, rangeLabel, spanFor, spanRange, type Span } from "./period";
import { QUESTION, complete, findItems, live, normalize, parse } from "./phrases";
import "./assistant.css";
import { cardAfter, cardFor, type CardAct } from "./AssistantCard";
import type { BubbleActions } from "./ChatBubble";
import { ChatDown, scrollToEnd, useChatEnd } from "./ChatDown";
import ChatLines from "./ChatLines";
import { FileLine, PhotoView } from "./ChatPhoto";
import { language, t } from "./i18n";
import { isPhoto, keepPreview, readAttachment, type Attachment } from "./photo";
import { BottomSheet } from "./ui";
import { createVoiceCapture, type VoiceResult } from "./voice";
import { scrollScreen } from "./zoom";

type Action = "connect" | "add" | "manual";
type Reply = Pick<ChatMessage, "title" | "text" | "facts" | "entryId" | "ask" | "card">;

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
function choices(state: FinanceState, kind: "income" | "account" | "expense", place?: string): ChatOption[] {
  const live = state.items.filter((item) => item.kind === kind && !item.archived);
  const used = (id: string) => state.entries.filter((entry) => entry.sourceId === id || entry.targetId === id).length;
  const top = [...live].sort((a, b) => used(b.id) - used(a.id)).slice(0, 6);
  return [
    ...top.map((item) => ({ label: item.name, item: item.id })),
    ...(live.length > top.length ? [{ label: kind === "expense" ? t("memory.otherItem") : t("assistant.card.other"), pick: kind, ...(place ? { value: place } : {}) }] : []),
  ];
}

// Чего не хватает — спрашиваем, хватает всего — записываем.
function respond(
  draft: ChatDraft,
  state: FinanceState,
): { reply: Reply; entry?: Entry } {
  const sum = draft.amount ? money(draft.amount) : "";
  const ask = (text: string, kind?: "income" | "account" | "expense") => {
    const options = kind ? choices(state, kind, kind === "expense" ? draft.place : undefined) : [];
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
    // Магазин назван, а статьи для него нет: спросим и запомним
    return ask(
      draft.place
        ? t(exactPlace(state, draft.place)?.ask ? "memory.askPlace" : "memory.newPlace", { name: draft.place, sum })
        : t("assistant.askCategory", { sum }),
      "expense",
    );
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
    ...(draft.place ? { place: draft.place } : {}),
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
      const balance = balanceOf(state, item);
      const type = accountTypeOf(item);
      const rate = item.interest?.rate ? `${(item.interest.rate / 100).toLocaleString(language() === "en" ? "en-GB" : "ru-RU")}%` : "";
      return {
        item: item.id,
        name: item.name,
        sub: [t(`assistant.card.types.${type}`), rate, currencyOf(item) !== main ? currencyOf(item) : ""].filter(Boolean).join(" · "),
        sum: `${balance < 0 ? "−" : ""}${money(Math.abs(balance), currencyOf(item))}`,
        alt: altMoney(state, balance, currencyOf(item)),
        ...(balance < 0 ? { tone: "minus" as const } : {}),
      };
    };
    if (account) {
      const balance = balanceOf(state, account);
      const value = `${balance < 0 ? "−" : ""}${money(Math.abs(balance), currencyOf(account))}`;
      return {
        title: `${account.name}: ${value}`,
        card: { total: { label: t("assistant.card.balanceOf", { name: account.name }), value }, rows: [row(account)] },
      };
    }
    // По остатку в основной валюте; без курса — в конце
    const inMainOf = (item: FinanceItem) => inMain(state, balanceOf(state, item), currencyOf(item)) ?? -Infinity;
    const accounts = live(state, "account").sort((a, b) => inMainOf(b) - inMainOf(a));
    const total = totalBalance(state);
    const value = `${total < 0 ? "−" : ""}${money(Math.abs(total), main)}`;
    return {
      title: `${t("assistant.card.balanceToday")}: ${value}`,
      card: {
        total: { label: t("assistant.card.balanceToday"), value, ...(total < 0 ? { tone: "minus" as const } : {}) },
        rows: accounts.map(row),
      },
    };
  }
  const found = MONTH_PATTERNS.findIndex((pattern) => pattern.test(lower));
  const index = found >= 0 ? found : Number(today.slice(5, 7)) - 1;
  const year = Number(today.slice(0, 4)) - (index + 1 > Number(today.slice(5, 7)) ? 1 : 0);
  const month = `${year}-${String(index + 1).padStart(2, "0")}`;
  const range = monthRange(month);
  const entries = entriesIn(state, entriesBetween(state.entries, range));
  // Сумма статьи в основной валюте: другие валюты по курсу дня операции
  const byId = new Map(state.items.map((one) => [one.id, one]));
  const main = state.preferences.currency;
  const sumOf = (list: Entry[]) => list.reduce((total, entry) => total + (amountIn(state, byId, entry) ?? 0), 0);
  const ownOf = (item: FinanceItem) => entries.filter((entry) => (item.kind === "income" ? entry.sourceId : entry.targetId) === item.id);
  const stats = { from: range[0], to: range[1] };
  // На что ушло больше всего — список с долями, как в статистике
  if (/больше всего|на что (ушло|ушли|потратил)|куда ушл|топ|most|biggest|\btop\b/.test(lower)) {
    const sums = state.items
      .filter((entry) => entry.kind === "expense")
      .map((entry) => ({ item: entry, amount: sumOf(ownOf(entry)) }))
      .filter((row) => row.amount > 0)
      .sort((a, b) => b.amount - a.amount);
    const total = sums.reduce((value, row) => value + row.amount, 0);
    // Доли — без копеек, как на сервере
    const whole = (kopeks: number) => money(Math.round(kopeks / 100) * 100, main);
    if (sums.length > 1 && total) {
      const rest = sums.slice(5);
      const first = sums[0]!;
      return {
        text: t("assistant.card.rankSay", { name: first.item.name, percent: Math.round((first.amount / total) * 100) }),
        card: {
          rank: {
            label: t("assistant.card.rankLabel", { month: monthName(month) }),
            total: whole(total),
            rows: sums.slice(0, 5).map((row) => ({ item: row.item.id, name: row.item.name, sum: whole(row.amount), share: row.amount / total })),
            ...(rest.length
              ? { rest: t("assistant.card.rankRest", { count: rest.length, sum: whole(rest.reduce((value, row) => value + row.amount, 0)) }) }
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
    const own = ownOf(item);
    const spent = sumOf(own);
    const label = `${item.name} · ${monthName(month)}`;
    // Шаблон «Итог по статье»: сумма крупно, число операций, план полосой
    return {
      title: `${label}: ${money(spent, main)}`,
      card: {
        total: { label, value: money(spent, main) },
        note: [t("assistant.card.ops", { count: own.length }), ...(item.budget ? [t("assistant.card.plan", { sum: money(item.budget, main) })] : [])].join(" · "),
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
        { label: t("plate.balance"), value: `${balance < 0 ? "−" : ""}${money(Math.abs(balance), main)}`, ...(balance < 0 ? { tone: "minus" as const } : {}) },
        { label: t("plate.income"), value: "+" + money(income, main), tone: "plus" },
        { label: t("plate.expense"), value: "−" + money(expense, main), tone: "minus" },
        { label: t("plate.total"), value: (net < 0 ? "−" : "+") + money(Math.abs(net), main), tone: net < 0 ? "minus" : "plus" },
      ],
      stats,
    },
  };
}

// Ответ на сообщение: продолжение уточнения, вопрос или новая операция.
function reply(state: FinanceState, text: string): { reply: Reply; entry?: Entry; memories?: Memory[] } {
  const lower = normalize(text);
  const previous = [...state.chat].reverse().find((msg) => msg.who === "bot");
  if (previous?.ask) {
    const next = complete(previous.ask, text, state);
    if (JSON.stringify(next) !== JSON.stringify(previous.ask)) {
      const result = respond(next, state);
      // Человек назвал статью магазина — запоминаем, кроме «спрашивать каждый раз»
      const place = previous.ask.targetId ? undefined : previous.ask.place;
      if (!place || !next.targetId || exactPlace(state, place)?.ask) return result;
      const learned = withLesson(state.memories, { kind: "expense", name: place, itemId: next.targetId });
      if (!learned) return result;
      return {
        ...result,
        memories: learned.list,
        reply: { ...result.reply, card: { ...result.reply.card, learned: [learned.entry.id] } },
      };
    }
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

// Ответ агента — сообщение в переписке с кнопками
function fromAnswer(answer: AssistantAnswer): ChatMessage {
  const action: ChatAction | undefined = !answer.actionId
    ? undefined
    : answer.kind === "confirm"
      ? { id: answer.actionId, kind: "confirm" }
      : answer.kind === "file"
        ? { id: answer.actionId, kind: "file" }
        : answer.kind === "ask"
          ? { id: answer.actionId, kind: "ask" }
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
        {server && <p className="as-skills-note">{t("assistant.skills.photo")}</p>}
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

// Перед первым фото и первым PDF говорим, куда они уйдут; ответ помнит устройство
type FileKind = ChatFile["kind"];
const filesOkKey = (userId: number, kind: FileKind) => `evercoin-files-ok-${kind === "pdf" ? "pdf-" : ""}${userId}`;
function filesOk(userId: number, kind: FileKind): boolean {
  try {
    return localStorage.getItem(filesOkKey(userId, kind)) === "1";
  } catch {
    return false;
  }
}

// Связь оборвалась, пока читался файл: сервер дочитывает, а повтор получает
// тот же ответ
const ASK_AGAIN = [1500, 4000, 8000, 15_000];
async function askAboutFile(run: () => Promise<AssistantAnswer>): Promise<AssistantAnswer> {
  for (const pause of ASK_AGAIN) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "network") throw error;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
  return run();
}

function FilesSheet({ kind, service, onOk, onClose }: { kind: FileKind; service: string; onOk: () => void; onClose: () => void }) {
  return (
    <BottomSheet title={t(`assistant.file.${kind}.warnTitle`)} className="as-files-ok" onClose={onClose}>
      <p>{service ? t(`assistant.file.${kind}.warnService`, { service }) : t(`assistant.file.${kind}.warn`)}</p>
      <p>{t(`assistant.file.${kind}.warnPrivate`)}</p>
      <div className="as-actions">
        <button type="button" className="as-act is-main" onClick={onOk}>
          {t("assistant.file.warnOk")}
        </button>
        <button type="button" className="as-act" onClick={onClose}>
          {t("common.cancel")}
        </button>
      </div>
    </BottomSheet>
  );
}

export interface AssistantServer {
  // answerTo — вопрос с черновиком, на который отвечают словами
  // file — id файла, уже сохраненного через upload
  ask: (text: string, history: History, answerTo?: string, file?: string) => Promise<AssistantAnswer>;
  upload: (chosen: Attachment & { thumb?: string }) => Promise<void>;
  // Чья модель читает фото: «DeepSeek»
  service: string;
  userId: number;
  // Ответ кнопкой: счет или статья. Запись без ИИ
  answer: (actionId: string, itemId: string) => Promise<AssistantAnswer>;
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
  transcribe: (audio: Blob, seconds: number, signal?: AbortSignal) => Promise<string>;
  // Нет ключа или лимит: true — ошибку показали карточкой
  onBlocked: (error: unknown) => boolean;
  // Карточка вместо демо-текста: свой для администратора, участника и лимита
  alert?: Alert;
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
  onCancel: (message?: string) => void;
  onEdit: (entryId: string) => void;
  // Карточка нового счета или статьи
  onEditItem?: (itemId: string) => void;
  onConnect: () => void;
  onUseAdd: () => void;
  onManual: () => void;
  // «Показать в ленте» и «Открыть статистику» из карточки
  onShowFeed: (ids: string[]) => void;
  onOpenStats: (stats: NonNullable<ChatCard["stats"]>) => void;
  notify: (message: string, undo?: () => void) => void;
}

// Столько знаков принимает сервер (assistant.ts)
const TEXT_MAX = 2000;
// Поле в одну строку, без рамки
const FIELD_HEIGHT = 51;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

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
  // Что читает помощник: файл — дольше, чем запись
  const [reading, setReading] = useState<FileKind | null>(null);
  const [openedAt] = useState(clock);
  const [skills, setSkills] = useState(false);
  // Выбранный файл: виден над полем до отправки
  const [attached, setAttached] = useState<Attachment | null>(null);
  const [uploading, setUploading] = useState(false);
  const [filesWarn, setFilesWarn] = useState(false);
  const [viewing, setViewing] = useState<ChatFile | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  // Держится ли чат конца: useChatEnd ниже, когда собраны сообщения
  const chatEnd = useRef({ follow: () => {} });
  const capture = useRef<ReturnType<typeof createVoiceCapture> | null>(null);
  const lastVoiceSent = useRef(voiceSent);
  const transcribing = useRef<AbortController | null>(null);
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

  // ИИ на сервере: ответ приходит, когда операция уже записана
  async function sendToServer(api: AssistantServer, message: string, question?: ChatMessage, file?: ChatFile) {
    const history: History = state.chat.slice(-8).map((msg) =>
      msg.who === "me" ? { role: "user", text: [msg.file ? `[${msg.file.kind === "pdf" ? "PDF" : t("assistant.file.word")}]` : "", msg.text].filter(Boolean).join(" ").slice(0, 600) } : { role: "assistant", text: asText(msg) },
    );
    try {
      const asked = question?.action?.kind === "ask" ? question.action.id : undefined;
      const run = () => api.ask(message, history, asked, file?.id);
      const answer = await (file?.kind === "pdf" ? askAboutFile(run) : run());
      // Ответ словами на вопрос по SMS меняет и ее карточку — с сервера
      if (answer.undo || answer.operationId || asked) await api.onChanged(Boolean(answer.settings)).catch(() => undefined);
      // Вопрос закрыт: операция записана или помощник спросил следующее
      const closed = asked && !question!.id.startsWith("sms-") && answer.answered;
      onChange((current) => ({
        ...current,
        chat: [
          ...(closed
            ? current.chat.map((item) => (item.id === question!.id && item.action ? { ...item, action: { ...item.action, state: "done" as const } } : item))
            : current.chat),
          fromAnswer(answer),
        ],
      }));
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
      setReading(null);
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
    const entry = card?.op ? entryById(state, card.op) : undefined;
    const before = entry ? { title: msg.title ?? "", sum: msg.facts?.[0]?.[1] ?? money(entry.amount) } : undefined;
    const mark = (list: FinanceState) => ({
      ...list,
      chat: list.chat.map((item) => (item.id === msg.id && item.action ? { ...item, action: { ...item.action, state: pressed } } : item)),
    });
    // С блоками «Подтвердить» ждет ответа: карточка меняется, когда сделано
    if (!card || what !== "confirm") onChange(mark);
    // Ответ придет новым сообщением — к нему
    if (what !== "cancel" && !card) {
      chatEnd.current.follow();
      setWaiting(true);
    }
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
                  // «Записать покупку?» и строки предложения уже не про то
                  ...(what === "undo" ? {} : { text: answer.kind === "done" ? answer.text : undefined, facts: undefined }),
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

  // Кнопка в вопросе об операции: счет или статья. Сервер записывает ее
  // без ИИ и запоминает ответ, карточка вопроса становится записью
  async function answerQuestion(question: ChatMessage, run: (api: AssistantServer, id: string) => Promise<AssistantAnswer>) {
    if (!server || question.action?.kind !== "ask" || question.action.state || acting.current) return;
    acting.current = true;
    setBusy(true);
    try {
      const answer = await run(server, question.action.id);
      await server.onChanged(Boolean(answer.settings)).catch(() => undefined);
      const { id, who, date, time, at, n } = question;
      const { title, text, facts, entryId, action, card } = fromAnswer(answer);
      const next: ChatMessage = { id, who, date, time, at, n, title, text, facts, entryId, action, card };
      // Карточку SMS мог уже обновить сервер — тогда остается его
      onChange((list) => ({ ...list, chat: list.chat.map((item) => (item.id === id && item.action?.id === question.action!.id ? next : item)) }));
    } catch (error) {
      notify(error instanceof Error ? error.message : t("common.tryAgain"));
    } finally {
      acting.current = false;
      setBusy(false);
    }
  }
  // «Другая статья…» — весь список с поиском; запись памяти из «Запомнил»
  const [picking, setPicking] = useState<{ question: ChatMessage; option: ChatOption } | null>(null);
  const [memoryId, setMemoryId] = useState("");
  const memory = memoryId ? state.memories?.find((entry) => entry.id === memoryId) : undefined;
  function chooseItem(question: ChatMessage, item: FinanceItem) {
    if (question.action?.kind === "ask") void answerQuestion(question, (api, id) => api.answer(id, item.id));
    else send(item.name);
  }

  // Вариант ответа: нажатие отправляет, «…» в конце — подставляет в поле
  function pickOption(option: ChatOption, question: ChatMessage) {
    if (isRefusal(option.label)) return refuse(option.label, question);
    if (option.pick) return setPicking({ question, option });
    const item = option.item ? state.items.find((row) => row.id === option.item) : undefined;
    if (item && question.action?.kind === "ask") return chooseItem(question, item);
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

  // «Отмена» на вопрос помощника закрывает его: ничего не пишем и не удаляем,
  // ИИ не нужен
  function refuse(message: string, question: ChatMessage, voice?: string) {
    // Вопрос с черновиком закрывает сервер: карточка меняется на месте
    if (server && question.action?.kind === "ask") return void answerQuestion(question, (api, id) => api.act(id, "cancel"));
    chatEnd.current.follow();
    onChange((current) => ({
      ...current,
      chat: [
        ...current.chat,
        { id: newId(), who: "me", ...stamp(), text: message, ...(voice ? { voice } : {}) },
        {
          id: newId(),
          who: "bot",
          ...stamp(),
          text: t(question.id.startsWith("sms-") ? "assistant.card.skippedSms" : "assistant.card.skipped"),
          card: { status: "cancelled" },
        },
      ],
    }));
  }

  async function pickFile(source: File | undefined) {
    if (!source) return;
    try {
      setAttached(await readAttachment(source));
    } catch (error) {
      notify(error instanceof Error ? error.message : t("assistant.file.unreadable"));
    }
  }

  // Файл сначала сохраняется, потом появляется в чате: оборвалась связь —
  // он остается над полем, и его можно отправить еще раз
  async function sendFile(chosen: Attachment, raw: string) {
    if (uploading || waiting) return;
    const message = raw.trim();
    const { kind } = chosen.file;
    if (server && !filesOk(server.userId, kind)) return setFilesWarn(true);
    if (server) {
      setUploading(true);
      try {
        await server.upload(chosen);
      } catch (error) {
        notify(error instanceof Error ? error.message : t("common.tryAgain"));
        return;
      } finally {
        setUploading(false);
      }
    }
    if (isPhoto(chosen)) keepPreview(chosen);
    setAttached(null);
    setText("");
    chatEnd.current.follow();
    const file: ChatFile = server ? chosen.file : { ...chosen.file, src: isPhoto(chosen) ? chosen.preview : "" };
    onChange((current) => ({ ...current, chat: [...current.chat, { id: newId(), who: "me", ...stamp(), ...(message ? { text: message } : {}), file }] }));
    setWaiting(true);
    setReading(kind);
    if (server) return void sendToServer(server, message, undefined, file);
    // В демо ИИ нет: честно говорим, что будет в приложении
    window.setTimeout(() => {
      onChange((current) => ({ ...current, chat: [...current.chat, { id: newId(), who: "bot", ...stamp(), text: t(`assistant.file.${kind}.demo`) }] }));
      setWaiting(false);
      setReading(null);
    }, 900);
  }

  function send(raw: string, voice?: string) {
    const message = raw.trim();
    if (!message) return;
    chatEnd.current.follow();
    const question = isRefusal(message) ? openQuestion(state.chat) : undefined;
    if (question) {
      if (server && question.action?.kind === "ask")
        onChange((current) => ({ ...current, chat: [...current.chat, { id: newId(), who: "me", ...stamp(), text: message, ...(voice ? { voice } : {}) }] }));
      return refuse(message, question, voice);
    }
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
      void sendToServer(server, message, openQuestion(state.chat));
      return;
    }
    // Демо: ответ приходит через секунду, операция уже записана.
    window.setTimeout(() => {
      onChange((current) => {
        const result = reply(current, message);
        return {
          ...current,
          entries: result.entry ? [result.entry, ...current.entries] : current.entries,
          ...(result.memories ? { memories: result.memories } : {}),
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
    loadingRef.current = true;
    setLoadingEarlier(true);
    try {
      const page = await api.page(finding ? search : NO_SEARCH, list[0]);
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
  const canEarlier = hasServer && (finding ? Boolean(found?.more) : olderMore);

  const voiceActions = useRef({ send, notify, onCancel });
  voiceActions.current = { send, notify, onCancel };

  async function sendVoice(result: VoiceResult) {
    const voice = duration(result.seconds);
    if (result.kind === "sample") {
      voiceActions.current.notify(t("assistant.sentSample"));
      voiceActions.current.send(demoPhrase(), voice);
      return;
    }
    if (result.kind === "speech") return voiceActions.current.send(result.text, voice);
    const api = serverRef.current;
    if (!api) return;
    const request = new AbortController();
    transcribing.current = request;
    chatEnd.current.follow();
    setWaiting(true);
    try {
      const text = await api.transcribe(result.audio, result.seconds, request.signal);
      if (transcribing.current !== request) return;
      transcribing.current = null;
      setWaiting(false);
      if (text.trim()) voiceActions.current.send(text, voice);
      else voiceActions.current.notify(t("assistant.notHeard"));
    } catch (error) {
      if (transcribing.current !== request) return;
      transcribing.current = null;
      setWaiting(false);
      if (!api.onBlocked(error))
        voiceActions.current.notify(error instanceof ApiError ? error.message : t("assistant.voiceFailed"));
    }
  }

  // Только новое нажатие «Отправить» завершает запись с отправкой.
  useEffect(() => {
    const sending = lastVoiceSent.current !== voiceSent;
    lastVoiceSent.current = voiceSent;
    if (!recording && sending) {
      capture.current?.send();
      return;
    }
    capture.current?.close();
    capture.current = null;
    if (!recording) return;
    if (transcribing.current) {
      voiceActions.current.onCancel(t("assistant.voicePending"));
      return;
    }
    setSeconds(0);
    const session = createVoiceCapture({
      useRecorder: Boolean(serverRef.current?.voice),
      demo: !serverRef.current,
      lang: language() === "en" ? "en-GB" : "ru-RU",
      onTick: setSeconds,
      onInterrupt: (problem, draft) => {
        if (capture.current !== session) return;
        capture.current = null;
        if (draft) setText((text) => text ? `${text.trimEnd()} ${draft}` : draft);
        voiceActions.current.onCancel(t(`assistant.${problem}`));
      },
      onResult: (result) => {
        if (capture.current !== session) return;
        capture.current = null;
        void sendVoice(result);
      },
    });
    capture.current = session;
    session.start();
  }, [recording, voiceSent]);

  useEffect(() => () => {
    capture.current?.close();
    capture.current = null;
    transcribing.current?.abort();
    transcribing.current = null;
  }, []);

  // Переписка: догруженное раньше и то, что помнит устройство. Новому
  // участнику без ключа — подсказка и SMS банка из импорта: они ждут
  // разбора, но видно, что пришло
  const shownChat = useMemo(() => {
    const known = new Set(state.chat.map((msg) => msg.id));
    const full = older.length ? [...older.filter((msg) => !known.has(msg.id)), ...state.chat] : state.chat;
    return blocked === "nokey" ? full.filter((item) => item.id.startsWith("sms-")) : full;
  }, [older, state.chat, blocked]);
  const items = useMemo(
    () => foldSms(!finding ? shownChat : hasServer ? (found?.messages ?? []) : searchLocal(state.chat, search)),
    [finding, shownChat, hasServer, found, state.chat, search],
  );
  // Новое сообщение — чат листается вниз, к нему, если человек внизу.
  // Читает старое — место не меняется, новые считает кнопка «Вниз»
  const plain = useMemo(() => (finding ? foldSms(shownChat) : items), [finding, shownChat, items]);
  const end = useChatEnd(plain);
  chatEnd.current = end;
  const { following, follow } = end;
  useEffect(() => {
    if (recording) follow();
  }, [recording, follow]);
  useEffect(() => {
    const toEnd = () => following.current && scrollToEnd(!first.current && !reducedMotion());
    toEnd();
    if (first.current) document.fonts?.ready.then(toEnd);
    first.current = false;
  }, [state.chat.at(-1)?.id, waiting, recording, following]);
  // Поле ввода выросло — переписка кончается над ним, а не под ним
  useLayoutEffect(() => {
    const area = field.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight}px`;
    const extra = Math.max(0, (dock.current?.querySelector(".as-field")?.clientHeight ?? 0) - FIELD_HEIGHT);
    dock.current?.parentElement?.style.setProperty("--field-extra", `${extra}px`);
    if (following.current) scrollToEnd(false);
  }, [text, attached, recording, finding, following]);
  // Новый поиск и его конец — внизу найденного, как в чате
  useEffect(() => {
    follow();
    scrollScreen("end");
  }, [search, found === null, follow]);
  // Устройство помнит последние CHAT_KEEP сообщений: вытесненное новым
  // остается на экране, пока чат открыт
  const lastChat = useRef(state.chat);
  useLayoutEffect(() => {
    const before = lastChat.current;
    lastChat.current = state.chat;
    const head = state.chat[0];
    const cut = head && state.chat.length >= CHAT_KEEP ? before.findIndex((msg) => msg.id === head.id) : 0;
    if (hasServer && cut > 0) setOlder((list) => [...list, ...before.slice(0, cut)]);
  }, [state.chat, hasServer]);

  // Кнопки сообщений — через ссылку: ввод текста не перерисовывает переписку
  const handlers = useRef({ act, pickOption, showFeed, onEdit, onEditItem, onOpenStats, fileUrl: server?.fileUrl });
  handlers.current = { act, pickOption, showFeed, onEdit, onEditItem, onOpenStats, fileUrl: server?.fileUrl };
  const canEditItem = Boolean(onEditItem);
  const actions = useMemo<BubbleActions>(
    () => ({
      onEdit: (id) => handlers.current.onEdit(id),
      ...(canEditItem ? { onEditItem: (id: string) => handlers.current.onEditItem?.(id) } : {}),
      onOption: (option, msg) => handlers.current.pickOption(option, msg),
      onStats: (stats) => handlers.current.onOpenStats(stats),
      onMemory: setMemoryId,
      onPhoto: setViewing,
      ...(hasServer
        ? {
            onAct: (msg, what, choices) => void handlers.current.act(msg, what, choices),
            onFeed: (msg) => void handlers.current.showFeed(msg),
            fileUrl: (id) => handlers.current.fileUrl?.(id) ?? "",
          }
        : {}),
    }),
    [hasServer, canEditItem],
  );

  const lines: ReactNode[] = [];
  if (blocked && !finding) {
    const alert = server?.alert ?? alerts()[blocked];
    if (items.at(-1)?.msg.date !== today)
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
        {t(reading ? `assistant.file.${reading}.reading` : "assistant.recording")}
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
      {picking && (
        <ItemPickSheet
          state={state}
          pick={picking.option.pick!}
          title={
            picking.option.value
              ? t(`memory.pickFor.${picking.option.pick!}`, { name: picking.option.value })
              : t(`memory.pickAny.${picking.option.pick!}`)
          }
          month={picking.question.date.slice(0, 7)}
          onClose={() => setPicking(null)}
          onPick={(item) => {
            setPicking(null);
            chooseItem(picking.question, item);
          }}
        />
      )}
      {memory && (
        <EntryWindow
          entry={memory}
          state={state}
          onChange={(change) => onChange((current) => ({ ...current, memories: change(current.memories) }))}
          notify={notify}
          onClose={() => setMemoryId("")}
        />
      )}
      {viewing && <PhotoView file={viewing} onClose={() => setViewing(null)} />}
      {filesWarn && server && attached && (
        <FilesSheet
          kind={attached.file.kind}
          service={server.service}
          onClose={() => setFilesWarn(false)}
          onOk={() => {
            try {
              localStorage.setItem(filesOkKey(server.userId, attached.file.kind), "1");
            } catch {
              // Хранилище закрыто: спросим и в следующий раз
              return setFilesWarn(false);
            }
            setFilesWarn(false);
            void sendFile(attached, text);
          }}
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
      <ChatLines
        key={finding ? `find ${search.kind} ${search.range?.join(" ") ?? ""} ${search.q}` : "chat"}
        items={items}
        state={state}
        busy={busy}
        actions={actions}
        canEarlier={canEarlier}
        loading={loadingEarlier}
        onEarlier={() => void loadEarlier()}
        empty={finding && !items.length ? t(found === null && hasServer ? "assistant.find.loading" : "assistant.find.none") : undefined}
      >
        {lines}
      </ChatLines>
      {/* В поиске поле ввода не нужно: видно найденное до низа экрана */}
      {!finding && (
      <div className="as-dock" ref={dock}>
        {end.away && (
          <ChatDown
            fresh={end.fresh}
            onClick={() => {
              follow();
              scrollToEnd(!reducedMotion());
            }}
          />
        )}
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
                capture.current?.close();
                capture.current = null;
                onCancel();
              }}
            >
              {t("common.cancel")}
            </button>
          </div>
        ) : (
          <form
            className={`as-field ${blocked ? "is-off" : ""} ${attached ? "has-photo" : ""}`}
            onSubmit={(event) => {
              event.preventDefault();
              if (attached) return void sendFile(attached, text);
              if (!text.trim()) return;
              send(text);
              setText("");
            }}
          >
            {attached && (
              <div className="as-pick">
                <span className={`${uploading ? "is-busy" : ""} ${isPhoto(attached) ? "" : "is-file as-file"}`}>
                  {isPhoto(attached) ? <img src={attached.preview} alt={t("assistant.file.word")} /> : <FileLine file={attached.file} />}
                  <button type="button" aria-label={t(`assistant.file.${attached.file.kind}.remove`)} disabled={uploading} onClick={() => setAttached(null)}>
                    <X aria-hidden="true" />
                  </button>
                </span>
              </div>
            )}
            {/* Телефон сам спросит: медиатека, камера или файлы */}
            <input
              ref={picker}
              type="file"
              accept="image/*,application/pdf"
              hidden
              aria-label={t("assistant.file.attach")}
              onChange={(event) => {
                void pickFile(event.target.files?.[0]);
                // Тот же файл можно выбрать еще раз
                event.target.value = "";
              }}
            />
            <button
              type="button"
              className="as-clip"
              aria-label={t("assistant.file.attach")}
              disabled={Boolean(blocked) || uploading}
              onClick={() => picker.current?.click()}
            >
              <Paperclip aria-hidden="true" />
            </button>
            {/* Поле растет вверх вместе с текстом, дальше — прокрутка внутри.
                Enter отправляет, Shift+Enter — новая строка */}
            <textarea
              ref={field}
              rows={1}
              maxLength={TEXT_MAX}
              aria-label={t("assistant.messageLabel")}
              placeholder={
                blocked === "nokey"
                  ? t("assistant.connectFirst")
                  : blocked === "limit"
                    ? server
                      ? t("assistant.limitThisMonth")
                      : t("assistant.waitsDemo")
                    : t(attached ? "assistant.file.caption" : "assistant.writeMessage")
              }
              disabled={Boolean(blocked)}
              enterKeyHint="send"
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
            />
            <button
              type="submit"
              className={`as-send ${text.trim() || attached ? "is-on" : ""}`}
              aria-label={t("nav.send")}
              disabled={attached ? uploading || waiting : !text.trim()}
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
