// Разбор фраз в демо: простые правила в браузере. Приложение с учетом
// на сервере разбирает фразы ИИ-агентом. Набор фраз-примеров и ожидаемый
// разбор — shared/fixtures/phrases.json, проверка — phrases.test.ts
import { cleanMemoryName, isAmount, matchMemories, memoryKey } from "@evercoin/domain";
import { liveMemories } from "./memory";
import { today, type ChatDraft, type FinanceItem, type FinanceState } from "./data";
import { shiftDays } from "./period";

// Буква U+0451 во вводе приравнивается к «е».
export const normalize = (text: string) =>
  text.toLowerCase().replaceAll("\u0451", "\u0435");
export const INCOME =
  /получил|поступил|пришл|пришел|зарплат|преми|заработ|доход|аванс|стипенд|received|got paid|salary|bonus|income|earned/;
export const TRANSFER = /перевел|перевод|перекин|transfer|moved/;
// Без \b: для кириллицы он не работает.
export const QUESTION =
  /^(сколько|какой|какая|какие|каков|покажи|что|где|как|на что|куда)(?![а-я])|^(how|what|which|show|where)\b|\?\s*$/;
export const KEYWORDS: Record<string, RegExp> = {
  food: /продукт|вкусвилл|пятерочк|перекрест|магазин|grocer|supermarket/,
  cafe: /кафе|кофе|круассан|ресторан|обед|ужин|cafe|coffee|restaurant|lunch|dinner/,
  transport: /транспорт|такси|метро|автобус|проезд|taxi|metro|subway|bus/,
  fuel: /топлив|бензин|заправ|fuel|petrol|gas station/,
  home: /жкх|квартир|коммунал|rent|utilit/,
  programs: /программ|подписк|хостинг|хранилищ|software|subscription|hosting/,
  clothes: /одежд|обув|кроссовк|куртк|clothes|shoes|sneakers/,
  health: /здоров|аптек|лекарств|врач|pharmacy|medicine|doctor/,
  salary: /зарплат|аванс|salary|paycheck/,
  bonus: /преми|bonus/,
  freelance: /фриланс|подработ|freelance|side job/,
  cashback: /к[эе]шб[эе]к|cashback/,
  sport: /спорт|спортзал|фитнес|трениров|бассейн|gym|fitness|workout/,
  beauty: /красот|салон|стрижк|маникюр|парикмахер|beauty|haircut|salon/,
  card: /с карты|на карту|картой|дебетов|(from|to|by) (my )?card|debit/,
  "credit-card": /кредитк|кредитн|credit card/,
  cash: /налич|cash(?!back)/,
  savings: /накоплен|копилк|savings/,
  deposit: /вклад|deposit/,
};
// Где в тексте упомянут доход, счет или расход: название, слово-подсказка
// или начало названия («кошке» — «Кошка»). -1 — не упомянут.
export function mentionAt(item: FinanceItem, text: string) {
  const name = normalize(item.name);
  const stem = name.length > 4 ? name.slice(0, Math.max(4, name.length - 2)) : name;
  const places = [
    text.indexOf(name),
    text.search(KEYWORDS[item.id] || /$^/),
    text.indexOf(stem),
  ].filter((index) => index >= 0);
  return places.length ? Math.min(...places) : -1;
}
export function findItems(items: FinanceItem[], text: string) {
  return items
    .map((item) => ({ item, at: mentionAt(item, text) }))
    .filter((match) => match.at >= 0)
    .sort((left, right) => left.at - right.at)
    .map((match) => match.item);
}
export function parseAmount(text: string): number {
  const match = text.match(/\d[\d\s]*(?:[.,]\d{1,2})?/);
  if (!match) return 0;
  let rubles = Number(match[0].replace(/\s/g, "").replace(",", "."));
  if (/^\s*(тыс|k\b|thousand)/.test(text.slice((match.index || 0) + match[0].length)))
    rubles *= 1000;
  const kopeks = Math.round(rubles * 100);
  return isAmount(kopeks) ? kopeks : 0;
}
export const live = (state: FinanceState, kind: FinanceItem["kind"]) =>
  state.items.filter((item) => item.kind === kind && !item.archived);

// Из фразы — черновик операции: что удалось понять.
export function parse(text: string, state: FinanceState): ChatDraft {
  const lower = normalize(text);
  const amount = parseAmount(lower);
  const date = /позавчера|day before yesterday/.test(lower)
    ? shiftDays(today, -2)
    : /вчера|yesterday/.test(lower)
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
  const list = liveMemories(state);
  // Что запомнил из ответов человека — важнее слов-подсказок
  const known = matchMemories(text, "expense", list)[0];
  const card = matchMemories(text, "account", list)[0];
  const targetId = known ? (known.itemId ?? "") : findItems(live(state, "expense"), lower)[0]?.id || "";
  const place = known?.name ?? (targetId ? "" : placeIn(text, live(state, "account")));
  return {
    kind: "expense",
    amount,
    sourceId: card?.itemId || accounts[0]?.id || "",
    targetId,
    date,
    ...(place ? { place } : {}),
  };
}
// Магазин в короткой фразе «Хозмаркет 2300 с карты»: что осталось без суммы,
// дня, счета и служебных слов. Длинная фраза — не название
const PAID_FROM = /(^|\s)(карт(?:а|ы|е|у|ой|ою)|кредитк\S*|кредитн\S*|дебетов\S*|наличн\S*|нал|my|card|debit|credit|cash)(?=\s|$)/gi;
const NOISE = /(^|\s)(позавчера|вчера|сегодня|купил[аи]?|потратил[аи]?|заплатил[аи]?|на|в|за|из|с|со|и|руб\S*|р\.?|тыс\S*|today|yesterday|bought|spent|paid|at|in|on|for|from|the)(?=\s|$)/gi;
function placeIn(text: string, accounts: FinanceItem[]): string {
  let rest = text;
  for (const { name } of accounts) {
    const at = normalize(rest).indexOf(normalize(name));
    if (at >= 0) rest = `${rest.slice(0, at)} ${rest.slice(at + name.length)}`;
  }
  rest = rest.replace(/\d[\d\s]*(?:[.,]\d{1,2})?\s*[₽$€£¥]?/g, " ").replace(/[.,!?;:()]/g, " ");
  for (let before = ""; before !== rest; ) {
    before = rest;
    rest = rest.replace(PAID_FROM, " ").replace(NOISE, " ");
  }
  const name = cleanMemoryName(rest);
  return name.split(" ").length <= 3 && memoryKey(name, "expense").length > 2 ? name : "";
}
// Ответ на уточнение дополняет черновик.
export function complete(draft: ChatDraft, text: string, state: FinanceState): ChatDraft {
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

