# DeadStock app – getting started

This is Shopify's official React Router app template with a first feature added:
a **Dead stock** page that lists in-stock products with no sales in the last 30/45/60 days,
sorted by the value tied up in them.

## Run it on your dev store

1. Install Node.js 22.12 or newer, and have MySQL 8 running.
2. Set `DATABASE_URL` in `.env` (e.g. `mysql://root:PASSWORD@localhost:3306/deadstock`).
   Prisma creates the database if it doesn't exist.
   Also set `CRON_SECRET` (at least 32 random characters) for the daily scan, e.g.
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
3. In this folder run:
   ```
   npm install
   npx prisma migrate deploy
   npm run dev
   ```
4. The Shopify CLI opens your browser to sign in to your Partner account.
   - When it asks, choose **create a new app** and give it a name (e.g. "DeadStock").
   - Pick your development store.
5. Press **P** in the terminal to open the app, approve the permissions,
   then click **Dead stock** in the app's left menu.

## Seeing results on a fresh dev store

On a new dev store every product is newer than 60 days, so the page skips them by default.
Click **Include new products (for testing)** to see them. To test sales, place a few test orders
for some products (Settings → Payments → enable the Bogus Gateway) – those products will drop off the list.

## Daily scan (scheduled job)

Once a day every installed shop that finished onboarding is scanned for dead stock
(`app/jobs/dailyScan.server.ts`). It is started by OS cron calling a protected route, not by a
timer inside the app, so it runs once even with several app processes and never while you develop.

On the server (crontab of the app user, server time):
```
# 05:15 every day
15 5 * * * curl -fsS -X POST -H "Authorization: Bearer <CRON_SECRET>" http://127.0.0.1:3000/internal/jobs/daily-scan >> /var/log/deadstock-cron.log 2>&1
```
- `202` = started (per-shop results in the app log, lines start with `[daily-scan]`),
  `409` = already running, `401` = wrong secret, `503` = `CRON_SECRET` not set.
- Add `?wait=1` to wait and get the results as JSON (handy for testing locally with the port
  shown as `Local:` in `npm run dev`).
- Only call it via `127.0.0.1`; also block `/internal/` in Nginx so it isn't reachable from outside.

## Automatic clearance rule

Settings → **Automatic clearance**: "X% off once a variant has been dead stock for Y days". Off by
default; turning it on or changing it requires ticking **I approve automatic price changes**.
It runs inside the daily scan (`app/lib/autoRule.server.ts`), at most 250 variants per day, with the same
cost/margin floor and revert as a manual clearance. Runs show up in Clearance history with an
**Automatic** badge, and the log has `[daily-scan] <shop>: auto rule ...` lines.
It needs daily scans with variant IDs (from P4.3 on), so it can only act once the scans go back Y days.

## Weekly email digest

After a shop's daily scan, a summary email is sent if the merchant left **Send a weekly summary**
on and a week has passed since the last one (`app/lib/digest.server.ts`). It goes to the
**Send to** address in Settings, or the store owner's email if that is empty. Contents: new dead
variants since last week, value tied up, cash recovered, with links back into the app.

Set in `.env` on the server (any SMTP provider: Resend, Postmark, Amazon SES, Brevo…):
```
SMTP_URL=smtps://USER:PASSWORD@smtp.example.com:465
EMAIL_FROM="Dead Stock Clearance <reports@yourdomain.com>"
```
- Use a domain you control for `EMAIL_FROM` and add the provider's SPF/DKIM records, or the
  emails land in spam.
- Without `SMTP_URL` in development, emails are **not sent**; they are saved to `.emails/`
  (an `.html` to open in a browser and an `.eml`). In production a missing `SMTP_URL` is logged
  as a failed digest and retried at the next daily scan.
- The app log shows one line per shop: `[daily-scan] <shop>: digest sent | skipped (...) | FAILED ...`.
- Links in the email use `SHOPIFY_API_KEY` (or `SHOPIFY_APP_HANDLE` if set) to open the app in the admin.

## What was changed from the template

- `app/lib/deadStock.server.ts` – detection logic (orders + product variants via the GraphQL Admin API)
- `app/routes/app.dead-stock.tsx` – the Dead stock page (Polaris web components)
- `app/routes/app.tsx` – menu link; the template's "Additional page" was removed
- `shopify.app.toml` – scopes now `write_products,read_orders,read_inventory`

## Limits of this first version

- `read_orders` only gives the last 60 days of orders. 90/120-day windows need the
  `read_all_orders` scope, which Shopify has to approve.
- It scans up to 2,000 orders and 5,000 variants per page load. Bigger stores should move to
  Bulk Operations.
- Value is price × quantity (retail value), not cost.

## Support email and privacy policy (P7.3)

- `SUPPORT_EMAIL=support@yourdomain.com` in `.env` on the server. Shown on the Help page and the
  privacy policy. Development falls back to `support@example.com`; production refuses to start those
  pages without it.
- The privacy policy is public at `<SHOPIFY_APP_URL>/privacy` (`app/routes/privacy/route.tsx`). Put
  that URL in the App Store listing. Its retention numbers come from `app/lib/support.server.ts`;
  change `LAST_UPDATED` in the route when the text changes.
- The policy promises database backups are overwritten within 30 days (`DATA_RETENTION.backupDays`);
  the backup job (P9.4) must keep to that.
