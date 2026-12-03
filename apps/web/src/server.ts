// Учет на сервере. В памяти — копия книги: строки, метки, операции и повторы.
// Экраны работают с FinanceState как в макете: итоги, лента и статистика
// считаются из него. Каждое изменение состояния переводится в запросы к API
// (planChanges), после них копия догружается изменениями с сервера (changes).
// Ошибка — состояние возвращается к серверному, человек видит причину.
import {
  api,
  ApiError,
  isOffline,
  type ApiBook,
  type ApiChanges,
  type ApiItem,
  type ApiOperation,
  type ApiRepeat,
  type ApiRepeatIn,
  type ApiSettings,
  type ApiTag,
  type ApiUser,
  type ImportedSms,
  smsImport,
} from "./api";
import {
  defaultPreferences,
  isCurrency,
  localDate,
  newId,
  today,
  type ChatMessage,
  type Entry,
  type FinanceItem,
  type FinanceState,
  type Preferences,
  type RepeatRule,
} from "./data";
import { saveBook, type SavedBook } from "./offline";
import { locale, t } from "./i18n";

export interface Snapshot {
  book: ApiBook;
  rev: number;
  items: Map<string, ApiItem>;
  tags: Map<string, ApiTag>;
  operations: Map<string, ApiOperation>;
  repeats: Map<string, ApiRepeat>;
  settings: ApiSettings;
}

// Настройки устройства: код-пароль и Face ID на сервер не уходят.
type DeviceKey = "password" | "gracePeriod" | "biometric";
export type DevicePrefs = Pick<Preferences, DeviceKey>;
const SERVER_KEYS = [
  "center",
  "aiProvider",
  "currency",
  "language",
  "period",
  "startDate",
  "repeatTime",
  "colorOverspend",
  "sounds",
  "alerts",
] as const;

export interface Step {
  method: "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
}

export function emptySnapshot(book: ApiBook, settings: ApiSettings): Snapshot {
  return {
    book,
    rev: 0,
    items: new Map(),
    tags: new Map(),
    operations: new Map(),
    repeats: new Map(),
    settings,
  };
}

export function mergeChanges(snap: Snapshot, changes: ApiChanges): Snapshot {
  const merge = <T extends { id: string }>(map: Map<string, T>, rows: T[]) => {
    const next = new Map(map);
    for (const row of rows) next.set(row.id, row);
    return next;
  };
  return {
    ...snap,
    book: changes.book,
    rev: Math.max(snap.rev, changes.rev),
    items: merge(snap.items, changes.items),
    tags: merge(snap.tags, changes.tags),
    operations: merge(snap.operations, changes.operations),
    repeats: merge(snap.repeats, changes.repeats),
  };
}

function ruleOf(snap: Snapshot, op: ApiOperation): RepeatRule | null {
  // Повтор показывается у операции, с которой он начался
  if (!op.repeatRuleId || op.origin === "repeat") return null;
  const rule = snap.repeats.get(op.repeatRuleId);
  if (!rule || rule.deleted) return null;
  return {
    every: rule.every,
    unit: rule.unit,
    until: rule.until ?? "",
    ...(rule.unit === "week" && rule.days?.length ? { days: rule.days } : {}),
    ...((rule.unit === "month" || rule.unit === "year") && rule.anchor
      ? { anchor: rule.anchor }
      : {}),
  };
}

export function toState(snap: Snapshot, device: DevicePrefs, chat: ChatMessage[]): FinanceState {
  const items: FinanceItem[] = [...snap.items.values()]
    .filter((item) => !item.deleted)
    .sort((left, right) => left.position - right.position)
    .map((item) => ({
      id: item.id,
      kind: item.kind,
      name: item.name,
      icon: item.icon,
      budget: item.budget,
      opening: item.opening,
      included: item.included,
      goal: false,
      archived: item.archived,
      ...(item.color ? { color: item.color } : {}),
      ...(item.kind === "account" && isCurrency(item.currency) ? { currency: item.currency } : {}),
    }));
  const tagName = new Map(
    [...snap.tags.values()].filter((tag) => !tag.deleted).map((tag) => [tag.id, tag.name]),
  );
  const entries: Entry[] = [...snap.operations.values()]
    .filter((op) => !op.deleted)
    .sort(
      (left, right) =>
        right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt),
    )
    .map((op) => ({
      id: op.id,
      sourceId: op.sourceId,
      targetId: op.targetId,
      amount: op.amount,
      ...(op.targetAmount !== null ? { targetAmount: op.targetAmount } : {}),
      date: op.date,
      note: op.note,
      tags: op.tagIds.map((id) => tagName.get(id)).filter((name): name is string => !!name),
      repeat: ruleOf(snap, op),
      ...(op.origin === "assistant" ? { origin: "assistant" as const } : {}),
    }));
  return {
    version: 3,
    items,
    entries,
    preferences: {
      ...defaultPreferences(),
      ...snap.settings,
      currency: isCurrency(snap.settings.currency) ? snap.settings.currency : "RUB",
      ...device,
    },
    chat,
  };
}

function repeatIn(rule: RepeatRule): ApiRepeatIn {
  return {
    unit: rule.unit,
    every: rule.every,
    ...(rule.unit === "week" && rule.days?.length ? { days: rule.days } : {}),
    ...((rule.unit === "month" || rule.unit === "year") && rule.anchor
      ? { anchor: rule.anchor }
      : {}),
    until: rule.until || null,
  };
}
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const sameRepeat = (left: RepeatRule | null, right: RepeatRule | null) =>
  same(left && repeatIn(left), right && repeatIn(right));
const tagKey = (name: string) => name.trim().toLowerCase();

// Какие запросы превращают prev в next. Порядок важен: метки и строки до операций,
// которые на них ссылаются; удаление строк — после операций.
export function planChanges(
  snap: Snapshot,
  prev: FinanceState,
  next: FinanceState,
  makeId: () => string = newId,
): Step[] {
  const book = `/books/${snap.book.id}`;
  const steps: Step[] = [];

  const settings: Partial<Record<(typeof SERVER_KEYS)[number], unknown>> = {};
  for (const key of SERVER_KEYS)
    if (!same(prev.preferences[key], next.preferences[key])) settings[key] = next.preferences[key];
  if (Object.keys(settings).length) steps.push({ method: "PATCH", path: "/me/settings", body: settings });

  // Метки: по названию без учета регистра; новые создаются с id устройства
  const tagIds = new Map<string, string>();
  for (const tag of snap.tags.values()) if (!tag.deleted) tagIds.set(tagKey(tag.name), tag.id);
  const before = new Map(prev.entries.map((entry) => [entry.id, entry]));
  for (const entry of next.entries) {
    const old = before.get(entry.id);
    if (old && same(old.tags, entry.tags)) continue;
    for (const name of entry.tags) {
      const key = tagKey(name);
      if (!key || tagIds.has(key)) continue;
      const id = makeId();
      tagIds.set(key, id);
      steps.push({ method: "POST", path: `${book}/tags`, body: { id, name: name.trim() } });
    }
  }
  const idsOf = (tags: string[]) => [
    ...new Set(tags.map((name) => tagIds.get(tagKey(name))).filter((id): id is string => !!id)),
  ];

  const oldItems = new Map(prev.items.map((item) => [item.id, item]));
  const newItems = new Set(next.items.map((item) => item.id));
  const removeItems: Step[] = [];
  const month = today.slice(0, 7);
  const positions: Record<string, number> = {};
  for (const item of snap.items.values())
    if (!item.deleted) positions[item.kind] = Math.max(positions[item.kind] ?? -1, item.position);
  for (const item of next.items) {
    const old = oldItems.get(item.id);
    const path = `${book}/items/${item.id}`;
    if (!old) {
      positions[item.kind] = (positions[item.kind] ?? -1) + 1;
      steps.push({
        method: "POST",
        path: `${book}/items`,
        body: {
          id: item.id,
          kind: item.kind,
          name: item.name,
          icon: item.icon,
          ...(item.color ? { color: item.color } : {}),
          opening: item.opening,
          included: item.included,
          ...(item.kind === "account" && item.currency ? { currency: item.currency } : {}),
          position: positions[item.kind],
          budget: item.budget,
        },
      });
      continue;
    }
    // Удаление с главной: сервер сам решит — в архив или совсем
    if (item.archived && !old.archived) {
      removeItems.push({ method: "DELETE", path });
      continue;
    }
    const patch: Record<string, unknown> = {};
    for (const key of ["name", "icon", "color", "opening", "included", "currency"] as const)
      if (item[key] !== old[key] && item[key] !== undefined) patch[key] = item[key];
    if (!item.archived && old.archived) patch.archived = false;
    if (Object.keys(patch).length) steps.push({ method: "PATCH", path, body: patch });
    if (item.budget !== old.budget)
      steps.push({ method: "PUT", path: `${path}/budgets/${month}`, body: { amount: item.budget } });
  }
  for (const item of prev.items)
    if (!newItems.has(item.id))
      removeItems.push({ method: "DELETE", path: `${book}/items/${item.id}` });

  const nextIds = new Set(next.entries.map((entry) => entry.id));
  for (const entry of prev.entries)
    if (!nextIds.has(entry.id))
      steps.push({ method: "DELETE", path: `${book}/operations/${entry.id}` });
  for (const entry of next.entries) {
    const old = before.get(entry.id);
    if (!old) {
      steps.push({
        method: "POST",
        path: `${book}/operations`,
        body: {
          id: entry.id,
          sourceId: entry.sourceId,
          targetId: entry.targetId,
          amount: entry.amount,
          ...(entry.targetAmount !== undefined ? { targetAmount: entry.targetAmount } : {}),
          date: entry.date,
          note: entry.note,
          tagIds: idsOf(entry.tags),
          origin: entry.origin === "assistant" ? "assistant" : "manual",
          ...(entry.repeat ? { repeat: repeatIn(entry.repeat) } : {}),
        },
      });
      continue;
    }
    const patch: Record<string, unknown> = {};
    for (const key of ["sourceId", "targetId", "amount", "date", "note"] as const)
      if (entry[key] !== old[key]) patch[key] = entry[key];
    if (entry.targetAmount !== old.targetAmount) patch.targetAmount = entry.targetAmount ?? null;
    if (!same(entry.tags, old.tags)) patch.tagIds = idsOf(entry.tags);
    if (!sameRepeat(entry.repeat, old.repeat))
      patch.repeat = entry.repeat ? repeatIn(entry.repeat) : null;
    if (Object.keys(patch).length)
      steps.push({ method: "PATCH", path: `${book}/operations/${entry.id}`, body: patch });
  }
  return [...steps, ...removeItems];
}

// ---------- SMS из импорта в переписке ----------

const SMS_REASONS = ["parsing", "no_key", "limit", "unsure", "failed"] as const;
export function smsReason(sms: ImportedSms): string {
  const reason = SMS_REASONS.find((entry) => entry === sms.reason) ?? "failed";
  return t(`sms.reason.${sms.status === "asked" ? "asked" : reason}`);
}

// Переписка: сама SMS банка, под ней ответ помощника — «Записал … из SMS»,
// вопрос, почему не записал или «ждет разбора». Так видно, что записано
// и по какой SMS. id ответа — SMS и ее состояние: та же выдача второй раз
// ничего не добавит, а SMS, разобранная позже, получит новый ответ
export function smsChat(messages: ImportedSms[], chat: ChatMessage[]): ChatMessage[] {
  const have = new Set(chat.map((message) => message.id));
  const added: ChatMessage[] = [];
  for (const sms of messages) {
    const id = `sms-${sms.id}-${sms.status}`;
    if (have.has(id)) continue;
    have.add(id);
    const at = new Date(sms.receivedAt);
    const base: ChatMessage = {
      id,
      who: "bot",
      date: localDate(at),
      time: new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit" }).format(at),
    };
    if (!have.has(`sms-${sms.id}`)) {
      have.add(`sms-${sms.id}`);
      added.push({ ...base, id: `sms-${sms.id}`, who: "sms", sender: sms.sender, text: sms.text });
    }
    const reply = sms.reply;
    if (sms.status === "recorded" && reply)
      added.push({
        ...base,
        ...(reply.title ? { title: reply.title } : {}),
        ...(reply.text ? { text: reply.text } : {}),
        ...(reply.facts?.length ? { facts: reply.facts } : {}),
        ...(sms.operationId ? { entryId: sms.operationId } : {}),
        ...(reply.actionId && reply.undo ? { action: { id: reply.actionId, kind: "undo" as const } } : {}),
      });
    else if (sms.status === "asked") added.push({ ...base, text: reply?.text ?? "" });
    else if (sms.status === "skipped") added.push({ ...base, text: smsSkipped(sms) });
    else added.push({ ...base, text: t("sms.chatWaiting", { reason: smsReason(sms) }) });
  }
  return added;
}

// Почему SMS не записана: код, отказ, без суммы или ответ помощника
const SMS_SKIPPED = ["code", "decline", "no_amount"] as const;
function smsSkipped(sms: ImportedSms): string {
  const reason = SMS_SKIPPED.find((entry) => entry === sms.reason);
  return reason ? t(`sms.skipped.${reason}`) : sms.reply?.text || t("sms.skipped.none");
}

// ---------- хранилище: очередь запросов и догрузка изменений ----------

const DEVICE_KEY = "evercoin-device";
const chatKey = (userId: number) => `evercoin-chat-${userId}`;
// До какого времени SMS из импорта уже в переписке
export const smsCursorKey = (userId: number) => `evercoin-sms-${userId}`;

function readJson<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Память браузера заполнена: переписка останется до закрытия вкладки
  }
}
function readDevice(): DevicePrefs {
  const base = defaultPreferences();
  const saved = readJson<Partial<DevicePrefs>>(DEVICE_KEY, {});
  return {
    password: typeof saved.password === "boolean" ? saved.password : base.password,
    gracePeriod: typeof saved.gracePeriod === "boolean" ? saved.gracePeriod : base.gracePeriod,
    biometric: typeof saved.biometric === "boolean" ? saved.biometric : base.biometric,
  };
}

export interface StoreEvents {
  // Новое состояние с сервера: после записи, ошибки или догрузки
  onState: (state: FinanceState) => void;
  onError: (message: string) => void;
  // Сессия кончилась или доступ закрыт — на экран входа
  onSignedOut: () => void;
  // Связь с сервером пропала или вернулась
  onOffline?: (offline: boolean) => void;
}

export class ServerStore {
  private snap: Snapshot;
  private chat: ChatMessage[];
  private device: DevicePrefs;
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  private events: StoreEvents | null = null;
  // Копия на устройстве уже совпадает с этой
  private saved = false;
  lastSync = new Date();
  // Нет связи: открыта копия с устройства, изменения не сохраняются
  offline = false;

  private constructor(
    readonly user: ApiUser,
    snap: Snapshot,
  ) {
    this.snap = snap;
    this.chat = readJson<ChatMessage[]>(chatKey(user.id), []);
    if (!Array.isArray(this.chat)) this.chat = [];
    this.device = readDevice();
  }

  // Книга, ее данные и настройки. Новой книге — «Базовый» шаблон и пояс браузера.
  static async open(user: ApiUser): Promise<ServerStore> {
    const [book] = await api.get<ApiBook[]>("/books");
    const [changes, settings] = await Promise.all([
      api.get<ApiChanges>(`/books/${book.id}/changes?since=0`),
      api.get<ApiSettings>("/me/settings"),
    ]);
    const store = new ServerStore(user, mergeChanges(emptySnapshot(book, settings), changes));
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone && zone !== book.timezone)
      await api.patch(`/books/${book.id}`, { timezone: zone }).catch(() => undefined);
    if (changes.items.length === 0) {
      await api.post(`/books/${book.id}/templates/base/apply`).catch(() => undefined);
      await store.pull().catch(() => undefined);
    }
    store.save();
    await store.pullSms().catch(() => false);
    return store;
  }

  // Без сети: последняя копия с устройства, только для просмотра
  static fromSaved(saved: SavedBook): ServerStore {
    const store = new ServerStore(saved.user, saved.snap);
    store.offline = true;
    store.saved = true;
    store.lastSync = saved.savedAt;
    return store;
  }

  get bookId() {
    return this.snap.book.id;
  }

  state(): FinanceState {
    return toState(this.snap, this.device, this.chat);
  }

  listen(events: StoreEvents) {
    this.events = events;
    return () => {
      if (this.events === events) this.events = null;
    };
  }

  // Изменение экрана: локальное (переписка, код-пароль) сохраняется сразу,
  // учет и настройки — запросами по очереди.
  commit(prev: FinanceState, next: FinanceState) {
    if (prev.chat !== next.chat) {
      // Карточки SMS, пришедшие после prev, экран мог еще не получить — не теряем
      const seen = new Set([...prev.chat, ...next.chat].map((message) => message.id));
      const arrived = this.chat.filter((message) => message.id.startsWith("sms-") && !seen.has(message.id));
      this.chat = [...next.chat, ...arrived].slice(-500);
      writeJson(chatKey(this.user.id), this.chat);
    }
    const device: DevicePrefs = {
      password: next.preferences.password,
      gracePeriod: next.preferences.gracePeriod,
      biometric: next.preferences.biometric,
    };
    if (!same(device, this.device)) {
      this.device = device;
      writeJson(DEVICE_KEY, device);
    }
    this.run(async () => {
      for (const step of planChanges(this.snap, prev, next)) {
        const result = await this.send(step);
        if (step.path === "/me/settings" && result) {
          this.snap = { ...this.snap, settings: result as ApiSettings };
          this.saved = false;
        }
      }
    });
  }

  applyTemplate(templateId: string) {
    this.run(async () => {
      await api.post(`/books/${this.snap.book.id}/templates/${encodeURIComponent(templateId)}/apply`);
    });
  }

  // Догрузить изменения: по таймеру, при возврате на вкладку и по кнопке.
  async sync(): Promise<boolean> {
    if (this.pending) return false;
    const rev = this.snap.rev;
    try {
      await this.pull();
    } catch (error) {
      // Нет связи — это видно по плашке, сообщение каждую минуту не нужно
      if (!isOffline(error)) this.fail(error, false);
      return false;
    }
    // SMS из импорта — в переписку; ошибка здесь не мешает учету
    const sms = await this.pullSms().catch(() => false);
    if (!this.pending && (this.snap.rev !== rev || sms)) this.events?.onState(this.state());
    return true;
  }

  private async pullSms(): Promise<boolean> {
    const key = smsCursorKey(this.user.id);
    // Впервые — SMS за последние сутки
    const since = readJson<string>(key, "") || new Date(Date.now() - 86_400_000).toISOString();
    const { messages } = await smsImport.list({ since });
    const last = messages.at(-1);
    if (!last) return false;
    writeJson(key, last.updatedAt);
    const added = smsChat(messages, this.chat);
    if (!added.length) return false;
    this.chat = [...this.chat, ...added].slice(-500);
    writeJson(chatKey(this.user.id), this.chat);
    return true;
  }

  // Дождаться записей из очереди: после них догрузка увидит все
  async settle() {
    await this.queue;
  }

  // Настройки поменял помощник: перечитать с сервера
  async reloadSettings() {
    const settings = await api.get<ApiSettings>("/me/settings");
    this.snap = { ...this.snap, settings };
    this.events?.onState(this.state());
  }

  exportUrl(format: "csv" | "json") {
    return `/api/v1/books/${this.snap.book.id}/export.${format}`;
  }

  private async pull() {
    let changes: ApiChanges;
    try {
      changes = await api.get<ApiChanges>(`/books/${this.snap.book.id}/changes?since=${this.snap.rev}`);
    } catch (error) {
      if (isOffline(error)) this.setOffline(true);
      throw error;
    }
    const rev = this.snap.rev;
    this.snap = mergeChanges(this.snap, changes);
    this.lastSync = new Date();
    if (this.snap.rev !== rev) this.saved = false;
    this.save();
    this.setOffline(false);
  }

  private save() {
    if (this.saved) return;
    this.saved = true;
    void saveBook(this.user, this.snap);
  }

  private setOffline(offline: boolean) {
    if (this.offline === offline) return;
    this.offline = offline;
    this.events?.onOffline?.(offline);
  }

  private send(step: Step) {
    if (step.method === "DELETE") return api.delete(step.path);
    if (step.method === "POST") return api.post(step.path, step.body);
    if (step.method === "PUT") return api.put(step.path, step.body);
    return api.patch(step.path, step.body);
  }

  private run(task: () => Promise<void>) {
    this.pending++;
    this.queue = this.queue.then(async () => {
      let failed = false;
      try {
        await task();
      } catch (error) {
        failed = true;
        this.fail(error, true);
      }
      try {
        await this.pull();
      } catch (error) {
        if (!failed) this.fail(error, false);
      }
      this.pending--;
      // Пока в очереди есть записи, экран не трогаем: там их изменения
      if (!this.pending) this.events?.onState(this.state());
    });
  }

  private fail(error: unknown, write: boolean) {
    if (error instanceof ApiError && error.status === 401) {
      this.events?.onSignedOut();
      return;
    }
    const message = error instanceof Error ? error.message : t("sync.saveFailed");
    this.events?.onError(write ? t("sync.notSaved", { message }) : message);
  }
}
