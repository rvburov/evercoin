// Ответ помощника → что стало с SMS: записана, вопрос или нечего записывать.
// Один разбор у самого импорта и у ответа человека на вопрос по SMS
import type { smsMessages } from "../../db/schema.js";
import type { Lang } from "../push/format.js";
import type { AssistantReply } from "../ai/assistant.js";

export type SmsState = Pick<typeof smsMessages.$inferInsert, "status" | "reason" | "reply" | "operationId">;

export function smsState(reply: AssistantReply | null, lang: Lang): SmsState {
  if (reply && (reply.kind === "record" || reply.kind === "done") && reply.operationId) {
    const title = `${reply.title ?? ""} ${lang === "en" ? "from SMS" : "из SMS"}`.trim();
    return { status: "recorded", reason: null, reply: { ...reply, title }, operationId: reply.operationId };
  }
  if (reply?.kind === "ask") return { status: "asked", reason: null, reply: { ...reply } };
  // Человек просит подтверждать запись: в переписке карточка «Подтвердить»
  if (reply?.kind === "confirm" && reply.actionId) return { status: "asked", reason: "confirm", reply: { ...reply } };
  // Помощник ответил словами: в SMS нет операции — его ответ и покажем
  if (reply?.kind === "text" && reply.text) return { status: "skipped", reason: "none", reply: { ...reply } };
  return { status: "unparsed", reason: "unsure", reply: { ...reply } };
}
