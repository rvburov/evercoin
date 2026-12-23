# Выкладка Evercoin

Сайт работает на сервере `162.35.112.160` по адресу https://evercoin.duckdns.org.
Обновление: push в `master` → зеленые «Проверки» → GitHub Actions «Деплой» заходит на
сервер ключом, который может только запустить `deploy.sh` → сборка, копия базы
и миграции, перезапуск, проверка здоровья, откат при сбое.

```
Интернет ─ 443 ─▶ edge (/opt/edge: порты, сертификаты) ─ caddy-ingress ─▶ web (Caddy сайта)
web ─ /api/* ─ сеть app (10.206.0.0/24) ─▶ api ─ сеть db ─▶ postgres ◀─ worker (повторы)
api ─ сеть egress ─▶ интернет (только проверка паролей по базе утечек)
api ─ сеть speech ─▶ speech (голос в текст, без выхода в интернет)
worker ─ сеть egress ─▶ интернет (уведомления, ИИ, курсы валют: cdn.jsdelivr.net, currency-api.pages.dev)
```

| Файл | Что делает |
|---|---|
| `web.Dockerfile` | Сборка `apps/web` и Caddy со статикой в одном образе |
| `api.Dockerfile` | Сборка `apps/api`: в образе только `dist`, миграции и нужные пакеты |
| `speech.Dockerfile` | Распознавание голоса: две модели (455 МБ), ffmpeg только для звука, `apps/speech` |
| `Caddyfile` | Caddy сайта: статика, `/api/*` — серверу api, заголовки безопасности, CSP |
| `compose.yml` | Пробный запуск в `~/dev` на `127.0.0.1:8090`, база во временной памяти |
| `compose.prod.yml` | Сервер: `postgres`, `api`, `worker`, `speech`, `backup`, `web` и `migrate` (шаг `deploy.sh`); `web` в сети `caddy-ingress` под именем `evercoin` |
| `backup.sh` | Сервис `backup` раз в сутки сохраняет проверенный архив в `deploy/backups/daily` на 14 дней |
| `backup-offsite.sh`, `offsite.Dockerfile` | Профиль `offsite` шифрует свежую копию через age и проверяет ее после загрузки в S3 |
| `smoke.mjs` | Сквозная проверка стенда в CI: вход с кодом из приложения, приглашение, учет, операция от worker |
| `.env.example` | Образец `deploy/.env` на сервере |
| `server-setup.sh` | Подготовка сервера, один раз через sudo |
| `deploy.sh` | Выкладка: код, секреты API, сборка, копия базы, миграции, перезапуск, файл сайта для edge, здоровье, откат |
| `../.github/workflows/ci.yml` | «Проверки»: типы, сборка, экраны на 4 ширинах, тесты API на PostgreSQL, образы и вход через Caddy, секреты |
| `../.github/workflows/deploy.yml` | «Деплой» после зеленых «Проверок» master или кнопкой Run workflow |

`/api/health` отвечает сервер API: `{"status":"ok","version":"<коммит>","db":"ok"}`.
Сервер описан в `apps/api/README.md`. По умолчанию работают местные копии
перед миграциями и ежедневные. Отправка за пределы сервера выключена.

## Секреты сервера API

`deploy/.env` (владелец `deploy`, права 600) хранит `POSTGRES_PASSWORD`
и `EVERCOIN_SECRET_KEY`. Их создает `server-setup.sh` или первый `deploy.sh`,
если их нет; значения нигде не печатаются. Не менять: новый пароль не совпадет
с базой, новый ключ испортит коды и секреты TOTP — администратору придется
выполнить `reset-2fa`.

## Первый администратор

После выкладки с API — **на сервере**, пароль спросят дважды:

```bash
docker exec -it evercoin-api-1 node dist/cli.js create-admin --login roman --name "Роман"
```

Затем открыть сайт, войти и отсканировать QR-код приложением-аутентификатором.
Забыли пароль или потеряли телефон — `reset-password` или `reset-2fa`
(`apps/api/README.md`).

## Как обновить сайт с любого компьютера

1. Изменения → commit → `git push` в `master`.
2. GitHub → Actions: «Проверки», затем «Деплой». Через несколько минут на сайте новая версия.

Без git: GitHub → Actions → «Деплой» → Run workflow — выложит текущий `master`.

«Деплой» запускается событием о завершении «Проверок», и GitHub доставляет
его с опозданием до 10 минут, а иногда теряет (так было 02.12.2026 с `7ef0042`).
Если «Проверки» master зеленые, а «Деплоя» нет полчаса — Run workflow, как выше.
Запуск «Деплой» со статусом skipped — от отмененных «Проверок» предыдущего
коммита: новый push отменяет старую проверку той же ветки.

## Первичная настройка (один раз)

Сделано 30.11.2026. Повторять только на новом сервере.

**На сервере** — общий вход edge уже стоит (`~/dev/edge`), затем:

```bash
cd ~/dev/Evercoin
sudo bash deploy/server-setup.sh --domain evercoin.duckdns.org
sudo -iu deploy bash /opt/evercoin/deploy/deploy.sh
```

**На своем компьютере** — отдельный ключ только для выкладки, без пароля
(Mac или Windows PowerShell):

```bash
ssh-keygen -t ed25519 -N "" -C "evercoin-deploy" -f evercoin-deploy
```

**На сервере** — открытая часть ключа (содержимое `evercoin-deploy.pub`):

```bash
sudo bash ~/dev/Evercoin/deploy/server-setup.sh --ci-key "ssh-ed25519 AAAA... evercoin-deploy"
```

Скрипт напечатает значения секретов. **В GitHub** → репозиторий Evercoin → Settings →
Secrets and variables → Actions → New repository secret:

| Секрет | Значение |
|---|---|
| `DEPLOY_HOST` | `162.35.112.160` |
| `DEPLOY_USER` | `deploy` |
| `DEPLOY_SSH_KEY` | все содержимое файла `evercoin-deploy` (без `.pub`) |
| `DEPLOY_KNOWN_HOSTS` | строка `162.35.112.160 ssh-ed25519 AAAA...` из вывода скрипта |

Пока секретов нет, «Деплой» пишет «Сервер еще не настроен» и завершается успешно.

## Откат

```bash
sudo -iu deploy bash /opt/evercoin/deploy/deploy.sh --ref <хеш коммита из master>
```

Миграции только добавляют таблицы и поля, поэтому прежний код работает с новой
схемой, и откат схему не трогает. Перед каждой миграцией `deploy.sh` кладет копию
базы в `/opt/evercoin/deploy/backups` (10 последних). Кроме того, сервис `backup`
раз в сутки кладет копию в `/opt/evercoin/deploy/backups/daily` и хранит 14 дней.
Перед публикацией ежедневной копии `pg_restore` полностью читает ее
с выводом в `/dev/null`. Это проверяет чтение архива без подключения к базе.
Обе местные копии можно потерять вместе с сервером.
Вернуть базу из копии — только с решения хозяина, сайт на это время недоступен:

```bash
cd /opt/evercoin/deploy
sudo -u deploy ls -l backups backups/daily
sudo -u deploy docker compose stop api worker web
sudo -u deploy sh -c 'docker compose exec -T postgres pg_restore --username=evercoin \
  --dbname=evercoin --clean --if-exists --single-transaction --exit-on-error < backups/<файл>.dump'
sudo -u deploy docker compose start api worker web
```

Перед восстановлением рабочей базы проверьте копию в отдельной пустой базе.
При ошибке `pg_restore` отменяет изменения целиком, прежнюю версию сайта можно снова запустить.
Для восстановления на новом сервере понадобится также исходный `EVERCOIN_SECRET_KEY`,
которым защищены ключи ИИ и секреты кодов входа.

## Если сайт не открывается

| Что | Где смотреть |
|---|---|
| Контейнеры | `cd /opt/evercoin/deploy && sudo -u deploy docker compose ps` и `logs --tail=100 web api worker postgres` |
| Повторы не создаются | `docker logs --tail=50 evercoin-worker-1` |
| Курсы не обновляются | `docker logs evercoin-worker-1 2>&1 \| grep "курсы валют"`; пустой ответ `GET /api/v1/rates` — worker не достал источник |
| Нет свежей копии базы | `docker logs --tail=20 evercoin-backup-1`, `sudo -u deploy ls -l /opt/evercoin/deploy/backups/daily` |
| API и база | `curl -s https://evercoin.duckdns.org/api/health` — `"db":"fail"` значит нет связи с базой |
| Файл сайта | `cat /opt/edge/sites/evercoin.caddy` |
| Сертификат, общий вход | `cd /opt/edge && sudo -u deploy docker compose logs --tail=100 caddy` |
| DNS | `dig +short evercoin.duckdns.org` — должен быть IP сервера |

## Пробный запуск в ~/dev

```bash
export EVERCOIN_SECRET_KEY=$(openssl rand -hex 32)
docker compose -f deploy/compose.yml up -d --build --wait
curl http://127.0.0.1:8090/api/health
docker compose -f deploy/compose.yml exec api node dist/cli.js create-admin --login roman --name "Роман"
docker compose -f deploy/compose.yml down
```

База стенда во временной памяти: после `down` ничего не остается.

Смотреть в браузере через туннель: `ssh -L 8090:127.0.0.1:8090 user@162.35.112.160`,
затем http://localhost:8090.

## Зашифрованная копия вне сервера

Профиль Compose `offsite` выключен. Включать только по решению владельца
после выбора хранилища, проверки шифрования и подготовки восстановления.

1. На устройстве владельца создать пару ключей командой `age-keygen -o evercoin.key`.
   Хранить закрытый ключ и его резервную копию вне сервера, отдельно от S3.
   Проверить доступ к ним. Для восстановления приложения отдельно сохранить
   действующий `EVERCOIN_SECRET_KEY` в защищенном хранилище секретов.
2. Создать отдельный закрытый бакет. Разрешить служебной учетной записи
   список объектов, чтение и запись в `evercoin/daily/`, включая составную
   загрузку. Удаление копий сервису не требуется. На стороне хранилища
   настроить хранение версий и срок удаления. Оставить запас для восстановления.
3. В защищенной конфигурации `deploy/.env` заполнить переменные из
   `.env.example`. В `BACKUP_AGE_RECIPIENTS` указать только открытые
   ключи `age1…`, через пробел. Для AWS задать регион и оставить адрес
   пустым. Для совместимого хранилища указать провайдера rclone и адрес
   HTTPS. Учетные данные S3 получает только сервис `backup-offsite`.
4. Для включения при согласованной выкладке задать `COMPOSE_PROFILES=offsite`.
   Сервис каждые 10 минут выбирает последнюю завершенную копию младше 25 часов.
   Он видит архивы только для чтения и не подключен к сети базы. Временный
   шифротекст должен помещаться в `/tmp` и лимит памяти сервиса. Перед
   включением сверить размер архива и время загрузки с лимитами Compose.
   После загрузки сервис сравнивает весь шифротекст с S3, затем сохраняет
   файл `.age.sha256`. Без подтверждения он повторит попытку. При смене
   ключа прежние копии остаются зашифрованы на старых получателей.
5. Для проверки восстановления на отдельной машине скачать оба файла
   из одного каталога, выполнить `sha256sum -c ИМЯ.dump.age.sha256` и
   `age -d -i evercoin.key -o restored.dump ИМЯ.dump.age`. Проверить
   `pg_restore --exit-on-error --file=/dev/null restored.dump`. Полную
   тренировку восстановления проводить отдельно с согласия владельца.

### Локальная проверка скрипта

В каталоге проекта образ с целью `test` содержит и генератор одноразового ключа.
После сборки `docker build --target test -f deploy/offsite.Dockerfile -t evercoin-offsite-test .`
тест запускается без S3, базы и доступа к сети. Он проверяет отказ при повреждении
архива и настройках без ключа, затем подменяет только проверку PostgreSQL
и сверяет шифрование, расшифровку и повтор на вымышленном файле.

```sh
docker run --rm --network none --read-only --user 1000:1000 --cpus=0.5 --memory=256m \
  --tmpfs /backups:mode=1777,size=2m --tmpfs /tmp:exec,mode=1777,size=32m evercoin-offsite-test
```

## Кабинет Android

DNS для apps.<домен Evercoin> должен указывать на общий вход. deploy.sh добавляет имя в тот же файл edge и проверяет конфигурацию перед reload. Основной сайт продолжает работать на порту 8080 внутри сети. Для кабинета выделен внутренний порт 8081 и ограниченный список маршрутов. Внешние порты не добавляются. Вход через существующий аккаунт Evercoin. Блокировка действует во всех клиентах.

Сервис distribution из образа API не подключен к БД и не получает ее секретов. Он единственный пишет в том android-releases. Сохраняйте том при переносе сервера и резервируйте его отдельно от PostgreSQL. Потерянный закрытый APK нельзя восстановить с публичного GitHub. Публичный ключ манифеста находится в deploy/android/public.pem, отпечаток токена издателя в deploy/android/publisher.sha256. Закрытых ключей в образе нет.

Задание выпуска отправляет PUT /publish/android/<версия> с подписанными метаданными и APK. Издатель получает предыдущую сборку по GET с отдельным токеном. POST запрашивает немедленную проверку публикации. Раз в пять минут сервис также проверяет подготовленные версии на GitHub без авторизации. Ссылка stable или beta меняется атомарно после появления точного подписанного манифеста. Предыдущие файлы остаются для проверки подписи. Не удаляйте том при перезапуске.

Проверка без входа на сервере

~~~sh
curl -fsS https://apps.evercoin.duckdns.org/ | grep 'Evercoin'
curl -sS -o /dev/null -w '%{http_code}\n' https://apps.evercoin.duckdns.org/api/v1/me/updates/android/stable
docker logs --tail 15 evercoin-distribution-1
~~~

Для ленты ожидается 401 до входа. Публикация и ротация секретов описаны в docs/MOBILE-RELEASE.md. Первая версия 0.3.0 импортирована отдельно тем же протоколом после проверки подписи, последующие выпуски передает GitHub Actions.
