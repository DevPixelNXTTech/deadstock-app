#!/usr/bin/env bash
# P9.1 — only for a VPS that starts with a root login (Hostinger and most others; OCI doesn't need it).
#
#   step 1, as root:                      bash /root/prepare-vps.sh        (copied there with scp)
#   step 2, after logging in as ubuntu:   sudo bash /root/prepare-vps.sh --lock-ssh
#
# Step 1 creates the `ubuntu` sudo user with root's SSH keys, so every other command in DEPLOY.md is
# the same on both hosts, and sets UTC (the cron times are UTC). Step 2 turns off password logins.
# They are separate so you can't lock yourself out: step 2 only runs from the new user's login.
# Safe to run again.
set -euo pipefail

ADMIN_USER="ubuntu"
ROOT_KEYS="${ROOT_KEYS:-/root/.ssh/authorized_keys}"
SSHD_DIR="${SSHD_DIR:-/etc/ssh/sshd_config.d}"
SUDOERS_DIR="${SUDOERS_DIR:-/etc/sudoers.d}"

if [[ $EUID -ne 0 ]]; then echo "Run as root (or with sudo)." >&2; exit 1; fi
step() { printf '\n== %s\n' "$*"; }

lock_ssh() {
	if [[ "${SUDO_USER:-root}" != "$ADMIN_USER" ]]; then
		echo "Log in as ${ADMIN_USER} with your key first, then run this with sudo. That proves the key works." >&2
		exit 1
	fi
	step "SSH: keys only"
	# sshd uses the FIRST value it finds and reads this folder in name order: 00- wins over the
	# host's own files (cloud images often ship 50-cloud-init.conf with passwords on).
	# Root stays possible with a key: Hostinger's web console logs in that way (your way back in).
	local conf="${SSHD_DIR}/00-keys-only.conf" effective
	cat > "$conf" <<'CONF'
# Written by deploy/prepare-vps.sh
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
CONF
	mkdir -p /run/sshd
	effective="$(sshd -T || true)"
	if ! grep -qx "passwordauthentication no" <<<"$effective"; then
		rm -f "$conf"
		echo "sshd did not accept the new settings; removed them again, nothing changed." >&2
		exit 1
	fi
	systemctl reload-or-restart ssh
	echo "Password logins are off. Keep this window open and check a new login from your PC."
}

create_admin() {
	step "User ${ADMIN_USER} with root's SSH keys"
	# Only plain key lines, and not the temporary keys of Hostinger's web console.
	local keys home
	keys="$(grep -E '^(ssh-|ecdsa-|sk-)' "$ROOT_KEYS" 2>/dev/null | grep -v 'hostinger-managed-key' || true)"
	if [[ -z "$keys" ]]; then
		echo "No SSH key found in ${ROOT_KEYS}. Add your public key in the host's panel first." >&2
		exit 1
	fi
	id "$ADMIN_USER" >/dev/null 2>&1 || adduser --disabled-password --gecos "" "$ADMIN_USER"
	usermod -aG sudo "$ADMIN_USER"
	home="$(getent passwd "$ADMIN_USER" | cut -d: -f6)"
	install -d -o "$ADMIN_USER" -g "$ADMIN_USER" -m 700 "$home/.ssh"
	touch "$home/.ssh/authorized_keys"
	while IFS= read -r key; do
		grep -qxF "$key" "$home/.ssh/authorized_keys" || printf '%s\n' "$key" >> "$home/.ssh/authorized_keys"
	done <<<"$keys"
	chown "$ADMIN_USER:$ADMIN_USER" "$home/.ssh/authorized_keys"
	chmod 600 "$home/.ssh/authorized_keys"
	# The user has no password, so sudo can't ask for one (the same as on OCI's Ubuntu image).
	echo "${ADMIN_USER} ALL=(ALL) NOPASSWD:ALL" > "${SUDOERS_DIR}/90-${ADMIN_USER}"
	chmod 440 "${SUDOERS_DIR}/90-${ADMIN_USER}"
	visudo -cf "${SUDOERS_DIR}/90-${ADMIN_USER}"

	step "Time zone UTC, automatic security updates"
	timedatectl set-timezone UTC
	apt-get update -q
	apt-get install -y -q unattended-upgrades

	cat <<NEXT

Done. Keep this window open and, in a NEW window on your PC, check:
  ssh -i ~/.ssh/<your key> ${ADMIN_USER}@<ip>
Works? Then, in that new window:  sudo bash $(realpath "$0") --lock-ssh
NEXT
}

case "${1:-}" in
	"") create_admin ;;
	--lock-ssh) lock_ssh ;;
	*) echo "usage: $0 [--lock-ssh]" >&2; exit 2 ;;
esac
