# Сервер Evercoin — `apps/api`

Fastify, zod, Drizzle ORM, PostgreSQL и pg-boss (этап 1, `docs/ROADMAP.md`):
- вход и доступ: логин и пароль, код из приложения у администратора,
  приглашения и коды сброса, сессии, команды на сервере;
- учет: книги, доходы, счета и расходы с планами по месяцам, метки, операции,
  повторы, итоги периода, синхронизация, экспорт, шаблоны, настройки;
- `worker`: операции по повторам и проценты по счетам, проверка раз в минуту;
  курсы валют раз в час.

## Файлы

| Путь | Что делает |
|---|---|
| `src/main.ts` | запуск, уборка старых попыток и сессий раз в час |
| `src/worker.ts` | фоновые задачи на pg-boss: операции по повторам, проценты по счетам, уведомления, курсы валют, уборка |
| `src/app.ts` | сборка сервера: схемы zod, cookie, проверка Origin, ошибки, маршруты |
| `src/cli.ts` | команды на сервере: `create-admin`, `reset-password`, `reset-2fa`, `users` |
| `src/openapi.ts` | `shared/openapi.json` из схем маршрутов |
| `src/config.ts` | настройки из переменных окружения |
| `src/db/` | схема, подключение, миграции (`drizzle/` — сгенерированный SQL) |
| `src/lib/` | пароли и база утечек, коды `EVC-`/`RST-`, TOTP, подписи и шифрование, Web Push (`webpush.ts`) |
| `packages/domain` (корень репозитория) | даты и следующие даты повтора — общие с сайтом, импорт `@evercoin/domain` |
| `src/modules/ledger/` | учет: книги, строки, метки, операции, повторы, итоги, синхронизация, экспорт, шаблоны |
| `src/modules/me/settings.ts` | настройки, общие для устройств |
| `src/modules/import/` | импорт банковских SMS: ключ импорта, фильтр до ИИ, дубли, разбор помощником |
| `src/modules/rates/` | курсы валют на каждый день: загрузка из Currency API (worker), таблица `fx_rates`, `GET /rates` |
| `src/modules/push/` | уведомления: подписки устройств, очередь, итоги и напоминание, отправка |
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
| `GET /api/v1/auth/session` | все | кто вошел; без входа — `user: null` и 200, приложение решает, показать ли вход |
| `POST /api/v1/auth/logout` | все | сессия завершается |
| `GET /api/v1/me`, `POST /api/v1/me/password` | вошедший | кто вошел; смена пароля, другие сессии завершаются |
| `PATCH /api/v1/me/profile` | вошедший | свои имя и логин; новый логин — с текущим паролем, сессии остаются |
| `DELETE /api/v1/me` | участник | удалить свой аккаунт со всем учетом, нужен пароль; администратора — только командой на сервере |
| `GET /api/v1/admin/people` | администратор | участники и действующие приглашения |
| `POST /api/v1/admin/invites`, `.../invites/:id/renew`, `DELETE .../invites/:id` | администратор | приглашение на 7 дней, новый код, отзыв |
| `POST /api/v1/admin/users/:id/reset-code` | администратор | код сброса на 24 часа, только участникам |
| `PATCH /api/v1/admin/users/:id` | администратор | имя и логин участника, сессии остаются |
| `POST /api/v1/admin/users/:id/block`, `.../unblock` | администратор | закрыть и открыть доступ |
| `DELETE /api/v1/admin/users/:id` | администратор | удалить участника со всем его учетом |

Учет — `/api/v1/books/:bookId/…`, только книги, в которых человек состоит.
Чужая и несуществующая книга одинаково дают 404.

| Запрос | Что |
|---|---|
| `GET /api/v1/books`, `PATCH /api/v1/books/:bookId` | книги (первая создается сама), название и часовой пояс |
| `GET /api/v1/templates`, `POST …/templates/:id/apply` | пять шаблонов главного экрана; применение оставляет все с операциями, повтором или остатком |
| `GET`, `POST …/items`, `PATCH`, `DELETE …/items/:id` | доходы, счета, расходы. Удаление: с операциями — в архив, пустая — совсем; счет — только с остатком 0 (409 `ledger.account_not_empty`), «Учитывать в общем балансе» у архивного остается (`docs/MONEY.md`) |
| `POST …/items/:id/close`, `POST …/items/:id/undo-close` | перенос текущего остатка и архивация счета одной транзакцией, отмена переноса и архивации |
| `PUT …/items/:id/budgets/:month` | план в месяц с месяца `ГГГГ-ММ`, история сохраняется |
| `GET`, `POST …/tags`, `PATCH`, `DELETE …/tags/:id` | метки с числом операций; удаление снимает метку с операций и повторов |
| `POST …/memories` | память помощника: `save` — записать магазины и карты, `forget` — забыть; остальные записи — в `…/changes` |
| `POST …/settlements` | Платеж по расписанию из одной или двух операций и отметка даты в общей транзакции. При повторе передать тот же запрос с теми же UUID |
| `GET …/operations` | лента: `from`, `to`, `itemId`, `tagId`, `kind`, `q`, `limit`, `offset` |
| `POST …/operations`, `GET`, `PATCH`, `DELETE …/operations/:id` | операция; с `repeat` — и повтор; `repeat: null` при правке останавливает его |
| `GET`, `POST …/repeats`, `PATCH`, `DELETE …/repeats/:id` | «Запланировано»: операции и напоминания (`mode`, `before`) с ближайшими датами |
| `POST …/repeats/:id/done`, `POST …/items/:id/interest/done` | напоминание записано или пропущено |
| `GET …/summary?from&to&currency` | суммы по доходам и расходам, остатки счетов на конец, баланс — по валютам; с `currency` — все в этой валюте по курсу дня операции, у счета `mainBalance` по курсу конца периода (без курса — в своей валюте) |
| `GET /api/v1/rates?since` | курсы на каждый день: единицы валюты за 1 доллар, по дате; `since` — с этого дня |
| `GET …/changes?since=N` | синхронизация: все измененное после `N`, включая удаленное |
| `GET …/export.csv`, `…/export.json` | CSV для Excel и вся книга в JSON |
| `GET`, `PATCH /api/v1/me/settings` | настройки, общие для устройств; `confirm` — что помощник делает только после «Подтвердить» |
| `GET /api/v1/me/chat` | переписка с помощником страницами назад: `limit`, `beforeAt` и `beforeN`, поиск `q`, `kind` (`sms`, `me`, `bot`), `from`, `to` |
| `GET /api/v1/me/chat/changes?since=N` | новое в переписке после `rev` N: с других устройств, SMS и ответы по ним |
| `PUT /api/v1/me/chat` | сохранить до 20 своих сообщений и нажатых кнопок; SMS банка пишет только сервер |
| `GET /api/v1/me/push/key` | открытый ключ сервера для подписки браузера |
| `PUT`, `DELETE /api/v1/me/push/subscription` | включить и выключить уведомления на устройстве |
| `POST /api/v1/me/push/test` | пробное уведомление на все свои устройства |
| `GET /api/v1/ai` | помощник: свои ключи, чьим ключом работает, голос, расход за месяц |
| `POST /api/v1/ai/check` | проверить ключ у сервиса и получить его модели, ключ не сохраняется |
| `PUT`, `PATCH`, `DELETE /api/v1/ai/keys/:provider` | подключить DeepSeek, ChatGPT, Claude или Gemini, сменить модель, отключить |
| `GET /api/v1/ai/keys/:provider/models` | модели подключенного сервиса по сохраненному ключу — смена модели без вставки ключа |
| `POST …/assistant` | фраза помощнику: записать операцию, уточнить, ответить по данным книги |
| `POST /api/v1/me/chat/files` | фото (JPEG и миниатюра) или PDF к сообщению, в base64, id дает устройство |
| `GET /api/v1/me/chat/files/:id`, `…/thumb` | файл целиком (PDF — скачиванием) и миниатюра фото, только хозяину |
| `POST /api/v1/ai/transcribe` | голос в текст (тело — запись `audio/*`): распознает `apps/speech` (`EVERCOIN_SPEECH_URL`), при сбое — ошибка без отправки записи во внешний сервис; `second` — та же запись второй моделью, ее возвращают помощнику для сверки чисел |
| `GET /api/v1/admin/ai`, `PUT /api/v1/admin/ai/users/:id` | администратор: расход на его ключах по людям, доступ и лимит в месяц |
| `POST /api/v1/import/sms` | SMS банка о покупке от «Команд» или MacroDroid: без входа, ключ импорта `evk_…` в `Authorization: Bearer` или `X-Evercoin-Key`; ответ `skipped`, `duplicate`, `pending`, `recorded`, `asked` или `unparsed` |
| `GET`, `POST`, `DELETE /api/v1/import/sms/key` | ключ импорта: последние 4 знака, новый (целиком один раз), отозвать |
| `GET /api/v1/import/sms`, `POST …/:id/parse`, `DELETE …/:id` | SMS из импорта (`since` — новые после номера, `status` — для настроек), разобрать снова, удалить |

Правила учета:
- Суммы — целые копейки (центы) больше нуля, не больше `Number.MAX_SAFE_INTEGER`.
- Доход — источник → счет, расход — счет → расход, перевод — счет → свой счет.
  Перевод между валютами — с `targetAmount` (сколько зачислено).
- UUID строк, меток и операций может создать устройство: повтор с тем же `id`
  отвечает 200 и уже записанным, дубля нет. Чужой `id` — 409.
- Каждая запись в книгу увеличивает `books.rev` и ставит его измененным строкам.
  Записи в одну книгу идут по очереди, поэтому `changes?since=` ничего не теряет.
- Повтор хранит свой шаблон. Правка операции, с которой он начался, меняет
  и шаблон; операции, созданные повтором, правятся отдельно. Даты считаются
  в часовом поясе книги, операция создается в `time` («09:00» из настроек).
  Пропущенные дни worker создает догоняя, на одну дату — одна операция.
- Тип счета `accountType` (`cash`, `current`, `deposit`, `investment`, `loan`;
  null — текущий). Ставка `interest` — у вклада, вложений и кредита:
  `rate` годовых в сотых долях процента (16,5 % = 1650), `day` 1–31,
  у вклада и вложений `payoutId` — свой счет той же валюты, не кредит,
  `until`. `since` и `last` ведет сервер: новая ставка — с сегодняшнего дня
  книги, только вперед. Счет в архиве ставку теряет.
- Условия счета `terms` (`Terms` в `packages/domain/src/terms.ts`, хранятся
  в `items.terms jsonb`, неизвестное поле — 400). `view` — только у `loan`:
  `bank-loan`, `credit-card`, `org-loan`, `person-loan`, `org-lent`,
  `person-lent`, `debts`. У кредита `sum`, `start`, `term`, `method`; у карты
  `limit`, `grace`, `cardRate`, `monthStart`, `minShare`; у вложений `put`,
  `papers`, `remindDay`. Без ставки (`rate: 0`) `interest` — только вместе
  с расписанием. Имя в счете «Долги» — `who` и `whoKind: "org"` у операции,
  `forId` — счет, к которому относится доход или расход (проценты, рост).
- Проценты (`modules/ledger/interest.ts`, расчет — `interestFor`
  из `packages/domain`): после завершения дня начисления по поясу книги worker пишет
  операцию с `origin: "interest"` — у вклада доход статьи `system: "interest"`
  на счет или `payoutId`, у кредита расход со счета кредита в статью
  `system: "loan-interest"`. Статья одна на книгу (второй `system` — 409
  `ledger.system_taken`), нет — сервер заводит ее сам на языке владельца,
  удалить ее, пока у счета есть ставка, нельзя (409 `ledger.interest_linked`).
  Удаленная операция процентов снова не появится: `last` уже сдвинут.

Уведомления (Web Push, без сторонних библиотек):
- Ключ VAPID выводится из `EVERCOIN_SECRET_KEY`, своих секретов не нужно.
  Шифрование aes128gcm проверено примером из RFC 8291.
- Подписка устройства действует, пока жива сессия входа на нем: после выхода,
  смены пароля или закрытия доступа уведомления туда не идут.
- Адреса — только push-сервисы браузеров (Google, Mozilla, Apple, Microsoft).
- Повтор и перерасход (один раз на расход в месяц, только текущий месяц)
  ставятся в очередь вместе с записью операции. Итоги дня, недели (в воскресенье),
  месяца (в последний день) и напоминание (если операций за день не было) —
  в 21:00 по поясу книги. Worker отправляет очередь раз в минуту с учетом
  настроек `alerts`. Пролежавшее больше 12 часов не отправляется.
- При потере связи, ответах 408, 429 и 5xx повторяются только неудачные
  устройства, до пяти попыток с паузами 1, 2, 4 и 8 минут. Захват истекает
  через 5 минут. При остановке после доставки до подтверждения возможен
  повтор с тем же `tag`. Постоянная ошибка сохраняется в `failed_at`.
- Каждую минуту worker проверяет возраст задания и последний успех отдельно
  для каждой очереди. При задержке перестает обновлять файл здоровья.
  Пределы заданы в `src/worker-health.ts`.

Ошибки одного вида: `{"error":"auth.locked","message":"…","retryAfter":900}`.
Сессия — cookie `evercoin_session` (httpOnly, SameSite=Lax, 30 дней), в базе
только SHA-256 токена. Изменяющий запрос с чужим `Origin` — 403.
Полное описание — `shared/openapi.json`.

## Настройки

| Переменная | Что |
|---|---|
| `DATABASE_URL` | адрес PostgreSQL |
| `EVERCOIN_SECRET_KEY` | 64 знака hex (`openssl rand -hex 32`). Из него ключи кодов, токенов входа, шифрования секретов TOTP и ключ VAPID: после первого запуска не менять |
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
