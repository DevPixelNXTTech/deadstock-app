# Deploying the app (Phase 9)

Target: one **Ubuntu 24.04** server running Node + PM2 behind Nginx with a Let's Encrypt certificate
and MariaDB on localhost. The steps work on both candidates; where they differ, the text says which:

- **OCI**: Oracle Cloud Always Free Ampere A1 VM (arm64)
- **Hostinger**: KVM VPS (x86-64), plain Ubuntu 24.04 without a control panel

Laravel comparison: Nginx + PHP-FPM + Supervisor becomes Nginx + Node + PM2; `php artisan migrate --force`
becomes `npm run setup` (`prisma migrate deploy`).

Files used here:

| File | What it is |
|---|---|
| `deploy/prepare-vps.sh` | Hostinger only: creates the `ubuntu` sudo user, then turns off password logins (P9.1) |
| `deploy/provision.sh` | One-time server setup (P9.1), safe to re-run |
| `deploy/open-ports.sh` | Opens 80/443 in the VM firewall (P9.2), safe to re-run |
| `deploy/setup-app.sh` | First deploy, PM2 start on reboot, daily cron (P9.3), safe to re-run |
| `deploy/deploy.sh` | Every deploy/update: env check, `npm ci`, build, migrate, restart, health wait |
| `deploy/check-env.mjs` | Checks `.env` without printing values |
| `deploy/cron-daily-scan.sh` | Called by cron; starts the daily scan |
| `deploy/make-production-toml.mjs` | Builds `shopify.app.production.toml` from `shopify.app.toml` (P9.4) |
| `deploy/backup-db.sh` | Daily encrypted DB backup to OCI Object Storage (P9.4) |
| `deploy/setup-backups.sh` | One-time: age, backup config, root cron (P9.4) |
| `deploy/logrotate/deadstock` | Rotation for the cron and backup logs (P9.5) |
| `deploy/nginx/deadstock.conf` | Nginx site template (proxy to 127.0.0.1:3000, `/internal/` blocked) |
| `ecosystem.config.cjs` | PM2 process file: one process, fork mode |
| `deploy/env.production.example` | List of production env vars |

## More apps on the same VM (later)

The VM, VCN and SSH key are shared, so they get company names (`pxlnxt-apps`). Everything else is per app:

| Per app | This app | Next app (example) |
|---|---|---|
| Git repo, Shopify production app | `deadstock-app` | its own |
| Host name (A record to the same IP) | `deadstock.pxlnxt-apps.com` | `<slug>.pxlnxt-apps.com` |
| Linux user, folder, PM2 process | `deadstock`, `/srv/deadstock` | `<slug>`, `/srv/<slug>` |
| Local port | 3000 | 3001, 3002, … |
| Database and DB user | `deadstock` | `<slug>` |
| `.env` with its own `CRON_SECRET` | `/srv/deadstock/.env` | `/srv/<slug>/.env` |
| Certificate, backup file/config, uptime checks | own | own |

The scripts in `deploy/` are written for `deadstock`. For a second app, copy `deploy/` and
`ecosystem.config.cjs` into its repo and replace the slug **and port 3000**. Also:

- `setup-backups.sh` skips its cron line if root's crontab already mentions `deploy/backup-db.sh` (any app):
  make that check match the app's full path, and use another time than 03:30 and 05:15 UTC.
- Ports 80/443 are already open (P9.2); only DNS, the Nginx site and the certificate are new.
- Memory: each app may use up to 700 MB (PM2 limit), plus MariaDB and the build during a deploy. Check `free -h`
  before adding one. If the VM goes down, all apps on it go down.

## Before you start
- A server:
  - **OCI**: Ubuntu 24.04 (Canonical image, not Oracle Linux), shape VM.Standard.A1.Flex, e.g. 2 OCPU / 12 GB.
    Give it a **reserved public IP** so it survives a stop/start (bulk queries allowlist it, P9.4).
  - **Hostinger**: KVM 2 (2 vCPU / 8 GB), *Plain OS* → Ubuntu 24.04, no panel, no Docker template. Add your SSH
    public key during setup (or later: VPS → Manage → Settings → SSH keys; Ed25519 works, RSA doesn't).
- DNS (Hostinger, domain `pxlnxt-apps.com`): an **A record** named `deadstock` pointing to that IP, so the app is at `deadstock.pxlnxt-apps.com`.
- Your SSH key added when creating the server. Log in: `ssh -i ~/.ssh/pxlnxt_oci ubuntu@<ip>` (Hostinger: after P9.1 A).
- The privacy page (`app/routes/privacy/route.tsx`, *Service providers*) names Oracle as the host of the server and
  database. **On Hostinger, change it before the first deploy**: Hostinger hosts the server and database (and its
  automatic server backups), Oracle only stores the encrypted backups.

## P9.1 — Install the stack

### A. Hostinger only: make the login match
A new Hostinger VPS logs in as `root`. On your PC, in the project folder:
```bash
scp -i ~/.ssh/pxlnxt_oci deploy/prepare-vps.sh root@<ip>:/root/
ssh -i ~/.ssh/pxlnxt_oci root@<ip>
bash /root/prepare-vps.sh
```
It creates the user `ubuntu` with your key and sudo rights, sets the time zone to UTC and turns on automatic
security updates. Keep that window open; in a **new** one check the new login, then switch off password logins:
```bash
ssh -i ~/.ssh/pxlnxt_oci ubuntu@<ip>
sudo bash /root/prepare-vps.sh --lock-ssh
```
From now on use `ubuntu`. Root can still log in with a key, because Hostinger's *Web console* appears to
work that way; that console is your way back in if SSH ever fails.

### B. Both hosts
Copy the scripts from your PC (project folder), then run the setup on the server:
```bash
scp -i ~/.ssh/pxlnxt_oci -r deploy ubuntu@<ip>:deploy     # on your PC
sudo bash ~/deploy/provision.sh deadstock.pxlnxt-apps.com   # on the server
```
It installs Node 24 LTS, PM2, Nginx, Certbot and MariaDB, creates the `deadstock` user, `/srv/deadstock`,
the database with its own user (the `DATABASE_URL` is saved in `/root/deadstock-db.txt`, readable by root only),
and an HTTP Nginx site. MariaDB listens on 127.0.0.1 only.

Check:
```bash
node -v                      # v24.x
sudo ss -tlnp | grep -E ':3306|:80 '   # 3306 on 127.0.0.1 only, 80 on 0.0.0.0
curl -sI http://127.0.0.1/ -H 'Host: deadstock.pxlnxt-apps.com'   # 502 is expected until the app runs (P9.3)
```

To look at the data from your PC, use an SSH tunnel (no phpMyAdmin on the server):
`ssh -L 3307:127.0.0.1:3306 ubuntu@<ip>` and point DBeaver/HeidiSQL at `127.0.0.1:3307`.

## P9.2 — Open ports 80/443 (both places)
Traffic has to pass two firewalls; opening only one is the classic mistake (requests just time out).

1. The **host's firewall**. Either way allow SSH (22), 80 and 443, and nothing else: the app (3000) and the
   DB (3306) are reached only on the server.

   **Hostinger**: VPS → Manage → Security → Firewall. If no firewall is active there, leave it that way: the
   server's own firewall (step 2) is enough. If one is active it **drops everything it doesn't list**, so add
   *accept* rules for TCP 22, 80 and 443 from anywhere and click *Apply changes* (up to two minutes).

   **OCI** security list (in the console):
   Networking → Virtual cloud networks → your VCN → the VM's subnet → its security list → *Add ingress rules*:

   | Source CIDR | IP protocol | Destination port |
   |---|---|---|
   | `0.0.0.0/0` | TCP | 80 |
   | `0.0.0.0/0` | TCP | 443 |

   Leave the existing SSH rule (22).
2. The **server's firewall**: `sudo bash ~/deploy/open-ports.sh`. It picks the right method itself:
   - OCI image: inserts two iptables ACCEPT rules *above* the image's final REJECT rule and saves them.
   - Hostinger: turns on `ufw` with only SSH, 80 and 443 allowed.
3. Check from your PC: `curl -I http://deadstock.pxlnxt-apps.com/`
   - times out → step 1 or 2 is missing
   - `502 Bad Gateway` → both open, Nginx answers; the app isn't running yet (P9.3)
4. HTTPS certificate (needs port 80 reachable): `sudo certbot --nginx -d deadstock.pxlnxt-apps.com --redirect`.
   Certbot asks for an email and for you to accept Let's Encrypt's terms. Renewal is automatic:
   `systemctl list-timers | grep certbot`; test it with `sudo certbot renew --dry-run`.
   Then `curl -I https://deadstock.pxlnxt-apps.com/` should answer over HTTPS (still 502 until P9.3).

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
- `SHOPIFY_*`: the **production** app's key/secret (P9.4 creates it); `SHOPIFY_APP_URL=https://deadstock.pxlnxt-apps.com`
- `CRON_SECRET`: `openssl rand -hex 32`
- `SMTP_URL`, `EMAIL_FROM`, `SUPPORT_EMAIL`: real values (production refuses to send without them).
  On Hostinger, email is limited to 5 messages a minute per VPS; whether that also counts mail sent through an
  outside SMTP provider isn't documented. Ask their support before many shops turn on the weekly email.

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

## P9.4 — Production app, bulk queries, backups

### A. The production Shopify app (separate from "clearance - local")
1. On your PC, in the project folder: `shopify app config link` → **Create a new app** → name it →
   when asked for the config name, enter `production`. Note the new app's **Client ID**.
2. Overwrite that file with the generated one (same scopes, webhooks and events as `shopify.app.toml`):
   `node deploy/make-production-toml.mjs --client-id <Client ID> --domain deadstock.pxlnxt-apps.com`, then commit it.
   Never edit `shopify.app.production.toml` by hand: change `shopify.app.toml` and run the command again.
3. `npm run deploy:shopify` — refuses if the production file is stale, then runs
   `shopify app deploy --config production` (creates a version and releases it to the production app).
4. Dashboard → the production app → **Distribution: Public (App Store)**. This choice is permanent.
5. Put the production Client ID and secret in the server's `.env` (`SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`)
   and run `deploy.sh` again.
6. Smoke test: install the production app on a development store (it shows up under *Test your app*),
   open it, run a scan, apply and revert one clearance.

The dev app stays as it is: `npm run dev` keeps using `shopify.app.toml` (dev store, tunnel or localhost).

### B. Bulk queries for the production app (P8.1)
Dev Dashboard → the **production** app → enable bulk queries. It needs an IP allowlist: add the server's
public IP (OCI: the reserved one; on the server `curl -4 https://checkip.amazonaws.com` shows the
address Shopify sees). Shopify turns bulk queries off after 60 days unused; the app then falls back to
paged reads (slower, capped at 5,000 variants) and works on.

### C. Daily backups (encrypted, off the server)
What it does (`deploy/backup-db.sh`, 03:30 UTC): `mariadb-dump` (InnoDB snapshot, no locks) → gzip →
encrypt with **age** to your public key → keep 7 days on the server → upload to a private bucket in
your free OCI account (also when the app runs on Hostinger: a copy at another company survives losing the server).
The server can only encrypt; the private key never goes on it. The dump holds shop access tokens,
so treat the key like a password.

1. **Key, on your PC** (once): install age (`winget install FiloSottile.age`), then
   `age-keygen -o deadstock-backup-key.txt`. Store that file in your password manager; it prints the
   public key (`age1…`) needed below. Lose the private key and the backups can't be read.
2. **Bucket** (OCI console → Storage → Buckets): create `deadstock-backups`, Standard tier, private.
   Add a **lifecycle rule**: *Delete*, objects older than **29 days**, prefix `daily/` (the privacy
   policy promises backups are gone within 30 days). Lifecycle needs this policy once per region:
   `Allow service objectstorage-<region> to manage object-family in compartment <compartment>`
3. **Let the server write, but nothing more.** Do a *or* b.

   **a. Hostinger (or any other host): a write-only upload link**
   - The bucket → *Policies* → *Retention rules* → *Create rule*: time-bound, **14 days**, lock **off**. Nobody can then
     overwrite or delete a backup younger than that, not even with the link. (Needs bucket versioning off.)
   - The bucket → *Management* → *Pre-authenticated requests* → *Create*: target *Objects with prefix* `daily/`,
     access **Permit object writes**, object listing off, expiration **one year** from now.
   - Copy the URL: it is **shown only once** and is a secret (password manager). It can't read, list or delete.
   - Put a reminder in your calendar two weeks before it expires: it can't be extended. Make a new link and run the
     command in step 4 again. (If you forget, uploads fail and the backup heartbeat of P9.5 emails you.)
   - The link stops working if the OCI user who made it is deleted or loses access to the bucket.

   **b. OCI: the VM's own identity, no secret at all** (Identity → Domains → Default → Dynamic groups):
   group `deadstock-vm`, rule `instance.id = '<the VM's OCID>'`. Then a policy:
   ```
   Allow dynamic-group 'Default'/'deadstock-vm' to manage objects in compartment <compartment>
     where all {target.bucket.name='deadstock-backups', any {request.permission='OBJECT_CREATE', request.permission='OBJECT_INSPECT'}}
   ```
   Create and list only: the server cannot read or delete backups, so a break-in can't wipe them.
4. **On the server** (add the heartbeat URL of P9.5 as a last argument if you have it):
   - Hostinger: `sudo bash /srv/deadstock/deploy/setup-backups.sh age1… --upload-link`, then paste the link when asked
   - OCI: `sudo bash /srv/deadstock/deploy/setup-backups.sh age1… deadstock-backups`

   It installs age (on OCI also the OCI CLI), writes `/etc/deadstock-backup.conf`, runs a first backup and adds
   root's cron line. Log: `/var/log/deadstock-backup.log`.

**Hostinger's own backups** are a second safety net, not a replacement: it copies the whole server weekly and keeps
the last two weekly and two daily copies, so they stay within the 30 days of the privacy policy. They are *not*
encrypted at rest and contain the database, so turn on two-step login for the Hostinger account.

**Restore test on your PC** (do it once now, then every few months). Download an object from the
bucket in the console, then in Git Bash:
```bash
age -d -i deadstock-backup-key.txt deadstock-<stamp>.sql.gz.age | gunzip > restore.sql
/c/xampp/mysql/bin/mysql.exe -u root -e "CREATE DATABASE deadstock_restore CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
/c/xampp/mysql/bin/mysql.exe -u root deadstock_restore < restore.sql
/c/xampp/mysql/bin/mysql.exe -u root -e "SELECT COUNT(*) FROM deadstock_restore._prisma_migrations"
```
Then drop `deadstock_restore` and delete `restore.sql` (it holds the tokens, unencrypted).
The dump has no `CREATE DATABASE`, so it loads into any database name. Windows lowercases table names
(fine for reading); never move a dump made on Windows to the server (Prisma needs `Session`, not `session`).

**Disaster restore on the server**: `sudo -u deadstock pm2 stop deadstock`, copy the backup to the VM,
decrypt it on your PC first (the key must not go on the server) or pipe it through ssh, load it into an
empty `deadstock` database, run `deploy.sh` (applies any newer migrations), then `pm2 start`.

## P9.5 — Uptime, errors and logs

Three independent signals, so one failure can't hide another:

| Signal | Catches | Set up |
|---|---|---|
| Uptime check on `https://deadstock.pxlnxt-apps.com/healthz` | VM, Nginx, app or DB down; certificate expired | external monitor (1) |
| Error emails to `ALERT_EMAIL` | exceptions in pages, webhooks, scans, auto restore, digest | `.env` (2) |
| Heartbeats for the daily scan and the backup | cron not running, job silently stopped | external monitor (3) |

**1. Uptime monitor.** Any external HTTP monitor with a free tier works (e.g. UptimeRobot, Better Stack).
Check `https://deadstock.pxlnxt-apps.com/healthz` every 5 minutes, alert when the status isn't 200 or the body isn't `ok`.
Also enable its SSL-expiry alert (Certbot renews automatically; this catches a broken renewal).
It must run outside the server: a check from the server can't report that the server is down.

**2. Error emails.** Set `ALERT_EMAIL` in `.env` (required in production) and redeploy.
`reportError()` in `app/lib/alerts.server.ts` writes one `[error] <source> …` line to the PM2 log and
emails it: the same problem at most once an hour, at most 10 emails an hour, and the next email says
how many were held back. Sources: `request`/`render` (any loader/action/page error; redirects and 4xx
are not errors), `daily-scan`, `auto-rule`, `weekly-digest`, `uninstall-purge`, `auto-restore`,
`scan`, `unhandled-rejection`, `uncaught-exception` (logged, emailed, then the process exits and PM2
restarts it). Emails hold the message, shop domain, path and a short stack; never query strings
(session tokens), request bodies or customer data. They go out through the same SMTP as the digest.

**3. Heartbeats** (a "dead man's switch", e.g. healthchecks.io free tier). Create two checks:
- *daily scan*: period 1 day, grace 2 hours → put its URL in `.env` as `HEARTBEAT_DAILY_SCAN_URL`.
  The app pings it after each run, `…/fail` if any shop failed.
- *backup*: period 1 day, grace 2 hours → pass its URL as the 3rd argument of `setup-backups.sh`
  (or add `PING_URL=` to `/etc/deadstock-backup.conf`). The script pings on success, `…/fail` on failure.
If a ping doesn't arrive, the service emails you: that is how a stopped cron or a dead VM gets noticed.

**Logs**
```bash
sudo -u deadstock pm2 logs deadstock --lines 200          # app log (stdout + errors)
sudo -u deadstock pm2 logs deadstock --err --lines 100    # errors only
grep '\[error\]' /home/deadstock/.pm2/logs/deadstock-error.log | tail
tail -n 50 /var/log/deadstock-cron.log /var/log/deadstock-backup.log
sudo tail -n 50 /var/log/nginx/error.log
```
Rotation (installed by `setup-app.sh`): PM2 logs via `pm2-logrotate` (10 MB, 14 files, gzip);
`/var/log/deadstock-*.log` via `/etc/logrotate.d/deadstock` (weekly, 8 weeks). Nginx and syslog
rotate by Ubuntu's defaults.

**Test it once after setup**
- Error email: `cd /srv/deadstock && sudo -u deadstock bash -c 'curl -s -X POST -H "Authorization: Bearer $(node -p "require(\"node:util\").parseEnv(require(\"node:fs\").readFileSync(\".env\",\"utf8\")).CRON_SECRET")" http://127.0.0.1:3000/internal/jobs/test-alert'`
  → `"emailed":true` and a "Test alert" email arrives. No email? `pm2 logs deadstock --err` shows `alert email failed: …`.
- Uptime: `sudo -u deadstock pm2 stop deadstock` → the monitor alerts within ~10 minutes; then `pm2 start deadstock`.
- Heartbeats: both checks turn green after the next runs (05:15 and 03:30 UTC); `sudo bash /srv/deadstock/deploy/backup-db.sh` pings the backup check right away.

## Launch metrics (P10.3)

```bash
sudo -u deadstock /srv/deadstock/deploy/metrics.sh              # text report, last 12 months
sudo -u deadstock /srv/deadstock/deploy/metrics.sh --months 24
sudo -u deadstock /srv/deadstock/deploy/metrics.sh --json       # raw numbers
```

Shows installed shops (dev stores left out), false-flag rate, cash recovered per currency, and a
month table: installs, uninstalls, paying shops at month start, started/stopped paying, churn and
cohort conversion. The month figures come from anonymous counters (no shop names) that survive
shop/redact; they start counting from the first production install. Beta grants: `docs/BETA.md`.
