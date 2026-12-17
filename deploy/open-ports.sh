#!/usr/bin/env bash
# P9.2 — open TCP 80 and 443 in the VM's own firewall (Ubuntu on OCI).
#
#   sudo bash deploy/open-ports.sh
#
# OCI's Ubuntu images ship iptables rules (saved in /etc/iptables/rules.v4) that end the INPUT
# chain with a REJECT. New ACCEPT rules must go BEFORE that REJECT, or they never match.
# This is only half of P9.2: the subnet's security list in the OCI console must allow 80/443 too.
# Safe to run again: existing rules are not added twice.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "Run with sudo." >&2; exit 1; fi

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
	echo "ufw is active on this VM; OCI images normally use plain iptables. Open the ports with ufw instead:" >&2
	echo "  sudo ufw allow 80/tcp && sudo ufw allow 443/tcp" >&2
	exit 1
fi

command -v netfilter-persistent >/dev/null || apt-get install -y -q iptables-persistent

for port in 80 443; do
	rule=(-p tcp -m state --state NEW -m tcp --dport "$port" -j ACCEPT)
	if iptables -C INPUT "${rule[@]}" 2>/dev/null; then
		echo "port $port: already open"
		continue
	fi
	# Line number of the first REJECT in INPUT; insert above it (or append if there is none).
	reject_line="$(iptables -L INPUT --line-numbers -n | awk '$2 == "REJECT" { print $1; exit }')"
	if [[ -n "$reject_line" ]]; then
		iptables -I INPUT "$reject_line" "${rule[@]}"
	else
		iptables -A INPUT "${rule[@]}"
	fi
	echo "port $port: opened"
done

netfilter-persistent save
echo
iptables -L INPUT --line-numbers -n
cat <<'NEXT'

Check from your own PC (not from the VM):  curl -I http://<domain>/
  - connection timed out  → the OCI security list still blocks the port
  - 502 Bad Gateway       → ports open, Nginx answers; the app isn't running yet (P9.3)
NEXT
