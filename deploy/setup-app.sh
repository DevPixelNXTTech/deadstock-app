#!/usr/bin/env bash
# P9.3 — one-time: first deploy, start on reboot, daily cron. Run as root AFTER the repo is
# cloned into /srv/deadstock (owned by deadstock) and .env is written:
#
#   sudo bash /srv/deadstock/deploy/setup-app.sh
#
# Safe to run again. Later updates only need deploy.sh.
set -euo pipefail

APP_USER="deadstock"
APP_DIR="/srv/deadstock"
CRON_TIME="15 5 * * *"   # 05:15 server time (UTC on OCI images)
CRON_LINE="${CRON_TIME} /bin/bash ${APP_DIR}/deploy/cron-daily-scan.sh >> /var/log/deadstock-cron.log 2>&1"

if [[ $EUID -ne 0 ]]; then echo "Run with sudo." >&2; exit 1; fi
[[ -d "$APP_DIR/.git" ]] || { echo "Clone the repo into $APP_DIR first (see DEPLOY.md)." >&2; exit 1; }
step() { printf '\n== %s\n' "$*"; }

step ".env ownership and mode"
chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
chmod 600 "$APP_DIR/.env"

step "First deploy (as ${APP_USER})"
sudo -u "$APP_USER" -H bash -c "cd '$APP_DIR' && bash deploy/deploy.sh"

step "Start PM2 on reboot (systemd unit pm2-${APP_USER})"
env PATH="$PATH:/usr/bin" pm2 startup systemd -u "$APP_USER" --hp "/home/${APP_USER}" >/dev/null
systemctl enable "pm2-${APP_USER}" >/dev/null
sudo -u "$APP_USER" -H pm2 save
systemctl is-enabled "pm2-${APP_USER}"

step "Daily scan cron for ${APP_USER}"
# No chmod here: a mode change would count as an edited file and deploy.sh would refuse.
current="$(crontab -u "$APP_USER" -l 2>/dev/null || true)"
if grep -qF "deploy/cron-daily-scan.sh" <<<"$current"; then
	echo "already installed:"
else
	printf '%s\n%s\n' "$current" "$CRON_LINE" | sed '/^$/d' | crontab -u "$APP_USER" -
	echo "installed:"
fi
crontab -u "$APP_USER" -l | grep -F "deploy/cron-daily-scan.sh"

cat <<NEXT

Done. Checks:
  curl -s http://127.0.0.1:3000/healthz          → ok
  sudo -u ${APP_USER} pm2 status                  → deadstock online, 1 process (fork)
  sudo -u ${APP_USER} bash ${APP_DIR}/deploy/cron-daily-scan.sh   → daily-scan HTTP 202
  sudo reboot, then the first two again           → comes back on its own
Next: P9.4 (shopify app deploy with the production URL).
NEXT
