#!/bin/sh
# Только в одноразовом контейнере без сети и томов базы. Настоящие age и rclone,
# вымышленные данные и локальная папка вместо S3. См. deploy/README.md.
set -eu
umask 077
[ -d /backups ] || exit 1
[ -z "$(ls -A /backups)" ] || exit 1
cd "$(mktemp -d)"
export HOME="$PWD" RCLONE_CONFIG=/dev/null RCLONE_CONFIG_ARCHIVE_TYPE=local
export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test BACKUP_S3_BUCKET=local
export RCLONE_CONFIG_ARCHIVE_REGION=test RCLONE_CONFIG_ARCHIVE_ENDPOINT=""
age-keygen -o test.key 2>/dev/null
BACKUP_AGE_RECIPIENTS=$(age-keygen -y test.key)
export BACKUP_AGE_RECIPIENTS
name=evercoin-20260101-010203.dump
remote=local/evercoin/daily
mkdir -p "$remote"
printf 'synthetic data\n' > "/backups/$name"
send() { sh /usr/local/bin/evercoin-offsite --once; }
# Нечитаемый архив не отправляется.
if send 2>/dev/null; then exit 1; fi
# Теперь имитируем успешную проверку архива. Проверяем отказы настроек и age.
printf '#!/bin/sh\nexit 0\n' > pg_restore
chmod 700 pg_restore
export PATH="$PWD:$PATH"
if AWS_ACCESS_KEY_ID='' send 2>/dev/null; then exit 1; fi
if AWS_SECRET_ACCESS_KEY='' send 2>/dev/null; then exit 1; fi
if BACKUP_AGE_RECIPIENTS='' send 2>/dev/null; then exit 1; fi
if BACKUP_AGE_RECIPIENTS=age1bad send 2>/dev/null; then exit 1; fi
if RCLONE_CONFIG_ARCHIVE_ENDPOINT=http://example.test send 2>/dev/null; then exit 1; fi
[ -z "$(ls -A "$remote")" ]
send
(cd "$remote" && sha256sum -c "$name.age.sha256")
age -d -i test.key -o restored "$remote/$name.age"
cmp "/backups/$name" restored
cp "$remote/$name.age" first
send
cmp first "$remote/$name.age"
[ "$(find "$remote" -type f | wc -l)" -eq 2 ]
echo "Проверки копии вне сервера пройдены"
