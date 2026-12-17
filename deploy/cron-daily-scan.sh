#!/usr/bin/env bash
# P9.3 — called by the app user's crontab once a day (installed by setup-app.sh).
# Reads CRON_SECRET from .env so the secret is not written into the crontab itself.
# Starts the daily scan + weekly digests (P4.1, P4.3); the results go to the PM2 log.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

secret="$(node -e 'const {parseEnv}=require("node:util");const fs=require("node:fs");process.stdout.write(parseEnv(fs.readFileSync(".env","utf8")).CRON_SECRET??"")')"
code="$(curl -sS -o /dev/null -w '%{http_code}' -X POST \
	-H "Authorization: Bearer ${secret}" \
	http://127.0.0.1:3000/internal/jobs/daily-scan || true)"   # 000 = app not reachable

# 202 started, 409 already running (both fine); anything else is logged as a failure.
echo "$(date -u +%FT%TZ) daily-scan HTTP ${code}"
[[ "$code" == "202" || "$code" == "409" ]]
