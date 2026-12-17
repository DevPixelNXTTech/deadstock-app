#!/usr/bin/env bash
# P9.4 — one-time: install age + OCI CLI, write the backup config, add root's daily cron.
#
#   sudo bash /srv/deadstock/deploy/setup-backups.sh <age-public-key> <bucket-name> [ping-url]
#
# Do the console steps in DEPLOY.md first (bucket, lifecycle rule, dynamic group + policy).
# Safe to run again; a new key or bucket replaces the old values.
set -euo pipefail

RECIPIENT="${1:-}"
BUCKET="${2:-}"
PING_URL="${3:-}"
CONF="/etc/deadstock-backup.conf"
APP_DIR="/srv/deadstock"
CRON_LINE="30 3 * * * /bin/bash ${APP_DIR}/deploy/backup-db.sh >> /var/log/deadstock-backup.log 2>&1"

if [[ $EUID -ne 0 ]]; then echo "Run with sudo." >&2; exit 1; fi
if [[ "$RECIPIENT" != age1* || -z "$BUCKET" ]]; then
	echo "Usage: sudo bash deploy/setup-backups.sh <age1... public key> <bucket-name> [ping-url]" >&2; exit 1
fi
step() { printf '\n== %s\n' "$*"; }

step "Packages: age, pipx"
apt-get install -y -q age pipx

step "OCI CLI (pipx, for root)"
[[ -x /root/.local/bin/oci ]] || pipx install oci-cli
/root/.local/bin/oci --version

step "Config ${CONF}"
umask 077
cat > "$CONF" <<CONF
# Written by deploy/setup-backups.sh. Public key only: the matching private key is NOT on this server.
AGE_RECIPIENT=${RECIPIENT}
BUCKET=${BUCKET}
PING_URL=${PING_URL}
CONF
cat "$CONF"

step "First backup (checks dump, encryption, upload and the OCI policy)"
bash "$APP_DIR/deploy/backup-db.sh"

step "Daily cron for root (03:30 UTC)"
current="$(crontab -l 2>/dev/null || true)"
if grep -qF "deploy/backup-db.sh" <<<"$current"; then
	echo "already installed:"
else
	printf '%s\n%s\n' "$current" "$CRON_LINE" | sed '/^$/d' | crontab -
	echo "installed:"
fi
crontab -l | grep -F "deploy/backup-db.sh"

cat <<'NEXT'

Done. Now prove a restore works on your PC (DEPLOY.md, "Restore"): a backup you never restored is
not a backup.
NEXT
