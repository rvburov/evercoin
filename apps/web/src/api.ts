// Запросы к серверу /api/v1: сессия в httpOnly-cookie, ответы и ошибки в JSON.
// Типы повторяют shared/openapi.json.
import type { Terms } from "@evercoin/domain";
import type { AccountType, ChatCard, ConfirmKey, InterestSystem } from "./data";
import { hasText, t, textOf } from "./i18n";

export interface ApiUser {
  id: number;
  login: string;
  name: string;
  role: "admin" | "member";
  status: "active" | "blocked";
  totpEnabled: boolean;
  createdAt: string;
}
export interface ApiInvite {
  id: number;
  login: string;
  name: string;
  createdAt: string;
  expiresAt: string;
}
export interface ApiBook {
  id: string;
  name: string;
  timezone: string;
  role: "owner" | "editor";
  rev: number;
}
export interface ApiItem {
  id: string;
  kind: "income" | "account" | "expense";
  name: string;
  icon: string;
  color: string | null;
  currency: string | null;
  opening: number;
  included: boolean;
  archived: boolean;
  position: number;
  budget: number;
  // Только у счета; null — текущий
  accountType: AccountType | null;
  interest: ApiInterest | null;
  // В копии, сохраненной до условий счета, их нет
  terms?: Terms | null;
  system: InterestSystem | null;
  hint?: string;
  rev: number;
  deleted: boolean;
}
// Проценты счета: since и last ставит сервер
export interface ApiInterest {
  rate: number;
  day: number;
  payoutId: string | null;
  until: string | null;
  since: string;
  last: string | null;
  mode?: "operation" | "reminder";
  payFromId?: string | null;
  payment?: number | null;
  itemId?: string | null;
}
export interface ApiTag {
  id: string;
  name: string;
  itemId?: string | null;
  rev: number;
  deleted: boolean;
}
// Память помощника: магазин → расход, отправитель → доход, карта → счет
export interface ApiMemory {
  id: string;
  kind: "income" | "account" | "expense";
  name: string;
  names: string[];
  itemId: string | null;
  ask: boolean;
  manual: boolean;
  createdAt: string;
  rev: number;
  deleted: boolean;
}
export interface ApiRepeatIn {
  unit: "once" | "day" | "week" | "month" | "year";
  every: number;
  days?: number[];
  anchor?: string;
  until?: string | null;
  time?: string;
  mode?: "operation" | "reminder";
  before?: number;
}
export interface ApiRepeat {
  id: string;
  sourceId?: string;
  targetId?: string;
  amount?: number;
  targetAmount?: number | null;
  note?: string;
  // В копии, сохраненной до «Запланировано», их нет
  mode?: "operation" | "reminder";
  before?: number;
  unit: ApiRepeatIn["unit"];
  every: number;
  days: number[] | null;
  anchor: string | null;
  until: string | null;
  time: string;
  startDate: string;
  nextDate: string | null;
  // Метки шаблона повтора: по ним «Отменить» возвращает удаленную метку
  tagIds?: string[];
  who?: string | null;
  whoKind?: "org" | null;
  deleted: boolean;
}
export interface ApiOperation {
  id: string;
  kind: "income" | "expense" | "transfer";
  sourceId: string;
  targetId: string;
  amount: number;
  targetAmount: number | null;
  date: string;
  note: string;
  tagIds: string[];
  origin: "manual" | "assistant" | "repeat" | "interest";
  repeatRuleId: string | null;
  place?: string | null;
  card?: string | null;
  who?: string | null;
  whoKind?: "org" | null;
  forId?: string | null;
  createdAt: string;
  rev: number;
  deleted: boolean;
}
// Курсы валют на день: сколько единиц валюты за 1 доллар США
export interface ApiRate {
  date: string;
  values: Record<string, number>;
}

export interface ApiChanges {
  book: ApiBook;
  rev: number;
  items: ApiItem[];
  tags: ApiTag[];
  operations: ApiOperation[];
  repeats: ApiRepeat[];
  memories?: ApiMemory[];
}
export interface ApiSettings {
  center: "assistant" | "add";
  voiceOnOpen: boolean;
  confirm: Record<ConfirmKey, boolean>;
  memoryCards: boolean;
  aiProvider: string;
  currency: string;
  language: "ru" | "en";
  period: "week" | "month" | "year";
  startDate: string;
  repeatTime: string;
  summaryTime: string;
  remindTime: string;
  colorOverspend: boolean;
  plannedInFeed?: boolean;
  sounds: boolean;
  alerts: Record<"all" | "repeat" | "over" | "day" | "week" | "month" | "remind" | "sms", boolean>;
}
export type LoginResult =
  | { status: "ok"; user: ApiUser }
  | { status: "totp_required" | "totp_setup_required"; loginToken: string };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface AccountSession {
  userId: number;
  active: () => boolean;
  ended: () => void;
}

let accountSession: AccountSession | null = null;

export function bindAccountSession(session: AccountSession | null) {
  accountSession = session;
}

const sessionEnded = () => new ApiError(401, "auth.unauthorized", t("app.sessionEnded"));

function sessionOf(path: string): AccountSession | null {
  if (path.startsWith("/auth/") && path !== "/auth/logout") return null;
  const session = accountSession;
  if (!session) throw sessionEnded();
  checkSession(session, 0);
  return session;
}

function checkSession(session: AccountSession | null, status: number, code?: string) {
  if (!session) return;
  if (session !== accountSession) throw sessionEnded();
  if (!session.active() || (status === 401 && code === "auth.unauthorized")) {
    session.ended();
    throw sessionEnded();
  }
}

// Сеть или сервер недоступны — та же ошибка, что и ответ сервера, с понятным текстом.
const offline = () => t("errors.offline");
// Текст ошибки на языке интерфейса по коду сервера; незнакомый код — текст сервера
const messageOf = (code: string, fallback: string) =>
  hasText(`errors.${code}`) ? textOf(`errors.${code}`) : fallback;

// Чтение без ответа дольше этого — нет связи. Плохая мобильная сеть иначе
// держит запрос минутами, а экран загрузки — вместе с ним. Запись не
// обрываем: помощник думает долго, а оборванная запись могла дойти
const READ_WAIT = 20_000;

export async function request<T>(method: string, path: string, body?: unknown, wait?: number): Promise<T> {
  const session = sessionOf(path);
  const headers: Record<string, string> = {};
  if (session) headers["x-evercoin-user"] = String(session.userId);
  if (body !== undefined) headers["content-type"] = "application/json";
  const limit = wait ?? (method === "GET" ? READ_WAIT : 0);
  const stop = limit && typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = stop ? setTimeout(() => stop.abort(), limit) : undefined;
  let res: Response;
  let text: string;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      credentials: "same-origin",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: stop?.signal,
    });
    text = res.status === 204 ? "" : await res.text();
  } catch {
    throw new ApiError(0, "network", offline());
  } finally {
    clearTimeout(timer);
  }
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Не JSON: прокси или сервер еще не запущен
  }
  const code = (data as { error?: string } | null)?.error;
  checkSession(session, res.status, code);
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const error = (data || {}) as { error?: string; message?: string };
    throw new ApiError(
      res.status,
      error.error || "http",
      messageOf(
        error.error || "http",
        error.message || (res.status >= 500 || !data ? offline() : t("errors.http", { status: res.status })),
      ),
    );
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, wait?: number) => request<T>("GET", path, undefined, wait),
  post: <T>(path: string, body: unknown = {}) => request<T>("POST", path, body),
  patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body),
  put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
  delete: <T = void>(path: string, body?: unknown) => request<T>("DELETE", path, body),
};

// Сервер недоступен: нет сети или прокси не достучался до api
export const isOffline = (error: unknown) =>
  error instanceof ApiError && (error.status === 0 || error.status === 502 || error.status === 503 || error.status === 504);

export const auth = {
  // Сессию ждем меньше: без ответа открывается копия книги с устройства
  session: () => api.get<{ user: ApiUser | null }>("/auth/session", 8_000),
  login: (login: string, password: string) =>
    api.post<LoginResult>("/auth/login", { login, password }),
  totp: (loginToken: string, code: string) =>
    api.post<{ status: "ok"; user: ApiUser }>("/auth/totp", { loginToken, code }),
  totpSetup: (loginToken: string) =>
    api.post<{ secret: string; uri: string; qrSvg: string }>("/auth/totp/setup", { loginToken }),
  totpEnable: (loginToken: string, code: string) =>
    api.post<{ status: "ok"; user: ApiUser }>("/auth/totp/enable", { loginToken, code }),
  register: (code: string, login: string, password: string) =>
    api.post<{ status: "ok"; user: ApiUser }>("/auth/register", { code, login, password }),
  reset: (login: string, code: string, password: string) =>
    api.post<void>("/auth/reset", { login, code, password }),
  logout: () => request<void>("POST", "/auth/logout", {}, 8_000),
  changePassword: (currentPassword: string, password: string) =>
    api.post<void>("/me/password", { currentPassword, password }),
  deleteAccount: (password: string) => api.delete("/me", { password }),
  // Свои имя и логин; новый логин — с текущим паролем
  updateProfile: (values: { name?: string; login?: string; currentPassword?: string }) =>
    api.patch<ApiUser>("/me/profile", values),
};

export const admin = {
  people: () => api.get<{ members: ApiUser[]; invites: ApiInvite[] }>("/admin/people"),
  invite: (name: string, login: string) =>
    api.post<{ invite: ApiInvite; code: string }>("/admin/invites", { name, login }),
  renew: (id: number) => api.post<{ invite: ApiInvite; code: string }>(`/admin/invites/${id}/renew`),
  revoke: (id: number) => api.delete(`/admin/invites/${id}`),
  resetCode: (id: number) =>
    api.post<{ code: string; expiresAt: string; user: ApiUser }>(`/admin/users/${id}/reset-code`),
  block: (id: number, blocked: boolean) =>
    api.post<ApiUser>(`/admin/users/${id}/${blocked ? "block" : "unblock"}`),
  remove: (id: number) => api.delete(`/admin/users/${id}`),
  rename: (id: number, values: { name?: string; login?: string }) =>
    api.patch<ApiUser>(`/admin/users/${id}`, values),
};

// ---------- помощник ----------
export type AiProvider = "deepseek" | "openai" | "anthropic" | "google";
export interface AiKey {
  provider: AiProvider;
  name: string;
  model: string;
  tail: string;
  checkedAt: string;
}
// Стоимость в микродолларах: 1 $ = 1 000 000
export interface AiUsage {
  costMicro: number;
  tokens: number;
  requests: number;
}
export interface AiStatus {
  keys: AiKey[];
  source: "own" | "admin" | "none";
  active: { provider: string; name: string; model: string } | null;
  voice: boolean;
  usage: AiUsage;
  admin: { open: boolean; available: boolean; limitMicro: number; spent: AiUsage } | null;
}
export interface AiPerson {
  userId: number;
  name: string;
  login: string;
  admin: boolean;
  open: boolean;
  limitMicro: number;
  month: AiUsage;
  previous: AiUsage;
}
// Ответ помощника-агента. actionId — для кнопок: confirm — «Подтвердить»,
// undo — «Отменить», file — «Скачать»; settings — поменялись настройки
export interface AssistantAnswer {
  kind: "record" | "ask" | "answer" | "text" | "confirm" | "done" | "list" | "file";
  title?: string;
  text?: string;
  facts?: ([string, string] | [string, string, "plus" | "minus"])[];
  operationId?: string;
  actionId?: string;
  undo?: boolean;
  rows?: { id: string; date: string; title: string; sub: string; amount: string; tone?: "plus" | "minus" }[];
  settings?: boolean;
  // Вопрос, на который отвечали словами, закрыт
  answered?: boolean;
  card?: ChatCard;
}

// Импорт из SMS: ключ импорта и пришедшие SMS
export interface SmsKey {
  tail: string;
  createdAt: string;
  usedAt: string | null;
}
export interface ImportedSms {
  id: number;
  sender: string;
  text: string;
  receivedAt: string;
  status: "recorded" | "asked" | "unparsed" | "skipped";
  // unparsed — почему ждет разбора: parsing, no_key, limit, unsure, failed;
  // skipped — почему не записана: code (цифры закрыты), no_amount, decline, none
  reason: string | null;
  reply: AssistantAnswer | null;
  operationId: string | null;
  updatedAt: string;
}
export const smsImport = {
  key: () => api.get<{ key: SmsKey | null }>("/import/sms/key"),
  newKey: () => api.post<SmsKey & { key: string }>("/import/sms/key"),
  dropKey: () => api.delete("/import/sms/key"),
  list: (query: { since?: string; status?: ImportedSms["status"] }) =>
    api.get<{ messages: ImportedSms[] }>(`/import/sms?${new URLSearchParams(query)}`),
  parse: (id: number) => api.post<ImportedSms>(`/import/sms/${id}/parse`),
  remove: (id: number) => api.delete(`/import/sms/${id}`),
};

// Переписка с помощником в аккаунте. body — сообщение как на экране
// (ChatMessage без id, who, даты и времени); у ответа по SMS — { sms }
export interface ApiChatMessage {
  id: string;
  who: "me" | "bot" | "sms";
  at: string;
  n: number;
  rev: number;
  smsId: number | null;
  body: Record<string, unknown>;
}
export interface ChatPage {
  messages: ApiChatMessage[];
  more: boolean;
  rev: number;
}
export interface ChatFilter {
  q?: string;
  kind?: "all" | "sms" | "me" | "bot";
  // Период: начало и конец — моменты времени ISO
  from?: string;
  to?: string;
}
export const chat = {
  page: (query: ChatFilter & { limit?: number; beforeAt?: string; beforeN?: number }) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query))
      if (value !== undefined && value !== "" && value !== "all") params.set(key, String(value));
    return api.get<ChatPage>(`/me/chat?${params}`);
  },
  changes: (since: number) => api.get<ChatPage>(`/me/chat/changes?since=${since}`),
  save: (messages: Array<Pick<ApiChatMessage, "id" | "at" | "body"> & { who: "me" | "bot" }>) =>
    api.put<{ rev: number }>("/me/chat", { messages }),
};

// Файл для переписки в base64: JPEG с миниатюрой или PDF. Повтор с тем же id
// второй файл не заводит
export interface ChatFileUpload {
  id: string;
  kind: "photo" | "pdf";
  name: string;
  w?: number;
  h?: number;
  data: string;
  thumb?: string;
}
// PDF тяжелее сжатого фото: до 10 МБ
const UPLOAD_WAIT = { photo: 60_000, pdf: 180_000 };
export const files = {
  save: (file: ChatFileUpload) => request<{ id: string; size: number }>("POST", "/me/chat/files", file, UPLOAD_WAIT[file.kind]),
};

// Надиктованное: second — та же запись второй моделью, сервер сверит по ней числа
export interface Heard {
  text: string;
  second?: string;
}

export type QuestionAnswer = { itemId: string } | { choice: string };
export const ai = {
  status: () => api.get<AiStatus>("/ai"),
  check: (provider: AiProvider, key: string) =>
    api.post<{ models: string[]; suggested: string | null }>("/ai/check", { provider, key }),
  save: (provider: AiProvider, key: string, model: string) => api.put<AiKey>(`/ai/keys/${provider}`, { key, model }),
  // Смена модели без повторной вставки ключа: список дает сервер по своему ключу
  models: (provider: AiProvider) => api.get<{ models: string[]; model: string }>(`/ai/keys/${provider}/models`),
  model: (provider: AiProvider, model: string) => api.patch<AiKey>(`/ai/keys/${provider}`, { model }),
  remove: (provider: AiProvider) => api.delete(`/ai/keys/${provider}`),
  // file — id сохраненного файла. answerTo — вопрос помощника с черновиком операции, на который отвечают словами
  ask: (bookId: string, text: string, history: { role: "user" | "assistant"; text: string }[], answerTo?: string, file?: string, second?: string) =>
    api.post<AssistantAnswer>(`/books/${bookId}/assistant`, { text, history, ...(answerTo ? { answerTo } : {}), ...(file ? { file } : {}), ...(second ? { second } : {}) }),
  // Кнопка в вопросе помощника: счет, статья или вариант (долг, стоимость, остаток карты)
  answer: (actionId: string, answer: QuestionAnswer) =>
    api.post<AssistantAnswer>(`/ai/actions/${encodeURIComponent(actionId)}/answer`, answer),
  // Кнопки под ответом: «Подтвердить», «Отмена», «Отменить»
  // choices — выбор в карточке: куда остаток счета
  act: (actionId: string, what: "confirm" | "cancel" | "undo", choices?: Record<string, string>) =>
    api.post<AssistantAnswer>(`/ai/actions/${encodeURIComponent(actionId)}/${what}`, choices ? { choices } : undefined),
  // «Показать в ленте»: операции из карточки
  operations: (actionId: string) => api.get<{ ids: string[] }>(`/ai/actions/${encodeURIComponent(actionId)}/operations`),
  fileUrl: (actionId: string) => `/api/v1/ai/actions/${encodeURIComponent(actionId)}/file`,
  team: () => api.get<{ people: AiPerson[] }>("/admin/ai"),
  access: (userId: number, open: boolean, limitMicro: number) =>
    api.put<void>(`/admin/ai/users/${userId}`, { open, limitMicro }),
  // Запись голоса уходит как есть: тело — звук, длительность — в заголовке
  async transcribe(audio: Blob, seconds: number, signal?: AbortSignal): Promise<Heard> {
    const session = sessionOf("/ai/transcribe")!;
    const stop = new AbortController();
    const cancel = () => stop.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    const timeout = setTimeout(cancel, 90_000);
    try {
      const res = await fetch("/api/v1/ai/transcribe", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": audio.type || "audio/webm",
          "x-evercoin-seconds": String(Math.round(seconds)),
          "x-evercoin-user": String(session.userId),
        },
        body: audio,
        signal: stop.signal,
      });
      const data = (await res.json()) as Partial<Heard> & { error?: string; message?: string };
      checkSession(session, res.status, data.error);
      if (!res.ok)
        throw new ApiError(res.status, data.error || "http", messageOf(data.error || "http", data.message || offline()));
      if (typeof data.text !== "string") throw new ApiError(502, "ai.audio", t("assistant.voiceFailed"));
      return { text: data.text, ...(data.second ? { second: data.second } : {}) };
    } catch (error) {
      if (error instanceof ApiError || signal?.aborted) throw error;
      if (stop.signal.aborted) throw new ApiError(408, "ai.audio_timeout", t("assistant.voiceTimeout"));
      throw new ApiError(0, "network", offline());
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
    }
  },
};
