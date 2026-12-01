// Помощник: кнопка в центре меню начинает запись, второе нажатие
// останавливает ее и отправляет текстом. Помощник сразу записывает
// операцию и отвечает в чате «ключ: значение», «Изменить» открывает ее.
// Если данных не хватает — спрашивает. Переписка хранится в браузере.
// С учетом на сервере фразу разбирает ИИ на сервере (props.server),
// в демо и макете — простые правила разбора, об этом сказано в «Помощи».
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, Check, CircleAlert, KeyRound, Mic, Pencil } from "lucide-react";
import { ApiError, type AssistantAnswer } from "./api";
import {
  accountBalance,
  dateLabel,
  currencyOf,
  entriesBetween,
  entriesIn,
  itemTotal,
  money,
  newId,
  today,
  totalBalance,
  totals,
  type ChatDraft,
  type ChatFact,
  type ChatMessage,
  type Entry,
  type FinanceItem,
  type FinanceState,
} from "./data";
import { dayMonth } from "./OperationSheets";
import { capital, monthRange, shiftDays } from "./period";
import "./assistant.css";

type Action = "connect" | "add" | "manual";
type Reply = Pick<ChatMessage, "title" | "text" | "facts" | "entryId" | "ask">;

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
const DEMO_PHRASE = "Потратил 5000 на продукты в Пятерочке, карта Сбер";

// Месяц в вопросе: «в ноябре», «за март». Май — отдельно, чтобы
// «маме» и «магазин» не стали маем.
const MONTH_PATTERNS = [
  /январ/,
  /феврал/,
  /(^|[^а-я])март/,
  /апрел/,
  /(^|[^а-я])ма[йяе](?![а-я])/,
  /июн/,
  /июл/,
  /август/,
  /сентябр/,
  /октябр/,
  /ноябр/,
  /декабр/,
];
const MONTH_NAMES = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
];
// Буква U+0451 во вводе приравнивается к «е».
const normalize = (text: string) =>
  text.toLowerCase().replaceAll("ё", "е");
const INCOME = /получил|поступил|пришл|зарплат|преми|заработ|доход|аванс|стипенд/;
const TRANSFER = /перевел|перевод|перекин/;
// Без \b: для кириллицы он не работает.
const QUESTION =
  /^(сколько|какой|какая|какие|каков|покажи|что|где|как|на что|куда)(?![а-я])|\?\s*$/;
const KEYWORDS: Record<string, RegExp> = {
  food: /продукт|вкусвилл|пятерочк|перекрест|магазин/,
  cafe: /кафе|кофе|круассан|ресторан|обед|ужин/,
  transport: /транспорт|такси|метро|автобус|проезд/,
  fuel: /топлив|бензин|заправ/,
  home: /жкх|квартир|коммунал/,
  programs: /программ|подписк|хостинг|хранилищ/,
  clothes: /одежд|обувь/,
  health: /здоров|аптек|лекарств|врач/,
  salary: /зарплат|аванс/,
  bonus: /преми/,
  freelance: /фриланс|подработ/,
  sber: /сбер/,
  vtb: /втб/,
  tbank: /т-?банк|тинькоф/,
  ozon: /озон/,
  loan: /михаил/,
  macbook: /макбук|macbook/,
  "mom-debt": /долг мам/,
};
// Где в тексте упомянут доход, счет или расход: название, слово-подсказка
// или начало названия («кошке» — «Кошка»). -1 — не упомянут.
function mentionAt(item: FinanceItem, text: string) {
  const name = normalize(item.name);
  const stem = name.length > 4 ? name.slice(0, Math.max(4, name.length - 2)) : name;
  const places = [
    text.indexOf(name),
    text.search(KEYWORDS[item.id] || /$^/),
    text.indexOf(stem),
  ].filter((index) => index >= 0);
  return places.length ? Math.min(...places) : -1;
}
function findItems(items: FinanceItem[], text: string) {
  return items
    .map((item) => ({ item, at: mentionAt(item, text) }))
    .filter((match) => match.at >= 0)
    .sort((left, right) => left.at - right.at)
    .map((match) => match.item);
}
function parseAmount(text: string): number {
  const match = text.match(/\d[\d\s]*(?:[.,]\d{1,2})?/);
  if (!match) return 0;
  let rubles = Number(match[0].replace(/\s/g, "").replace(",", "."));
  if (/^\s*тыс/.test(text.slice((match.index || 0) + match[0].length)))
    rubles *= 1000;
  const kopeks = Math.round(rubles * 100);
  return Number.isSafeInteger(kopeks) && kopeks > 0 && kopeks <= 99999999999
    ? kopeks
    : 0;
}
const live = (state: FinanceState, kind: FinanceItem["kind"]) =>
  state.items.filter((item) => item.kind === kind && !item.archived);

// Из фразы — черновик операции: что удалось понять.
function parse(text: string, state: FinanceState): ChatDraft {
  const lower = normalize(text);
  const amount = parseAmount(lower);
  const date = /позавчера/.test(lower)
    ? shiftDays(today, -2)
    : /вчера/.test(lower)
      ? shiftDays(today, -1)
      : today;
  const accounts = findItems(live(state, "account"), lower);
  if (TRANSFER.test(lower))
    return {
      kind: "transfer",
      amount,
      sourceId: accounts[0]?.id || "",
      targetId: accounts[1]?.id || "",
      date,
    };
  if (INCOME.test(lower))
    return {
      kind: "income",
      amount,
      sourceId: findItems(live(state, "income"), lower)[0]?.id || "",
      targetId: accounts[0]?.id || "",
      date,
    };
  return {
    kind: "expense",
    amount,
    sourceId: accounts[0]?.id || "",
    targetId: findItems(live(state, "expense"), lower)[0]?.id || "",
    date,
  };
}
// Ответ на уточнение дополняет черновик.
function complete(draft: ChatDraft, text: string, state: FinanceState): ChatDraft {
  const lower = normalize(text);
  const next = { ...draft };
  if (!next.amount) next.amount = parseAmount(lower);
  const accounts = findItems(live(state, "account"), lower);
  if (draft.kind === "transfer") {
    const free = accounts.filter(
      (item) => item.id !== next.sourceId && item.id !== next.targetId,
    );
    if (!next.sourceId) next.sourceId = free.shift()?.id || "";
    if (!next.targetId) next.targetId = free.shift()?.id || "";
  } else if (draft.kind === "income") {
    if (!next.sourceId)
      next.sourceId = findItems(live(state, "income"), lower)[0]?.id || "";
    if (!next.targetId) next.targetId = accounts[0]?.id || "";
  } else {
    if (!next.targetId)
      next.targetId = findItems(live(state, "expense"), lower)[0]?.id || "";
    if (!next.sourceId) next.sourceId = accounts[0]?.id || "";
  }
  return next;
}

// Чего не хватает — спрашиваем, хватает всего — записываем.
function respond(
  draft: ChatDraft,
  state: FinanceState,
): { reply: Reply; entry?: Entry } {
  const sum = draft.amount ? money(draft.amount) : "";
  const ask = (text: string) => ({ reply: { text, ask: draft } });
  if (!draft.amount)
    return ask(
      draft.kind === "income"
        ? "Сколько пришло?"
        : draft.kind === "transfer"
          ? "Сколько перевели?"
          : "Сколько потратили?",
    );
  if (draft.kind === "expense" && !draft.targetId)
    return ask(`На какой расход записать ${sum}?`);
  if (draft.kind === "income" && !draft.sourceId) return ask("Какой это доход?");
  if (!draft.sourceId)
    return ask(
      draft.kind === "transfer"
        ? `С какого счета перевести ${sum}?`
        : `С какого счета списать ${sum}?`,
    );
  if (!draft.targetId)
    return ask(
      draft.kind === "transfer"
        ? `На какой счет перевести ${sum}?`
        : `На какой счет зачислить ${sum}?`,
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
  const date: ChatFact = ["Дата", dateLabel(draft.date)];
  const facts: ChatFact[] =
    draft.kind === "income"
      ? [
          ["Сумма", "+" + sum, "plus"],
          ["Доход", name(draft.sourceId)],
          ["На счет", name(draft.targetId)],
          date,
        ]
      : draft.kind === "transfer"
        ? [
            ["Сумма", sum],
            ["Со счета", name(draft.sourceId)],
            ["На счет", name(draft.targetId)],
            date,
          ]
        : [
            ["Сумма", "−" + sum, "minus"],
            ["Расход", name(draft.targetId)],
            ["Со счета", name(draft.sourceId)],
            date,
          ];
  const title =
    draft.kind === "income"
      ? "Записал доход"
      : draft.kind === "transfer"
        ? "Записал перевод"
        : "Записал расход";
  return { reply: { title, facts, entryId: entry.id }, entry };
}

// Вопрос о деньгах: за месяц из вопроса или за текущий.
function answer(text: string, state: FinanceState): Reply {
  const lower = normalize(text);
  if (/баланс|остат|осталось на|на счете|на карте/.test(lower)) {
    const account = findItems(live(state, "account"), lower)[0];
    return account
      ? {
          title: account.name,
          facts: [["Остаток", money(accountBalance(account, state.entries), currencyOf(account))]],
        }
      : {
          title: "Баланс счетов",
          facts: [["Все счета", money(totalBalance(state), state.preferences.currency)]],
        };
  }
  const found = MONTH_PATTERNS.findIndex((pattern) => pattern.test(lower));
  const index = found >= 0 ? found : Number(today.slice(5, 7)) - 1;
  const year = Number(today.slice(0, 4)) - (index + 1 > Number(today.slice(5, 7)) ? 1 : 0);
  const month = `${year}-${String(index + 1).padStart(2, "0")}`;
  const entries = entriesIn(state, entriesBetween(state.entries, monthRange(month)));
  const item = findItems(
    state.items.filter((entry) => entry.kind !== "account" && !entry.archived),
    lower,
  )[0];
  if (item) {
    const spent =
      item.kind === "income"
        ? entries
            .filter((entry) => entry.sourceId === item.id)
            .reduce((total, entry) => total + entry.amount, 0)
        : itemTotal(item.id, entries);
    const facts: ChatFact[] = [
      [item.kind === "income" ? "Получено" : "Потрачено", money(spent)],
    ];
    if (item.budget) {
      facts.push(["План", money(item.budget)]);
      if (item.kind === "expense")
        facts.push(
          spent > item.budget
            ? ["Больше плана", money(spent - item.budget), "minus"]
            : ["Осталось", money(item.budget - spent), "plus"],
        );
    }
    return { title: `${item.name}, ${MONTH_NAMES[index]}`, facts };
  }
  const { income, expense } = totals(state, entries);
  const net = income - expense;
  return {
    title: capital(`${MONTH_NAMES[index]} ${year}`),
    facts: [
      ["Доходы", "+" + money(income), "plus"],
      ["Расходы", "−" + money(expense), "minus"],
      ["Итог", (net < 0 ? "−" : "+") + money(Math.abs(net)), net < 0 ? "minus" : "plus"],
    ],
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
        text: "Не понял. Напишите, например: «Кофе 350 со Сбера» или «Сколько ушло на кафе?»",
      },
    };
  return respond(draft, state);
}

const clock = () =>
  new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" }).format(
    new Date(),
  );
const duration = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
const dayName = (date: string) =>
  date === today ? "Сегодня" : date === shiftDays(today, -1) ? "Вчера" : dayMonth(date);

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
const ALERTS: Record<"nokey" | "limit", Alert> = {
  nokey: {
    kind: "key",
    title: "Помощнику нужен ИИ",
    text: "Администратор еще не открыл вам свои ключи ИИ. Подключите свой ключ — ChatGPT, Claude, DeepSeek или другой. Или включите кнопку «Добавить» и записывайте без ИИ.",
    actions: ["connect", "add"],
  },
  limit: {
    kind: "limit",
    title: "Лимит на ноябрь исчерпан",
    text: "На ключах администратора потрачено 1,00 $ из 1 $. Помощник снова заработает 1 декабря или когда администратор поднимет лимит.",
    actions: ["manual", "connect"],
  },
};
const ACTION_TEXT: Record<Action, string> = {
  connect: "Подключить свой ключ",
  add: "Включить кнопку «Добавить»",
  manual: "Записать вручную",
};

function Bubble({
  msg,
  onEdit,
}: {
  msg: ChatMessage;
  onEdit: (entryId: string) => void;
}) {
  if (msg.who === "me")
    return (
      <div className="as-me">
        <p>{msg.text}</p>
        <span className="as-meta">
          {msg.voice && (
            <>
              <Mic aria-label="Голосом" />
              {msg.voice} ·
            </>
          )}{" "}
          {msg.time}
        </span>
      </div>
    );
  return (
    <div className={`as-bot ${msg.facts ? "has-facts" : ""}`}>
      {msg.title && (
        <p className="as-bot-title">
          {msg.entryId && (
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
      <div className={`as-bot-foot ${msg.entryId ? "has-edit" : ""}`}>
        {msg.entryId && (
          <button
            type="button"
            className="as-edit"
            onClick={() => onEdit(msg.entryId!)}
          >
            <Pencil aria-hidden="true" />
            Изменить
          </button>
        )}
        <span className="as-time">{msg.time}</span>
      </div>
    </div>
  );
}

// Переписка для ИИ: что писал человек и что ответил помощник
type History = { role: "user" | "assistant"; text: string }[];

// Ответ бота одной строкой: «Записал расход. Сумма: −5 000 ₽; Расход: Продукты»
function asText(msg: ChatMessage): string {
  const facts = (msg.facts ?? []).map(([key, value]) => `${key}: ${value}`).join("; ");
  return [msg.title, msg.text, facts].filter(Boolean).join(". ").slice(0, 600);
}

export interface AssistantServer {
  ask: (text: string, history: History) => Promise<AssistantAnswer>;
  // Голос распознает сервер (есть ключ ChatGPT), иначе — браузер
  voice: boolean;
  transcribe: (audio: Blob, seconds: number) => Promise<string>;
  // Операция записана: подтянуть ее с сервера, чтобы «Изменить» ее нашло
  onRecorded: () => Promise<void>;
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
  onConnect: () => void;
  onUseAdd: () => void;
  onManual: () => void;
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
  onConnect,
  onUseAdd,
  onManual,
  notify,
}: Props) {
  const [text, setText] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [openedAt] = useState(clock);
  const recognition = useRef<Recognition | null>(null);
  const heard = useRef("");
  const failed = useRef(false);
  const elapsed = useRef(0);
  const first = useRef(true);
  // Запись звука для распознавания на сервере
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);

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
      if (answer.operationId) await api.onRecorded().catch(() => undefined);
      onChange((current) => ({
        ...current,
        chat: [
          ...current.chat,
          {
            id: newId(),
            who: "bot",
            date: today,
            time: clock(),
            ...(answer.title ? { title: answer.title } : {}),
            ...(answer.text ? { text: answer.text } : {}),
            ...(answer.facts ? { facts: answer.facts } : {}),
            ...(answer.operationId ? { entryId: answer.operationId } : {}),
          },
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
              date: today,
              time: clock(),
              text: error instanceof Error ? error.message : "Не получилось, повторите",
            },
          ],
        }));
    } finally {
      setWaiting(false);
    }
  }

  function send(raw: string, voice?: string) {
    const message = raw.trim();
    if (!message) return;
    const time = clock();
    const mine: ChatMessage = {
      id: newId(),
      who: "me",
      date: today,
      time,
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
            { ...result.reply, id: newId(), who: "bot", date: today, time: clock() },
          ],
        };
      });
      setWaiting(false);
    }, 900);
  }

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
          notify("Нет доступа к микрофону — напишите текстом");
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
        listener.lang = "ru-RU";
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
        if (audio.size < 500) return notify("Не расслышал. Скажите еще раз или напишите текстом");
        setWaiting(true);
        api
          .transcribe(audio, seconds)
          .then((text) => {
            setWaiting(false);
            if (text.trim()) send(text, voice);
            else notify("Не расслышал. Скажите еще раз или напишите текстом");
          })
          .catch((error: unknown) => {
            setWaiting(false);
            if (!api.onBlocked(error)) notify(error instanceof ApiError ? error.message : "Не получилось распознать запись");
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
        notify("Браузер не распознает речь. Напишите текстом или подключите ChatGPT — он распознает голос");
      else if (failed.current) {
        notify("Браузер не распознал речь — отправил пример фразы");
        send(DEMO_PHRASE, voice);
      } else notify("Не расслышал. Скажите еще раз или напишите текстом");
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
    const toEnd = () =>
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: first.current || reduced ? "auto" : "smooth",
      });
    toEnd();
    if (first.current) document.fonts?.ready.then(toEnd);
    first.current = false;
  }, [state.chat.length, waiting, recording]);

  const lines: ReactNode[] = [];
  let day = "";
  // Новому участнику без ключа показываем только подсказку.
  for (const msg of blocked === "nokey" ? [] : state.chat) {
    if (msg.date !== day) {
      day = msg.date;
      lines.push(
        <p key={"day-" + day} className="as-day">
          {dayName(day)}
        </p>,
      );
    }
    lines.push(<Bubble key={msg.id} msg={msg} onEdit={onEdit} />);
  }
  if (blocked) {
    const alert = server?.alert ?? ALERTS[blocked];
    if (day !== today)
      lines.push(
        <p key="day-alert" className="as-day">
          Сегодня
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
              {ACTION_TEXT[action]}
            </button>
          ))}
        </div>
        <div className="as-bot-foot">
          <span className="as-time">{openedAt}</span>
        </div>
      </div>,
    );
  }
  if (waiting)
    lines.push(
      <div key="wait" className="as-bot as-wait" role="status">
        <span className="as-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        Записываю…
      </div>,
    );

  return (
    <section className="as">
      <header className="screen-topbar as-top">
        <span />
        <h1>Помощник</h1>
        <span />
      </header>
      <div className="as-chat" aria-live="polite">
        {lines}
      </div>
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
              Отмена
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
              aria-label="Сообщение помощнику"
              placeholder={
                blocked === "nokey"
                  ? "Сначала подключите ИИ"
                  : blocked === "limit"
                    ? server
                      ? "Лимит на этот месяц исчерпан"
                      : "Помощник ждет 1 декабря"
                    : "Напишите сообщение"
              }
              disabled={Boolean(blocked)}
              enterKeyHint="send"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <button
              type="submit"
              className={`as-send ${text.trim() ? "is-on" : ""}`}
              aria-label="Отправить"
              disabled={!text.trim()}
            >
              <ArrowUp aria-hidden="true" />
            </button>
          </form>
        )}
      </div>
    </section>
  );
}
