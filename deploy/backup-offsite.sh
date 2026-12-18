#!/bin/sh
# Читаем только завершенные локальные архивы. В S3 попадают шифротекст и его SHA-256.
set -eu
set -f
umask 077
fail() { echo "Ошибка резервирования: $1" >&2; exit 1; }

if [ -z "${AWS_ACCESS_KEY_ID:-}" ] || [ -z "${AWS_SECRET_ACCESS_KEY:-}" ]; then
  fail "нет доступа к S3"
fi
case "${BACKUP_S3_BUCKET:-}" in ''|*[!a-z0-9.-]*) fail "некорректное имя бакета" ;; esac
case "${RCLONE_CONFIG_ARCHIVE_ENDPOINT:-}" in ''|https://?*) ;; *) fail "нужен HTTPS" ;; esac
[ -n "${RCLONE_CONFIG_ARCHIVE_REGION:-}" ] || fail "нет региона S3"
remote="archive:$BACKUP_S3_BUCKET/evercoin/daily"
mode="${1:-}"
set --
for key in ${BACKUP_AGE_RECIPIENTS:-}; do
  case "$key" in age1*) set -- "$@" -r "$key" ;; *) fail "нужен открытый ключ age" ;; esac
done
[ "$#" -gt 0 ] || fail "нет получателя age"

copy_latest() (
  file=$(find /backups -maxdepth 1 -type f -name 'evercoin-????????-??????.dump' -mmin -1500 | sort | tail -n 1)
  [ -n "$file" ] || fail "нет свежей локальной копии"
  name="${file##*/}.age"
  work=$(mktemp -d) || exit 1
  trap 'rm -rf "$work"' EXIT
  # После перезапуска контейнера не шифруем тот же архив второй раз.
  # Контрольная сумма публикуется только после полного сравнения с S3.
  rclone lsf --files-only "$remote" > "$work/list" || fail "список S3 недоступен"
  if ! grep -Fxq "$name.sha256" "$work/list" || ! grep -Fxq "$name" "$work/list"; then
    pg_restore --exit-on-error --file=/dev/null "$file" || fail "архив не читается"
    age "$@" -o "$work/$name" "$file" || fail "шифрование не удалось"
    [ -s "$work/$name" ] || fail "пустой результат шифрования"
    rclone copyto "$work/$name" "$remote/$name" || fail "отправка не удалась"
    rclone check --download --one-way --include "/$name" "$work" "$remote" || fail "ошибка сверки с S3"
    (cd "$work" && sha256sum "$name" > "$name.sha256") || exit 1
    rclone copyto "$work/$name.sha256" "$remote/$name.sha256" || fail "нет подтверждения S3"
    echo "Зашифрованная копия проверена в S3"
  fi
  touch /tmp/offsite-ok
)

if [ "$mode" = "--once" ]; then copy_latest "$@"; exit; fi
while :; do
  copy_latest "$@" || echo "Повтор через 10 минут" >&2
  sleep 600
done
