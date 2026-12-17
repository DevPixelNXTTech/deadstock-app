#!/usr/bin/env bash
# P10.3 — print the launch metrics (false flags, conversion, churn, cash recovered).
# Run on the server as the app user:  /srv/deadstock/deploy/metrics.sh [--json] [--months N]
# Reads CRON_SECRET from .env (never printed) and asks the running app on 127.0.0.1.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

query="format=text"
months=12
while [[ $# -gt 0 ]]; do
	case "$1" in
		--json) query="format=json"; shift ;;
		--months) months="${2:?--months needs a number}"; shift 2 ;;
		*) echo "usage: $0 [--json] [--months N]" >&2; exit 2 ;;
	esac
done
[[ "$months" =~ ^[0-9]+$ ]] || { echo "--months must be a number" >&2; exit 2; }

secret="$(node -e 'const {parseEnv}=require("node:util");const fs=require("node:fs");process.stdout.write(parseEnv(fs.readFileSync(".env","utf8")).CRON_SECRET??"")')"
curl -sS --fail-with-body -X POST \
	-H "Authorization: Bearer ${secret}" \
	"http://127.0.0.1:3000/internal/jobs/metrics?${query}&months=${months}"
