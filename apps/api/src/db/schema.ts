// Схема базы. Миграции генерирует drizzle-kit (pnpm db:generate) в папку drizzle/.
// Этап 1, часть 1: вход и доступ. Учет (книги, счета, операции) — следующей миграцией.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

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

export type User = typeof users.$inferSelect;
export type AccessCode = typeof accessCodes.$inferSelect;
