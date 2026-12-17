# Deploying to OCI (Phase 9)

Target: one Oracle Cloud Always Free **Ampere A1** VM (arm64), **Ubuntu 24.04**, running Node + PM2
behind Nginx with a Let's Encrypt certificate and MariaDB on localhost.
Laravel comparison: Nginx + PHP-FPM + Supervisor becomes Nginx + Node + PM2; `php artisan migrate --force`
becomes `npm run setup` (`prisma migrate deploy`).

Files used here:

| File | What it is |
|---|---|
| `deploy/provision.sh` | One-time server setup (P9.1), safe to re-run |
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
1. OCI console → VCN → the subnet's security list → add ingress rules TCP 80 and 443 from `0.0.0.0/0`.
2. On the VM (Ubuntu images on OCI use iptables rules, not ufw):
   ```bash
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```
3. Certificate: `sudo certbot --nginx -d app.example.com --redirect` (renewal is automatic: `systemctl list-timers | grep certbot`).

## P9.3 — Deploy the code and start it
_To be written in P9.3: clone into `/srv/deadstock` as `deadstock`, `.env` from
`deploy/env.production.example`, `npm ci`, `npm run build`, `npm run setup`,
`pm2 start ecosystem.config.cjs`, `pm2 save`, `pm2 startup`, the daily-scan cron line (see GETTING_STARTED.md)._

## P9.4 / P9.5
_To be written: `shopify app deploy` with the production URL, bulk-query IP allowlist, backups, uptime check._
