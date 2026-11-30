# Выкладка Evercoin

Сайт работает на сервере `162.35.112.160` по адресу https://evercoin.duckdns.org.
Обновление: push в `master` → зеленые «Проверки» → GitHub Actions «Деплой» заходит на
сервер ключом, который может только запустить `deploy.sh` → сборка, перезапуск, проверка
здоровья, откат при сбое.

```
Интернет ─ 443 ─▶ edge (/opt/edge: порты, сертификаты) ─ сеть caddy-ingress ─▶ web (Caddy сайта)
```

| Файл | Что делает |
|---|---|
| `web.Dockerfile` | Сборка `apps/web` и Caddy со статикой в одном образе |
| `Caddyfile` | Caddy сайта: статика, `/api/health`, заголовки безопасности, CSP |
| `compose.yml` | Пробный запуск в `~/dev` на `127.0.0.1:8090` |
| `compose.prod.yml` | Сервер: сервис `web` без портов, в сети `caddy-ingress` под именем `evercoin` |
| `.env.example` | Образец `deploy/.env` на сервере |
| `server-setup.sh` | Подготовка сервера, один раз через sudo |
| `deploy.sh` | Выкладка: код, сборка, перезапуск, файл сайта для edge, здоровье, откат |
| `../.github/workflows/ci.yml` | «Проверки»: типы, сборка, экраны на 4 ширинах, образ и Caddy, секреты |
| `../.github/workflows/deploy.yml` | «Деплой» после зеленых «Проверок» master или кнопкой Run workflow |

Сервер API, PostgreSQL и бэкапы добавятся на этапе 1 (`docs/ROADMAP.md`). Пока
`/api/health` отвечает Caddy сайта: `{"status":"ok","version":"<коммит>"}`.

## Как обновить сайт с любого компьютера

1. Изменения → commit → `git push` в `master`.
2. GitHub → Actions: «Проверки», затем «Деплой». Через несколько минут на сайте новая версия.

Без git: GitHub → Actions → «Деплой» → Run workflow — выложит текущий `master`.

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

## Если сайт не открывается

| Что | Где смотреть |
|---|---|
| Контейнер | `cd /opt/evercoin/deploy && sudo -u deploy docker compose ps` и `logs --tail=100 web` |
| Файл сайта | `cat /opt/edge/sites/evercoin.caddy` |
| Сертификат, общий вход | `cd /opt/edge && sudo -u deploy docker compose logs --tail=100 caddy` |
| DNS | `dig +short evercoin.duckdns.org` — должен быть IP сервера |

## Пробный запуск в ~/dev

```bash
docker compose -f deploy/compose.yml up -d --build --wait
curl http://127.0.0.1:8090/api/health
docker compose -f deploy/compose.yml down
```

Смотреть в браузере через туннель: `ssh -L 8090:127.0.0.1:8090 user@162.35.112.160`,
затем http://localhost:8090.
