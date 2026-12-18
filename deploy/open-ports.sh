#!/usr/bin/env bash
# P9.2 — open TCP 80 and 443 in the VM's own firewall. Works on both hosts:
#
#   sudo bash deploy/open-ports.sh
#
# - OCI: its Ubuntu images ship iptables rules (saved in /etc/iptables/rules.v4) that end the INPUT
#   chain with a REJECT. New ACCEPT rules must go BEFORE that REJECT, or they never match.
# - Hostinger and other plain Ubuntu servers: no firewall on the VM, so this turns on ufw and allows
#   only SSH, 80 and 443 (SSH first, or the server locks you out).
# The host's own firewall (OCI security list / Hostinger panel) is separate: see DEPLOY.md P9.2.
# Safe to run again: existing rules are not added twice.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "Run with sudo." >&2; exit 1; fi

open_with_iptables() {
	command -v netfilter-persistent >/dev/null || apt-get install -y -q iptables-persistent
	local port rule reject_line
	for port in 80 443; do
		rule=(-p tcp -m state --state NEW -m tcp --dport "$port" -j ACCEPT)
		if iptables -C INPUT "${rule[@]}" 2>/dev/null; then
			echo "port $port: already open"
			continue
		fi
		# Line number of the first REJECT in INPUT; insert above it.
		reject_line="$(iptables -L INPUT --line-numbers -n | awk '$2 == "REJECT" && !n { n = $1 } END { print n }')"
		iptables -I INPUT "$reject_line" "${rule[@]}"
		echo "port $port: opened"
	done
	netfilter-persistent save
	echo
	iptables -L INPUT --line-numbers -n
}

open_with_ufw() {
	command -v ufw >/dev/null || apt-get install -y -q ufw
	# Allow the port(s) sshd really uses before enabling anything.
	local ssh_ports port
	mkdir -p /run/sshd
	ssh_ports="$(sshd -T | awk '$1 == "port" { print $2 }')"
	[[ -n "$ssh_ports" ]] || { echo "Could not read the SSH port; firewall not changed." >&2; exit 1; }
	for port in $ssh_ports 80 443; do ufw allow "${port}/tcp"; done
	ufw --force enable
	echo
	ufw status verbose
}

ufw_status="$(ufw status 2>/dev/null || true)"
input_rules="$(iptables -S INPUT)"
if grep -q "Status: active" <<<"$ufw_status"; then
	open_with_ufw
elif grep -q -- "-j REJECT" <<<"$input_rules"; then
	open_with_iptables
else
	open_with_ufw
fi

cat <<'NEXT'

Check from your own PC (not from the VM):  curl -I http://<domain>/
  - connection timed out  → the host's firewall (OCI security list / Hostinger panel) still blocks the port
  - 502 Bad Gateway       → ports open, Nginx answers; the app isn't running yet (P9.3)
NEXT
