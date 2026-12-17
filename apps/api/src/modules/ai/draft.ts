// Черновик операции: помощник понял сумму и магазин, но счет или статью
// должен назвать человек. Черновик лежит в ai_actions (kind: ask) и после
// ответа записывается без ИИ, а ответ запоминается (ledger/memories.ts)
import { z } from "zod";
import type { Item } from "../../db/schema.js";
import type { Lang } from "../push/format.js";
import { toCents as centsOf } from "@evercoin/domain";

export const SmsRecord = z.object({
  id: z.number().int().positive(),
  operationId: z.uuid(),
  date: z.iso.date(),
  claimAt: z.iso.datetime().optional(),
  refundName: z.string().optional(),
});
export type SmsRecord = z.infer<typeof SmsRecord>;

// Вопрос: какая сторона операции неизвестна и что запомнить из ответа —
// карту, магазин или ничего (статья разная или названия нет)
export const DraftAsk = z.object({
  side: z.enum(["source", "target"]),
  // debt — деньги от человека или человеку: долг, возврат, доход
  about: z.enum(["card", "place", "debt"]).nullable(),
  learn: z.boolean(),
});
export type DraftAsk = z.infer<typeof DraftAsk>;

export const Draft = z.object({
  kind: z.enum(["income", "expense", "transfer"]),
  // Копейки
  amount: z.number().int().positive(),
  sourceId: z.string().nullable(),
  targetId: z.string().nullable(),
  date: z.string(),
  note: z.string(),
  tags: z.array(z.string()),
  place: z.string().nullable(),
  card: z.string().nullable(),
  // Счет «Долги»: имя человека или организации
  who: z.object({ name: z.string(), org: z.boolean() }).optional(),
  // Вопрос о долге: чей он и сколько; accountId null — долга нет
  debt: z.object({ accountId: z.string().nullable(), name: z.string(), org: z.boolean(), sum: z.string(), inside: z.boolean() }).optional(),
  // Первый — заданный сейчас, остальные — следом
  asks: z.array(DraftAsk),
  // Вопрос словами модели («Откуда деньги?») — только к первому вопросу
  question: z.string().nullable(),
  // Варианты, которые предложила модель: пригодятся и второму вопросу
  labels: z.array(z.string()),
  sms: SmsRecord.optional(),
  // Операция с фото: после ответа — еще «Записать?»
  file: z.enum(["photo"]).optional(),
});
export type Draft = z.infer<typeof Draft>;

// Из чего выбирать: у «откуда» перевода — счета и доходы (внесли наличные
// или получили деньги), у остального — один вид
type Asked = { kind: Draft["kind"]; asks: DraftAsk[] };
export type PickKind = "income" | "account" | "expense" | "source";
export function pickOf(draft: Asked): PickKind {
  const side = draft.asks[0]?.side;
  if (side === "target") return draft.kind === "expense" ? "expense" : "account";
  return draft.kind === "income" ? "income" : draft.kind === "transfer" ? "source" : "account";
}

// Ответ на вопрос о долге: вернули вам, вернули потраченное за них, взяли
// в долг, это доход; отдали свой долг, дали в долг, это расход
export const DEBT_CHOICES = ["back", "refund", "took", "income", "paid", "gave", "expense"] as const;
export type DebtChoice = (typeof DEBT_CHOICES)[number];
export function debtChoices(draft: Pick<Draft, "kind" | "debt">): DebtChoice[] {
  const known = Boolean(draft.debt?.accountId);
  if (draft.kind === "income") return known ? ["back", "income"] : ["refund", "took", "income"];
  return known ? ["paid", "expense"] : ["gave", "expense"];
}

// Подходит ли ответ: деньги ходят из дохода на счет, со счета в расход
// и между счетами
export const fits = (draft: Asked, item: Pick<Item, "kind">): boolean =>
  draft.asks[0]?.side === "target" ? item.kind !== "income" : item.kind !== "expense";

// Латиницей банк пишет название как есть, русское имя — в кавычках
const named = (place: string) => (/[а-я\u0451]/i.test(place) ? `«${place}»` : place);

const SAY = {
  ru: {
    newCard: (card: string) => `${/^сч/i.test(card) ? card : `Карту ${card}`} вижу впервые. Какой это счет?`,
    newPlace: (place: string, sum: string) => `${named(place)} вижу впервые. К какой статье отнести ${sum}?`,
    place: (place: string, sum: string) => `${named(place)}: к какой статье отнести ${sum}?`,
    newSender: (place: string, sum: string) => `${named(place)} вижу впервые. Какой это доход — ${sum}?`,
    sender: (place: string, sum: string) => `${named(place)}: какой это доход — ${sum}?`,
    expense: (sum: string) => `На какой расход записать ${sum}?`,
    income: (_sum: string) => "Какой это доход?",
    fromTransfer: (sum: string) => `С какого счета перевести ${sum}?`,
    from: (sum: string) => `С какого счета списать ${sum}?`,
    toTransfer: (sum: string) => `На какой счет перевести ${sum}?`,
    to: (sum: string) => `На какой счет зачислить ${sum}?`,
    debtIn: (place: string, sum: string, name: string, debt: string) => `Пришло ${sum}: ${place}. ${name} – долг вам ${debt}. Это возврат долга?`,
    debtInNew: (place: string, sum: string) => `Пришло ${sum}: ${place}. Долга за этим именем нет. Что это?`,
    debtOut: (place: string, sum: string, name: string, debt: string) => `Ушло ${sum}: ${place}. ${name} – вы должны ${debt}. Это возврат долга?`,
    debtOutNew: (place: string, sum: string) => `Ушло ${sum}: ${place}. Это в долг или расход?`,
    choices: { back: "Вернули долг", refund: "Вернули мою трату", took: "Взял в долг", income: "Это доход", paid: "Отдал долг", gave: "Дал в долг", expense: "Это расход" },
    otherPlain: "Другое…",
    otherItem: "Другая статья…",
    otherAccount: "Другой счет…",
    otherIncome: "Другой доход…",
    otherSource: "Другой вариант…",
    answered: (name: string, sum: string) => `Записал: ${name}, ${sum}.`,
  },
  en: {
    newCard: (card: string) => `${card} is new to me. Which account is it?`,
    newPlace: (place: string, sum: string) => `${place} is new to me. Which category should ${sum} go to?`,
    place: (place: string, sum: string) => `${place}: which category should ${sum} go to?`,
    newSender: (place: string, sum: string) => `${place} is new to me. What income is ${sum}?`,
    sender: (place: string, sum: string) => `${place}: what income is ${sum}?`,
    expense: (sum: string) => `Which expense should ${sum} go to?`,
    income: (_sum: string) => "What income is this?",
    fromTransfer: (sum: string) => `Which account should ${sum} be transferred from?`,
    from: (sum: string) => `Which account should ${sum} come from?`,
    toTransfer: (sum: string) => `Which account should ${sum} be transferred to?`,
    to: (sum: string) => `Which account should ${sum} go to?`,
    debtIn: (place: string, sum: string, name: string, debt: string) => `${sum} came in: ${place}. ${name} owes you ${debt}. Is this a repayment?`,
    debtInNew: (place: string, sum: string) => `${sum} came in: ${place}. There is no debt under this name. What is it?`,
    debtOut: (place: string, sum: string, name: string, debt: string) => `${sum} went out: ${place}. You owe ${name} ${debt}. Is this a repayment?`,
    debtOutNew: (place: string, sum: string) => `${sum} went out: ${place}. Is it a loan or an expense?`,
    choices: { back: "Debt repaid to me", refund: "My spending returned", took: "I borrowed it", income: "It's income", paid: "I repaid a debt", gave: "I lent it", expense: "It's an expense" },
    otherPlain: "Other…",
    otherItem: "Other category…",
    otherAccount: "Other account…",
    otherIncome: "Other income…",
    otherSource: "Something else…",
    answered: (name: string, sum: string) => `Recorded: ${name}, ${sum}.`,
  },
} as const;

export const draftSay = (lang: Lang) => SAY[lang];

export function questionOf(draft: Draft, sum: string, lang: Lang): string {
  const say = SAY[lang];
  const ask = draft.asks[0];
  if (ask?.about === "card" && draft.card) return say.newCard(draft.card);
  if (ask?.about === "debt" && draft.debt) {
    const { accountId, name, sum: debt } = draft.debt;
    // «Антон К.» — точка уже есть, вторая не нужна
    const place = (draft.place ?? name).replace(/\.$/, "");
    if (draft.kind === "income") return accountId ? say.debtIn(place, sum, name, debt) : say.debtInNew(place, sum);
    return accountId ? say.debtOut(place, sum, name, debt) : say.debtOutNew(place, sum);
  }
  if (draft.question) return draft.question;
  if (ask?.side === "target" && draft.kind === "expense")
    return ask.about === "place" && draft.place ? (ask.learn ? say.newPlace : say.place)(draft.place, sum) : say.expense(sum);
  if (ask?.side === "source" && draft.kind === "income")
    return ask.about === "place" && draft.place ? (ask.learn ? say.newSender : say.sender)(draft.place, sum) : say.income(sum);
  if (ask?.side === "source") return (draft.kind === "transfer" ? say.fromTransfer : say.from)(sum);
  return (draft.kind === "transfer" ? say.toTransfer : say.to)(sum);
}

// Кнопка «выбрать из всего списка»
// value — для чего выбирают: «Статья для KEBAB» в заголовке списка
export function otherOf(draft: Draft, lang: Lang): { label: string; pick: PickKind; value?: string } {
  const say = SAY[lang];
  const pick = pickOf(draft);
  const label = pick === "account" ? say.otherAccount : pick === "income" ? say.otherIncome : pick === "source" ? say.otherSource : say.otherItem;
  const about = draft.asks[0]?.about;
  // Вместо ответа о долге — доход или свой счет
  if (about === "debt") return { label: say.otherPlain, pick: draft.kind === "income" ? "source" : pick, ...(draft.place ? { value: draft.place } : {}) };
  const value = about === "card" ? draft.card : about === "place" ? draft.place : null;
  return { label, pick, ...(value ? { value } : {}) };
}

// Деньги пришли на счет, а не ушли с него
const CREDIT = /зачислен|пополнен|поступлен|перевод от|внесен|зарплат|аванс|возврат|credited|received|refund|deposit|salary/i;
export const isCredit = (text: string) => CREDIT.test(text);

// Остаток, который банк пишет в конце SMS: у кредитки это доступная сумма
export function balanceIn(text: string): number | null {
  const found = /(?:баланс|доступн\p{L}*(?:\s+(?:лимит|остаток))?|остаток|balance|available)([^\p{L}\d]{0,6})(\d[\d\s]*(?:[.,]\d{1,2})?)/iu.exec(text);
  if (!found || /[-−–]$/.test(found[1]!.trim())) return null;
  const value = Number(found[2]!.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(value) ? centsOf(value) : null;
}

// Сумма операции из SMS без помощи ИИ: первая сумма с валютой, не остаток
export function amountIn(text: string): number | null {
  const pattern = /(\D{0,16}?)(?<![\d*•·-])(\d[\d\s ]*(?:[.,]\d{1,2})?)\s*(?:р(?!\p{L})|руб|₽|rub|rur|\$|usd|€|eur)/giu;
  for (const found of text.matchAll(pattern)) {
    if (/баланс|остат|доступ|лимит|balance|avail/i.test(found[1] ?? "")) continue;
    const value = Number(found[2]!.replace(/[\s ]/g, "").replace(",", "."));
    if (Number.isFinite(value) && value > 0) return centsOf(value);
  }
  return null;
}
