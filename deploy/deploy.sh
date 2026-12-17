#!/usr/bin/env bash
# P9.3 — deploy or update the app. Run as the app user from the app folder:
#
#   sudo -u deadstock -H bash -c 'cd /srv/deadstock && bash deploy/deploy.sh'          # latest main
#   sudo -u deadstock -H bash -c 'cd /srv/deadstock && bash deploy/deploy.sh v1.2.0'   # a tag or commit
#
# Steps: check .env → fetch + check out → npm ci → build → prisma generate + migrate deploy →
# start or restart the PM2 process → wait for /healthz. Stops at the first failure; if the code
# fails before the restart, the old version keeps running.
#
# Like `php artisan down; git pull; composer install; php artisan migrate --force; up`, except
# there is no maintenance page: the single process restarts in about two seconds. Scans running
# in memory at that moment are lost and start again on the next page load (P8.2).
set -euo pipefail

# All work happens in main(): bash then reads the whole file before running anything, so the
# `git checkout` below can replace this script without breaking the run in progress.
main() {
	local REF="${1:-origin/main}"
	local APP_NAME="deadstock"
	local HEALTH_URL="http://127.0.0.1:3000/healthz"

	cd "$(dirname "${BASH_SOURCE[0]}")/.."
	APP_DIR="$(pwd)"
	step() { printf '\n== %s\n' "$*"; }

	if [[ $EUID -eq 0 ]]; then echo "Run as the app user, not root (see the usage line)." >&2; exit 1; fi

	step "Checking .env"
	node deploy/check-env.mjs .env

	step "Fetching ${REF}"
	git fetch --tags --prune origin
	if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
		echo "Tracked files were changed on the server; commit them in the repo instead:" >&2
		git status --short --untracked-files=no >&2
		exit 1
	fi
	PREVIOUS="$(git rev-parse --short HEAD)"
	git checkout --quiet --detach "$REF"
	CURRENT="$(git rev-parse --short HEAD)"
	echo "${PREVIOUS} -> ${CURRENT}: $(git log -1 --format=%s)"

	step "Installing packages (npm ci)"
	npm ci --no-audit --no-fund

	step "Building"
	npm run build

	step "Database: prisma generate + migrate deploy"
	# Migrations run before the restart, so they must stay compatible with the running version
	# (add columns/tables first, remove old ones in a later deploy).
	npm run setup

	step "Starting / restarting PM2 process '${APP_NAME}'"
	if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
		pm2 restart ecosystem.config.cjs --only "$APP_NAME" --update-env
	else
		pm2 start ecosystem.config.cjs --only "$APP_NAME"
	fi
	pm2 save

	step "Waiting for ${HEALTH_URL}"
	for i in $(seq 1 30); do
		if [[ "$(curl -s -o /dev/null -w '%{http_code}' "$HEALTH_URL" || true)" == "200" ]]; then
			echo "healthy after ${i}s — deployed ${CURRENT} in ${APP_DIR}"
			exit 0
		fi
		sleep 1
	done
	echo "Not healthy after 30 s. Last log lines:" >&2
	pm2 logs "$APP_NAME" --lines 40 --nostream >&2 || true
	echo "To go back: bash deploy/deploy.sh ${PREVIOUS}   (only if no migration ran in between)" >&2
	exit 1
}

main "$@"
exit $?
