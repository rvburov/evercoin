// Большая книга для проверки скорости: как у живого пользователя через
// несколько лет учета. Сервер подменяется в браузере (page.route), поэтому
// приложение идет тем же путем, что с настоящим API: вход, книга, изменения,
// переписка. Данные выдуманные, генератор детерминированный.
import { pbkdf2Sync, randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";

export interface BigBookOptions {
  operations?: number;
  // Первый день учета
  since?: string;
  // Последний день учета, без него — сегодня
  until?: string;
  period?: "week" | "month" | "year";
  // Сообщений в переписке с помощником
  messages?: number;
}

const BOOK = "00000000-0000-4000-8000-000000000001";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const localDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

// Простой генератор случайных чисел с зерном: каждый запуск — та же книга
function seeded(seed: number) {
  let value = seed;
  return () => {
    value = (value * 1664525 + 1013904223) % 4294967296;
    return value / 4294967296;
  };
}

export function bigBook({ operations = 12_000, since = "2019-10-20", until, period = "month", messages = 120 }: BigBookOptions = {}) {
  const random = seeded(42);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  let id = 100;
  const item = (kind: "income" | "account" | "expense", name: string, icon: string, position: number, extra = {}) => {
    const budget = kind === "expense" ? 1_000_000 + Math.floor(random() * 30) * 100_000 : 0;
    return {
      id: uuid(id++),
      kind,
      name,
      icon,
      color: null,
      currency: kind === "account" ? "RUB" : null,
      opening: 0,
      included: true,
      archived: false,
      position,
      budget,
      accountType: null,
      interest: null,
      system: null,
      rev: 1,
      deleted: false,
      ...extra,
    };
  };
  const incomes = ["Зарплата", "Подработка", "Подарки", "Возвраты", "Кешбэк"].map((name, index) =>
    item("income", name, "wallet", index, { archived: index === 4 }),
  );
  // 13 рабочих счетов и 58 закрытых: закрытые жили в прошлые годы
  const accounts = Array.from({ length: 71 }, (_, index) =>
    item("account", index < 13 ? `Счет ${index + 1}` : `Старый счет ${index - 12}`, "credit-card", index, {
      archived: index >= 13,
      opening: index === 0 ? 5_000_000 : 0,
    }),
  );
  const expenses = Array.from({ length: 24 }, (_, index) =>
    item("expense", `Расход ${index + 1}`, pick(["shopping-cart", "car", "home", "coffee", "gift"]), index, {
      archived: index >= 22,
    }),
  );
  const tags = Array.from({ length: 61 }, (_, index) => ({ id: uuid(5000 + index), name: `метка ${index + 1}`, rev: 1, deleted: false }));

  const start = new Date(since + "T12:00:00");
  const end = until ? new Date(until + "T12:00:00") : new Date();
  end.setHours(12, 0, 0, 0);
  const days = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86_400_000));
  const ops = [];
  for (let n = 0; n < operations; n++) {
    // Операций с годами больше: равномерно по дням, сортировки нет
    const day = Math.floor(Math.sqrt(random()) * days);
    const date = new Date(start);
    date.setDate(date.getDate() + day);
    const share = day / days;
    // Счет того времени: закрытые — в прошлом, рабочие — ближе к сегодня
    const account =
      share > 0.7 || random() < 0.3 ? accounts[Math.floor(random() * 13)]! : accounts[13 + Math.floor(share * 58)]!;
    const roll = random();
    const kind = roll < 0.93 ? "expense" : roll < 0.97 ? "income" : "transfer";
    const source = kind === "income" ? pick(incomes.slice(0, 4)) : account;
    const target =
      kind === "income" ? account : kind === "expense" ? pick(expenses.slice(0, 22)) : pick(accounts.slice(0, 13).filter((other) => other !== account));
    const amount = kind === "income" ? 2_000_000 + Math.floor(random() * 80) * 100_000 : 10_000 + Math.floor(random() * 500) * 1_000;
    ops.push({
      id: uuid(100_000 + n),
      kind,
      sourceId: source.id,
      targetId: target.id,
      amount,
      targetAmount: null,
      date: localDate(date),
      note: random() < 0.35 ? pick(["обед", "такси", "подарок", "аптека", "продукты на неделю"]) : "",
      tagIds: random() < 0.66 ? [pick(tags).id] : [],
      origin: "manual",
      repeatRuleId: null,
      createdAt: date.toISOString(),
      rev: 2 + n,
      deleted: false,
    });
  }
  const rev = 2 + operations;
  const book = { id: BOOK, name: "Книга", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, role: "owner", rev };
  const settings = {
    center: "assistant",
    voiceOnOpen: false,
    confirm: {
      record: false,
      editOne: false,
      editMany: true,
      deleteOps: true,
      itemNew: false,
      itemEdit: false,
      itemDelete: true,
      tagEdit: false,
      tagMerge: true,
      repeat: false,
      settings: false,
      template: true,
    },
    aiProvider: "openai",
    currency: "RUB",
    language: "ru",
    period,
    startDate: since,
    repeatTime: "09:00",
    summaryTime: "21:00",
    remindTime: "21:00",
    colorOverspend: true,
    sounds: false,
    alerts: { all: true, repeat: true, over: true, day: false, week: true, month: true, remind: false, sms: true },
  };
  // Переписка: вопросы и карточки с записью, по сообщению в час
  const chat = Array.from({ length: messages }, (_, n) => {
    const at = new Date(Date.now() - (messages - n) * 3_600_000);
    return {
      id: uuid(900_000 + n),
      who: n % 2 ? "bot" : "me",
      at: at.toISOString(),
      n,
      rev: n + 1,
      smsId: null,
      body:
        n % 2 === 0
          ? { text: `Вопрос ${n}` }
          : n % 4 === 1
            ? { title: "Готово", text: `Ответ помощника ${n}${n % 8 === 1 ? " — подробный, на несколько строк, чтобы высоты сообщений были разными" : ""}` }
            : { card: { status: "done", title: "Записал расход", rows: [{ glyph: "tag", name: `Покупка ${n}`, sub: "Карта", sum: "−348,98 ₽", tone: "minus" }] } },
    };
  });
  const user = { id: 1, login: "perf", name: "Тест", role: "admin", status: "active", totpEnabled: true, createdAt: since + "T00:00:00Z" };
  const changes = { book, rev, items: [...incomes, ...accounts, ...expenses], tags, operations: ops, repeats: [] };
  // Новые сообщения: тест кладет сюда, сервер отдает один раз
  const arrived: typeof chat = [];
  return { user, book, settings, changes, chat, arrived };
}

export type BigBook = ReturnType<typeof bigBook>;

// Сервер в браузере: отвечает как API, записи принимает и ничего не меняет.
// delay — задержка ответа, как у мобильной сети
export async function serveBook(page: Page, data: BigBook, { delay = 0 } = {}) {
  const calls: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/, "");
    calls.push(`${request.method()} ${path}${url.search}`);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    const empty = { book: data.book, rev: data.changes.rev, items: [], tags: [], operations: [], repeats: [] };
    if (path === "/auth/session") return json({ user: data.user });
    if (path === "/books") return json([data.book]);
    if (path === `/books/${data.book.id}/changes`)
      return json(url.searchParams.get("since") === "0" ? data.changes : empty);
    if (path === `/books/${data.book.id}` && request.method() === "PATCH") return json(data.book);
    if (path === "/me/settings") return json(data.settings);
    // Страницы назад, как на сервере
    if (path === "/me/chat" && request.method() === "GET") {
      const before = Math.min(data.chat.length, Number(url.searchParams.get("beforeN") ?? Infinity));
      const from = Math.max(0, before - Number(url.searchParams.get("limit") ?? 100));
      return json({ messages: data.chat.slice(from, before), more: from > 0, rev: data.chat.length });
    }
    if (path === "/me/chat/changes") return json({ messages: data.arrived.splice(0), more: false, rev: 1000 });
    if (path === "/me/chat") return json({ rev: 1000 });
    if (request.method() !== "GET") return json({});
    return json({ error: "not_found", message: "Нет такого адреса" }, 404);
  });
  return calls;
}

// Код-пароль на устройстве, как его сохраняет src/lock.ts: PBKDF2 с солью
export function lockStorage(userId: number, code: string, device: { gracePeriod: boolean; biometric?: boolean }) {
  const salt = randomBytes(16).toString("base64");
  const hash = pbkdf2Sync(Buffer.from(`${salt}:${code}`), Buffer.from(salt, "base64"), 100_000, 32, "sha256").toString("base64");
  return {
    [`evercoin-lock-u${userId}`]: JSON.stringify({ salt, hash }),
    "evercoin-device": JSON.stringify({ password: true, gracePeriod: device.gracePeriod, biometric: device.biometric ?? false }),
  };
}
