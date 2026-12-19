import { addDays, isScheduled, scheduleAt } from "@evercoin/domain";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeftRight,
  Banknote,
  CalendarDays,
  ChartPie,
  ChevronRight,
  CirclePlay,
  CloudOff,
  FolderOpen,
  LayoutGrid,
  MessageSquareText,
  MessageCircle,
  Mic,
  Pointer,
  Repeat2,
  Search,
  ShoppingCart,
  Trash2,
} from "lucide-react";
import BottomNav, { type NavTab } from "./BottomNav";
import Home from "./Home";
import Feed, { newFeedMemory } from "./Feed";
import Stats from "./Stats";
import ArchivePage, { archivedAfter } from "./Archive";
import { bindNewTags, cleanTag, withTagItem } from "./Tags";
import Settings, { centsOf, initialTeam, personOf, usd, type Account, type Page, type Team } from "./Settings";
import Assistant, { type AssistantServer } from "./Assistant";
import ItemEditor from "./ItemEditor";
import AccountScreen, { type AccountActions } from "./AccountScreen";
import { lastAccount } from "./accounts";
import { withEdit, withLesson, type Lesson, type MemoryEdit } from "./memory";
import OperationComposer, { DeleteSheet, type Intent, type PlanMode } from "./OperationComposer";
import { onOpenFrom } from "./openFrom";
import { RemainderSheet } from "./OperationSheets";
import { repeatSummary } from "./RepeatSheet";
import { PaymentSheet, planWhen, type ReminderActions } from "./PlanSheets";
import { interestEntries, withDone, withInterestDone, withPlan, withoutPlan, type InterestPlan } from "./plans";
import {
  balanceOf,
  currencyOf,
  applyTemplate,
  createInitialState,
  relabelDemo,
  defaultColor,
  ensureInterestItems,
  interestItemOf,
  defaultDraft,
  entryById,
  loadState,
  localDate,
  newId,
  planFrom,
  saveState,
  setToday,
  today,
  type Entry,
  type FinanceItem,
  type FinanceState,
  type ChatCard,
  type ItemKind,
  type EditScope,
  type OperationDraft,
  type Plan,
  type Preferences,
  type RepeatRule,
  type ReportKind,
  boundItem,
} from "./data";
import { ActionSheet, BottomSheet, ScreenHeader, useToast } from "./ui";
import { fromRange, reveal, spanFor, type Span } from "./period";
import { ApiError, ai, auth, files, type AiStatus } from "./api";
import { disablePush } from "./pwa";
import { language, locale, setLanguage, t, textOf } from "./i18n";
import LockScreen from "./LockScreen";
import { GRACE_MS, clearPin, hasBiometric, hasPin } from "./lock";
import type { ServerStore, TagUndo } from "./server";
import { scrollScreen } from "./zoom";
import Tour from "./Tour";
import {
  FIRST_RUN,
  TOUR_SCREEN,
  markTipsSeen,
  tipsSeen,
  tourSteps,
  type TourId,
  type TourScreen,
} from "./tours";

// Демо-состояния по ссылке — то, до чего администратор сам не дойдет:
// ?demo=member — настройки помощника глазами участника; setup — первый
// вход администратора: подключение приложения-аутентификатора; closed —
// «Доступ закрыт»; nokey и limit — помощник без ключа ИИ и после лимита.
const demo = new URLSearchParams(location.search).get("demo") || "";

// Открытая папка главной — на этом устройстве: при запуске та же
const FOLD_KEY = "evercoin-home-fold";
function loadFold(): ItemKind | null {
  try {
    const saved = localStorage.getItem(FOLD_KEY);
    return saved === "income" || saved === "account" || saved === "expense" ? saved : null;
  } catch {
    return null;
  }
}

// Кнопка «Добавить» в центре меню: сначала вид операции.
// «Помощь»: темы по экранам. tour — показ на экране, sheet — шаги в окне
type HelpTopic = { id: string; icon: ReactNode; tour?: TourId; sheet?: "repeats" | "sms" };
const HELP_GROUPS: { id: string; topics: HelpTopic[] }[] = [
  {
    id: "home",
    topics: [
      { id: "record", icon: <ArrowLeftRight />, tour: "record" },
      { id: "period", icon: <CalendarDays />, tour: "period" },
      { id: "tile", icon: <Pointer />, tour: "tile" },
      { id: "folders", icon: <FolderOpen />, tour: "folders" },
      { id: "edit", icon: <LayoutGrid />, tour: "edit" },
    ],
  },
  { id: "center", topics: [{ id: "center", icon: <Mic />, tour: "center" }] },
  {
    id: "feed",
    topics: [
      { id: "search", icon: <Search />, tour: "search" },
      { id: "swipe", icon: <Trash2 />, tour: "swipe" },
    ],
  },
  { id: "stats", topics: [{ id: "ring", icon: <ChartPie />, tour: "ring" }] },
  {
    id: "settings",
    topics: [
      { id: "repeats", icon: <Repeat2 />, sheet: "repeats" },
      { id: "sms", icon: <MessageSquareText />, sheet: "sms" },
    ],
  },
];
const ADD_KINDS: { id: Intent; icon: ReactNode }[] = [
  { id: "expense", icon: <ShoppingCart /> },
  { id: "income", icon: <Banknote /> },
  { id: "transfer", icon: <ArrowLeftRight /> },
];

type Screen = "home" | "feed" | "stats" | "settings" | "assistant" | "help" | "archive" | "account";
const clockOf = (date: Date) =>
  `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
// «20:15» сегодня, «28.11, 20:15» в другой день
const whenOf = (date: Date) =>
  localDate(date) === localDate()
    ? clockOf(date)
    : `${String(date.getDate()).padStart(2, "0")}.${String(date.getMonth() + 1).padStart(2, "0")}, ${clockOf(date)}`;

// store — учет на сервере; без него — демо на данных этого браузера.
export default function App({
  store,
  onSignedOut,
  onExitDemo,
}: {
  store?: ServerStore;
  onSignedOut?: (notice?: string) => void;
  onExitDemo?: () => void;
}) {
  const [state, setState] = useState<FinanceState>(() => (store ? store.state() : loadState()));
  // Язык интерфейса — из настроек: свои у демо и у аккаунта, меняется и с другого
  // устройства. Переключаем до отрисовки экранов, чтобы они сразу были на нем
  if (language() !== state.preferences.language) setLanguage(state.preferences.language);
  const [lastSync, setLastSync] = useState(() => store?.lastSync ?? new Date());
  const [offline, setOffline] = useState(() => store?.offline ?? false);
  const [exportSheet, setExportSheet] = useState(false);
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;
  // Последнее состояние для ответа помощника, который приходит позже.
  const stateRef = useRef(state);
  const [screen, setScreen] = useState<Screen>(
    demo === "nokey" || demo === "limit"
      ? "assistant"
      : demo === "member" || demo === "setup" || demo === "closed"
        ? "settings"
        : "home",
  );
  // Страница настроек: на вложенных страницах нижнего меню нет.
  const [settingsPage, setSettingsPage] = useState<Page>(
    demo === "member"
      ? "assistant"
      : demo === "setup"
        ? "totp-setup"
        : demo === "closed"
          ? "closed"
          : "main",
  );
  const [team, setTeam] = useState<Team>(initialTeam);
  // Помощник: кнопка в центре меню начинает запись (или только открывает
  // чат — настройка «Запись с первого нажатия»), следующее нажатие
  // останавливает ее и отправляет.
  const [recording, setRecording] = useState(false);
  const [voiceSent, setVoiceSent] = useState(0);
  const [blocked, setBlocked] = useState<"" | "nokey" | "limit">(
    demo === "nokey" || demo === "limit" ? demo : "",
  );
  // Помощник на сервере: чьим ключом работает, лимит, голос
  const [aiInfo, setAiInfo] = useState<AiStatus | null>(null);
  // Окно «Добавить»: op — из нижнего меню, остальное — с вкладок «Запланировано»
  const [addSheet, setAddSheet] = useState<"" | "op" | Plan["mode"]>("");
  // Окно операции открыто на строке «Запланировано»
  const [planEdit, setPlanEdit] = useState<{ plan: Plan; isNew: boolean } | null>(null);
  // Операция записывается по напоминанию: вместе с ней отмечается его дата
  const [settle, setSettle] = useState<{ plan?: Plan; interest?: InterestPlan } | null>(null);
  const [payment, setPayment] = useState<InterestPlan | null>(null);
  const paymentIds = useRef<{ row: InterestPlan | null; ids: string[] }>({ row: null, ids: [] });
  // Вкладка «Запланировано»; только что сохраненная строка подсвечивается
  const [planTab, setPlanTab] = useState<Plan["mode"]>("operation");
  const [freshPlan, setFreshPlan] = useState("");
  // Показ на экране: из «Помощи» (back — вернуться в нее) или при первом
  // входе на экран (first)
  const [tour, setTour] = useState<{ ids: TourId[]; first?: TourScreen; back?: boolean } | null>(null);
  // Экраны, где показать нечего (нет счетов, лента пустая): до перезапуска не пробуем
  const tourEmpty = useRef(new Set<TourScreen>());
  const [helpSheet, setHelpSheet] = useState<"" | "repeats" | "sms">("");
  useEffect(() => {
    if (!freshPlan) return;
    const timer = window.setTimeout(() => setFreshPlan(""), 3000);
    return () => window.clearTimeout(timer);
  }, [freshPlan]);
  const [intent, setIntent] = useState<Intent | undefined>();
  // Период плашки общий для главной, ленты и статистики.
  const [span, setSpan] = useState<Span>(() => spanFor(state.preferences.period));
  const [filterId, setFilterId] = useState<string | null>(null);
  const [feedMemory, setFeedMemory] = useState(newFeedMemory);
  // Лента с отбором из карточки помощника: «Показать в ленте»
  const [feedIds, setFeedIds] = useState<string[] | null>(null);
  const [report, setReport] = useState<ReportKind | undefined>();
  const [editing, setEditing] = useState(false);
  const [fold, setFoldState] = useState(loadFold);
  function setFold(next: ItemKind | null) {
    setFoldState(next);
    try {
      if (next) localStorage.setItem(FOLD_KEY, next);
      else localStorage.removeItem(FOLD_KEY);
    } catch {
      // Без памяти папка просто не запомнится
    }
  }
  const [editor, setEditor] = useState<FinanceItem | null>(null);
  // Счет «Долги», из которого выносят долг: с него уйдут деньги нового счета
  const [splitFrom, setSplitFrom] = useState<string | undefined>();
  // Экран счета
  const [accountId, setAccountId] = useState("");
  // Код-пароль этого устройства: свой у демо и у каждого вошедшего
  const lockScope = store ? `u${store.user.id}` : "demo";
  const lockOn = () => hasPin(lockScope);
  const [locked, setLocked] = useState(() => hasPin(lockScope));
  // Ушли из приложения: без «3 минуты без кода» — блокировка сразу,
  // с ней — если не было дольше трех минут
  useEffect(() => {
    let hiddenAt = 0;
    function onVisibility() {
      if (!lockOn()) return;
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        if (!stateRef.current.preferences.gracePeriod) setLocked(true);
      } else if (hiddenAt && Date.now() - hiddenAt > GRACE_MS) setLocked(true);
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
    // lockOn проверяет сохраненный код этого устройства
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockScope]);
  const [operation, setOperation] = useState<OperationDraft | null>(null);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<FinanceItem | null>(null);
  const [resetConfirm, setResetConfirm] = useState(false);
  // Сообщение снизу; undo — кнопка «Отменить» рядом с ним
  const { toast, show: showToast } = useToast();
  // Операция с повтором, удаляемая свайпом в ленте: сначала вопрос
  const [feedDelete, setFeedDelete] = useState<Entry | null>(null);
  const saveLock = useRef(false);
  const draftId = useRef<string | null>(null);
  const itemSaveLock = useRef(false);
  const closeAttempt = useRef<{ accountId: string; targetId: string; id: string } | null>(null);
  const notify = useCallback(
    (message: string, undo?: () => void) => showToast(message, { undo }),
    [showToast],
  );
  // Ошибка ввода на карточке и в операции — то же сообщение снизу
  const warn = useCallback((message: string) => showToast(message, { alert: true }), [showToast]);
  useEffect(() => {
    document.documentElement.dataset.theme = "light";
  }, []);
  // Сервер: изменения с других устройств и операции по повторам — раз в минуту
  // и при возврате на вкладку; ошибки записи — сообщением.
  const refreshed = useRef(false);
  useEffect(() => {
    if (!store) return;
    const stop = store.listen({
      onState: (next) => {
        stateRef.current = next;
        setState(next);
        setLastSync(store.lastSync);
      },
      onError: notify,
      onSignedOut: () => signedOut.current?.(t("app.sessionEnded")),
      onOffline: (value) => {
        setOffline(value);
        setLastSync(store.lastSync);
      },
    });
    // Сразу после открытия — сверка с сервером: книга могла открыться
    // с копии устройства
    if (!refreshed.current) {
      refreshed.current = true;
      void store.refresh();
    }
    // Без связи проверяем чаще: как только сервер ответит, плашка уйдет
    const timer = window.setInterval(() => {
      // Приложение открыто за полночь: запланированное на новый день — уже в ленте
      setToday(localDate());
      void store.sync();
    }, store.offline ? 15_000 : 60_000);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      setToday(localDate());
      void store.sync();
    };
    const onOnline = () => void store.sync();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      stop();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }, [store, notify, offline]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (addSheet) setAddSheet("");
      else if (pendingDelete) setPendingDelete(null);
      else if (resetConfirm) setResetConfirm(false);
      else if (payment) setPayment(null);
      else if (operation) closeOperation();
      else if (editor) setEditor(null);
      else {
        setScreen("home");
        setSettingsPage("main");
        setRecording(false);
        setEditing(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [addSheet, pendingDelete, resetConfirm, operation, editor, payment]);

  // Помощник на сервере: есть ли ключ и не кончился ли лимит — при входе
  // и при переходах между экранами (ключ могли подключить в настройках)
  const refreshAi = useCallback(() => {
    if (!store || store.offline) return;
    ai.status()
      .then((status) => {
        setAiInfo(status);
        setBlocked(status.source === "none" ? "nokey" : status.active ? "" : "limit");
      })
      .catch(() => undefined);
  }, [store]);
  useEffect(() => {
    refreshAi();
  }, [refreshAi, screen, settingsPage]);
  // Запись прекращается вместе с доступом к помощнику и при уходе с его экрана.
  useEffect(() => {
    if (blocked || locked || screen !== "assistant" || operation || editor) setRecording(false);
  }, [blocked, locked, screen, operation, editor]);

  function updateState(next: FinanceState) {
    const prev = stateRef.current;
    stateRef.current = next;
    setState(next);
    if (store) return store.commit(prev, next);
    if (!saveState(next)) notify(t("app.savedInTab"));
    return Promise.resolve(true);
  }
  function updateWith(change: (current: FinanceState) => FinanceState) {
    return updateState(change(stateRef.current));
  }
  // Метки. На сервере — одним запросом по метке: правка каждой операции
  // через planChanges — сотни запросов. Экран меняем сразу, без commit
  function showLocal(next: FinanceState) {
    stateRef.current = next;
    setState(next);
  }
  function deleteTag(name: string) {
    if (store?.offline) return warn(t("app.noServer"));
    const prev = stateRef.current;
    const tagged = new Set<string>();
    const entries = prev.entries.map((entry) => {
      if (!entry.tags.includes(name)) return entry;
      tagged.add(entry.id);
      return { ...entry, tags: entry.tags.filter((tag) => tag !== name) };
    });
    const owner = boundItem(prev, name);
    const next = { ...prev, entries, tagItems: withTagItem(prev.tagItems, name, null) };
    let undo: Promise<TagUndo | null> | null = null;
    if (store) {
      showLocal(next);
      undo = store.deleteTag(name);
    } else updateState(next);
    notify(t("tags.deleted", { count: tagged.size }), () => {
      const current = stateRef.current;
      const back = {
        ...current,
        tagItems: owner ? withTagItem(current.tagItems, name, owner) : current.tagItems,
        entries: current.entries.map((entry) =>
          tagged.has(entry.id) && !entry.tags.includes(name) ? { ...entry, tags: [...entry.tags, name] } : entry,
        ),
      };
      if (store && undo) {
        void undo.then(async (info) => {
          if (info && await store.restoreTag(info)) notify(t("tags.restored"));
        });
        return;
      }
      updateState(back);
      notify(t("tags.restored"));
    });
  }
  function renameTag(from: string, raw: string): boolean {
    if (store?.offline) {
      warn(t("app.noServer"));
      return false;
    }
    const to = cleanTag(raw);
    if (!to) {
      warn(t("tags.empty_name"));
      return false;
    }
    if (to === from) return true;
    const current = stateRef.current;
    const taken =
      current.entries.some((entry) =>
        entry.tags.some((tag) => tag !== from && tag.toLowerCase() === to.toLowerCase()),
      ) ||
      Object.keys(current.tagItems ?? {}).some((tag) => tag !== from && tag.toLowerCase() === to.toLowerCase());
    if (taken) {
      warn(t("tags.taken", { name: to }));
      return false;
    }
    const owner = boundItem(current, from);
    const next = {
      ...current,
      tagItems: owner ? withTagItem(withTagItem(current.tagItems, from, null), to, owner) : current.tagItems,
      entries: current.entries.map((entry) =>
        entry.tags.includes(from) ? { ...entry, tags: entry.tags.map((tag) => (tag === from ? to : tag)) } : entry,
      ),
    };
    if (store) {
      showLocal(next);
      store.renameTag(from, to);
    } else updateState(next);
    return true;
  }
  // Метка — подгруппа статьи или общая (itemId null)
  function bindTag(name: string, itemId: string | null) {
    if (store?.offline) return warn(t("app.noServer"));
    updateWith((current) => ({ ...current, tagItems: withTagItem(current.tagItems, name, itemId) }));
  }
  function setPreferences(preferences: Preferences) {
    if (preferences.period !== state.preferences.period)
      setSpan(spanFor(preferences.period));
    const from = language();
    if (preferences.language !== from) {
      setLanguage(preferences.language);
      // В демо названия и переписка-пример переходят на новый язык
      if (!store) return updateState({ ...relabelDemo(state, from), preferences });
    }
    updateState({ ...state, preferences });
  }
  function navigate(next: Screen) {
    setScreen(next);
    scrollScreen(0);
  }
  // Архив: с главной, из настроек и из ответа помощника; «Назад» — туда же
  const [archivePlace, setArchive] = useState<{ kind: ItemKind; from: Screen }>({ kind: "account", from: "settings" });
  function openArchive(kind: ItemKind = "account") {
    if (screen !== "archive") setArchive({ kind, from: screen });
    navigate("archive");
  }
  // Кнопка карточки помощника: экран приложения
  function openFromCard(open: NonNullable<ChatCard["open"]>) {
    if (open.to === "archive") return openArchive(open.kind);
    if (open.to === "memory") {
      setSettingsPage("memory");
      return navigate("settings");
    }
    setFold(open.kind ?? null);
    navigate("home");
  }
  // Счет или статья снова среди плиток главной
  async function restoreItem(item: FinanceItem) {
    if (store?.offline) return warn(t("app.noServer"));
    if (itemSaveLock.current) return;
    itemSaveLock.current = true;
    const ok = await updateWith((current) => ({
      ...current,
      items: current.items.map((row) => (row.id === item.id ? { ...row, archived: false } : row)),
    }));
    itemSaveLock.current = false;
    if (ok) notify(t("archive.restored", { name: item.name }));
  }
  // Нажали на уведомление по SMS — переписка с помощником. Начатая операция
  // или карточка не теряется: чат под ней, виден после закрытия
  useEffect(
    () =>
      onOpenFrom(() => {
        setTour(null);
        setAddSheet("");
        setHelpSheet("");
        setEditing(false);
        navigate("assistant");
      }),
    [],
  );
  // Новый вход в ленту — поиск пустой и лента с начала. Из операции
  // возвращаемся без входа: поиск и место прежние
  function enterFeed(filter: string | null, ids: string[] | null) {
    setFilterId(filter);
    setFeedIds(ids);
    setFeedMemory(newFeedMemory());
    navigate("feed");
  }
  // Счет с главной: кредит, карта с лимитом, вклад, вложения, долги
  function openAccount(id: string) {
    setAccountId(id);
    navigate("account");
  }
  const openedAccount = screen === "account" ? state.items.find((item) => item.id === accountId && !item.archived) : undefined;
  const accountActions: AccountActions = {
    onBack: () => navigate("home"),
    onEdit: setEditor,
    onFeed: openFeed,
    onDraft: (draft, row) => {
      openOperation(draft);
      if (row) setSettle({ interest: row });
    },
    onPay: setPayment,
    onRemind: (draft) => {
      const { sourceId = "", targetId = "", who, whoKind } = draft;
      if (!sourceId || !targetId) return notify(t("app.addAccountFirst"));
      const date = addDays(today, 7);
      openOperation({ ...draft, date });
      setPlanEdit({ isNew: true, plan: { id: newId(), mode: "reminder", before: 0, sourceId, targetId, amount: 0, note: "", tags: [], repeat: null, date, who, whoKind } });
    },
    onSplit: (debts, one) => {
      addItem("account");
      const org = one.org ? "org" : "person";
      setSplitFrom(debts.id);
      setEditor((made) => made && {
        ...made,
        name: t("acc.splitName", { name: one.name }),
        icon: one.org ? "building" : "person",
        accountType: "loan",
        currency: currencyOf(debts),
        included: debts.included,
        terms: { view: `${org}-${one.sum > 0 ? "lent" : "loan"}`, who: one.name, sum: Math.abs(one.sum) },
      });
    },
    onChange: async (change, message) => {
      if (store?.offline) {
        warn(t("app.noServer"));
        return false;
      }
      const ok = await updateWith(change);
      if (ok && message) notify(message);
      return ok;
    },
    onMove: moveRest,
    onError: warn,
  };
  // Счет ушел в архив или удален на другом устройстве
  useEffect(() => {
    if (screen === "account" && !openedAccount) setScreen("home");
  }, [screen, openedAccount]);
  // Лента — операции по дням, Статистика — категории, график и таблица.
  function openFeed(id?: string) {
    setReport(undefined);
    enterFeed(id || null, null);
  }
  function openStats(kind?: ReportKind) {
    setFilterId(null);
    setReport(kind);
    navigate("stats");
  }
  // «Помощь» → тема: нужный экран и показ на нем
  function startTour(id: TourId) {
    const where = TOUR_SCREEN[id];
    if (where === "feed") openFeed();
    else if (where === "stats") openStats();
    else {
      // Показ на главной — по всем папкам в ряд: плитки должны быть видны
      setFold(null);
      navigate("home");
    }
    setTour({ ids: [id], back: true });
  }
  // Первый вход на главную, в ленту и статистику: показ один раз, после
  // экрана загрузки и не поверх окон
  useEffect(() => {
    if (tour || locked || operation || editor || editing || addSheet) return;
    if (screen !== "home" && screen !== "feed" && screen !== "stats") return;
    const where: TourScreen = screen;
    if (tipsSeen(where) || tourEmpty.current.has(where)) return;
    const timer = window.setInterval(() => {
      const boot = document.getElementById("boot");
      if (boot && !boot.classList.contains("is-gone")) return;
      window.clearInterval(timer);
      setTour({ ids: FIRST_RUN[where], first: where });
    }, 300);
    return () => window.clearInterval(timer);
  }, [tour, locked, operation, editor, editing, addSheet, screen]);
  const center = state.preferences.center;
  const tourList = useMemo(
    () => (tour ? tour.ids.flatMap((id) => tourSteps(id, center)) : []),
    [tour, center],
  );
  // Из карточки помощника: лента только с ее операциями, период — от первой
  // до последней из них
  function showFeedIds(ids: string[]) {
    const wanted = new Set(ids);
    const dates = state.entries.filter((entry) => wanted.has(entry.id)).map((entry) => entry.date).sort();
    // Операции на потом — не в ленте, а в «Запланировано»
    if (!dates.length && state.planned?.some((entry) => wanted.has(entry.id))) {
      setSettingsPage("recurring");
      setPlanTab("operation");
      return navigate("settings");
    }
    if (!dates.length) return notify(t("assistant.card.feedGone"));
    setSpan((current) => fromRange(current, dates[0]!, dates[dates.length - 1]!));
    enterFeed(null, ids);
  }
  // «Открыть статистику» за период ответа
  function openStatsFor(stats: { from: string; to: string; kind?: "expense" | "income" }) {
    setSpan((current) => fromRange(current, stats.from, stats.to));
    openStats(stats.kind);
  }
  function pressAssistant() {
    if (state.preferences.center === "add") {
      setAddSheet("op");
      return;
    }
    // Без ключа и после лимита запись не начинается: помощник сразу
    // говорит, что делать.
    if (blocked) {
      navigate("assistant");
      return;
    }
    // Запись с первого нажатия — сразу; иначе первое нажатие открывает
    // чат, запись — со второго
    if (screen !== "assistant") {
      navigate("assistant");
      if (state.preferences.voiceOnOpen) setRecording(true);
    } else if (recording) {
      setRecording(false);
      setVoiceSent((count) => count + 1);
    } else setRecording(true);
  }
  function selectTab(tab: NavTab) {
    setRecording(false);
    if (tab === "settings") setSettingsPage("main");
    if (tab === "feed") openFeed();
    else if (tab === "stats") openStats();
    else navigate(tab);
  }
  function closeOperation() {
    setOperation(null);
    setPlanEdit(null);
    setSettle(null);
  }
  function openOperation(
    values: Partial<OperationDraft> = {},
    entryId: string | null = null,
  ) {
    const fallbackAccount = state.items.find(
      (item) => item.kind === "account" && !item.archived,
    );
    const fallbackExpense = state.items.find(
      (item) => item.kind === "expense" && !item.archived,
    );
    const initial = {
      ...defaultDraft(),
      sourceId: fallbackAccount?.id || "",
      targetId: fallbackExpense?.id || "",
      ...values,
    };
    if (!initial.sourceId || !initial.targetId) {
      notify(t("app.addAccountFirst"));
      return;
    }
    setOperation(initial);
    setEditingEntryId(entryId);
    setIntent(undefined);
    setPlanEdit(null);
    setSettle(null);
    saveLock.current = false;
    draftId.current = null;
  }
  // Операция из ленты, переписки помощника или списка повторов.
  function editEntry(id: string) {
    const entry = entryById(state, id);
    if (!entry) {
      notify(t("app.alreadyDeleted"));
      return;
    }
    // День операции еще не наступил — она в «Запланировано»
    const ahead = entry.date > today ? state.plans?.find((plan) => plan.op === id) : undefined;
    if (ahead) return openPlan(ahead);
    // Проценты черновиком помощника не становятся: пометку вернет saveOperation
    const { targetAmount, origin, ...rest } = entry;
    openOperation(
      {
        ...rest,
        ...(origin === "assistant" ? { origin } : {}),
        amount: String(entry.amount / 100),
        ...(targetAmount !== undefined ? { targetAmount: String(targetAmount / 100) } : {}),
      },
      entry.id,
    );
  }
  // «Добавить»: вид выбран, расход или источник дохода — в окне выбора.
  // Счет — тот, с которого записывали в последний раз.
  function openNew(kind: Intent, mode?: Plan["mode"]) {
    const accounts = state.items.filter(
      (item) => item.kind === "account" && !item.archived,
    );
    // Самая поздняя операция со счета — одним проходом, без сортировки тысяч
    const open = new Set(accounts.map((item) => item.id));
    let last: Entry | undefined;
    for (const entry of state.entries)
      if (open.has(entry.sourceId) && (!last || entry.date > last.date)) last = entry;
    const account = last?.sourceId || accounts[0]?.id || "";
    setAddSheet("");
    // Новая строка «Запланировано»: сразу «Каждый месяц» с сегодняшнего дня
    const repeat = mode ? { every: 1, unit: "month" as const, until: "", anchor: today } : null;
    const draft = {
      ...defaultDraft(),
      sourceId: kind === "income" ? "" : account,
      targetId: kind === "income" ? account : "",
      repeat,
    };
    setOperation(draft);
    setEditingEntryId(null);
    setIntent(kind);
    setSettle(null);
    setPlanEdit(mode ? { isNew: true, plan: { ...draft, id: newId(), mode, before: 0, amount: 0, targetAmount: undefined } } : null);
    saveLock.current = false;
    draftId.current = null;
  }
  // ---------- «Запланировано» ----------
  const planTime = (plan?: Pick<Plan, "time">) => plan?.time ?? state.preferences.repeatTime;
  // В демо никто не запишет операцию в 09:00: сегодняшняя — сразу
  const isLate = (plan?: Pick<Plan, "time">) => !store || clockOf(new Date()) >= planTime(plan);
  function openPlan(plan: Plan) {
    openOperation({
      sourceId: plan.sourceId,
      targetId: plan.targetId,
      ...(plan.who ? { who: plan.who, ...(plan.whoKind ? { whoKind: plan.whoKind } : {}) } : {}),
      amount: plan.amount ? String(plan.amount / 100) : "",
      ...(plan.targetAmount ? { targetAmount: String(plan.targetAmount / 100) } : {}),
      date: plan.date,
      note: plan.note,
      tags: plan.tags,
      repeat: plan.repeat,
    });
    setPlanEdit({ plan, isNew: false });
  }
  const centsFrom = (text: string) => Math.round(Number(text.replace(",", ".") || "0") * 100);
  const sidesOf = (draft: OperationDraft) => ({
    sourceId: draft.sourceId,
    targetId: draft.targetId,
    amount: centsFrom(draft.amount),
    ...(draft.targetAmount ? { targetAmount: centsFrom(draft.targetAmount) } : {}),
    note: draft.note,
    tags: draft.tags,
    who: draft.who,
    whoKind: draft.whoKind,
  });
  // Будущая операция без повтора хранится в книге операцией: на ее месте —
  // новая строка «Запланировано»
  function putPlan(current: FinanceState, plan: Plan): [FinanceState, Plan] {
    if (plan.op !== plan.id) return [withPlan(current, plan), plan];
    const { op: _op, ...rest } = plan;
    const fresh = { ...rest, id: newId() };
    return [withPlan(withoutPlan(current, plan.id), fresh), fresh];
  }
  async function savePlan(draft: OperationDraft, mode: Plan["mode"], before: number) {
    if (!planEdit) return;
    if (store?.offline) return warn(t("app.noServer"));
    const { isNew, plan: old } = planEdit;
    const { targetAmount: _target, ...kept } = old;
    const plan: Plan = { ...kept, ...sidesOf(draft), mode, before: mode === "reminder" ? before : 0, repeat: draft.repeat, date: draft.date };
    const now = mode === "operation" && plan.date <= today && isLate(plan);
    // Первая дата — сегодня, время прошло: операция записывается сразу, повтор — от нее
    if (now && isNew) return saveOperation({ ...draft, date: today });
    if (saveLock.current) return;
    saveLock.current = true;
    const [next, saved] = putPlan(stateRef.current, plan);
    const ok = await updateState({ ...next, tagItems: bindNewTags(next, { ...draft, id: "" }) });
    saveLock.current = false;
    if (!ok) return;
    if (now) return recordPlan({ ...draft, date: today }, saved);
    closeOperation();
    setPlanTab(mode);
    setFreshPlan(saved.id);
    notify(t(isNew ? "plans.added" : "plans.saved", { when: planWhen(saved, planTime(saved), isLate(saved)) }));
  }
  // «Записать сейчас»: операция — сегодня, повтор — к следующей дате
  const planTarget = (plan: Plan): NonNullable<Entry["settlement"]> => ({
    kind: plan.op === plan.id ? "future" : "repeat", id: plan.id, date: plan.date,
  });
  async function recordPlan(draft: OperationDraft, plan: Plan) {
    if (store?.offline) return warn(t("app.noServer"));
    if (saveLock.current) return;
    saveLock.current = true;
    const current = stateRef.current;
    const entry: Entry = { id: (draftId.current ??= newId()), ...sidesOf(draft), date: today, repeat: null, settled: true, settlement: planTarget(plan) };
    const ok = await updateState({
      ...withDone({ ...current, entries: [entry, ...current.entries.filter((row) => row.id !== entry.id)] }, plan),
      tagItems: bindNewTags(current, entry),
    });
    saveLock.current = false;
    if (!ok) return;
    closeOperation();
    notify(t("app.operationSaved"));
  }
  async function deletePlan() {
    if (!planEdit) return;
    if (store?.offline) return warn(t("app.noServer"));
    const { plan } = planEdit;
    if (!(await updateState(withoutPlan(stateRef.current, plan.id)))) return;
    closeOperation();
    notify(t(`plans.deleted.${plan.mode === "reminder" ? "reminder" : plan.repeat ? "repeat" : "once"}`));
  }
  const planMode: PlanMode | undefined = planEdit
    ? {
        isNew: planEdit.isNew,
        mode: planEdit.plan.mode,
        before: planEdit.plan.before,
        time: planTime(planEdit.plan),
        late: isLate(planEdit.plan),
        onSave: (draft, mode, before) => void savePlan(draft, mode, before),
        onRecord: (draft) => void recordPlan(draft, planEdit.plan),
      }
    : undefined;
  // Карточки «Напоминание на сегодня» над лентой
  const reminders: ReminderActions = {
    onRecord: (plan) => {
      openPlan({ ...plan, date: today, repeat: null });
      setPlanEdit(null);
      setSettle({ plan });
    },
    onSkip: (plan) => {
      if (store?.offline) return warn(t("app.noServer"));
      void updateWith((current) => withDone(current, plan)).then((ok) => {
        if (!ok) return;
        notify(t("plans.skipped"), () => {
          // Разовое напоминание ушло из списка — вернется новой строкой
          void updateWith((current) => withPlan(current, current.plans?.some((row) => row.id === plan.id) ? plan : { ...plan, id: newId() }));
        });
      });
    },
    onRecordInterest: (row) => {
      const { account } = row;
      const payer = row.payer ?? (isScheduled(account.terms) ? lastAccount(stateRef.current, currencyOf(account), account.id) : undefined);
      if (payer) return setPayment({ ...row, payer });
      openOperation({
        sourceId: row.side === "debt" ? account.id : (row.item?.id ?? ""),
        targetId: row.side === "debt" ? (row.item?.id ?? "") : (row.payout ?? account).id,
        amount: row.interest ? String(row.interest / 100) : "",
      });
      setSettle({ interest: row });
    },
    onSkipInterest: skipInterest,
  };
  function skipInterest(row: InterestPlan) {
    if (store?.offline) return warn(t("app.noServer"));
    void updateWith((current) => withInterestDone(current, row.account.id, row.date)).then((ok) => {
      if (!ok) return;
      setPayment(null);
      notify(t("plans.skipped"));
    });
  }
  // Платеж по кредиту: проценты — расход, остальное — перевод на кредит
  async function savePayment(row: InterestPlan, interest: number, principal: number) {
    if (store?.offline) return warn(t("app.noServer"));
    if (saveLock.current || !row.payer || (interest > 0 && !row.item)) return;
    saveLock.current = true;
    const { account } = row;
    // Один платеж в конце срока: вернули часть — напоминание остается до остатка
    const closes = account.terms?.method !== "end" || row.date <= today;
    // Потерялся ответ — при повторе того же платежа UUID остаются прежними.
    if (paymentIds.current.row !== payment) paymentIds.current = { row: payment, ids: [] };
    const { ids } = paymentIds.current;
    const made: Entry[] = interestEntries({ ...row, interest, principal }, today).map(({ origin: _origin, ...entry }, index) => ({
      ...entry, id: (ids[index] ??= newId()), settled: true,
      settlement: { kind: closes ? "interest" : "partial", id: account.id, date: row.date },
    }));
    const ok = await updateWith((current) => {
      const next = { ...current, entries: [...made, ...current.entries.filter((entry) => !made.some((part) => part.id === entry.id))] };
      return closes ? withInterestDone(next, account.id, row.date) : next;
    });
    saveLock.current = false;
    if (!ok) return;
    setPayment(null);
    notify(t(isScheduled(account.terms) ? "acc.pay.saved" : "plans.paymentSaved"));
  }
  // Повтор операции — строка «Запланировано»: уходит вместе с ней
  const dropRepeat = (current: FinanceState, id: string): FinanceState => ({
    ...withoutPlan(current, current.entries.find((entry) => entry.id === id)?.planId),
    entries: current.entries.map((entry) => (entry.id === id ? { ...entry, repeat: null } : entry)),
  });
  // Корзина в окне операции: удалить операцию или только ее повтор —
  // прошлые операции остаются в ленте.
  function deleteEntry(repeatOnly: boolean) {
    if (store?.offline) return warn(t("app.noServer"));
    if (!editingEntryId) return;
    updateState(repeatOnly ? dropRepeat(state, editingEntryId) : {
      ...state,
      entries: state.entries.filter((entry) => entry.id !== editingEntryId),
    });
    closeOperation();
    setEditingEntryId(null);
    const entry = entryById(state, editingEntryId);
    notify(repeatOnly ? t("app.repeatDeleted") : entry ? deletedText(entry) : t("app.operationDeleted"));
  }
  // Удалили операцию счета, который в архиве: остаток там изменился, на главной
  // этого не видно — говорим сразу
  function deletedText(entry: Entry) {
    const left = archivedAfter(state, entry);
    return left ? t("archive.deleted", left) : t("app.operationDeleted");
  }
  // Свайп в ленте: восстановление сохраняет номер и исходный повтор.
  function removeEntry(entry: Entry) {
    if (store?.offline) return warn(t("app.noServer"));
    setFeedDelete(null);
    const text = deletedText(entry);
    if (store) {
      void store.removeOperation(entry.id).then((rev) => {
        if (rev === null) return;
        notify(text, () => {
          void store.restoreOperation(entry.id, rev).then((ok) => {
            if (ok) notify(t("app.operationRestored"));
          });
        });
      });
      return;
    }
    updateWith((current) => ({
      ...current,
      entries: current.entries.filter((item) => item.id !== entry.id),
    }));
    notify(text, () => {
      updateWith((current) => ({ ...current, entries: [...current.entries, entry] }));
      notify(t("app.operationRestored"));
    });
  }
  async function saveOperation(draft: OperationDraft, scope?: EditScope, lessons: Lesson[] = []) {
    if (store?.offline) return warn(t("app.noServer"));
    if (saveLock.current) return;
    saveLock.current = true;
    const { targetAmount, repeat, ...rest } = draft;
    // Проценты и после правки — «Автоначисление», как на сервере
    const before = state.entries.find((previous) => previous.id === editingEntryId);
    const interest = before?.origin === "interest";
    const entry: Entry = {
      ...rest,
      repeat,
      ...(before?.planId ? { planId: before.planId } : {}),
      ...(settle ? { settled: true as const } : {}),
      ...(settle?.plan ? { settlement: planTarget(settle.plan) } : {}),
      ...(settle?.interest ? { settlement: {
        kind: "interest" as const, id: settle.interest.account.id, date: settle.interest.date,
      } } : {}),
      ...(interest ? { origin: "interest" as const } : {}),
      // Магазин и карта из SMS остаются у операции и после правки
      ...(before?.place ? { place: before.place } : {}),
      ...(before?.card ? { card: before.card } : {}),
      id: editingEntryId ?? (draftId.current ??= newId()),
      ...(scope ? { scope } : {}),
      amount: Math.round(Number(draft.amount.replace(",", ".")) * 100),
      // Окно операции оставляет «Зачислено» только у перевода между валютами
      ...(targetAmount ? { targetAmount: Math.round(Number(targetAmount.replace(",", ".")) * 100) } : {}),
    };
    // День еще не наступил — это строка «Запланировано», а не операция
    const ahead = entry.date > today;
    let next: FinanceState = {
      ...state,
      entries: ahead
        ? state.entries.filter((previous) => previous.id !== editingEntryId)
        : editingEntryId
          ? state.entries.map((previous) => (previous.id === editingEntryId ? entry : previous))
          : [entry, ...state.entries.filter((previous) => previous.id !== entry.id)],
    };
    let planned: Plan | undefined;
    if (ahead) {
      const { mode, before: days, ...schedule } = repeat ?? { mode: undefined, before: undefined };
      planned = {
        ...sidesOf(draft),
        id: editingEntryId ? newId() : entry.id,
        mode: mode ?? "operation",
        before: days ?? 0,
        repeat: repeat && (scheduleAt(schedule as RepeatRule, entry.date) as RepeatRule),
        date: entry.date,
      };
      next = withPlan(withoutPlan(next, before?.planId), planned);
    } else if (!store) {
      // Сервер ведет повтор операции сам, в демо — здесь
      const plan = planFrom(entry, entry.planId ?? newId());
      next = { ...next, plans: [...(next.plans ?? []).filter((row) => row.id !== entry.planId), ...(plan ? [plan] : [])] };
      if (plan) entry.planId = plan.id;
      else delete entry.planId;
    }
    if (settle?.plan) next = withDone(next, settle.plan);
    if (settle?.interest) next = withInterestDone(next, settle.interest.account.id, settle.interest.date);
    const learned = lessons.reduce<{ list: FinanceState["memories"]; said: string[] }>(
      (made, lesson) => {
        const next = withLesson(made.list, lesson);
        if (!next) return made;
        const item = state.items.find((row) => row.id === lesson.itemId)?.name ?? "";
        return { list: next.list, said: [...made.said, t("memory.learnedSay", { name: next.entry.name, item })] };
      },
      { list: state.memories, said: [] },
    );
    const ok = await updateState({ ...next, tagItems: bindNewTags(state, entry), memories: learned.list });
    saveLock.current = false;
    if (!ok) return;
    // Правка из ленты период не меняет: человек возвращается к тому, что искал
    if (!ahead && !(screen === "feed" && editingEntryId)) setSpan((current) => reveal(current, entry.date));
    // Операция по плану записана сразу — остаемся в «Запланировано»
    if (planEdit && entry.planId) setFreshPlan(entry.planId);
    closeOperation();
    setEditingEntryId(null);
    notify(
      planned
        ? t("plans.added", { when: planWhen(planned, planTime(), isLate()) })
        : editingEntryId
          ? learned.said.join(". ") || t("app.operationChanged")
          : t("app.operationSaved"),
    );
  }
  function addItem(kind: ItemKind) {
    setSplitFrom(undefined);
    setEditor({
      id: newId(),
      kind,
      name: "",
      icon:
        kind === "account" ? "wallet" : kind === "expense" ? "cart" : "money",
      opening: 0,
      budget: 0,
      included: true,
      goal: false,
      ...(kind === "account" ? { currency: state.preferences.currency } : {}),
      color: defaultColor(
        kind,
        state.items.filter((item) => item.kind === kind).length,
      ),
    });
  }
  // Перестановка плиток в режиме изменения: плитки поля встают в порядке
  // ids на те же места в общем списке
  function orderItems(kind: ItemKind, ids: string[]) {
    if (store?.offline) return warn(t("app.noServer"));
    updateWith((current) => {
      const byId = new Map(current.items.map((item) => [item.id, item]));
      const slots = current.items.flatMap((item, index) =>
        item.kind === kind && !item.archived && ids.includes(item.id) ? [index] : [],
      );
      if (slots.length !== ids.length) return current;
      const items = [...current.items];
      slots.forEach((slot, index) => (items[slot] = byId.get(ids[index])!));
      return items.every((item, index) => item === current.items[index]) ? current : { ...current, items };
    });
  }
  async function saveItem(item: FinanceItem, desiredBalance?: number, edit?: MemoryEdit, moves: Omit<Entry, "id">[] = []) {
    if (store?.offline) return warn(t("app.noServer"));
    if (itemSaveLock.current) return;
    itemSaveLock.current = true;
    const original = state.items.find((previous) => previous.id === item.id);
    const saved = { ...item };
    // Операция открытия: деньги пришли на карту или ушли с нее, остаток — из нее
    const entries = moves.length ? [...moves.map((move) => ({ ...move, id: newId() })), ...state.entries] : state.entries;
    if (item.kind === "account" && desiredBalance !== undefined)
      saved.opening =
        item.opening + desiredBalance - balanceOf({ ...state, entries }, item, today);
    // Счет со ставкой: статьи «Проценты» и «Проценты по кредиту» появляются сами
    const ok = await updateState({
      ...state,
      entries,
      items: ensureInterestItems(
        original
          ? state.items.map((previous) => (previous.id === item.id ? saved : previous))
          : [...state.items, saved],
      ),
      ...(edit ? { memories: withEdit(state.memories, edit) } : {}),
    });
    itemSaveLock.current = false;
    if (!ok) return;
    setEditor(null);
    notify(t("app.changesSaved"));
  }
  function deleteItem(item: FinanceItem) {
    if (!state.items.some((previous) => previous.id === item.id)) {
      setEditor(null);
      return;
    }
    // Статья процентов нужна, пока у счета есть ставка
    const linked = state.items.find(
      (account) =>
        account.kind === "account" &&
        !account.archived &&
        (account.interest?.rate ?? 0) > 0 &&
        interestItemOf(state.items, account)?.id === item.id,
    );
    if (linked) {
      warn(t("interest.linked", { name: item.name, account: linked.name }));
      return;
    }
    setPendingDelete(item);
  }
  // Счет в архиве процентов не получает, как на сервере. «Учитывать
  // в общем балансе» остается: в прошлых периодах деньги на счете были
  const archive = (item: FinanceItem): FinanceItem =>
    item.kind === "account" ? { ...item, archived: true, interest: undefined } : { ...item, archived: true };
  async function confirmDelete() {
    if (store?.offline) return warn(t("app.noServer"));
    if (!pendingDelete) return;
    const ok = await updateState({
      ...state,
      items: state.items.map((item) => (item.id === pendingDelete.id ? archive(item) : item)),
    });
    if (!ok) return;
    setPendingDelete(null);
    setEditor(null);
    notify(t("app.removedFromHome"));
  }
  // Непустой счет: остаток или долг одной операцией сегодня уходит на other,
  // счет становится пустым и уходит в архив. «Отменить» возвращает оба.
  // Счет уже в архиве — переносится только остаток
  function moveRest(account: FinanceItem, other: FinanceItem) {
    if (store?.offline) return warn(t("app.noServer"));
    if (itemSaveLock.current) return;
    // Перед переносом могли записать потерю вклада — нужна свежая книга
    const state = stateRef.current;
    const rest = balanceOf(state, account, today);
    const doneText = t(account.archived ? "archive.zeroed" : rest > 0 ? "remainder.done" : "remainder.doneDebt");
    const previous = closeAttempt.current;
    const id = previous?.accountId === account.id && previous.targetId === other.id ? previous.id : newId();
    const entry: Entry = {
      id,
      sourceId: rest > 0 ? account.id : other.id,
      targetId: rest > 0 ? other.id : account.id,
      amount: Math.abs(rest),
      date: today,
      note: t(account.archived ? "archive.note" : "remainder.note", { name: account.name }),
      tags: [],
      repeat: null,
    };
    if (store) {
      itemSaveLock.current = true;
      closeAttempt.current = { accountId: account.id, targetId: other.id, id };
      void store.closeAccount(account.id, other.id, entry, rest).then((rev) => {
        itemSaveLock.current = false;
        if (rev === null) return;
        closeAttempt.current = null;
        setPendingDelete(null);
        setEditor(null);
        notify(doneText, () => {
          void store.undoCloseAccount(account.id, entry.id, rev).then((ok) => {
            if (ok) notify(t("remainder.undone"));
          });
        });
      });
      return;
    }
    updateState({
      ...state,
      items: state.items.map((item) => (item.id === account.id ? archive(item) : item)),
      entries: [...state.entries, entry],
    });
    setPendingDelete(null);
    setEditor(null);
    notify(doneText, () => {
      updateWith((current) => ({
        ...current,
        items: current.items.map((item) => (item.id === account.id ? account : item)),
        entries: current.entries.filter((item) => item.id !== entry.id),
      }));
      notify(t("remainder.undone"));
    });
  }
  function download(href: string, name: string) {
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = name;
    anchor.click();
  }
  function exportEntries() {
    if (store) {
      setExportSheet(true);
      return;
    }
    const blob = new Blob([JSON.stringify(state, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    download(url, "evercoin-finances.json");
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(t("app.exported"));
  }

  // Новые имя и логин в профиле: store.user уже другой, экран перерисовываем
  const [, setUserRev] = useState(0);
  const leaving = useRef(false);
  async function logout() {
    if (leaving.current) return;
    leaving.current = true;
    try {
      await auth.logout();
      clearPin(lockScope);
      onSignedOut?.();
    } finally {
      leaving.current = false;
    }
  }
  const account: Account | undefined = store && {
    userId: store.user.id,
    person: personOf(store.user),
    totp: store.user.totpEnabled,
    syncLabel: offline
      ? t("app.offlineSync", { when: whenOf(lastSync) })
      : localDate(lastSync) === localDate()
        ? t("format.todayDate", { date: clockOf(lastSync) })
        : whenOf(lastSync),
    onSync: () => {
      void store.sync().then((ok) => {
        if (!ok) return notify(store.offline ? t("app.noServer") : "");
        setLastSync(store.lastSync);
        notify(t("app.updated"));
      });
    },
    onLogout: () => {
      // Подписку устройства не снимаем: сервер не шлет на закрытую сессию, после
      // входа того же человека resumePush ее вернет, другого — снимет
      void logout().catch((error: unknown) => warn(error instanceof Error ? error.message : t("app.noServer")));
    },
    changePassword: (current, next) => auth.changePassword(current, next),
    updateProfile: async (values) => {
      const user = await auth.updateProfile(values);
      store.user = user;
      setUserRev((rev) => rev + 1);
    },
    ai: aiInfo,
    refreshAi,
    reloadSettings: () => void store.reloadSettings().catch(() => undefined),
    deleteAccount: async (password) => {
      await auth.deleteAccount(password);
      // Подписки и учет на сервере уже удалены — здесь только следы на устройстве
      clearPin(lockScope);
      onSignedOut?.(t("app.accountDeleted"));
      void disablePush().catch(() => undefined);
    },
  };

  // Карточка помощника без ИИ: свой текст администратору, участнику и после лимита
  function aiAlert(): AssistantServer["alert"] {
    if (!aiInfo || !blocked) return undefined;
    if (blocked === "limit") {
      const spent = centsOf(aiInfo.admin?.spent.costMicro ?? 0);
      const limit = centsOf(aiInfo.admin?.limitMicro ?? 0);
      const now = new Date();
      const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
      const month = new Intl.DateTimeFormat(locale(), { month: "long" }).format(now);
      const from = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long" }).format(next);
      return {
        kind: "limit",
        title: t("app.limitTitle", { month }),
        text: t("app.limitText", { spent: usd(spent), limit: usd(limit, true), from }),
        actions: ["manual", "connect"],
      };
    }
    return {
      kind: "key",
      title: t("app.needAiTitle"),
      text: store?.user.role === "admin" ? t("app.needAiAdmin") : t("app.needAiMember"),
      actions: ["connect", "add"],
    };
  }
  const assistantServer: AssistantServer | undefined = store && {
    ask: (text, history, answerTo, file, second) => ai.ask(store.bookId, text, history, answerTo, file, second),
    upload: async ({ file, data, thumb }) => {
      await files.save({ id: file.id, kind: file.kind, name: file.name, data, ...(thumb ? { w: file.w, h: file.h, thumb } : {}) });
    },
    answer: (actionId, answer) => ai.answer(actionId, answer),
    page: (search, before) => store.chatPage(search, before),
    poll: () => void store.pollChat(),
    voice: aiInfo?.voice ?? false,
    transcribe: (audio, seconds, signal) => ai.transcribe(audio, seconds, signal),
    act: (actionId, what, choices) => ai.act(actionId, what, choices),
    operations: async (actionId) => (await ai.operations(actionId)).ids,
    fileUrl: (actionId) => ai.fileUrl(actionId),
    // Операцию записали или учет изменили: подтянуть с сервера, чтобы
    // «Изменить» ее нашло; настройки — отдельным запросом
    onChanged: async (settings) => {
      await store.settle();
      await store.sync();
      if (settings) await store.reloadSettings();
    },

    onBlocked: (error) => {
      if (!(error instanceof ApiError)) return false;
      if (error.code === "ai.no_key" || error.code === "ai.limit") {
        setBlocked(error.code === "ai.limit" ? "limit" : "nokey");
        refreshAi();
        return true;
      }
      if (error.code === "ai.no_voice") {
        notify(t("app.voiceAgain"));
        // Следующую запись слушает браузер, пока сервер не ответит, что готов
        setAiInfo((info) => info && { ...info, voice: false });
        return true;
      }
      return false;
    },
    alert: aiAlert(),
  };

  const activeScreen = operation ? (
    <OperationComposer
      key={editingEntryId || planEdit?.plan.id || "new-operation"}
      state={state}
      initialDraft={operation}
      entryId={editingEntryId}
      intent={intent}
      initialPanel={intent ? (intent === "income" ? "source" : "target") : undefined}
      plan={planMode}
      onSave={saveOperation}
      askScope={!!store}
      onDelete={planEdit ? () => void deletePlan() : deleteEntry}
      onClose={closeOperation}
      onError={warn}
    />
  ) : editor ? (
    <ItemEditor
      key={editor.id}
      item={editor}
      items={state.items}
      balance={balanceOf(state, editor, today)}
      isNew={!state.items.some((item) => item.id === editor.id)}
      main={state.preferences.currency}
      // Срок плана — как на главной; из переписки с помощником — этот месяц
      span={screen === "home" ? span : { step: "month", anchor: today, custom: null }}
      used={state.entries.some(
        (entry) => entry.sourceId === editor.id || entry.targetId === editor.id,
      )}
      state={state}
      notify={notify}
      moneyId={splitFrom}
      onSave={saveItem}
      onDelete={() => deleteItem(editor)}
      onCancel={() => setEditor(null)}
      onError={warn}
    />
  ) : (
    <>
      {screen === "home" && (
        <Home
          state={state}
          span={span}
          onSpan={setSpan}
          editing={editing}
          onFeed={openFeed}
          onAccount={openAccount}
          onStats={openStats}
          onEditor={setEditor}
          onAdd={addItem}
          onRemove={deleteItem}
          onDone={() => setEditing(false)}
          onEditMode={() => setEditing(true)}
          onOrder={orderItems}
          onDraft={openOperation}
          notify={notify}
          fold={fold}
          onFold={setFold}
          onArchive={openArchive}
        />
      )}
      {openedAccount && <AccountScreen key={openedAccount.id} state={state} account={openedAccount} {...accountActions} />}
      {screen === "stats" && (
        <Stats
          key={report || "default"}
          state={state}
          span={span}
          onSpan={setSpan}
          initialKind={report || "expense"}
        />
      )}
      {screen === "feed" && (
        <Feed
          key={feedMemory.id}
          memory={feedMemory}
          /* Лента не пересоздается при смене фильтра: панель поиска
             остается открытой, шаг листания и свой период сохраняются. */
          state={state}
          span={span}
          filterId={filterId}
          onFilter={setFilterId}
          onlyIds={feedIds}
          onClearOnly={() => setFeedIds(null)}
          onSpan={setSpan}
          onSelectEntry={(entry) => editEntry(entry.id)}
          onDeleteEntry={(entry) => (entry.repeat ? setFeedDelete(entry) : removeEntry(entry))}
          onPlan={(entry) => {
            const plan = state.plans?.find((row) => row.id === entry.planId);
            if (plan) return openPlan(plan);
            // Проценты и платеж — из карточки счета
            const account = state.items.find((item) => entry.id.startsWith(`interest:${item.id}:`));
            if (account) setEditor(account);
          }}
          reminders={reminders}
        />
      )}
      {screen === "settings" && (
        <Settings
          state={state}
          page={settingsPage}
          team={team}
          member={demo === "member"}
          onPage={(page) => {
            setSettingsPage(page);
            scrollScreen(0);
          }}
          onPreferences={setPreferences}
          onTeam={(next) => {
            setTeam(next);
            // Свой ключ подключен — помощник снова работает.
            if (next.keySource === "own") setBlocked("");
          }}
          onBack={() => navigate("home")}
          onSignIn={() => {
            setSettingsPage("main");
            navigate("home");
            notify(t("app.signedIn"));
          }}
          onEditHome={() => {
            setEditing(true);
            navigate("home");
          }}
          onTemplate={(template) =>
            store ? store.applyTemplate(template.id) : updateState(applyTemplate(state, template))
          }
          onHelp={() => navigate("help")}
          onRenameTag={renameTag}
          onBindTag={bindTag}
          onDeleteTag={deleteTag}
          onMemories={(change) => updateWith((current) => ({ ...current, memories: change(current.memories) }))}
          onExport={exportEntries}
          onArchive={() => openArchive()}
          onReset={store ? undefined : () => setResetConfirm(true)}
          onExitDemo={onExitDemo}
          account={account}
          lockScope={lockScope}
          planTab={planTab}
          onPlanTab={setPlanTab}
          onEditPlan={openPlan}
          onEditAccount={setEditor}
          onAddPlan={setAddSheet}
          freshPlan={freshPlan}
          notify={notify}
        />
      )}
      {screen === "assistant" && (
        <Assistant
          locked={locked}
          server={assistantServer}
          state={state}
          recording={recording}
          voiceSent={voiceSent}
          blocked={blocked}
          onChange={updateWith}
          onCancel={(message) => {
            setRecording(false);
            notify(message ?? t("app.recordingCancelled"));
          }}
          onEdit={editEntry}
          onEditItem={(id) => {
            const item = state.items.find((entry) => entry.id === id);
            if (item) setEditor(item);
          }}
          onConnect={() => {
            setSettingsPage("connect");
            navigate("settings");
          }}
          onUseAdd={() => {
            updateState({
              ...state,
              preferences: { ...state.preferences, center: "add" },
            });
            navigate("home");
            notify(t("app.centerAdd"));
          }}
          onManual={() => setAddSheet("op")}
          onShowFeed={showFeedIds}
          onOpenStats={openStatsFor}
          onOpen={openFromCard}
          notify={notify}
        />
      )}
      {screen === "archive" && (
        <ArchivePage
          state={state}
          kind={archivePlace.kind}
          onKind={(kind) => {
            setArchive((current) => ({ ...current, kind }));
            scrollScreen(0);
          }}
          onBack={() => navigate(archivePlace.from)}
          onFeed={(item, from, to) => {
            setSpan((current) => fromRange(current, from, to));
            enterFeed(item.id, null);
          }}
          onRestore={(item) => void restoreItem(item)}
          onEmpty={setPendingDelete}
        />
      )}
      {screen === "help" && (
        <section className="settings-screen st help-screen">
          <ScreenHeader title={t("help.title")} onBack={() => navigate("settings")} />
          <div className="st-scroll">
            <p className="st-lead">{t("help.lead")}</p>
            {HELP_GROUPS.map((group) => {
              // Импорт из SMS — только в приложении
              const topics = group.topics.filter((topic) => topic.id !== "sms" || store);
              return (
                <Fragment key={group.id}>
                  <h2 className="st-cap">{textOf(`help.group.${group.id}`)}</h2>
                  <div className="st-group">
                    {topics.map((topic) => {
                      const key = topic.id === "center" && center === "add" ? "centerAdd" : topic.id;
                      return (
                        <button
                          type="button"
                          key={topic.id}
                          className="st-row"
                          onClick={() => (topic.tour ? startTour(topic.tour) : setHelpSheet(topic.sheet!))}
                        >
                          <span className="st-icon" aria-hidden="true">
                            {topic.icon}
                          </span>
                          <span className="st-text">
                            <span className="st-label">{textOf(`help.topic.${key}.title`)}</span>
                            <small>{textOf(`help.topic.${key}.sub`)}</small>
                          </span>
                          {topic.tour ? (
                            <CirclePlay className="help-play" aria-label={t("help.show")} />
                          ) : (
                            <ChevronRight className="st-chev" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                    {group.id === "center" && (
                      // Чат без записи голоса
                      <button type="button" className="st-row" onClick={() => navigate("assistant")}>
                        <span className="st-icon" aria-hidden="true">
                          <MessageCircle />
                        </span>
                        <span className="st-text">
                          <span className="st-label">{t("help.openAssistant")}</span>
                        </span>
                        <ChevronRight className="st-chev" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  {group.id === "center" && (
                    <p className="st-hint">
                      {store ? t("help.aiApp") : t("help.aiDemo")} {t("help.centerAdd")}
                    </p>
                  )}
                </Fragment>
              );
            })}
          </div>
          {helpSheet && (
            <BottomSheet
              title={textOf(`help.topic.${helpSheet}.title`)}
              className="st-sheet help-sheet"
              onClose={() => setHelpSheet("")}
            >
              <ol className="help-steps">
                {[1, 2].map((n) => (
                  <li key={n}>{textOf(`help.topic.${helpSheet}.step${n}`)}</li>
                ))}
              </ol>
              <button
                type="button"
                className="period-sheet-primary"
                onClick={() => {
                  setHelpSheet("");
                  setSettingsPage(helpSheet === "sms" ? "sms" : "recurring");
                  navigate("settings");
                }}
              >
                {t("help.open")}
              </button>
            </BottomSheet>
          )}
        </section>
      )}
    </>
  );
  // Нижнее меню видно на вкладках, но не в правке, операции и редакторе.
  const navTab: NavTab | null =
    operation || editor || editing
      ? null
      : screen === "home" ||
          screen === "feed" ||
          screen === "stats" ||
          screen === "assistant" ||
          (screen === "settings" && settingsPage === "main")
        ? screen
        : null;
  // Экран кода — поверх приложения: приложение под ним не разбирается
  // и после кода или Face ID не строится заново (с тысячами операций это
  // секунды). Под экраном кода оно закрыто и недоступно (inert)
  const lockLayer = locked && (
    <div className="lock-layer">
      <LockScreen
        scope={lockScope}
        name={store ? store.user.name.split(" ")[0] ?? "" : ""}
        biometric={state.preferences.biometric && hasBiometric(lockScope)}
        forgotLabel={store ? t("lock.signOut") : t("lock.resetCode")}
        onUnlock={() => setLocked(false)}
        onForgot={() => {
        if (account) return logout();
          // Демо: код сбрасывается, данные остаются
          clearPin(lockScope);
          setPreferences({ ...state.preferences, password: false, biometric: false });
          setLocked(false);
        }}
      />
    </div>
  );
  return (
    <>
    <div
      className={`app-shell ${navTab ? "has-nav" : ""} ${offline ? "is-offline" : ""}`}
      inert={locked}
      aria-hidden={locked || undefined}
    >
      {offline && (
        <p className="offline-bar" role="status">
          <CloudOff aria-hidden="true" />
          {t("app.offlineBar", { when: whenOf(lastSync) })}
        </p>
      )}
      <div className="app-content">{activeScreen}</div>
      {navTab && (
        <BottomNav
          active={navTab}
          recording={recording}
          center={state.preferences.center}
          onSelect={selectTab}
          onAssistant={pressAssistant}
        />
      )}
      {addSheet && (
        <BottomSheet
          title={addSheet === "op" ? t("nav.add") : t(`plans.add.${addSheet}`)}
          className="st-sheet as-add"
          onClose={() => setAddSheet("")}
        >
          <div className="as-add-list">
            {ADD_KINDS.map((kind) => (
              <button type="button" key={kind.id} onClick={() => openNew(kind.id, addSheet === "op" ? undefined : addSheet)}>
                <span className={`as-add-icon is-${kind.id}`} aria-hidden="true">
                  {kind.icon}
                </span>
                <span className="as-add-text">
                  <strong>{t(`addKind.${kind.id}.name`)}</strong>
                  <small>{t(`addKind.${kind.id}.hint`)}</small>
                </span>
                <ChevronRight className="as-add-chev" aria-hidden="true" />
              </button>
            ))}
          </div>
          {addSheet === "op" && (
            <p className="st-sheet-note">
              {state.preferences.center === "add"
                ? t("app.assistantOff")
                : t("app.assistantUnavailable")}
            </p>
          )}
        </BottomSheet>
      )}
      {pendingDelete?.kind === "account" && balanceOf(state, pendingDelete, today) !== 0 ? (
        <RemainderSheet
          state={state}
          account={pendingDelete}
          onPick={(other) => moveRest(pendingDelete, other)}
          onClose={() => setPendingDelete(null)}
        />
      ) : pendingDelete && (
        <ActionSheet
          title={t("app.deleteItemQ", { name: pendingDelete.name })}
          onClose={() => setPendingDelete(null)}
        >
          <p className="sheet-description">
            {t("app.deleteItemHint")}
          </p>
          <button className="sheet-option danger" onClick={confirmDelete}>
            {t("common.delete")}
          </button>
        </ActionSheet>
      )}
      {resetConfirm && (
        <ActionSheet
          title={t("app.resetQ")}
          onClose={() => setResetConfirm(false)}
        >
          <p className="sheet-description">
            {t("app.resetHint")}
          </p>
          <button
            className="sheet-option danger"
            onClick={() => {
              const fresh = createInitialState();
              updateState(fresh);
              setSpan(spanFor(fresh.preferences.period));
              setTeam(initialTeam());
              setResetConfirm(false);
              notify(t("app.restored"));
            }}
          >
            {t("common.reset")}
          </button>
        </ActionSheet>
      )}
      {exportSheet && store && (
        <ActionSheet title={t("app.export")} onClose={() => setExportSheet(false)}>
          <p className="sheet-description">
            {t("app.exportHint")}
          </p>
          <button
            className="sheet-option"
            onClick={() => {
              download(store.exportUrl("csv"), "evercoin.csv");
              setExportSheet(false);
            }}
          >
            {t("app.exportCsv")}
          </button>
          <button
            className="sheet-option"
            onClick={() => {
              download(store.exportUrl("json"), "evercoin.json");
              setExportSheet(false);
            }}
          >
            {t("app.exportJson")}
          </button>
        </ActionSheet>
      )}
      {payment && (
        <PaymentSheet
          row={payment}
          state={state}
          onSave={(interest, principal, payer) => void savePayment({ ...payment, payer: payer ?? payment.payer }, interest, principal)}
          onSkip={() => skipInterest(payment)}
          onClose={() => setPayment(null)}
          onError={warn}
        />
      )}
      {feedDelete && (() => {
        const source = state.items.find((item) => item.id === feedDelete.sourceId);
        const target = state.items.find((item) => item.id === feedDelete.targetId);
        if (!source || !target) return null;
        return (
          <DeleteSheet
            main={source.kind === "income" ? source : target}
            amount={feedDelete.amount}
            sign={source.kind === "income" ? "+" : target.kind === "expense" ? "−" : ""}
            when={feedDelete.repeat ? repeatSummary(feedDelete.repeat) : ""}
            repeat
            onClose={() => setFeedDelete(null)}
            onDelete={() => removeEntry(feedDelete)}
            onRepeatOnly={() => {
              updateWith((current) => dropRepeat(current, feedDelete.id));
              setFeedDelete(null);
              notify(t("app.repeatDeleted"));
            }}
          />
        );
      })()}
      {toast}
    </div>
    {tour && !locked && (
      <Tour
        steps={tourList}
        onShown={() => tour.first && markTipsSeen(tour.first)}
        onClose={(empty) => {
          if (empty && tour.first) tourEmpty.current.add(tour.first);
          if (empty && !tour.first) notify(t("help.nothing"));
          setTour(null);
          if (tour.back) navigate("help");
        }}
      />
    )}
    {lockLayer}
    </>
  );
}
