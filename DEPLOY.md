# Deploying to OCI (Phase 9)

Target: one Oracle Cloud Always Free **Ampere A1** VM (arm64), **Ubuntu 24.04**, running Node + PM2
behind Nginx with a Let's Encrypt certificate and MariaDB on localhost.
Laravel comparison: Nginx + PHP-FPM + Supervisor becomes Nginx + Node + PM2; `php artisan migrate --force`
becomes `npm run setup` (`prisma migrate deploy`).

Files used here:

| File | What it is |
|---|---|
| `deploy/provision.sh` | One-time server setup (P9.1), safe to re-run |
| `deploy/open-ports.sh` | Opens 80/443 in the VM firewall (P9.2), safe to re-run |
| `deploy/setup-app.sh` | First deploy, PM2 start on reboot, daily cron (P9.3), safe to re-run |
| `deploy/deploy.sh` | Every deploy/update: env check, `npm ci`, build, migrate, restart, health wait |
| `deploy/check-env.mjs` | Checks `.env` without printing values |
| `deploy/cron-daily-scan.sh` | Called by cron; starts the daily scan |
| `deploy/nginx/deadstock.conf` | Nginx site template (proxy to 127.0.0.1:3000, `/internal/` blocked) |
| `ecosystem.config.cjs` | PM2 process file: one process, fork mode |
| `deploy/env.production.example` | List of production env vars |

## Before you start
- A VM: Ubuntu 24.04 (Canonical image, not Oracle Linux), shape VM.Standard.A1.Flex, e.g. 2 OCPU / 12 GB.
  Give it a **reserved public IP** so it survives a stop/start (bulk queries allowlist it, P9.4).
- A domain (or subdomain) with an **A record** pointing to that IP, e.g. `app.example.com`.
- Your SSH key added when creating the VM. Log in: `ssh ubuntu@<ip>`.

## P9.1 — Install the stack
```bash
git clone https://github.com/<you>/deadstock-app.git /tmp/deadstock-setup   # private repo: use a deploy key or a token
cd /tmp/deadstock-setup
sudo bash deploy/provision.sh app.example.com
```
It installs Node 24 LTS, PM2, Nginx, Certbot and MariaDB, creates the `deadstock` user, `/srv/deadstock`,
the database with its own user (the `DATABASE_URL` is saved in `/root/deadstock-db.txt`, readable by root only),
and an HTTP Nginx site. MariaDB listens on 127.0.0.1 only.

Check:
```bash
node -v                      # v24.x
sudo ss -tlnp | grep -E ':3306|:80 '   # 3306 on 127.0.0.1 only, 80 on 0.0.0.0
curl -sI http://127.0.0.1/ -H 'Host: app.example.com'   # 502 is expected until the app runs (P9.3)
```

To look at the data from your PC, use an SSH tunnel (no phpMyAdmin on the server):
`ssh -L 3307:127.0.0.1:3306 ubuntu@<ip>` and point DBeaver/HeidiSQL at `127.0.0.1:3307`.

## P9.2 — Open ports 80/443 (both places)
Traffic has to pass two firewalls; opening only one is the classic OCI mistake (requests just time out).

1. **OCI security list** (cloud firewall, in the console):
   Networking → Virtual cloud networks → your VCN → the VM's subnet → its security list → *Add ingress rules*:

   | Source CIDR | IP protocol | Destination port |
   |---|---|---|
   | `0.0.0.0/0` | TCP | 80 |
   | `0.0.0.0/0` | TCP | 443 |

   Leave the existing SSH rule (22). Don't add 3000 or 3306: the app and the DB are reached only on the VM.
2. **VM firewall** (iptables on the VM): `sudo bash deploy/open-ports.sh`.
   It inserts the two ACCEPT rules *above* the image's final REJECT rule and saves them so they survive a reboot.
3. Check from your PC: `curl -I http://app.example.com/`
   - times out → step 1 or 2 is missing
   - `502 Bad Gateway` → both open, Nginx answers; the app isn't running yet (P9.3)
4. HTTPS certificate (needs port 80 reachable): `sudo certbot --nginx -d app.example.com --redirect`.
   Certbot asks for an email and for you to accept Let's Encrypt's terms. Renewal is automatic:
   `systemctl list-timers | grep certbot`; test it with `sudo certbot renew --dry-run`.
   Then `curl -I https://app.example.com/` should answer over HTTPS (still 502 until P9.3).

## P9.3 — Deploy the code and start it
**1. Read access to the private repo** (once). As the app user, make a key and add it to GitHub as a
read-only *deploy key* (repo → Settings → Deploy keys; leave "Allow write access" off):
```bash
sudo -u deadstock -H ssh-keygen -t ed25519 -N "" -f /home/deadstock/.ssh/id_ed25519 -C "deadstock@server"
sudo -u deadstock -H cat /home/deadstock/.ssh/id_ed25519.pub     # paste this into GitHub
sudo -u deadstock -H ssh -T git@github.com                         # answer "yes" once; "successfully authenticated"
sudo -u deadstock -H git clone git@github.com:<you>/deadstock-app.git /srv/deadstock
```

**2. `.env`** — `sudo -u deadstock -H cp /srv/deadstock/deploy/env.production.example /srv/deadstock/.env`,
then fill it in (`sudo -u deadstock -H nano /srv/deadstock/.env`):
- `DATABASE_URL`: from `sudo cat /root/deadstock-db.txt`
- `SHOPIFY_*`: the **production** app's key/secret (P9.4 creates it); `SHOPIFY_APP_URL=https://<domain>`
- `CRON_SECRET`: `openssl rand -hex 32`
- `SMTP_URL`, `EMAIL_FROM`, `SUPPORT_EMAIL`: real values (production refuses to send without them)

Check it without printing values: `cd /srv/deadstock && sudo -u deadstock node deploy/check-env.mjs`.

**3. First deploy + start on reboot + daily cron:** `sudo bash /srv/deadstock/deploy/setup-app.sh`.
It runs `deploy.sh` (below), registers PM2 with systemd (`pm2-deadstock`) and installs the cron line
`15 5 * * * /bin/bash /srv/deadstock/deploy/cron-daily-scan.sh` (05:15 UTC). The cron script reads `CRON_SECRET`
from `.env`, so the secret is not in the crontab; its log is `/var/log/deadstock-cron.log`.

**Every later update:**
```bash
sudo -u deadstock -H bash -c 'cd /srv/deadstock && bash deploy/deploy.sh'            # latest main
sudo -u deadstock -H bash -c 'cd /srv/deadstock && bash deploy/deploy.sh <tag|sha>'  # a specific version
```
`deploy.sh`: check `.env` → fetch and check out (refuses if tracked files were edited on the server) →
`npm ci` → build → `prisma migrate deploy` → restart PM2 → wait until `/healthz` answers 200.
The app is down for about two seconds during the restart; scans in progress restart on the next page load.
Migrations run *before* the restart, so keep them backward compatible (add first, remove in a later release).

**Checks**
```bash
curl -s http://127.0.0.1:3000/healthz             # ok  (503 = database unreachable)
sudo -u deadstock pm2 status                       # deadstock: online, fork, 1 instance
sudo -u deadstock pm2 logs deadstock --lines 50    # app log ([daily-scan], [healthz] lines)
sudo -u deadstock bash /srv/deadstock/deploy/cron-daily-scan.sh   # daily-scan HTTP 202 (starts a real scan)
sudo reboot   # then healthz and pm2 status again: the app must come back by itself
```

## P9.4 / P9.5
_To be written: `shopify app deploy` with the production URL, bulk-query IP allowlist, backups, uptime check._
