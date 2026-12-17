#!/usr/bin/env bash
# P9.4 — daily database backup. Root's crontab runs it (installed by setup-backups.sh):
#
#   sudo bash /srv/deadstock/deploy/backup-db.sh
#
# dump (consistent, no table locks) → gzip → encrypt with age to a PUBLIC key → keep 7 days on the
# VM → upload to an OCI Object Storage bucket with the VM's own identity (instance principal).
# The server can encrypt but never decrypt: the private key stays with you, off the server.
# The bucket's lifecycle rule deletes objects after 29 days (privacy policy: backups gone within 30).
set -euo pipefail

CONF="${BACKUP_CONF:-/etc/deadstock-backup.conf}"
# shellcheck source=/dev/null
[[ -f "$CONF" ]] && . "$CONF"
# P9.5: optional dead man's switch (e.g. healthchecks.io): PING_URL on success, PING_URL/fail on failure.
# If no ping arrives at all (cron or the VM is down), the monitoring service alerts.
PING_URL="${PING_URL:-}"
ping() { [[ -n "$PING_URL" ]] && curl -fsS -m 10 --retry 3 -o /dev/null "${PING_URL%/}$1" || true; }
trap 'status=$?; [[ $status -ne 0 ]] && ping /fail' EXIT

: "${AGE_RECIPIENT:?set AGE_RECIPIENT (age public key, age1...) in $CONF}"
: "${BUCKET:?set BUCKET (Object Storage bucket name) in $CONF}"
DB_NAME="${DB_NAME:-deadstock}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/deadstock}"
KEEP_DAYS="${KEEP_DAYS:-7}"
DUMP="${DUMP:-mariadb-dump}"
OCI="${OCI:-/root/.local/bin/oci}"

[[ "$AGE_RECIPIENT" == age1* ]] || { echo "AGE_RECIPIENT must be an age public key (age1...)." >&2; exit 1; }
umask 077
mkdir -p "$BACKUP_DIR"

stamp="$(date -u +%Y%m%d-%H%M%S)"
name="${DB_NAME}-${stamp}.sql.gz.age"
file="${BACKUP_DIR}/${name}"
partial="${file}.partial"
trap 'status=$?; rm -f "$partial"; [[ $status -ne 0 ]] && ping /fail' EXIT

# --single-transaction: InnoDB snapshot without locking the app. pipefail makes a failed dump fail the run.
# No --databases: the dump has no CREATE DATABASE/USE, so it restores into any database name.
"$DUMP" --single-transaction --quick --routines --triggers --hex-blob --default-character-set=utf8mb4 \
	"$DB_NAME" | gzip -9 | age -r "$AGE_RECIPIENT" > "$partial"
mv "$partial" "$file"
size="$(du -h "$file" | cut -f1)"

"$OCI" os object put --auth instance_principal --bucket-name "$BUCKET" \
	--name "daily/${name}" --file "$file" --no-overwrite >/dev/null

find "$BACKUP_DIR" -name "${DB_NAME}-*.sql.gz.age" -type f -mtime "+${KEEP_DAYS}" -delete

echo "$(date -u +%FT%TZ) backup ok: ${name} (${size}) uploaded to ${BUCKET}/daily/"
ping ""
