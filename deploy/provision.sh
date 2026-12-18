#!/usr/bin/env bash
# P9.1 — one-time server setup for the app on an Ubuntu 24.04 VM (OCI Ampere arm64, or a VPS
# such as Hostinger, x86-64; there run prepare-vps.sh first).
#
#   sudo bash deploy/provision.sh app.example.com
#
# Installs Node 24 LTS, PM2, Nginx, Certbot and MariaDB (listening on 127.0.0.1 only), creates the
# `deadstock` system user, the app folder /srv/deadstock, an empty database with its own user, and
# an HTTP-only Nginx site for the domain. Safe to run again: every step checks before it changes.
#
# It does NOT open ports (P9.2), request the HTTPS certificate (needs port 80 open), deploy the
# code or start the app (P9.3). See DEPLOY.md for the order.
set -euo pipefail

DOMAIN="${1:-}"
APP_USER="deadstock"
APP_DIR="/srv/deadstock"
DB_NAME="deadstock"
DB_USER="deadstock"
NODE_MAJOR="24"
CREDENTIALS_FILE="/root/deadstock-db.txt"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ $EUID -ne 0 ]]; then echo "Run with sudo." >&2; exit 1; fi
if [[ -z "$DOMAIN" ]]; then echo "Usage: sudo bash deploy/provision.sh <domain>" >&2; exit 1; fi
. /etc/os-release
if [[ "${ID:-}" != "ubuntu" ]]; then echo "Written for Ubuntu (found ${PRETTY_NAME:-unknown})." >&2; exit 1; fi

step() { printf '\n== %s\n' "$*"; }

step "System packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg git nginx mariadb-server certbot python3-certbot-nginx

step "Node.js ${NODE_MAJOR} LTS (NodeSource)"
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]]; then
	curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" -o /tmp/nodesource_setup.sh
	bash /tmp/nodesource_setup.sh
	rm -f /tmp/nodesource_setup.sh
	apt-get install -y -q nodejs
fi
node -v

step "PM2"
command -v pm2 >/dev/null || npm install -g pm2
pm2 -v

step "App user and folder"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash "$APP_USER"
install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$APP_DIR"
touch /var/log/deadstock-cron.log && chown "$APP_USER:$APP_USER" /var/log/deadstock-cron.log

step "MariaDB: localhost only"
cat > /etc/mysql/mariadb.conf.d/60-deadstock.cnf <<'CNF'
# P9.1: the database is only reached by the app on this machine (DBeaver/HeidiSQL use an SSH tunnel).
[mysqld]
bind-address = 127.0.0.1
skip-name-resolve
CNF
systemctl enable --now mariadb
systemctl restart mariadb

step "Database and user"
if [[ ! -f "$CREDENTIALS_FILE" ]]; then
	DB_PASS="$(openssl rand -hex 24)"
	mariadb <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASS}';
ALTER USER '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASS}';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'localhost';
FLUSH PRIVILEGES;
SQL
	umask 077
	echo "DATABASE_URL=\"mysql://${DB_USER}:${DB_PASS}@127.0.0.1:3306/${DB_NAME}\"" > "$CREDENTIALS_FILE"
	echo "Database user created; its DATABASE_URL is in ${CREDENTIALS_FILE} (root only)."
else
	echo "Already set up (${CREDENTIALS_FILE} exists)."
fi
# Prisma `migrate dev` needs a shadow database; production only runs `migrate deploy`, which does not.

step "Nginx site for ${DOMAIN} (HTTP until Certbot adds HTTPS)"
SITE="/etc/nginx/sites-available/deadstock.conf"
if [[ ! -f "$SITE" ]]; then
	sed "s/__DOMAIN__/${DOMAIN}/g" "$SCRIPT_DIR/nginx/deadstock.conf" > "$SITE"
else
	echo "Kept existing ${SITE} (Certbot may have edited it)."
fi
ln -sf "$SITE" /etc/nginx/sites-enabled/deadstock.conf
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx
systemctl reload nginx

step "Versions"
node -v; npm -v; pm2 -v; nginx -v 2>&1; mariadb --version; certbot --version

cat <<NEXT

Done. Next (see DEPLOY.md):
  P9.2  open ports 80/443 in the host's firewall AND on this VM (deploy/open-ports.sh)
  then  sudo certbot --nginx -d ${DOMAIN} --redirect
  P9.3  as ${APP_USER}: clone into ${APP_DIR}, write .env, npm ci, build, migrate, pm2 start
NEXT
