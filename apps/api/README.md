# Сервер Evercoin — `apps/api`

Fastify, zod, Drizzle ORM и PostgreSQL. Сейчас — вход и доступ (этап 1,
`docs/ROADMAP.md`): логин и пароль, код из приложения у администратора,
приглашения и коды сброса, сессии, команды на сервере. Учет — следующей частью.

## Файлы

| Путь | Что делает |
|---|---|
| `src/main.ts` | запуск, уборка старых попыток и сессий раз в час |
| `src/app.ts` | сборка сервера: схемы zod, cookie, проверка Origin, ошибки, маршруты |
| `src/cli.ts` | команды на сервере: `create-admin`, `reset-password`, `reset-2fa`, `users` |
| `src/openapi.ts` | `shared/openapi.json` из схем маршрутов |
| `src/config.ts` | настройки из переменных окружения |
| `src/db/` | схема, подключение, миграции (`drizzle/` — сгенерированный SQL) |
| `src/lib/` | пароли и база утечек, коды `EVC-`/`RST-`, TOTP, подписи и шифрование |
| `src/modules/auth/` | вход, код из приложения, регистрация, сброс и смена пароля |
| `src/modules/admin/` | раздел «Доступ» и действия команд на сервере |
| `src/modules/me/`, `health/` | кто вошел и смена пароля; здоровье для выкладки |
| `src/modules/users.ts` | пользователи, сессии, пауза после неудачных попыток |
| `test/` | тесты на настоящей PostgreSQL: своя база на каждый файл |

## API v1

| Запрос | Кто | Что |
|---|---|---|
| `GET /api/health` | все | `{status, version, db}`, 503 без базы |
| `POST /api/v1/auth/login` | все | `ok` и cookie, у администратора `totp_required` или `totp_setup_required` и `loginToken` на 5 минут |
| `POST /api/v1/auth/totp/setup`, `.../totp/enable` | администратор | QR-код и первый код при первом входе |
| `POST /api/v1/auth/totp` | администратор | 6 цифр при каждом входе, один код — один раз |
| `POST /api/v1/auth/register` | все | код `EVC-XXXX-XXXX`, логин из приглашения, пароль |
| `POST /api/v1/auth/reset` | все | логин, код `RST-XXXX-XXXX`, новый пароль; сессии завершаются |
| `POST /api/v1/auth/logout` | все | сессия завершается |
| `GET /api/v1/me`, `POST /api/v1/me/password` | вошедший | кто вошел; смена пароля, другие сессии завершаются |
| `GET /api/v1/admin/people` | администратор | участники и действующие приглашения |
| `POST /api/v1/admin/invites`, `.../invites/:id/renew`, `DELETE .../invites/:id` | администратор | приглашение на 7 дней, новый код, отзыв |
| `POST /api/v1/admin/users/:id/reset-code` | администратор | код сброса на 24 часа, только участникам |
| `POST /api/v1/admin/users/:id/block`, `.../unblock` | администратор | закрыть и открыть доступ |

Ошибки одного вида: `{"error":"auth.locked","message":"…","retryAfter":900}`.
Сессия — cookie `evercoin_session` (httpOnly, SameSite=Lax, 30 дней), в базе
только SHA-256 токена. Изменяющий запрос с чужим `Origin` — 403.
Полное описание — `shared/openapi.json`.

## Настройки

| Переменная | Что |
|---|---|
| `DATABASE_URL` | адрес PostgreSQL |
| `EVERCOIN_SECRET_KEY` | 64 знака hex (`openssl rand -hex 32`). Из него ключи кодов, токенов входа и шифрования секретов TOTP: после первого запуска не менять |
| `EVERCOIN_PUBLIC_ORIGIN` | адрес сайта для проверки `Origin`, по умолчанию `http://localhost:3000` |
| `EVERCOIN_COOKIE_SECURE` | `true` (по умолчанию) или `false` для http-стенда |
| `EVERCOIN_TRUSTED_PROXIES` | адреса Caddy сайта, от которых берется `X-Forwarded-For` |
| `EVERCOIN_HIBP` | `on` или `off`: проверка пароля по базе утечек |
| `EVERCOIN_VERSION`, `PORT`, `LOG_LEVEL` | версия для `/api/health`, порт (3000), журнал |

## Команды

```bash
pnpm --filter @evercoin/api typecheck
pnpm --filter @evercoin/api test          # нужна PostgreSQL, см. ниже
pnpm --filter @evercoin/api db:generate   # миграция после изменения src/db/schema.ts
pnpm --filter @evercoin/api openapi       # shared/openapi.json после изменения маршрутов
pnpm --filter @evercoin/api build
```

CI сверяет миграции со схемой и `shared/openapi.json` с кодом. Миграции только
добавляют: при откате выкладки схема остается новой.

Тесты берут `EVERCOIN_TEST_DATABASE_URL`, по умолчанию
`postgres://postgres:test@127.0.0.1:5491/postgres`. Временная база на сервере:

```bash
docker run -d --name evercoin-test-pg -p 127.0.0.1:5491:5432 -e POSTGRES_PASSWORD=test postgres:18-alpine
pnpm test
docker rm -f evercoin-test-pg
```

Сайт с API целиком — `deploy/compose.yml` (`deploy/README.md`).

## Команды на сервере

Пароль спрашивается дважды и не показывается. Действия пишутся в `audit_log`
с пометкой «терминал».

```bash
docker exec -it evercoin-api-1 node dist/cli.js create-admin --login roman --name "Роман"
docker exec -it evercoin-api-1 node dist/cli.js reset-password --login roman
docker exec -it evercoin-api-1 node dist/cli.js reset-2fa --login roman
docker exec -it evercoin-api-1 node dist/cli.js users
```
