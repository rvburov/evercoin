// Схема базы. Миграции генерирует drizzle-kit (pnpm db:generate) в папку drizzle/.
// Миграции только добавляют: при откате выкладки прежний код работает с новой схемой.
import type { Terms } from "@evercoin/domain";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const users = pgTable(
  "users",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    // Логин в нижнем регистре: латиница, цифры, точка, дефис, подчеркивание
    login: text("login").notNull(),
    name: text("name").notNull(),
    role: text("role", { enum: ["admin", "member"] }).notNull(),
    status: text("status", { enum: ["active", "blocked"] }).notNull().default("active"),
    passwordHash: text("password_hash").notNull(),
    passwordChangedAt: at("password_changed_at").notNull().defaultNow(),
    // Секрет кода из приложения — только у администратора, зашифрован ключом сервера
    totpSecret: text("totp_secret"),
    totpEnabledAt: at("totp_enabled_at"),
    // Шаг последнего принятого кода: тот же код второй раз не пройдет
    totpLastStep: bigint("totp_last_step", { mode: "number" }),
    createdAt: at("created_at").notNull().defaultNow(),
    createdBy: integer("created_by").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("users_login_key").on(table.login),
    check("users_login_format", sql`${table.login} ~ '^[a-z0-9][a-z0-9._-]{2,31}$'`),
  ],
);

// Коды от администратора: приглашение (EVC-, 7 дней) и сброс пароля (RST-, 24 часа).
// Сам код не хранится — только его HMAC
export const accessCodes = pgTable(
  "access_codes",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    kind: text("kind", { enum: ["invite", "password_reset"] }).notNull(),
    codeHash: text("code_hash").notNull(),
    // Приглашение: логин и имя будущего участника
    login: text("login"),
    name: text("name"),
    // Сброс пароля: чей пароль
    userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: at("created_at").notNull().defaultNow(),
    expiresAt: at("expires_at").notNull(),
    usedAt: at("used_at"),
    usedBy: integer("used_by").references(() => users.id, { onDelete: "set null" }),
    revokedAt: at("revoked_at"),
  },
  (table) => [
    uniqueIndex("access_codes_code_hash_key").on(table.codeHash),
    index("access_codes_login_idx").on(table.login),
    index("access_codes_user_idx").on(table.userId),
  ],
);

// Сессии: в cookie — случайный токен, здесь — его SHA-256
export const sessions = pgTable(
  "sessions",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    tokenHash: text("token_hash").notNull(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: at("created_at").notNull().defaultNow(),
    lastSeenAt: at("last_seen_at").notNull().defaultNow(),
    expiresAt: at("expires_at").notNull(),
    revokedAt: at("revoked_at"),
    ip: text("ip"),
    userAgent: text("user_agent"),
  },
  (table) => [
    uniqueIndex("sessions_token_hash_key").on(table.tokenHash),
    index("sessions_user_idx").on(table.userId),
  ],
);

// Неудачные попытки входа, кода и кодов доступа: пауза для IP после 5 за 15 минут
export const loginFailures = pgTable(
  "login_failures",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    ip: text("ip").notNull(),
    kind: text("kind", { enum: ["login", "totp", "register", "reset", "password"] }).notNull(),
    login: text("login"),
    at: at("at").notNull().defaultNow(),
  },
  (table) => [index("login_failures_ip_at_idx").on(table.ip, table.at)],
);

// Журнал важных действий: входы, коды, блокировки, команды терминала
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    at: at("at").notNull().defaultNow(),
    action: text("action").notNull(),
    source: text("source", { enum: ["web", "terminal"] }).notNull(),
    actorId: integer("actor_id").references(() => users.id, { onDelete: "set null" }),
    targetUserId: integer("target_user_id").references(() => users.id, { onDelete: "set null" }),
    ip: text("ip"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [index("audit_log_at_idx").on(table.at)],
);

// Настройки человека: общие для всех его устройств. Код-пароль и Face ID — только
// на устройстве, сюда не попадают
export const userSettings = pgTable("user_settings", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

// ---------- учет ----------
// Идентификаторы — UUID: их может создать устройство, повторная отправка не дает дубль.
// rev — номер изменения книги: каждая запись в учет увеличивает books.rev на 1 и ставит
// его всем измененным строкам. Устройство забирает строки с rev больше своего.
// Удаление мягкое (deleted_at): так устройства узнают об удалении.

const day = (name: string) => date(name, { mode: "string" });
const rev = () => bigint("rev", { mode: "number" }).notNull();
const money = (name: string) => bigint(name, { mode: "number" });

// Книга учета. Сейчас у каждого своя; общий учет — через book_members без переделки
export const books = pgTable(
  "books",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    ownerId: integer("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // По этому поясу сервер решает, какой сегодня день: повторы, «сегодня» в итогах
    timezone: text("timezone").notNull().default("Europe/Moscow"),
    rev: bigint("rev", { mode: "number" }).notNull().default(0),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (table) => [index("books_owner_idx").on(table.ownerId)],
);

export const bookMembers = pgTable(
  "book_members",
  {
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["owner", "editor"] }).notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.bookId, table.userId] }), index("book_members_user_idx").on(table.userId)],
);

type CloseUndo = {
  operationId: string;
  // Обнулили остаток счета, который уже был в архиве: «Отменить» его там и оставит
  archived?: true;
  interestRate: number | null;
  interestDay: number | null;
  interestPayoutId: string | null;
  interestUntil: string | null;
  interestSince: string | null;
  interestLast: string | null;
  // Нет в строках, закрытых до напоминаний о платеже
  interestMode?: "operation" | "reminder";
  interestPayFromId?: string | null;
  interestPayment?: number | null;
  interestItemId?: string | null;
};

// Доходы, счета и расходы — одна таблица, как плитки главного экрана
export const items = pgTable(
  "items",
  {
    id: uuid("id").primaryKey(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["income", "account", "expense"] }).notNull(),
    name: text("name").notNull(),
    icon: text("icon").notNull(),
    // Имя цвета из палитры приложения (s1, sky, ...), не hex
    color: text("color"),
    // Только у счета: валюта ISO 4217 и остаток на начало учета в копейках (центах)
    currency: text("currency"),
    opening: money("opening").notNull().default(0),
    // Счет учитывается в общем балансе
    included: boolean("included").notNull().default(true),
    archived: boolean("archived").notNull().default(false),
    position: integer("position").notNull().default(0),
    // Только у счета: тип; null — текущий, так открываются счета до типов
    accountType: text("account_type", { enum: ["cash", "current", "deposit", "investment", "loan"] }),
    // Проценты вклада, вложений и кредита, раз в месяц только вперед (worker).
    // Ставка годовых в сотых долях процента (16,5 % = 1650); null — без процентов,
    // 0 — расписание без процентов: рассрочка, день возврата, платеж по карте
    interestRate: integer("interest_rate"),
    // Число месяца 1–31, в коротком месяце — последний день
    interestDay: integer("interest_day"),
    // Вклад и вложения: счет той же валюты для процентов; null — этот же
    interestPayoutId: uuid("interest_payout_id").references((): AnyPgColumn => items.id, { onDelete: "set null" }),
    // Последний день начислений; null — без срока
    interestUntil: day("interest_until"),
    // С этого дня: прошлые месяцы не досчитываются
    interestSince: day("interest_since"),
    // Последнее начисление: удаленная операция процентов не появится снова
    interestLast: day("interest_last"),
    // В день начисления: записать операцию или только напомнить
    interestMode: text("interest_mode", { enum: ["operation", "reminder"] }).notNull().default("operation"),
    // Кредит: с какого счета платят; null — проценты растят долг
    interestPayFromId: uuid("interest_pay_from_id").references((): AnyPgColumn => items.id, { onDelete: "set null" }),
    // Платеж в месяц: проценты и долг вместе; null — только проценты
    interestPayment: money("interest_payment"),
    // Статья процентов вместо общей «Проценты» или «Проценты по кредиту»
    interestItemId: uuid("interest_item_id").references((): AnyPgColumn => items.id, { onDelete: "set null" }),
    // О какой дате уже напомнили: служебное, в книгу не уходит
    interestReminded: day("interest_reminded"),
    // Условия: вид, у кого или кому, сумма, срок, способ расчета, лимит карты,
    // бумаги вложений (packages/domain, terms.ts). Только у счета
    terms: jsonb("terms").$type<Terms>(),
    // Ставка до закрытия и операция, которую отменяют вместе с архивом
    closeUndo: jsonb("close_undo").$type<CloseUndo>(),
    // Статья процентов, которую заводит приложение: одна «Проценты» среди
    // доходов на все вклады и вложения, одна «Проценты по кредиту» среди расходов,
    // две «Вложения» — рост (доход) и падение (расход) стоимости
    system: text("system", { enum: ["interest", "loan-interest", "growth", "loss"] }),
    // Подсказка помощнику своими словами, до 200 знаков
    hint: text("hint").notNull().default(""),
    rev: rev(),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    deletedAt: at("deleted_at"),
  },
  (table) => [
    index("items_book_rev_idx").on(table.bookId, table.rev),
    check("items_currency", sql`(${table.kind} = 'account') = (${table.currency} is not null)`),
    check(
      "items_interest",
      sql`${table.interestRate} is null or (${table.kind} = 'account' and ${table.interestRate} between 0 and 99999 and ${table.interestDay} between 1 and 31 and ${table.interestSince} is not null)`,
    ),
    uniqueIndex("items_book_system_key")
      .on(table.bookId, table.system)
      .where(sql`${table.system} is not null and ${table.deletedAt} is null`),
  ],
);

// План в месяц: действует с month до следующей записи. История сохраняется,
// план 0 — плана нет
export const budgets = pgTable(
  "budgets",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    // Первое число месяца
    month: day("month").notNull(),
    amount: money("amount").notNull(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  // Изменение плана меняет rev его строки в items: план приходит вместе с ней
  (table) => [
    primaryKey({ columns: [table.itemId, table.month] }),
    index("budgets_book_idx").on(table.bookId),
    check("budgets_amount", sql`${table.amount} >= 0`),
  ],
);

export const tags = pgTable(
  "tags",
  {
    id: uuid("id").primaryKey(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // Статья (доход или расход), к которой привязана метка; null — общая метка
    itemId: uuid("item_id").references(() => items.id, { onDelete: "set null" }),
    deletedLinks: jsonb("deleted_links").$type<{ operationIds: string[]; repeatIds: string[] }>(),
    rev: rev(),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    deletedAt: at("deleted_at"),
  },
  (table) => [
    index("tags_book_rev_idx").on(table.bookId, table.rev),
    uniqueIndex("tags_book_name_key")
      .on(table.bookId, sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} is null`),
  ],
);

// Память помощника: магазин → расход, отправитель → доход, карта → счет.
// Только то, что ответил, исправил или добавил человек. Повтор названия
// в книге исключает код (ledger/memories.ts): сравнение — в packages/domain
export const memories = pgTable(
  "memories",
  {
    id: uuid("id").primaryKey(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["income", "account", "expense"] }).notNull(),
    name: text("name").notNull(),
    // Как пишет банк: «KEBAB», «KEBAB HOUSE»
    names: text("names").array().notNull().default(sql`'{}'::text[]`),
    // null — «Спрашивать каждый раз»
    itemId: uuid("item_id").references(() => items.id, { onDelete: "set null" }),
    ask: boolean("ask").notNull().default(false),
    // Добавил человек сам, а не помощник из ответа
    manual: boolean("manual").notNull().default(false),
    rev: rev(),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    deletedAt: at("deleted_at"),
  },
  (table) => [index("memories_book_rev_idx").on(table.bookId, table.rev)],
);

// Запланировано: шаблон операции и расписание. В день next_date worker записывает
// операцию (mode = operation) или только напоминает (reminder): тогда дата ждет,
// пока человек запишет или пропустит. unit = once — один раз
export const repeatRules = pgTable(
  "repeat_rules",
  {
    id: uuid("id").primaryKey(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => items.id),
    targetId: uuid("target_id")
      .notNull()
      .references(() => items.id),
    amount: money("amount").notNull(),
    targetAmount: money("target_amount"),
    note: text("note").notNull().default(""),
    tagIds: uuid("tag_ids").array().notNull().default(sql`'{}'::uuid[]`),
    // Счет «Долги»: о чьем возврате напоминание
    who: text("who"),
    whoKind: text("who_kind", { enum: ["org"] }),
    mode: text("mode", { enum: ["operation", "reminder"] }).notNull().default("operation"),
    // Напоминание: за сколько дней до даты
    before: integer("before").notNull().default(0),
    // О какой дате уже напомнили: служебное, в книгу не уходит
    reminded: day("reminded"),
    unit: text("unit", { enum: ["once", "day", "week", "month", "year"] }).notNull(),
    every: integer("every").notNull(),
    // Неделя: дни 1 (понедельник) … 7. Месяц и год: дата, от которой считаются повторы
    days: integer("days").array(),
    anchor: day("anchor"),
    // Дата операции, от которой идут повторы, и последний допустимый день
    startDate: day("start_date").notNull(),
    until: day("until"),
    // Время создания операции в поясе книги, «09:00»
    time: text("time").notNull(),
    // Ближайшая дата, на которую операции еще нет. null — повторы закончились
    nextDate: day("next_date"),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    rev: rev(),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    deletedAt: at("deleted_at"),
  },
  (table) => [
    index("repeat_rules_book_rev_idx").on(table.bookId, table.rev),
    index("repeat_rules_next_idx").on(table.nextDate).where(sql`${table.deletedAt} is null`),
    check("repeat_rules_every", sql`${table.every} between 1 and 999`),
    // 0 — напоминание без суммы
    check("repeat_rules_amount", sql`${table.amount} > 0 or (${table.mode} = 'reminder' and ${table.amount} = 0)`),
    check("repeat_rules_before", sql`${table.before} between 0 and 30`),
  ],
);

// Операция: откуда → куда. Доход: источник → счет, расход: счет → расход,
// перевод: счет → счет. target_amount — зачисление при переводе между валютами
export const operations = pgTable(
  "operations",
  {
    id: uuid("id").primaryKey(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["income", "expense", "transfer"] }).notNull(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => items.id),
    targetId: uuid("target_id")
      .notNull()
      .references(() => items.id),
    amount: money("amount").notNull(),
    targetAmount: money("target_amount"),
    date: day("date").notNull(),
    note: text("note").notNull().default(""),
    // interest — проценты по счету, начислил worker
    origin: text("origin", { enum: ["manual", "assistant", "repeat", "interest"] }).notNull().default("manual"),
    // Магазин или отправитель и карта, как в SMS или фразе: по ним помощник
    // запоминает статью и счет, а экран считает «24 раза»
    place: text("place"),
    card: text("card"),
    // Счет «Долги»: имя человека или организации (who_kind = org)
    who: text("who"),
    whoKind: text("who_kind", { enum: ["org"] }),
    // За какой счет: проценты займа, дивиденды вложений, потеря вклада
    forId: uuid("for_id").references(() => items.id, { onDelete: "set null" }),
    // Общий хеш параметров платежа для повтора запроса после обрыва.
    settlementHash: text("settlement_hash"),
    repeatRuleId: uuid("repeat_rule_id").references(() => repeatRules.id, { onDelete: "set null" }),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    rev: rev(),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    deletedAt: at("deleted_at"),
  },
  (table) => [
    index("operations_book_date_idx").on(table.bookId, table.date),
    index("operations_book_rev_idx").on(table.bookId, table.rev),
    index("operations_source_idx").on(table.sourceId),
    index("operations_target_idx").on(table.targetId),
    // Повтор создает не больше одной операции на дату, даже если worker запустился дважды
    uniqueIndex("operations_repeat_date_key")
      .on(table.repeatRuleId, table.date)
      .where(sql`${table.origin} = 'repeat'`),
    check("operations_amount", sql`${table.amount} > 0`),
    check("operations_target_amount", sql`${table.targetAmount} is null or ${table.targetAmount} > 0`),
    check("operations_direction", sql`${table.sourceId} <> ${table.targetId}`),
  ],
);

export const operationTags = pgTable(
  "operation_tags",
  {
    operationId: uuid("operation_id")
      .notNull()
      .references(() => operations.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.operationId, table.tagId] }), index("operation_tags_tag_idx").on(table.tagId)],
);

// ---------- уведомления ----------

// Подписка устройства на Web Push. Действует, пока жива сессия входа на этом
// устройстве: после выхода, смены пароля или закрытия доступа уведомления туда не идут
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: integer("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    // Адрес push-сервиса браузера и ключи шифрования устройства
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    // Неудачи подряд: после 10 подписка удаляется
    failures: integer("failures").notNull().default(0),
    createdAt: at("created_at").notNull().defaultNow(),
    lastSentAt: at("last_sent_at"),
  },
  (table) => [
    uniqueIndex("push_subscriptions_endpoint_key").on(table.endpoint),
    index("push_subscriptions_user_idx").on(table.userId),
    index("push_subscriptions_session_idx").on(table.sessionId),
  ],
);

// Очередь уведомлений. key («day:2026-11-30», «over:<id>:2026-11») не дает
// отправить одно и то же дважды. Worker отправляет раз в минуту
export const notifications = pgTable(
  "notifications",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["repeat", "over", "day", "week", "month", "remind", "sms"] }).notNull(),
    key: text("key").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    // Уведомления с одинаковым tag на телефоне заменяют друг друга
    tag: text("tag").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    sentAt: at("sent_at"),
    // Пока идет отправка, retryAt ограничивает срок захвата одной строки.
    retryAt: at("retry_at"),
    attempts: integer("attempts").notNull().default(0),
    pendingDevices: integer("pending_devices").array(),
    failedAt: at("failed_at"),
  },
  (table) => [
    uniqueIndex("notifications_user_key").on(table.userId, table.key),
    index("notifications_pending_idx").on(table.id).where(sql`${table.sentAt} is null`),
    index("notifications_created_idx").on(table.createdAt),
  ],
);

// ---------- помощник ----------
// Ключи ИИ: у каждого человека свои, по одному на сервис. Ключ зашифрован (AES-GCM,
// ключ сервера из EVERCOIN_SECRET_KEY), наружу — только последние 4 знака
export const aiKeys = pgTable(
  "ai_keys",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["deepseek", "openai", "anthropic", "google"] }).notNull(),
    model: text("model").notNull(),
    keyEnc: text("key_enc").notNull(),
    tail: text("tail").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    checkedAt: at("checked_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("ai_keys_user_provider").on(table.userId, table.provider)],
);

// Ключи администратора для участника: открыты ли и лимит в месяц в микродолларах
// (1 $ = 1 000 000). Лимит 0 — без лимита. Нет строки — ключи закрыты
export const aiAccess = pgTable("ai_access", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  open: boolean("open").notNull().default(false),
  limitMicro: bigint("limit_micro", { mode: "number" }).notNull().default(1_000_000),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

// Расход помощника: каждый запрос к сервису ИИ. Стоимость — по токенам из ответа
// сервиса и его ценам (src/modules/ai/prices.ts), точный счет — в кабинете сервиса
export const aiUsage = pgTable(
  "ai_usage",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Чей ключ оплатил запрос: свой или администратора
    keyOwnerId: integer("key_owner_id").references(() => users.id, { onDelete: "set null" }),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    kind: text("kind", { enum: ["chat", "voice"] }).notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    cachedTokens: integer("cached_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    seconds: integer("seconds").notNull().default(0),
    costMicro: bigint("cost_micro", { mode: "number" }).notNull().default(0),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("ai_usage_user_idx").on(table.userId, table.createdAt),
    index("ai_usage_owner_idx").on(table.keyOwnerId, table.createdAt),
  ],
);

// Действия помощника-агента: что он предложил и ждет «Подтвердить», что изменил
// (снимок прежнего состояния для «Отменить») и выгрузки по условию.
// payload — план или снимок, сервер читает его через zod (ai/actions.ts)
export const aiActions = pgTable(
  "ai_actions",
  {
    id: uuid("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    // list — найденные операции ответа: «Показать в ленте»;
    // ask — вопрос о счете или статье: черновик операции ждет ответа
    kind: text("kind", { enum: ["confirm", "change", "export", "list", "ask"] }).notNull(),
    status: text("status", { enum: ["pending", "done", "cancelled", "undone"] }).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (table) => [index("ai_actions_user_idx").on(table.userId, table.createdAt)],
);

export type User = typeof users.$inferSelect;
export type AccessCode = typeof accessCodes.$inferSelect;
export type Book = typeof books.$inferSelect;
export type Item = typeof items.$inferSelect;
export type Budget = typeof budgets.$inferSelect;
export type Tag = typeof tags.$inferSelect;
export type Memory = typeof memories.$inferSelect;
export type RepeatRule = typeof repeatRules.$inferSelect;
export type Operation = typeof operations.$inferSelect;
export type PushSubscription = typeof pushSubscriptions.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type AiKey = typeof aiKeys.$inferSelect;
export type AiAction = typeof aiActions.$inferSelect;

// Импорт банковских SMS: личный ключ импорта — хранится только его хеш
export const smsKeys = pgTable(
  "sms_keys",
  {
    userId: integer("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    keyHash: text("key_hash").notNull(),
    tail: text("tail").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    usedAt: at("used_at"),
  },
  (table) => [uniqueIndex("sms_keys_hash").on(table.keyHash)],
);

// Каждая SMS банка: записана, ждет ответа на вопрос, пропущена (код, отказ,
// без суммы, записывать нечего) или ждет разбора (нет ключа ИИ, лимит,
// ИИ не понял). hash — одна SMS одна строка, даже если пришла дважды
export const smsMessages = pgTable(
  "sms_messages",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    hash: text("hash").notNull(),
    sender: text("sender").notNull().default(""),
    text: text("text").notNull(),
    receivedAt: at("received_at").notNull().defaultNow(),
    status: text("status", { enum: ["recorded", "asked", "unparsed", "skipped"] }).notNull(),
    // unparsed — почему не разобрана: no_key, limit, unsure, failed, parsing;
    // asked — confirm, если запись ждет «Подтвердить» (настройка человека);
    // skipped — почему не записана: code (цифры закрыты), no_amount, decline,
    // none (помощник ответил, что записывать нечего)
    reason: text("reason"),
    // Ответ помощника — карточка для переписки
    reply: jsonb("reply").$type<Record<string, unknown>>(),
    operationId: uuid("operation_id"),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("sms_messages_user_hash").on(table.userId, table.hash),
    index("sms_messages_user_idx").on(table.userId, table.updatedAt),
  ],
);

export type SmsMessage = typeof smsMessages.$inferSelect;

// Переписка с помощником — в аккаунте, а не только в браузере: видна
// с любого устройства и после повторного входа. Сообщения человека
// и ответы помощника присылает устройство, SMS банка и ответы по ним
// пишет сервер (id «sms-N» и «sms-N-состояние», sms_id). body — сообщение
// как его показывает экран. rev — номер изменения из общей
// последовательности: устройство забирает строки с rev больше своего.
// n — порядок записи: сообщения одной минуты идут как пришли
export const chatRev = pgSequence("chat_rev");
export const chatMessages = pgTable(
  "chat_messages",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    who: text("who", { enum: ["me", "bot", "sms"] }).notNull(),
    at: at("at").notNull(),
    body: jsonb("body").$type<Record<string, unknown>>().notNull().default({}),
    // Текст для поиска: строчные, «е» вместо «ё», суммы без пробелов
    search: text("search").notNull().default(""),
    smsId: bigint("sms_id", { mode: "number" }).references(() => smsMessages.id, { onDelete: "cascade" }),
    n: bigint("n", { mode: "number" }).notNull().generatedAlwaysAsIdentity(),
    rev: bigint("rev", { mode: "number" })
      .notNull()
      .default(sql`nextval('chat_rev')`),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.id] }),
    index("chat_messages_user_at").on(table.userId, table.at, table.n),
    index("chat_messages_user_rev").on(table.userId, table.rev),
    index("chat_messages_sms").on(table.smsId),
    // Поиск по части слова (pg_trgm): без него база читает всю переписку
    index("chat_messages_search").using("gin", table.search.op("gin_trgm_ops")),
  ],
);

export type ChatRow = typeof chatMessages.$inferSelect;

// Фото и файлы переписки: сообщение ссылается на файл по id, сами байты —
// здесь, чтобы чат не тяжелел. thumb — миниатюра для чата
export const chatFiles = pgTable(
  "chat_files",
  {
    id: uuid("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["photo", "pdf"] }).notNull(),
    name: text("name").notNull().default(""),
    size: integer("size").notNull(),
    w: integer("w"),
    h: integer("h"),
    // Через 30 дней файл удаляется (cleanupFiles), строка и миниатюра остаются
    data: bytea("data"),
    thumb: bytea("thumb"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [index("chat_files_user").on(table.userId)],
);

// ---------- курсы валют ----------
// Курсы на день из открытого источника (modules/rates): сколько единиц валюты
// стоит 1 доллар США. Общие для всех книг, пишет только worker
export const fxRates = pgTable("fx_rates", {
  date: day("date").primaryKey(),
  values: jsonb("values").$type<Record<string, number>>().notNull(),
  fetchedAt: at("fetched_at").notNull().defaultNow(),
});
