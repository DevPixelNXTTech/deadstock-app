#!/usr/bin/env bash
# P9.4 — one-time: install age (+ OCI CLI on OCI), write the backup config, add root's daily cron.
#
#   on OCI:         sudo bash /srv/deadstock/deploy/setup-backups.sh <age-public-key> <bucket-name> [ping-url]
#   anywhere else:  sudo bash /srv/deadstock/deploy/setup-backups.sh <age-public-key> --upload-link [ping-url]
#
# --upload-link asks for the bucket's write-only link, so the secret stays out of the shell history.
# Do the console steps in DEPLOY.md first (bucket, rules, then policy or upload link).
# Safe to run again; a new key or bucket replaces the old values.
set -euo pipefail

RECIPIENT="${1:-}"
BUCKET="${2:-}"
PING_URL="${3:-}"
UPLOAD_URL=""
CONF="/etc/deadstock-backup.conf"
APP_DIR="/srv/deadstock"
CRON_LINE="30 3 * * * /bin/bash ${APP_DIR}/deploy/backup-db.sh >> /var/log/deadstock-backup.log 2>&1"

if [[ $EUID -ne 0 ]]; then echo "Run with sudo." >&2; exit 1; fi
if [[ "$RECIPIENT" != age1* || -z "$BUCKET" ]]; then
	echo "Usage: sudo bash deploy/setup-backups.sh <age1... public key> <bucket-name | --upload-link> [ping-url]" >&2; exit 1
fi
if [[ "$BUCKET" == "--upload-link" ]]; then
	BUCKET=""
	read -rsp "Paste the upload link (it stays hidden), then Enter: " UPLOAD_URL; echo
	UPLOAD_URL="${UPLOAD_URL//[[:space:]]/}"
	if [[ ! "$UPLOAD_URL" =~ ^https://[A-Za-z0-9.-]+/p/[A-Za-z0-9._~%-]+/n/[^/\"\'\\]+/b/[^/\"\'\\]+/o/ ]]; then
		echo "That is not a bucket upload link (expected https://…/p/…/n/…/b/…/o/)." >&2; exit 1
	fi
	UPLOAD_URL="${BASH_REMATCH[0]}"   # drop anything after /o/; backup-db.sh adds daily/<file>
fi
step() { printf '\n== %s\n' "$*"; }

step "Package: age"
apt-get install -y -q age

if [[ -n "$BUCKET" ]]; then
	step "OCI CLI (pipx, for root)"
	apt-get install -y -q pipx
	[[ -x /root/.local/bin/oci ]] || pipx install oci-cli
	/root/.local/bin/oci --version
fi

step "Config ${CONF}"
umask 077
cat > "$CONF" <<CONF
# Written by deploy/setup-backups.sh. Public key only: the matching private key is NOT on this server.
AGE_RECIPIENT=${RECIPIENT}
BUCKET=${BUCKET}
UPLOAD_URL='${UPLOAD_URL}'
PING_URL=${PING_URL}
CONF
chmod 600 "$CONF"
sed -E "s|^(UPLOAD_URL='https://[^/]+/p/).*|\1…(hidden)'|" "$CONF"

step "First backup (checks dump, encryption, upload and the bucket access)"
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
