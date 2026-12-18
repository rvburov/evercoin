// Переписка с помощником: сообщения сервера — в сообщения экрана и обратно,
// порядок, поиск. В приложении переписка хранится в аккаунте (ServerStore),
// в демо — в браузере, поиск по ней здесь же.
import type { ApiChatMessage, ImportedSms } from "./api";
import { localDate, type ChatMessage } from "./data";
import { shiftDays } from "./period";
import { locale, t } from "./i18n";

// Сколько последних сообщений помнит устройство: остальное — с сервера
export const CHAT_KEEP = 500;
// Переписка на устройстве: последние сообщения для открытия без сети,
// номер последнего изменения с сервера и еще не отправленные сообщения
export const chatKey = (userId: number) => `evercoin-chat-${userId}`;
export const chatRevKey = (userId: number) => `evercoin-chat-rev-${userId}`;
export const chatOutKey = (userId: number) => `evercoin-chat-out-${userId}`;
// Все ключи переписки: при выходе из аккаунта с устройства стираются.
// evercoin-sms — отметка прежней догрузки SMS
export const chatKeys = (userId: number) => [chatKey(userId), chatRevKey(userId), chatOutKey(userId), `evercoin-sms-${userId}`];
// Сообщение на сервере — до 32 КБ
const BODY_MAX = 30_000;

export interface ChatSearch {
  q: string;
  // sms — SMS банка и ответы по ним, me — свои, bot — ответы помощника
  kind: "all" | "sms" | "me" | "bot";
  // Свой период: даты ГГГГ-ММ-ДД включительно
  range: [string, string] | null;
}
export const NO_SEARCH: ChatSearch = { q: "", kind: "all", range: null };
export const searching = (search: ChatSearch) => Boolean(search.q.trim() || search.kind !== "all" || search.range);

export const clockOf = (at: Date) =>
  new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit" }).format(at);

// Момент сообщения. У сохраненных до хранения в аккаунте — из даты
// и времени на экране: «16:27», «4:27 PM»
export function atOf(msg: ChatMessage): string {
  if (msg.at) return msg.at;
  const match = /(\d{1,2}):(\d{2})\s*([AaPp])?/.exec(msg.time);
  let hours = match ? Number(match[1]) : 12;
  if (match?.[3]) hours = (hours % 12) + (/p/i.test(match[3]) ? 12 : 0);
  const date = new Date(`${msg.date}T00:00:00`);
  date.setHours(hours, match ? Number(match[2]) : 0);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

// Почему SMS ждет разбора — подпись для переписки и настроек
const SMS_REASONS = ["parsing", "no_key", "limit", "unsure", "failed"] as const;
export function smsReason(sms: Pick<ImportedSms, "status" | "reason">): string {
  const reason = SMS_REASONS.find((entry) => entry === sms.reason) ?? "failed";
  return t(`sms.reason.${sms.status === "asked" ? "asked" : reason}`);
}

// Почему SMS не записана: код, отказ, без суммы или ответ помощника
const SMS_SKIPPED = ["code", "decline", "no_amount"] as const;
function smsSkipped(sms: Pick<ImportedSms, "reason" | "reply">): string {
  const reason = SMS_SKIPPED.find((entry) => entry === sms.reason);
  return reason ? t(`sms.skipped.${reason}`) : sms.reply?.text || t("sms.skipped.none");
}

// Ответ по SMS: «Записал … из SMS» с «Изменить», вопрос, почему
// не записал или «ждет разбора». Текст — на языке экрана
type SmsState = Pick<ImportedSms, "status" | "reason" | "reply" | "operationId">;
export function smsReply(sms: SmsState): Pick<ChatMessage, "title" | "text" | "facts" | "entryId" | "action" | "card"> {
  const reply = sms.reply;
  if (sms.status === "recorded" && reply)
    return {
      ...(reply.title ? { title: reply.title } : {}),
      ...(reply.text ? { text: reply.text } : {}),
      ...(reply.facts?.length ? { facts: reply.facts } : {}),
      ...(sms.operationId ? { entryId: sms.operationId } : {}),
      ...(reply.actionId && reply.undo ? { action: { id: reply.actionId, kind: "undo" as const } } : {}),
      // Запись по SMS — строкой, как в ленте: операция могла записаться
      // после «Подтвердить», тогда ее UUID — в operationId
      ...(sms.operationId
        ? { card: { status: "recorded" as const, op: sms.operationId, ...(reply.card?.learned ? { learned: reply.card.learned } : {}) } }
        : {}),
    };
  // Человек просит подтверждать запись: карточка «Что сделаю» с «Подтвердить»
  if (sms.status === "asked" && reply?.kind === "confirm" && reply.actionId)
    return {
      ...(reply.title ? { title: reply.title } : {}),
      ...(reply.text ? { text: reply.text } : {}),
      ...(reply.facts?.length ? { facts: reply.facts } : {}),
      ...(reply.card ? { card: reply.card } : {}),
      action: { id: reply.actionId, kind: "confirm" as const },
    };
  // Вопрос с черновиком: ответ кнопкой записывает операцию без ИИ
  if (sms.status === "asked")
    return {
      text: reply?.text ?? "",
      ...(reply?.card ? { card: reply.card } : {}),
      ...(reply?.actionId ? { action: { id: reply.actionId, kind: "ask" as const } } : {}),
    };
  if (sms.status === "skipped") return { text: smsSkipped(sms) };
  return { text: t("sms.chatWaiting", { reason: smsReason(sms) }) };
}

// Сообщение сервера — на экран: дата и время по часам устройства
export function fromRow(row: ApiChatMessage): ChatMessage {
  const at = new Date(row.at);
  const base = { id: row.id, who: row.who, at: row.at, n: row.n, date: localDate(at), time: clockOf(at) };
  const sms = row.body.sms;
  if (row.who === "bot" && sms && typeof sms === "object") return { ...smsReply(sms as SmsState), ...base };
  const body = { ...row.body } as Partial<ChatMessage>;
  for (const key of ["id", "who", "date", "time", "at", "n"] as const) delete body[key];
  return { ...body, ...base };
}

// Сообщение экрана — на сервер: без id, вида, даты и времени. Слишком
// длинный список найденных операций укорачивается
export function bodyOf(msg: ChatMessage): Record<string, unknown> {
  const body: Partial<ChatMessage> = { ...msg };
  for (const key of ["id", "who", "date", "time", "at", "n"] as const) delete body[key];
  while (JSON.stringify(body).length > BODY_MAX && body.rows?.length)
    body.rows = body.rows.slice(0, Math.floor(body.rows.length / 2));
  if (JSON.stringify(body).length > BODY_MAX) return { title: body.title, text: (body.text ?? "").slice(0, 4000) };
  return body as Record<string, unknown>;
}

// По времени; одной минуты — как записал сервер, еще не записанные — в конце
export function sortChat(list: ChatMessage[]): ChatMessage[] {
  const keyed = list.map((msg) => ({ msg, at: Date.parse(atOf(msg)), n: msg.n ?? Number.MAX_SAFE_INTEGER }));
  keyed.sort((left, right) => left.at - right.at || left.n - right.n);
  return keyed.map((item) => item.msg);
}

// Сообщения сервера — в переписку устройства. Свои, еще не отправленные
// (keep), не заменяются
export function keepRecent(chat: ChatMessage[], pending: Set<string>): ChatMessage[] {
  if (chat.length <= CHAT_KEEP) return chat;
  const cut = chat.length - CHAT_KEEP;
  return chat.filter((message, index) => index >= cut || pending.has(message.id));
}

export function mergeRows(chat: ChatMessage[], rows: ApiChatMessage[], keep: Set<string>): ChatMessage[] {
  const byId = new Map(chat.map((msg) => [msg.id, msg]));
  let changed = false;
  for (const row of rows) {
    if (keep.has(row.id)) continue;
    byId.set(row.id, fromRow(row));
    changed = true;
  }
  return changed ? keepRecent(sortChat([...byId.values()]), keep) : chat;
}

// Поиск не зависит от регистра, «ё» и пробелов в суммах — как на сервере
export function searchable(text: string): string {
  return text
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/(\d)[\s  ]+(?=\d)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
function messageText(msg: ChatMessage): string {
  const facts = (msg.facts ?? []).flatMap(([key, value]) => [key, value]);
  const rows = (msg.rows ?? []).flatMap((row) => [row.title, row.sub, row.amount]);
  return searchable([msg.sender, msg.title, msg.text, ...facts, ...rows].filter(Boolean).join(" "));
}

// SMS и ответ по ней: «sms-12» и «sms-12-recorded», в демо «sms-demo-1»
const smsRoot = (id: string) => /^sms-(?:demo-)?\d+/.exec(id)?.[0] ?? "";

// Что показать одной карточкой: сообщение и SMS, на которую оно отвечает
export interface ChatItem {
  msg: ChatMessage;
  sms?: ChatMessage;
}
// SMS и ответ по ней — одна карточка на месте SMS. Ответ один: раньше
// после «Подтвердить» сервер добавлял второй, в старой переписке видно
// последний, а отмененный — если запись уже отменили
export function foldSms(list: ChatMessage[]): ChatItem[] {
  const heads = new Set<string>();
  const answers = new Map<string, ChatMessage>();
  for (const msg of list) {
    const root = smsRoot(msg.id);
    if (!root) continue;
    if (msg.who === "sms") heads.add(root);
    else if (answers.get(root)?.action?.state !== "undone") answers.set(root, msg);
  }
  return list.flatMap((msg): ChatItem[] => {
    const root = smsRoot(msg.id);
    if (!root) return [{ msg }];
    const answer = answers.get(root);
    if (msg.who === "sms") return answer ? [{ msg: answer, sms: msg }] : [{ msg }];
    // Ответ без своей SMS: она на странице раньше
    return answer === msg && !heads.has(root) ? [{ msg }] : [];
  });
}

// Отказ отвечать на вопрос помощника: «Отмена», «Не записывать», «не надо»
const REFUSAL = /^(отмена|отменить|отмени|не надо|не нужно|не записыва(ть|й|йте)|cancel|never ?mind|no need|don['’]t record)[.! ]*$/i;
export const isRefusal = (text: string) => REFUSAL.test(text.trim());
// Последнее слово помощника — вопрос без ответа
export function openQuestion(chat: ChatMessage[]): ChatMessage | undefined {
  const last = [...chat].reverse().find((msg) => msg.who !== "me");
  // На вопрос уже ответили кнопкой
  if (last?.action?.state) return undefined;
  return last?.card?.status === "ask" || last?.ask ? last : undefined;
}

// Поиск в демо: тот же отбор, что на сервере. Нашлась SMS или ответ по ней —
// показываются оба
export function searchLocal(chat: ChatMessage[], search: ChatSearch): ChatMessage[] {
  const q = searchable(search.q);
  const kindOk = (msg: ChatMessage) =>
    search.kind === "all" ||
    (search.kind === "sms" && Boolean(smsRoot(msg.id))) ||
    (search.kind === "me" && msg.who === "me") ||
    (search.kind === "bot" && msg.who === "bot" && !smsRoot(msg.id));
  const inRange = (msg: ChatMessage) => !search.range || (msg.date >= search.range[0] && msg.date <= search.range[1]);
  const base = chat.filter((msg) => kindOk(msg) && inRange(msg));
  if (!q) return base;
  const found = new Set(base.filter((msg) => messageText(msg).includes(q)).map((msg) => msg.id));
  const roots = new Set([...found].map(smsRoot).filter(Boolean));
  return base.filter((msg) => found.has(msg.id) || roots.has(smsRoot(msg.id)));
}

// Период поиска — моментами времени для сервера: с начала первого дня
// до начала дня после последнего, по часам устройства
export function rangeIso([start, end]: [string, string]): { from: string; to: string } {
  return {
    from: new Date(`${start}T00:00:00`).toISOString(),
    to: new Date(`${shiftDays(end, 1)}T00:00:00`).toISOString(),
  };
}
