#!/bin/sh
# Ежедневная копия базы (сервис backup в compose.prod.yml). Раз в 10 минут
# проверяет, есть ли копия младше суток; нет — делает pg_dump в /backups.
# Хранит BACKUP_KEEP_DAYS дней. Копии на этом же сервере: от ошибок и неудачных
# выкладок спасают, от потери сервера — нет (S3 — docs/ROADMAP.md «Нужно решить»).
set -eu
umask 077
keep="${BACKUP_KEEP_DAYS:-14}"
dir=/backups

log() {
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"
}

dump() {
  file="$dir/evercoin-$(date -u +%Y%m%d-%H%M%S).dump"
  if pg_dump --format=custom --file="$file.tmp"; then
    mv -f "$file.tmp" "$file"
    log "копия базы: $(basename "$file") ($(du -h "$file" | cut -f1))"
  else
    rm -f "$file.tmp"
    log "ОШИБКА: копия базы не сделана"
    return 1
  fi
  # Старше keep дней — удалить
  find "$dir" -maxdepth 1 -type f -name 'evercoin-*.dump' -mtime +"$((keep - 1))" -exec rm -f {} +
}

log "бэкапы: раз в сутки, хранить $keep дней"
while :; do
  if [ -z "$(find "$dir" -maxdepth 1 -type f -name 'evercoin-*.dump' -mmin -1440 | head -n 1)" ]; then
    dump || true
  fi
  sleep 600
done
