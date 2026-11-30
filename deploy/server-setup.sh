#!/usr/bin/env bash
# Подготовка сервера для Evercoin. Запускается один раз через sudo на сервере, где уже есть
# Docker, пользователь deploy и общий вход edge (/opt/edge). Повторный запуск безопасен:
# сделанное пропускается, так можно позже добавить ключ GitHub Actions.
#
#   sudo bash deploy/server-setup.sh --domain evercoin.duckdns.org
#   sudo bash deploy/server-setup.sh --ci-key "ssh-ed25519 AAAA... evercoin-deploy"
#
#   --domain ДОМЕН   домен сайта (DNS A на IP этого сервера), попадет в deploy/.env
#   --ci-key КЛЮЧ    публичный ключ ed25519 только для выкладки из GitHub Actions: на
#                    сервере он может лишь запустить deploy.sh (command=..., restrict)
#   --edge-dir ПАПКА где лежит общий вход (по умолчанию /opt/edge)
#   --repo URL       репозиторий (по умолчанию https://github.com/rvburov/Evercoin.git)
#
# Что делает: клон в /opt/evercoin (владелец deploy), deploy/.env с секретами API, проверка
# папки файлов сайтов edge, ключ CI. Если .env создан раньше, секреты добавит deploy.sh. Пакеты, пользователи, файрвол и ssh не меняются.
set -Eeuo pipefail

APP_DIR=/opt/evercoin
EDGE_DIR=/opt/edge
DEPLOY_USER=deploy
REPO_URL=https://github.com/rvburov/Evercoin.git

log() { printf '\n== %s\n' "$*"; }
die() { printf 'ОШИБКА: %s\n' "$*" >&2; exit 1; }

domain=""
ci_key=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --domain) domain="${2:?}"; shift ;;
    --ci-key) ci_key="${2:?}"; shift ;;
    --edge-dir) EDGE_DIR="${2:?}"; shift ;;
    --repo) REPO_URL="${2:?}"; shift ;;
    *) die "неизвестный аргумент: $1" ;;
  esac
  shift
done

[ "$(id -u)" = 0 ] || die "запускайте через sudo"
command -v openssl > /dev/null || die "нет openssl"
[ -z "$domain" ] || [[ "$domain" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] \
  || die "--domain: ожидается домен, например evercoin.duckdns.org"
[ -z "$ci_key" ] || [[ "$ci_key" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ .*)?$ ]] \
  || die "--ci-key: ожидается строка ключа ssh-ed25519 из файла .pub"
command -v docker > /dev/null || die "нет Docker"
id "$DEPLOY_USER" > /dev/null 2>&1 || die "нет пользователя $DEPLOY_USER"
id -nG "$DEPLOY_USER" | tr ' ' '\n' | grep -qx docker || die "$DEPLOY_USER не в группе docker"
[ -d "$EDGE_DIR/sites" ] || die "нет $EDGE_DIR/sites: сначала общий вход (~/dev/edge/edge.sh install)"
docker network inspect caddy-ingress > /dev/null 2>&1 || die "нет сети caddy-ingress: сначала edge"
deploy_home="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"

as_deploy() {
  sudo -u "$DEPLOY_USER" -H "$@"
}

log "Репозиторий в $APP_DIR"
install -d -m 755 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$APP_DIR"
if [ ! -d "$APP_DIR/.git" ]; then
  as_deploy git clone --quiet --branch master "$REPO_URL" "$APP_DIR"
  echo "склонирован"
else
  echo "уже есть, не трогаю (обновляет deploy.sh)"
fi

log "Настройки deploy/.env"
env_file="$APP_DIR/deploy/.env"
if [ ! -f "$env_file" ]; then
  [ -n "$domain" ] || die "для первого запуска нужен --domain"
  tmp="$(mktemp)"
  {
    echo "# Создан server-setup.sh $(date -u +%Y-%m-%d). Образец и пояснения — deploy/.env.example"
    echo "COMPOSE_FILE=compose.prod.yml"
    echo "COMPOSE_PROJECT_NAME=evercoin"
    echo "EVERCOIN_DOMAIN=$domain"
    echo "EVERCOIN_SITES_DIR=$EDGE_DIR/sites"
    echo "# Секреты сервера API: не менять и не публиковать (deploy/README.md)"
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
    echo "EVERCOIN_SECRET_KEY=$(openssl rand -hex 32)"
  } > "$tmp"
  install -d -m 755 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$APP_DIR/deploy"
  install -m 600 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$tmp" "$env_file"
  rm -f "$tmp"
  echo "создан $env_file"
else
  echo "$env_file уже есть, не трогаю"
fi

log "Папка файлов сайтов edge"
if as_deploy test -w "$EDGE_DIR/sites"; then
  echo "$EDGE_DIR/sites: запись для $DEPLOY_USER есть"
else
  die "у $DEPLOY_USER нет права записи в $EDGE_DIR/sites"
fi

if [ -n "$ci_key" ]; then
  log "Ключ GitHub Actions"
  install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$deploy_home/.ssh"
  touch "$deploy_home/.ssh/authorized_keys"
  body="$(printf '%s\n' "$ci_key" | cut -d' ' -f2)"
  if ! grep -qF "$body" "$deploy_home/.ssh/authorized_keys"; then
    echo "command=\"bash $APP_DIR/deploy/deploy.sh --ssh\",restrict $ci_key" \
      >> "$deploy_home/.ssh/authorized_keys"
    echo "ключ добавлен"
  else
    echo "ключ уже есть"
  fi
  chown "$DEPLOY_USER:$DEPLOY_USER" "$deploy_home/.ssh/authorized_keys"
  chmod 600 "$deploy_home/.ssh/authorized_keys"
fi

log "Секреты GitHub (Settings → Secrets and variables → Actions)"
ip="$(hostname -I | awk '{print $1}')"
echo "DEPLOY_HOST        $ip"
echo "DEPLOY_USER        $DEPLOY_USER"
echo "DEPLOY_SSH_KEY     секретная часть ключа CI (файл без .pub с вашего компьютера)"
host_key="$(cut -d' ' -f1-2 /etc/ssh/ssh_host_ed25519_key.pub)"
echo "DEPLOY_KNOWN_HOSTS $ip $host_key"
echo
echo "Первая выкладка: sudo -iu $DEPLOY_USER bash $APP_DIR/deploy/deploy.sh"
