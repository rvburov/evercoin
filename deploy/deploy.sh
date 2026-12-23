#!/usr/bin/env bash
# Выкладка Evercoin на сервере. Запускает пользователь deploy (вручную или GitHub Actions
# по SSH). Устроен как deploy.sh AI Agent Capper и Private Gateway.
#   bash /opt/evercoin/deploy/deploy.sh                 последний коммит master
#   bash /opt/evercoin/deploy/deploy.sh --ref 3f2a9c1    конкретный коммит master (откат)
#   --no-fetch    не брать код из GitHub: развернуть то, что лежит в папке
#   --no-pull     не обновлять базовые образы (если Docker Hub недоступен)
#
# Шаги: код из origin/master → секреты API в deploy/.env (один раз) → образы работающей
# версии получают тег previous → сборка → база, ее копия в deploy/backups и миграции →
# перезапуск → файл сайта для общего входа edge (/opt/edge/sites) → проверка
# https://<домен>/api/health с версией нового коммита. Сбой после начала сборки — откат на
# образы previous и код прежней версии. Миграции идут одной транзакцией: упали — схема
# прежняя. Прошли — схема остается и при откате, поэтому миграции только добавляют.
#
# Ключ GitHub Actions ограничен этой командой (authorized_keys: command="bash .../deploy.sh
# --ssh",restrict): SSH_ORIGINAL_COMMAND — "deploy <sha>", развернуть можно только коммит из
# истории master, не старше уже развернутого (старый пропускается с кодом 0).
set -Eeuo pipefail

BRANCH=master
HEALTH_ATTEMPTS=30
SITE_NAME=evercoin
# Сервис → образ. Перед сборкой образ, на котором работает сервис, получает тег previous
SERVICE_IMAGES=("api:evercoin-api" "web:evercoin-web" "speech:evercoin-speech")
# Копий базы перед миграциями хранится столько
BACKUP_KEEP=10

DOMAIN=""
CODE_FROM_GIT=0
PREV_VERSION=""
ROLLBACK_READY=0
# Образы сервисов, которых в прежней версии не было: при откате их просто нет
NEW_IMAGES=()

log() {
  printf '%s [deploy] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
  log "ОШИБКА: $*" >&2
  exit 1
}

compose() {
  # deploy/.env задает COMPOSE_FILE=compose.prod.yml и имя проекта
  docker compose "$@"
}

show_failure() {
  log "состояние сервисов:"
  compose ps -a || true
  log "последние строки логов:"
  compose logs --no-color --tail=80 || true
}

env_value() {
  # Значение переменной из deploy/.env без кавычек
  local value
  value="$(grep -E "^$1=" .env | tail -n 1 | cut -d= -f2- || true)"
  value="${value%\"}"
  value="${value#\"}"
  printf '%s\n' "$value"
}

check_health() {
  # Через общий вход по домену, как ходит браузер: TLS edge, файл сайта, Caddy сайта.
  # Пустая версия — подойдет любая (у прежнего образа ее могло не быть)
  local domain="$1" version="$2" attempt body tls_opts=()
  [ "$(env_value EVERCOIN_HEALTH_INSECURE)" = 1 ] && tls_opts=(--insecure)
  for ((attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt++)); do
    if body="$(curl --silent --show-error --fail --max-time 5 --noproxy '*' "${tls_opts[@]}" \
      --resolve "$domain:443:127.0.0.1" "https://$domain/api/health" 2>&1)"; then
      if [ -z "$version" ] || [[ "$body" == *"\"version\":\"$version\""* ]]; then
        log "здоров: $body"
        return 0
      fi
      log "попытка $attempt: отвечает другая версия ($body)"
    else
      log "попытка $attempt: $body"
    fi
    sleep 4
  done
  return 1
}

image_version() {
  # EVERCOIN_VERSION из образа: хеш коммита, из которого он собран
  docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2> /dev/null \
    | sed -n 's/^EVERCOIN_VERSION=//p' | head -n 1
}

remember_images() {
  # Образы, на которых сервисы работают сейчас, получают тег previous: на них откат
  local pair service image container id
  ROLLBACK_READY=1
  NEW_IMAGES=()
  for pair in "${SERVICE_IMAGES[@]}"; do
    service="${pair%%:*}"
    image="${pair#*:}"
    id=""
    container="$(compose ps --all --quiet "$service" 2> /dev/null | head -n 1 || true)"
    if [ -n "$container" ]; then
      id="$(docker inspect --format '{{.Image}}' "$container" 2> /dev/null || true)"
    fi
    [ -n "$id" ] || id="$(docker image inspect --format '{{.Id}}' "$image:latest" 2> /dev/null || true)"
    if [ -z "$id" ]; then
      NEW_IMAGES+=("$image")
    elif ! docker tag "$id" "$image:previous" 2> /dev/null; then
      ROLLBACK_READY=0
    fi
  done
  # Не было ни одного образа — первый деплой
  [ "${#NEW_IMAGES[@]}" -lt "${#SERVICE_IMAGES[@]}" ] || ROLLBACK_READY=0
  if [ "$ROLLBACK_READY" = 1 ]; then
    PREV_VERSION="$(image_version evercoin-web:previous)"
    log "образы прежней версии ${PREV_VERSION:-(версия неизвестна)} сохранены с тегом previous"
  else
    log "прежних образов нет (первый деплой): при сбое откатывать некуда"
  fi
}

rollback() {
  # Возврат на прежнюю версию: образы previous снова latest, код — ее коммит
  local pair commit
  if [ "$ROLLBACK_READY" != 1 ]; then
    log "откат невозможен: прежних образов нет"
    return 1
  fi
  log "откат на прежнюю версию ${PREV_VERSION:-(версия неизвестна)}"
  for pair in "${SERVICE_IMAGES[@]}"; do
    # Нового сервиса в коде прежней версии нет: compose up --remove-orphans его уберет
    [[ " ${NEW_IMAGES[*]} " == *" ${pair#*:} "* ]] && continue
    docker tag "${pair#*:}:previous" "${pair#*:}:latest" || return 1
  done
  if [ "$CODE_FROM_GIT" = 1 ] && [[ "$PREV_VERSION" =~ ^[0-9a-f]{7,40}$ ]] \
    && commit="$(git rev-parse --verify --quiet "$PREV_VERSION^{commit}")"; then
    git reset --hard --quiet "$commit"
  else
    log "ВНИМАНИЕ: код в папке не возвращен (нет коммита прежней версии или --no-fetch)"
  fi
  if compose up -d --no-build --remove-orphans --wait --wait-timeout 120 \
    && check_health "$DOMAIN" "$PREV_VERSION"; then
    log "откат выполнен: работает ${PREV_VERSION:-прежняя версия}"
    return 0
  fi
  show_failure
  log "ОШИБКА: откат не помог, сайт может не работать. Логи выше; дальше — deploy/README.md"
  return 1
}

fail() {
  rollback || true
  die "$@"
}

ensure_secrets() {
  # Пароль базы и ключ сервера API: создаются один раз и дальше не меняются. Ключ шифрует
  # секреты кодов из приложения: новый ключ — администратору снова сканировать QR-код
  local name value
  for name in POSTGRES_PASSWORD EVERCOIN_SECRET_KEY; do
    [ -z "$(env_value "$name")" ] || continue
    case "$name" in
      POSTGRES_PASSWORD) value="$(openssl rand -hex 24)" ;;
      *) value="$(openssl rand -hex 32)" ;;
    esac
    [ -n "$value" ] || die "не удалось создать $name: нужен openssl"
    [ -z "$(tail -c 1 .env)" ] || printf '\n' >> .env
    printf '%s=%s\n' "$name" "$value" >> .env
    log "в deploy/.env добавлен $name (значение не печатается)"
  done
}

backup_database() {
  # Копия базы перед миграциями в deploy/backups (владелец deploy, только для него).
  # Вернуть схему и данные — deploy/README.md. Это не замена бэкапам вне сервера
  local file
  (umask 077 && mkdir -p backups)
  file="backups/evercoin-$(date -u +%Y%m%d-%H%M%S)-$1.dump"
  if ! (umask 077 && compose exec -T postgres pg_dump --username=evercoin --dbname=evercoin \
    --format=custom > "$file.tmp"); then
    rm -f -- "$file.tmp"
    return 1
  fi
  mv -f -- "$file.tmp" "$file"
  log "копия базы: deploy/$file ($(du -h "$file" | cut -f1))"
  find backups -maxdepth 1 -type f -name 'evercoin-*.dump' -printf '%T@ %p\n' | sort -rn \
    | tail -n +"$((BACKUP_KEEP + 1))" | cut -d' ' -f2- | xargs -r rm -f --
}

ingress_subnet() {
  # Подсеть сети общего входа, которую создает edge
  docker network inspect --format '{{range .IPAM.Config}}{{println .Subnet}}{{end}}' caddy-ingress \
    2> /dev/null | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$' | head -n 1
}

front_caddy() {
  # Контейнер общего входа (проект compose edge, сервис caddy)
  docker ps --quiet --filter "label=com.docker.compose.project=${EVERCOIN_FRONT_PROJECT:-edge}" \
    --filter label=com.docker.compose.service=caddy | head -n 1
}

site_config() {
  cat <<EOF
# Evercoin: файл пишет /opt/evercoin/deploy/deploy.sh, ручные правки перезапишутся.
# Общий вход сервера: edge (/opt/edge), сеть caddy-ingress
$DOMAIN {
	header {
		Strict-Transport-Security "max-age=31536000"
		-Server
		-Via
		defer
	}
	reverse_proxy $SITE_NAME:8080
}

apps.$DOMAIN {
	header {
		Strict-Transport-Security "max-age=31536000"
		-Server
		-Via
		defer
	}
	reverse_proxy $SITE_NAME:8081
}
EOF
}

install_site() {
  # Файл сайта для edge: проверка всей конфигурации edge с новым файлом в отдельном
  # контейнере, затем замена файла и caddy reload. Не прошло — прежний файл возвращается:
  # ошибка в нем не должна остановить другие сайты
  local sites_dir target candidate cid image check backup=""
  sites_dir="$(env_value EVERCOIN_SITES_DIR)"
  sites_dir="${sites_dir:-/opt/edge/sites}"
  target="$sites_dir/$SITE_NAME.caddy"
  if [ ! -d "$sites_dir" ] || [ ! -w "$sites_dir" ]; then
    die "нет папки $sites_dir или нет права записи: установите edge (~/dev/edge/edge.sh install)"
  fi
  candidate="$(site_config)"
  if [ -f "$target" ] && [ "$(cat "$target")" = "$candidate" ]; then
    log "файл сайта для общего входа не изменился"
    return 0
  fi
  cid="$(front_caddy)"
  [ -n "$cid" ] || die "общий вход edge не запущен (/opt/edge)"
  image="$(docker inspect --format '{{.Image}}' "$cid")"
  check="$(mktemp -d /tmp/evercoin-site.XXXXXX)"
  find "$sites_dir" -maxdepth 1 -type f -name '*.caddy' ! -name "$SITE_NAME.caddy" \
    -exec cp -- {} "$check/" \;
  printf '%s\n' "$candidate" > "$check/$SITE_NAME.caddy"
  chmod -R a+rX "$check"
  if ! docker run --rm --network none -v "$check:/etc/caddy/sites:ro" --entrypoint caddy "$image" \
    validate --config /etc/caddy/Caddyfile --adapter caddyfile > "$check/validate.log" 2>&1; then
    tail -n 20 "$check/validate.log" >&2
    rm -rf -- "$check"
    return 1
  fi
  rm -rf -- "$check"
  if [ -f "$target" ]; then
    backup="$(mktemp /tmp/evercoin-site-prev.XXXXXX)"
    cp -- "$target" "$backup"
  fi
  printf '%s\n' "$candidate" > "$sites_dir/.$SITE_NAME.tmp"
  chmod 644 "$sites_dir/.$SITE_NAME.tmp"
  mv -f -- "$sites_dir/.$SITE_NAME.tmp" "$target"
  if docker exec "$cid" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile > /dev/null 2>&1; then
    log "файл сайта для общего входа обновлен: $target"
    [ -z "$backup" ] || rm -f -- "$backup"
    return 0
  fi
  log "caddy reload не прошел, возвращаю прежний файл сайта"
  if [ -n "$backup" ]; then mv -f -- "$backup" "$target"; else rm -f -- "$target"; fi
  docker exec "$cid" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile > /dev/null 2>&1 || true
  return 1
}

main() {
  local ref="origin/$BRANCH" fetch=1 pull=1 ssh_mode=0
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --ref) ref="${2:?после --ref нужен коммит}"; shift ;;
      --no-fetch) fetch=0 ;;
      --no-pull) pull=0 ;;
      --ssh) ssh_mode=1 ;;
      *) die "неизвестный аргумент: $1" ;;
    esac
    shift
  done

  if [ "$ssh_mode" = 1 ]; then
    # Команда от GitHub Actions: "deploy" или "deploy <sha>"; другое не принимается
    local words=()
    read -r -a words <<< "${SSH_ORIGINAL_COMMAND:-deploy}"
    if [ "${words[0]:-}" != deploy ] || [ "${#words[@]}" -gt 2 ]; then
      die "разрешена только команда deploy"
    fi
    if [ -n "${words[1]:-}" ]; then
      [[ "${words[1]}" =~ ^[0-9a-f]{7,40}$ ]] || die "ожидается хеш коммита"
      ref="${words[1]}"
    fi
  fi

  cd "$(dirname "$(readlink -f "$0")")/.."
  [ -f deploy/.env ] || die "нет deploy/.env: запустите deploy/server-setup.sh"
  if [ "$fetch" = 1 ] || [ "${EVERCOIN_DEPLOY_REEXEC:-}" = 1 ]; then
    CODE_FROM_GIT=1
  fi

  exec 9> /tmp/evercoin-deploy.lock
  flock -n 9 || die "деплой уже идет"

  if [ "$fetch" = 1 ]; then
    local before target
    before="$(git rev-parse HEAD)"
    log "код из GitHub"
    git fetch --prune --quiet origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"
    target="$(git rev-parse --verify --quiet "$ref^{commit}")" || die "коммит $ref не найден"
    git merge-base --is-ancestor "$target" "origin/$BRANCH" \
      || die "коммит $ref не из истории $BRANCH: такой не разворачиваем"
    # Из GitHub Actions — только вперед. Откат — вручную (--ref). Строку «деплой пропущен»
    # ищет .github/workflows/deploy.yml
    if [ "$ssh_mode" = 1 ] && [ "$target" != "$before" ] \
      && git merge-base --is-ancestor "$target" "$before"; then
      log "деплой пропущен: на сервере уже более новый коммит $(git rev-parse --short=12 "$before")," \
        "а $(git rev-parse --short=12 "$target") старше. Откат — вручную: bash deploy.sh --ref <хеш>"
      exit 0
    fi
    git reset --hard --quiet "$target"
    # Новая версия этого скрипта сама доделывает деплой
    if [ "${EVERCOIN_DEPLOY_REEXEC:-}" != 1 ] && ! git diff --quiet "$before" "$target" -- deploy/deploy.sh; then
      log "deploy.sh изменился, запускаю новую версию"
      local rest=()
      [ "$pull" = 1 ] || rest+=(--no-pull)
      EVERCOIN_DEPLOY_REEXEC=1 exec bash deploy/deploy.sh --no-fetch "${rest[@]}"
    fi
  fi

  local version
  version="$(git rev-parse --short=12 HEAD)"
  export EVERCOIN_VERSION="$version"
  log "разворачиваю $version: $(git log -1 --format=%s)"

  cd deploy
  DOMAIN="$(env_value EVERCOIN_DOMAIN)"
  [[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] \
    || die "в deploy/.env не задан EVERCOIN_DOMAIN или он не похож на домен"
  EVERCOIN_INGRESS_SUBNET="$(ingress_subnet)"
  [ -n "$EVERCOIN_INGRESS_SUBNET" ] \
    || die "нет сети caddy-ingress: сначала установите общий вход edge (/opt/edge)"
  export EVERCOIN_INGRESS_SUBNET

  ensure_secrets
  remember_images
  # Ежедневные копии базы (сервис backup) — в папку deploy, от имени deploy
  (umask 077 && mkdir -p backups/daily)
  EVERCOIN_BACKUP_UID="$(id -u)" EVERCOIN_BACKUP_GID="$(id -g)"
  export EVERCOIN_BACKUP_UID EVERCOIN_BACKUP_GID

  log "сборка образов"
  local build_args=()
  [ "$pull" = 1 ] && build_args+=(--pull)
  compose build "${build_args[@]}" || fail "сборка образов не удалась"

  log "база: запуск, копия и миграции"
  compose up -d --wait --wait-timeout 120 postgres || fail "база не запустилась"
  backup_database "$version" || fail "копия базы не сделана, миграции не запускались"
  compose run --rm -T migrate || fail "миграции не прошли: схема базы прежняя"

  log "перезапуск сервисов"
  if ! compose up -d --remove-orphans --wait --wait-timeout 120; then
    show_failure
    fail "сервисы не стали здоровыми за 2 минуты"
  fi

  log "общий вход: файл сайта для edge"
  install_site || fail "файл сайта для общего входа не принят Caddy, другие сайты не тронуты"

  log "проверка https://$DOMAIN/api/health"
  if ! check_health "$DOMAIN" "$version"; then
    show_failure
    fail "сайт не отвечает через общий вход. Проверьте DNS домена и сертификат:" \
      "cd /opt/edge && docker compose logs caddy"
  fi

  # Старые образы и кэш сборки старше недели занимают место на диске
  docker image prune --force > /dev/null
  docker builder prune --force --filter until=168h > /dev/null
  log "готово: $version"
}

main "$@"
