#!/usr/bin/env bash
# P9.4 — daily database backup. Root's crontab runs it (installed by setup-backups.sh):
#
#   sudo bash /srv/deadstock/deploy/backup-db.sh
#
# dump (consistent, no table locks) → gzip → encrypt with age to a PUBLIC key → keep 7 days on the
# VM → upload to an OCI Object Storage bucket, in one of two ways (set by setup-backups.sh):
#   BUCKET      the VM is on OCI: it uploads with its own identity (instance principal)
#   UPLOAD_URL  the VM is anywhere else: a write-only upload link (pre-authenticated request)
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
BUCKET="${BUCKET:-}"
UPLOAD_URL="${UPLOAD_URL:-}"
if [[ -z "$BUCKET" && -z "$UPLOAD_URL" ]] || [[ -n "$BUCKET" && -n "$UPLOAD_URL" ]]; then
	echo "Set either BUCKET or UPLOAD_URL in $CONF." >&2; exit 1
fi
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

if [[ -n "$UPLOAD_URL" ]]; then
	# The link is a secret: curl reads it from stdin, so it never shows in the process list.
	printf 'url = "%sdaily/%s"\n' "$UPLOAD_URL" "$name" |
		curl -fsS --retry 3 --connect-timeout 20 -o /dev/null -T "$file" -K - ||
		{ echo "Upload failed (404 or 401 usually means the upload link expired: see DEPLOY.md P9.4 C)." >&2; exit 1; }
	target="upload link"
else
	"$OCI" os object put --auth instance_principal --bucket-name "$BUCKET" \
		--name "daily/${name}" --file "$file" --no-overwrite >/dev/null
	target="$BUCKET"
fi

find "$BACKUP_DIR" -name "${DB_NAME}-*.sql.gz.age" -type f -mtime "+${KEEP_DAYS}" -delete

echo "$(date -u +%FT%TZ) backup ok: ${name} (${size}) uploaded to ${target}, daily/"
ping ""
