# Dead Stock Clearance App: Build Plan

> **App name not final.** Dev app is named "clearance - local" in the Partner Dashboard.
> Candidates: Idlo (front-runner), Stalo, Clearo. Keep the name in one config constant (`APP_NAME`).

> Single source of truth for what we build, in what order, and how we know it's done.
> Tick boxes as work is finished. Add every decision to the Decision log at the bottom.

---

## 1. Product in one paragraph

The app finds products that have stopped selling, shows the merchant how much money is tied up in them,
and clears them with merchant-approved markdowns that never go below cost — then restores the original
price automatically once an item sells again. We compete on **accuracy** (fewer false "dead" flags),
**safety** (cost floor, full revert) and **proof** (cash recovered), not on feature count.

### Not in scope (for v1)
- Bundles / cart add-on offers
- Multi-channel (Amazon, eBay) sync
- AI listing rewrites
- Purchase orders / reordering (Stocky-replacement territory)

---

## 2. Status overview

| Phase | Name | Status |
|---|---|---|
| 0 | Foundation | ✅ Done |
| 1 | Clearance action | ✅ Done |
| 2 | Auto price restore | ✅ Done |
| 3 | Settings | ✅ Done |
| 4 | Scheduled scans + weekly digest | ✅ Done |
| 5 | Smarter detection (differentiator) | ✅ Done, except P5.2 (waits for `read_all_orders` approval) |
| 6 | Billing & plans | ✅ Done |
| 7 | Compliance & uninstall cleanup | ✅ Done |
| 8 | Large stores (Bulk Operations) | ✅ Done |
| 9 | Deploy to OCI | ⬜ Next |
| 10 | Beta & App Store launch | ⬜ |

Rough effort: phases 1–3 ≈ 2–3 weeks, 4–8 ≈ 3–4 weeks, 9–10 ≈ 1–2 weeks (part-time pace varies).

---

## 3. Architecture & conventions

- **Framework:** Shopify React Router template (TypeScript), Polaris web components, App Bridge.
- **API:** Shopify GraphQL Admin API only (no REST). Version pinned in `shopify.app.toml`.
- **DB:** Prisma ORM + MariaDB/MySQL (same engine and version locally and on the server).
- **Folders:**
  - `app/lib/*.server.ts` – business logic (detection, clearance, restore). No UI code here.
  - `app/routes/app.*.tsx` – admin pages (loader = read, action = write).
  - `app/routes/webhooks.*.tsx` – webhook handlers.
  - `app/jobs/*.server.ts` – scheduled jobs (Phase 4+).
- **Rules that never change:**
  1. Never set a price below the variant's unit cost. No cost set → skip and report, never guess.
  2. Every price change is recorded first, applied second, and can be reverted exactly.
  3. Nothing is changed in a store without explicit merchant approval on first use.
  4. Keep each GraphQL request under 1,000 cost points; paginate.
  5. `npm run typecheck` passes before a task is marked done.
- **Git:** one commit per finished task; message = task ID (e.g. `P1.3 apply clearance action`).

---

## 4. Data model (target, built up phase by phase)

```prisma
// Phase 0 (template) – Session model stays as generated.

// Phase 1
model ClearanceAction {
  id          String          @id @default(cuid())
  shop        String
  discountPct Int
  status      String          // APPLIED | PARTIALLY_REVERTED | REVERTED
  source      String          @default("MANUAL") // MANUAL | RULE (Phase 4)
  createdAt   DateTime        @default(now())
  revertedAt  DateTime?
  items       ClearanceItem[]
  @@index([shop, createdAt])
}

model ClearanceItem {
  id                     String          @id @default(cuid())
  actionId               String
  action                 ClearanceAction @relation(fields: [actionId], references: [id], onDelete: Cascade)
  shop                   String
  productId              String
  variantId              String
  title                  String          @db.Text
  originalPrice          Decimal         @db.Decimal(12, 2)
  originalCompareAtPrice Decimal?        @db.Decimal(12, 2)
  newPrice               Decimal         @db.Decimal(12, 2)
  unitCost               Decimal?        @db.Decimal(12, 2)
  quantityAtApply        Int
  status                 String          // PENDING | ACTIVE | FAILED | RESTORED_SOLD | REVERTED | RELEASED | SKIPPED
  skipReason             String?         // NO_COST | BELOW_COST | ALREADY_ON_CLEARANCE | VARIANT_DELETED | PRODUCT_NOT_ACTIVE | FIXED_MARKET_PRICE: <lists> | ZERO_PRICE | PRICE_CHANGED_BY_MERCHANT | API_ERROR: <message> (NOT_AVAILABLE on rows before P1.6)
  unitsSoldSinceApply    Int             @default(0)   // Phase 2
  revenueSinceApply      Decimal         @default(0) @db.Decimal(12, 2) // Phase 2
  restoredAt             DateTime?
  @@index([shop, variantId, status])
}

// Phase 3
model ShopSettings {
  shop               String   @id
  windowDays         Int      @default(60)
  defaultDiscountPct Int      @default(20)
  minMarginPct       Int      @default(0)   // price floor = cost * (1 + minMarginPct/100)
  restoreAfterSales  Int      @default(1)   // restore price after N units sold
  excludedTags       Json?    // string[]; null = none (MySQL JSON columns can't take a default)
  excludedCollections Json?   // collection GIDs; null = none
  digestEmail        String?
  digestEnabled      Boolean  @default(true)
  onboardingDone     Boolean  @default(false)
  updatedAt          DateTime @updatedAt
}

// Phase 4
model ScanRun {
  id               String   @id @default(cuid())
  shop             String
  windowDays       Int
  deadCount        Int
  tiedUpValue      Decimal  @db.Decimal(14, 2)
  ordersScanned    Int
  variantsChecked  Int
  truncated        Boolean
  createdAt        DateTime @default(now())
  @@index([shop, createdAt])
}
```

---

## 5. Phases

Each task: **what to build** → **done when** (acceptance test you can do by hand on the dev store).

### Phase 0 – Foundation ✅
- [x] P0.1 Scaffold from Shopify React Router template
- [x] P0.2 Dead stock page (30/45/60-day window, value tied up, test toggle)
- [x] P0.3 Switch Prisma to MariaDB/MySQL
- [x] P0.4 Git repo + CLAUDE.md + this plan

### Phase 1 – Clearance action
- [x] **P1.1 Models** – add `ClearanceAction`, `ClearanceItem`; run migration.
  *Done when:* tables visible in phpMyAdmin.
- [x] **P1.2 Read unit cost** – extend detection query with `inventoryItem { unitCost { amount } }`; show Cost column.
  *Done when:* products with a cost show it; products without show "—".
- [x] **P1.3 Select + apply** – row checkboxes, discount selector (10/20/30/custom), "Apply clearance" with a confirm modal listing what will change.
  For each variant: record original price + compare-at → set `compareAtPrice = original price`, `price = discounted`, via `productVariantsBulkUpdate`.
  Below cost or no cost → `SKIPPED` with reason, not changed.
  *Done when:* storefront shows the strike-through sale price; skipped items are listed with a reason.
- [x] **P1.4 Clearance history page** – list actions (date, items, discount, status) and items per action.
  *Done when:* every applied action appears with correct counts.
- [x] **P1.5 Revert** – per action and per item; restores exact `originalPrice` and `originalCompareAtPrice` (including null).
  If the merchant changed the price manually since, don't overwrite — mark `PRICE_CHANGED_BY_MERCHANT` and show it.
  *Done when:* apply → revert returns the product to exactly its previous state (check in admin).
- [x] **P1.6 Edge cases** – variant deleted, product archived, multi-currency store, API error halfway (partial apply must be recorded and revertable).

### Phase 2 – Auto price restore
- [x] **P2.1 Orders webhook** – subscribe to `orders/create`; for each line item whose variant has an `ACTIVE` clearance item, increment `unitsSoldSinceApply` and revenue.
  Note: order webhooks touch **protected customer data** — request access in the Partner Dashboard (App setup → API access → Protected customer data). Only order/line-item fields are needed, no customer fields.
- [x] **P2.2 Restore rule** – when `unitsSoldSinceApply >= restoreAfterSales`, restore original price/compare-at and mark `RESTORED_SOLD`.
  *Done when:* a test order on a cleared product restores its price within a minute.
- [x] **P2.3 Cash recovered** – dashboard card: units sold and revenue from cleared items (all time / last 30 days).
- [x] **P2.4 Idempotency** – webhook retries must not double count (store processed order IDs or use the webhook ID).

### Phase 3 – Settings
- [x] **P3.1 Settings page** for every `ShopSettings` field, with validation.
- [x] **P3.2 Exclusions** – by tag and collection, applied in detection.
- [x] **P3.3 Margin floor** – `minMarginPct` used by apply.
- [x] **P3.4 Onboarding** – first-run screen: explain, set window and discount, require "I approve" before any change.
  *Done when:* a new install can't apply anything before onboarding is finished.

### Phase 4 – Scheduled scans + weekly digest
- [x] **P4.1 Scheduler** – daily scan per installed shop (node-cron in the app process, or OS cron calling a protected internal route). Uses offline sessions.
- [x] **P4.2 Save `ScanRun`** + trend chart on the home page (dead count and value over time).
- [x] **P4.3 Weekly email digest** – new dead items, value tied up, cash recovered. SMTP or a transactional email service.
- [x] **P4.4 Optional auto-rules** (paid plans) – "discount X% after Y days dead", still respecting cost floor, recorded as `source = RULE`.

### Phase 5 – Smarter detection (the differentiator)
- [x] **P5.1 Status levels** – healthy / slow / at risk / dead, based on sell-through and days of stock left, not only "zero sales".
- [ ] **P5.2 Seasonality guard** – don't flag items that sold in the same season last year (needs `read_all_orders`; request it).
  *Code done (2026-12-15); goes live once Shopify approves `read_all_orders`: request it in the Partner Dashboard, then add it to `scopes` in `shopify.app.toml`. Tick after testing with the scope.*
- [x] **P5.3 "Why flagged" reason** on every row.
- [x] **P5.4 False-flag tracking** – merchant can mark "not dead"; track the rate as our quality metric.
- [x] **P5.5 Multi-location visibility** – where flagged stock sits: per-location totals, a location filter, and the per-location split on every row.

### Phase 6 – Billing & plans
- [x] **P6.1** Plans via Shopify Billing API (`billing.require` / `billing.request`):
  Free (200 variants) · Starter $12 (1,000) · Growth $29 (5,000) · Scale $59 (unlimited). 14-day trial on paid plans.
- [x] **P6.2** Feature gates per plan (auto-rules, digest, multi-location on Growth+).
- [x] **P6.3** Test with test charges on the dev store; upgrade, downgrade, cancel.
  *Tested 2026-12-16 (localhost mode): Free → Starter → Growth (upgrade) → Starter (downgrade) → Free (cancel); trial carry-over (4 days left → 4-day trial); one active subscription at a time; gates lock/unlock with the plan. Not yet seen live: the `app_subscriptions/update` webhook (needs a working tunnel; the Plans page and daily scan sync cover it meanwhile).*

### Phase 7 – Compliance & uninstall
- [x] **P7.1** Mandatory webhooks: `customers/data_request`, `customers/redact`, `shop/redact` (uncomment in `shopify.app.toml`, add handlers).
  *Done 2026-12-16: one route `/webhooks/compliance` (`compliance_topics` in `shopify.app.toml`), handlers in `app/lib/compliance.server.ts`, `ComplianceRequest` log. Tested: 23 unit checks against MySQL; live in localhost mode a forged signature gets 401 and CLI-signed deliveries of all three topics are handled.*
- [x] **P7.2** `app/uninstalled`: delete sessions; schedule shop data deletion (honour `shop/redact`).
  *Done 2026-12-16: `app/lib/install.server.ts` + `ShopInstall` table. Uninstall deletes sessions, resets the cached plan to Free and sets `purgeAfter` = +7 days; `shop/redact` (P7.1) deletes the data first in the normal case, the daily job deletes it if that never came; reinstall (`afterAuth`) cancels the purge. Tested: 21 unit checks; signed `app/uninstalled` deliveries (twice) in localhost mode. Not tested: a real uninstall/reinstall of the dev store (it would delete its settings and history).*
- [x] **P7.3** Privacy policy page and support email.
  *Done 2026-12-16: public `/privacy` page (retention numbers read from `app/lib/support.server.ts`), in-app Help page (support email, "before you uninstall" warning when prices are still on clearance, data deletion summary), `SUPPORT_EMAIL` env var. Checked in the browser (localhost mode). Before listing: real support address, legal entity name, and a review of the policy text (see Open questions).*

### Phase 8 – Large stores
- [x] **P8.1** Replace paged scan with Bulk Operations (`bulkOperationRunQuery`) for orders and variants; poll or use the `bulk_operations/finish` webhook.
  *Done 2026-12-16: `app/lib/bulk.server.ts` (start, poll `bulkOperation(id)`, stream JSONL); `findDeadStock` reads paged or bulk with one classification; daily scan uses mode "auto". Tested: 20 checks on a fake store (bulk = paged report, auto choices, fallback, failure/timeout); live on the dev store: bulk denied → fell back to pages with the same result; after enabling bulk queries (IP allowlist), bulk and paged gave the same report (bulk 8.4 s vs paged 1.8 s on 20 variants).*
- [x] **P8.2** Background scan with progress indicator instead of scanning on page load.
  *Done 2026-12-16: `app/lib/scanJobs.server.ts` (in-process jobs, reuse running/recent scans, invalidated on price changes); Dead stock page waits up to 3 s, else shows progress (phase + counts) and polls; "Scanned N min ago" + Rescan; page scans use mode "auto" (bulk on big stores). Marks applied after the scan (`applyMarks`). Tested: 18 unit checks + earlier suites; in the browser with bulk forced (≈8 s): progress screen → report, reload served from cache, Rescan shows progress again; auto mode on the dev store loads directly.*
- [x] **P8.3** Test with 10,000+ variants (generate test data).
  *Done 2026-12-17: 100 generated products × 100 variants on the dev store (10,029 variants in total, not published to the Online Store), local plan set to Scale for the test. Read-only scan timings: Free limit 200 → 3.8 s, 7 requests; no limit paged → 29.9 s, 52 requests, stopped at the 5,000 cap (truncated); no limit bulk → 21.0 s, 13 requests, all 10,020 in stock; auto → picked bulk, same result; limit 4,000 paged vs bulk → identical. Peak heap ≤ 41 MB. Found and fixed: (1) the store variant count used for the auto choice sent an `inventory_quantity` filter that Shopify ignores and was capped at 10,000 — now counts all variants with `limit: null`; (2) rendering ~10,000 rows froze the page — the table now shows 100 rows per page with Previous/Next. Browser: progress screen → report with 10,018 dead, pager works. Test products deleted afterwards (count back to 29 variants) and plan set back to Free.*

### Phase 9 – Deploy to OCI
- [ ] **P9.1** VM: Node LTS, PM2 (fork mode, one instance: scan jobs are in memory, P8.2), Nginx, Certbot (Let's Encrypt), MariaDB/MySQL bound to localhost.
  *Prepared 2026-12-17 (not run yet — needs the VM): `deploy/provision.sh` (Ubuntu 24.04 arm64: Node 24, PM2, Nginx, Certbot, MariaDB on 127.0.0.1, `deadstock` user, DB + user), `deploy/nginx/deadstock.conf`, `ecosystem.config.cjs`, `deploy/env.production.example`, DEPLOY.md. Checked locally: script syntax; production build started the PM2 way (`--env-file=.env`, HOST 127.0.0.1) listens on localhost only, serves `/privacy`, cron route refuses without the secret. Tick after running it on the VM.*
- [ ] **P9.2** Open ports 80/443 in **both** the OCI security list and the VM firewall.
  *Prepared 2026-12-17 (not run yet — needs the VM): `deploy/open-ports.sh` (iptables ACCEPT for 80/443 inserted above the image's REJECT rule, saved with netfilter-persistent; stops if ufw is active), DEPLOY.md steps for the security list, the check (timeout vs 502) and Certbot. Tick after both firewalls are open and HTTPS answers.*
- [ ] **P9.3** Production env vars; `npm run build` + `npm run setup` (prisma migrate deploy); PM2 startup on reboot.
  *Prepared 2026-12-17 (not run yet — needs the VM): `deploy/deploy.sh` (env check → checkout → npm ci → build → migrate deploy → PM2 restart → wait for `/healthz`), `deploy/setup-app.sh` (first deploy, `pm2 startup` systemd, cron), `deploy/cron-daily-scan.sh` (secret read from .env), `deploy/check-env.mjs`, new public `/healthz` route (DB `SELECT 1`). Tested locally: full deploy.sh run in a throwaway clone with a throwaway DB and a stand-in pm2 (12 migrations applied, rerun "no pending", healthy after 1 s, listens on 127.0.0.1 only); refuses edited tracked files; check-env catches 10 kinds of bad values; cron script handles 202/409/401/app down; /healthz 200 and 503. Tick after setup-app.sh runs on the VM and the app survives a reboot.*
- [ ] **P9.4** `shopify app deploy` with the production URL; enable bulk queries for the production app with the server's IP allowlisted (P8.1); daily DB backup (mysqldump + copy off the server).
  *Prepared 2026-12-17 (not run yet — needs the VM, domain and production app): `deploy/make-production-toml.mjs` (production config generated from `shopify.app.toml`, `--check` used by `npm run deploy:shopify`), `deploy/backup-db.sh` + `deploy/setup-backups.sh` (dump → gzip → age to a public key → 7 days on the VM → OCI Object Storage via instance principal, bucket lifecycle 29 days), DEPLOY.md steps for the production app, bulk allowlist, bucket/policy and restore. Tested locally: generator (only client_id, URL, name, redirect, auto-update differ; stale file, dev Client ID and bad domain refused); backup with stand-ins for age/oci and the real mysqldump: upload args, 7-day retention, failed dump leaves no file and uploads nothing, non-age key refused; restored dump identical to the source (row counts + CHECKSUM TABLE on all 11 tables). Tick after the production app is deployed, bulk is on, and one real backup was restored.*
- [ ] **P9.5** Uptime check and error logging.
  *Prepared 2026-12-17 (code live in the app; server parts not run yet): `app/lib/alerts.server.ts` — `reportError()` (one `[error]` log line + throttled email to `ALERT_EMAIL` in production: same problem 1/hour, 10/hour total, held-back count in the next email; never query strings or bodies), `pingHeartbeat()`; wired into `handleError` (skips redirects, 4xx, aborted requests), render errors, daily scan (shop/auto rule/digest/purge failures + heartbeat), auto restore, background scans, unhandled rejections/uncaught exceptions. `POST /internal/jobs/test-alert` (CRON_SECRET) sends a test alert; cron auth shared in `app/lib/internalAuth.server.ts`. Backup script pings `PING_URL` (/fail on failure); PM2 log rotation + `/etc/logrotate.d/deadstock` in setup-app.sh; `ALERT_EMAIL` required by check-env. Tested: 23 unit checks, stable across runs (an early flaky result was vite-node loading `alerts.server` twice after file edits; the handleError checks now read the log); production build: 404s and bot paths not reported, test-alert 401/405/200 and a failed send only logged; backup pings success//fail with exit codes kept; all earlier suites pass. Tick after the uptime monitor, heartbeats and a received test alert on the server.*

### Phase 10 – Beta & launch
- [ ] **P10.1** Final name + domain + trademark check; create the production app (or rename) in the Partner Dashboard; app icon and screenshots.
  *In progress 2026-12-17: name screening and listing rules in `docs/LISTING.md` (30-character name limit, draft subtitle/introduction/details/features within limits, pricing details from `plans.ts`, screenshot shot-list, review prep); name-independent icon `docs/listing/icon.svg` → `icon-1200.png` (1200×1200, no text) via `docs/listing/render-icon.mjs`. Open: the name (user's decision), domain, official trademark search, production app (P9.4 steps), screenshots (after the name, on the production app).*
- [ ] **P10.2** Private beta with 10–25 real merchants (custom distribution or unlisted).
  *Prepared 2026-12-17 (beta can't start yet — needs the production app and a reviewed listing with limited visibility): `BetaAccess` table + `scripts/beta.mjs` (list/add/end; default 90 days of Scale), `getPlan()` returns the higher of the paid plan and an active beta grant (`effectivePlan` in `plans.ts`), "Free in beta" badge + banner on Plans, "beta ends in N days" banner on Home in the last 14 days, grants deleted on shop/redact. `docs/BETA.md`: install route, offer, server commands, recruitment criteria and message, onboarding, feedback questions, tracking sheet, end of beta. Tested: 23 unit checks (plan resolution, expiry, script validation, redact); in the browser on the dev store with a 10-day grant (Plans banner + badge, Home banner, Growth-only automatic rule unlocked), banners gone after the grant was removed. **Order change:** the review part of P10.5 (listing with limited visibility) comes before the beta. Tick when 10+ beta shops are installed.*
- [ ] **P10.3** Measure: false-flag rate, install→paid conversion, monthly churn, cash recovered per store.
  *Prepared 2026-12-17 (measuring starts with the beta): `app/lib/metrics.server.ts` + `POST /internal/jobs/metrics` (CRON_SECRET) + `deploy/metrics.sh` (text or `--json`). Live per-shop figures from existing tables (plan, beta, onboarded, clearances, cash recovered all-time/30 days per currency with median, false-flag rate from the latest scan + reasons); anonymous monthly counters (`MetricCounter`, no shop names, survive shop/redact) for installs/reinstalls/uninstalls, started/stopped paying, cohort conversion (incl. during beta) and a paying-at-month-start snapshot written by the first daily scan of the month → churn. Dev stores (`ShopInstall.devStore`, set in afterAuth and by every plan sync) and test charges are never counted. Tested: 41 checks (counting, no double counts on re-auth/re-sync/repeat webhooks/resubscribe, dev-store exclusion incl. unknown status, snapshot once per month, report numbers and text, counters kept after redact, route auth); earlier suites p61/p62/p71/p72/p82/p95/p102 pass (p61/p71/p72 now restore the counters they touch). Report run on local data. Not exercised live: the afterAuth dev-store query (runs only on install). Tick after the first report that covers the beta shops.*
- [ ] **P10.4** Go/no-go on public launch (business case targets: ≥12% conversion, ≤5% monthly churn).
  *Prepared 2026-12-17 (the decision itself needs beta data, ~4 months after the beta starts): the metrics report now opens with a GO / NO-GO / WAIT suggestion (`assessGoNoGo` in `metrics.server.ts`): conversion pooled over cohorts ≥ 120 days old (90-day beta + trial), churn pooled over complete months, false flags; each criterion met / missed / too little data (minimums: 20 mature installs; 2 months and 10 paying shop-months; 5 shops and 200 flagged items). `docs/GO-NO-GO.md`: timing, criteria, how to read a small beta (churn will likely stay "too little data"), non-number checks, what each outcome means, decision record template. Tested: 20 checks on the rules + report text; P10.3 suite passes. Tick when the decision is recorded.*
- [ ] **P10.5** App Store listing and submission for review; ask beta merchants for reviews.
  *Split by P10.2: submit for review with a **limited-visibility** listing before the beta (beta merchants install from the listing URL); after the P10.4 go, make the listing fully visible and ask for reviews.*
  *Prepared 2026-12-17 (submission needs the name, production app, screenshots and your Partner Dashboard steps): `docs/REVIEW.md` — self-audit against the App Store requirements (read 2026-12-17), testing instructions, scope justification, screencast script, demo store, submission steps. Fixed from the audit: the template's public page and `/auth/login` asked for a shop domain (req. 2.3.1) → no form in production (checked on a production build: no form, `?shop=` still redirects to OAuth; dev keeps it), the public page now shows the app name, description, privacy and support links instead of template placeholder text; "Include new products (for testing)" → "Include new products" (reviewers need it: their stores only have new products). API versions aligned to 2026-10 everywhere (webhooks were on 2027-01); test webhooks at 2026-10 delivered and handled.*

---

## 6. Testing checklist (run before ending any phase)

- [ ] `npm run typecheck` and `npm run lint` pass
- [ ] Fresh install on the dev store works end to end
- [ ] Apply → revert leaves products exactly as before
- [ ] Nothing ever priced below cost
- [ ] Works with: single-variant products, multi-variant products, products without cost, archived products
- [ ] Uninstall + reinstall works

---

## 7. Decision log

| Date | Decision | Why |
|---|---|---|
| 2026-12-05 | Shopify React Router template (TypeScript) over Laravel | Best AI-generated code quality; learning TS/React for career |
| 2026-12-05 | Prisma + MySQL/MariaDB | Familiar from Laravel; Prisma ORM is free/open source |
| 2026-12-05 | Host on OCI Always Free VM, not shared hosting | Node app needs a long-running process, HTTPS, webhooks |
| 2026-12-05 | Clearance by price + compare-at change, not discount codes | Shows sale price everywhere (incl. POS), simple exact revert, no automatic-discount cap |
| 2026-12-05 | Name not final; dev app = "clearance - local"; Idlo is front-runner | Domain, App Store and trademark checks pending |
| 2026-12-05 | 60-day max window for now | `read_orders` limit; `read_all_orders` needed later (Phase 5) |
| 2026-12-05 | Items start `PENDING`, become `ACTIVE` or `FAILED` after the Shopify call | Rule 2 (record first, apply second); failed calls stay visible and revertable |
| 2026-12-05 | Skip variants already on clearance (`ALREADY_ON_CLEARANCE`) | Discounting twice would overwrite the saved original price and break exact revert |
| 2026-12-05 | Price equal to cost is allowed; only below cost is skipped | Rule 1 says never *below* cost; margin floor comes in P3.3 |
| 2026-12-05 | Apply re-reads prices/costs from Shopify; the browser sends only variant IDs | Stale or tampered prices can't be applied |
| 2026-12-12 | History shows an action where every item was skipped/failed as "Nothing applied" (stored status stays `APPLIED`) | Merchant sees at a glance that the store wasn't changed; no extra status to migrate |
| 2026-12-12 | History dates use the shop's time zone (`shop.ianaTimezone`) | Merchants think in store time, not server time |
| 2026-12-12 | Revert re-reads the current price; restores only if it is still the clearance price/compare-at | Never overwrite a price the merchant changed by hand (rule 2) |
| 2026-12-12 | Merchant-edited items become `RELEASED` (+ `PRICE_CHANGED_BY_MERCHANT`), not left `ACTIVE` | The app stops managing that price: no "On clearance" badge, no block on new clearances, and Phase 2 auto-restore won't overwrite it |
| 2026-12-12 | Deleted variants are closed as `REVERTED` + `NOT_AVAILABLE` on revert | Nothing left to restore; keeps the action from staying open forever |
| 2026-12-12 | Action status: `PARTIALLY_REVERTED` while any item is live, `REVERTED` when none are; `revertedAt` set once | Status reflects the store; first full revert time is kept |
| 2026-12-12 | Variants with a **fixed** price in a market price list are skipped (`FIXED_MARKET_PRICE`); percentage-adjusted lists are fine | A base-price change doesn't reach fixed market prices, so the clearance would silently not show there; skipping is the safe v1 |
| 2026-12-12 | `NOT_AVAILABLE` split into `VARIANT_DELETED` and `PRODUCT_NOT_ACTIVE` | Merchant sees the real reason; old rows keep their label |
| 2026-12-12 | All Admin API calls retry `THROTTLED` up to 3 times (1s, 2s, 4s) | Large clearances and scans shouldn't fail on Shopify's rate limit |
| 2026-12-12 | Apply/revert errors return a banner instead of a 500; per-product failures are `FAILED` (nothing changed, Shopify call is all-or-nothing) and not revertable | Partial applies stay recorded and the applied part stays revertable |
| 2026-12-14 | `orders/create` subscription uses `include_fields` (id, created_at, test, currency, line_items) | Keeps customer name/email/address out of the payload; we only need line items. Protected customer data Level 1 is still required for the topic |
| 2026-12-14 | A sale counts only if the order was created at or after the clearance was applied, and only for `ACTIVE` items | Orders placed before the markdown were not caused by it; reverted/released items are no longer managed |
| 2026-12-14 | Revenue = shop-currency unit price × qty − line discounts (`shop_money`) | One currency for "cash recovered" reporting, even for multi-currency orders |
| 2026-12-14 | Webhook replays can double count until P2.4 (idempotency by order ID) | Accepted for now; P2.4 is planned |
| 2026-12-14 | `ShopSettings` model created in P2.2 (not Phase 3); no row = schema defaults, reading never inserts | P2.2 needs `restoreAfterSales` (default 1); the settings page comes in P3.1 |
| 2026-12-14 | Auto restore reuses the revert path with outcome `RESTORED_SOLD` | Same safety: re-reads the price, never overwrites a merchant edit (→ `RELEASED`) |
| 2026-12-14 | Action status `CLOSED` ("Finished") when nothing is live and at least one item sold; `PARTIALLY_REVERTED` label is now "Partly restored" | "Reverted" would wrongly suggest the merchant undid it |
| 2026-12-14 | Restore runs inside the webhook; errors are logged and the webhook still returns 200 | A 5xx makes Shopify retry and double count (until P2.4); the item stays `ACTIVE`, so the next sale or a manual revert restores it |
| 2026-12-14 | New `ClearanceSale` table: one row per order × cleared item, with order date | "Last 30 days" needs dates; the item counters only hold running totals. Existing counted sales are backfilled by the migration |
| 2026-12-14 | Unique key (`itemId`, `orderId`) on `ClearanceSale`; a duplicate insert skips the sale | A replayed orders/create webhook can't double count. This is the core of P2.4 |
| 2026-12-14 | Home page replaced by "Overview" with the Cash recovered card (template product demo removed) | First thing a merchant sees is proof of value |
| 2026-12-14 | Cash recovered = revenue after line discounts while on clearance, shop currency, counted by order date | Matches what the merchant actually received for those items |
| 2026-12-14 | Idempotency by order (unique `itemId` + `orderId`), not by webhook ID | Shopify can deliver the same order under a new webhook ID; the order is what must count once. Resolves the earlier "replays can double count" note |
| 2026-12-14 | Sale transaction retried up to 3 times on MySQL deadlock (P2034) | Parallel deliveries of one order deadlock on the unique key in InnoDB; the retry sees the duplicate and skips |
| 2026-12-14 | A replayed order still checks the item for auto restore | If the first delivery counted the sale but failed before restoring, the retry finishes the job |
| 2026-12-14 | Settings page shows every field now; excluded tags/collections, margin floor and the email take effect in P3.2, P3.3 and P4.3 | One page to build and test; the dev app isn't public yet |
| 2026-12-14 | Explicit App Bridge `SaveBar`, with unsaved changes counted from edits (not `data-save-bar`) | `data-save-bar` hides the bar on submit even when validation fails, leaving unsaved edits with no Save button |
| 2026-12-14 | Validation in one shared `validateSettings()`; the server always re-validates | Like a Laravel FormRequest; the browser can't save bad values |
| 2026-12-14 | Excluded collections picked with the App Bridge resource picker, stored as GIDs; titles read live from Shopify | Renamed collections show their current name; deleted ones drop out |
| 2026-12-14 | Dead stock page opens with the saved window and discount (a `?days=` link still overrides) | Settings decide the starting point, the merchant can still change it per visit |
| 2026-12-14 | `onboardingDone` isn't on the settings page | It's set by onboarding (P3.4), not by the merchant |
| 2026-12-14 | Exclusions filter detection only (tags matched ignoring case; collections via a product-ID lookup, 250 per page, 5,000 per collection) | Excluded products never appear, so they can't be selected. A stale tab could still apply to one; acceptable, the merchant confirms every clearance |
| 2026-12-14 | Dead stock page says how many dead variants are hidden by exclusions, with a link to Settings | A product silently missing from the list looks like a detection bug |
| 2026-12-14 | Exclusions are checked after the dead test | The hidden count means "dead but excluded", not every product with that tag |
| 2026-12-14 | Margin floor = cost × (1 + minMarginPct/100), rounded **up** to the cent; a price exactly at the floor is allowed | Never lands a cent under the merchant's floor; same "at the limit is fine" rule as cost |
| 2026-12-14 | New skip reason `BELOW_MARGIN`; `BELOW_COST` still wins when the price is under cost itself | The merchant sees which rule stopped it |
| 2026-12-14 | `applyClearance` reads `minMarginPct` from settings on the server | The browser can't lower the floor |
| 2026-12-14 | Confirm dialog shows the lowest allowed price for margin skips | The merchant can pick a smaller discount instead of guessing |
| 2026-12-14 | Onboarding gate in two places: the app layout redirects every page to `/app/onboarding`, and the apply action refuses on the server | The redirect is the UX; the server check is the guarantee (rule: first run needs explicit approval) |
| 2026-12-14 | `onboardingCompletedAt` stores when the merchant ticked "I approve" | Proof of consent if a merchant ever asks why prices changed |
| 2026-12-14 | Revert and auto restore are not gated by onboarding | They only put original prices back |
| 2026-12-14 | Polaris fields get `value`/`checked` as well as `defaultValue`/`defaultChecked` | After client-side navigation the element sets itself up before React adds `defaultValue`, so fields showed empty; a hidden "weekly email" box would have switched the digest off on save |
| 2026-12-14 | Daily scan = OS cron → `POST /internal/jobs/daily-scan` with `Authorization: Bearer CRON_SECRET` (not node-cron) | Runs once even with several PM2 processes, survives restarts, never fires during `npm run dev`, testable with curl |
| 2026-12-14 | Scans only shops with an offline session that finished onboarding, one shop at a time; a failing shop is logged and skipped | Respects rate limits; one bad token doesn't stop the rest |
| 2026-12-14 | Endpoint returns 202 and runs in the background (`?wait=1` waits); one run at a time per process (409) | Many shops can take longer than an HTTP timeout |
| 2026-12-14 | Secret compared in constant time; refused (503) if unset or shorter than 32 characters; `/internal/` to be blocked in Nginx | A weak or missing secret must not leave the job open |
| 2026-12-15 | `ScanRun` is written only by the daily job, not by opening the Dead stock page | One comparable point per day; ad-hoc scans with other windows or "include new" would make the line jump |
| 2026-12-15 | Trend shows the last 90 days, one point per shop-local day (the last scan of that day wins) | Days match the merchant's calendar; re-runs on the same day don't add points |
| 2026-12-15 | Two charts (count, value) instead of one with two y-axes; days without a scan are left as gaps, never filled in | Dual axes mislead; inventing points would show data we don't have |
| 2026-12-15 | Hand-written SVG chart, no chart library; keyboard and screen-reader support (slider role, arrow keys) plus a "Show as table" view | Small bundle, Polaris look, accessible |
| 2026-12-15 | Values a route component needs (e.g. `TREND_DAYS`) live in shared files, never in `*.server.ts` | Importing a value from a `.server` module breaks the client bundle and the page stops hydrating |
| 2026-12-15 | Digest sent over SMTP with nodemailer (`SMTP_URL`, `EMAIL_FROM`); provider still open | Every transactional provider offers SMTP, so switching provider is a config change, not code |
| 2026-12-15 | Digest is sent by the daily scan when a week has passed since the last one (12 h slack), not by a separate weekly cron | One cron line; a missed day sends a day later instead of skipping a week |
| 2026-12-15 | Each `ScanRun` stores the dead variant IDs (numeric, JSON); "new" = dead now but not in the scan before the last digest | Only way to tell new dead stock from old; numeric IDs keep 5,000 variants at ~70 KB |
| 2026-12-15 | Recipient = Settings "Send to", else the store owner's email (`shop.email`); address never written to logs | Works without setup; keeps personal data out of logs |
| 2026-12-15 | `lastDigestSentAt` is set only after a successful send; send errors don't fail the scan | A failed send is retried the next day; the trend still gets its point |
| 2026-12-15 | Dev without `SMTP_URL` saves emails to `.emails/` (git-ignored); production without it is an error | Test emails without sending real mail, never a silent "sent" in production |
| 2026-12-15 | App name comes from `APP_NAME` in `app/lib/brand.ts` | Name not final (CLAUDE.md) |
| 2026-12-15 | One automatic rule per shop ("X% off once dead for Y days", Y = 7/14/30/60/90), stored on `ShopSettings`, off by default | Covers the plan's rule; tiers/multiple rules can come later if merchants ask |
| 2026-12-15 | "Dead for Y days" = on the dead list in the scan ~Y days ago and in every full scan since (missed days don't break it, partial scans ignored) | Uses the daily `ScanRun` IDs; works beyond the 60-day order limit |
| 2026-12-15 | Turning the rule on or changing % / days needs the "I approve automatic price changes" tick; `autoRuleApprovedAt` stores when; turning it off never needs approval | Rule 3: explicit approval for anything that changes prices on its own |
| 2026-12-15 | The rule goes through `applyClearance(..., "RULE")`: same cost/margin floor, record-first, revert and auto-restore | One code path for every price change |
| 2026-12-15 | The rule skips: partial scans entirely; variants on clearance; variants whose last clearance the merchant reverted or repriced; variants the rule couldn't change in the last 7 days; variants a dry run knows would be skipped | Never fight the merchant; no daily pile of "skipped" rows |
| 2026-12-15 | At most 250 variants per shop per day, biggest value first | Caps the damage of a wrong setting; one `nodes` query |
| 2026-12-15 | Plan gating for the rule (paid plans) is left to P6.2 | Billing doesn't exist yet |
| 2026-12-15 | Weekly digest reports how many variants the rule marked down | Merchant sees what ran without asking |
| 2026-12-15 | Levels by days of stock left at the window's sales rate: dead = no sales, at risk > 180 days, slow > 90 days, healthy ≤ 90 (constants in `stockLevels.ts`) | Simple and explainable; sell-through is shown too, but with a fixed window it says the same thing (sell-through = window ÷ (window + days left)) |
| 2026-12-15 | Orders scan now reads line-item `quantity` (units sold per variant) instead of only "sold or not" | Needed for the sales rate; no extra requests |
| 2026-12-15 | Products younger than the window are judged on their age (with "Include new products") | A 10-day-old product isn't slow just because it had 10 days to sell |
| 2026-12-15 | `deadVariants` still means level DEAD; the daily job, auto rule, digest and trend stay on dead stock only | Auto price changes only for the strongest signal |
| 2026-12-15 | Dead stock page: per-level totals, Dead / At risk / Slow tabs switched in the browser (no rescan); a selection can span levels, so at-risk stock can be cleared manually | Merchants can act early on slow movers without the app doing it for them |
| 2026-12-15 | Seasonality guard: "same season last year" = 30 days before to 60 days after today's date one year ago; a dead variant with any sale in that range becomes SEASONAL | Catches items whose season is about to start, not only ones that sold on this exact date |
| 2026-12-15 | Guard applies to dead stock only; SEASONAL is listed (own tab) but excluded from `deadVariants`, so the auto rule, digest and trend skip it | Dead is the level that triggers automatic markdowns; merchants still see what was held back |
| 2026-12-15 | The app checks `currentAppInstallation.accessScopes` on every scan; without `read_all_orders` the guard is off and the page says so | Works before and after Shopify's approval without a code change |
| 2026-12-15 | `read_all_orders` is NOT in `shopify.app.toml` until Shopify approves it | Tried it: `shopify app dev` refuses to start ("Failed to start dev preview") with an unapproved scope |
| 2026-12-15 | Last year's season scan only runs when there is dead stock; it counts towards "partial scan" (auto rule skips that day) | No extra cost for healthy stores; never auto-discount on incomplete data |
| 2026-12-15 | "Why flagged" is one plain sentence per row built from the same numbers that set the level (sales, stock, days left, threshold, last season's sales), in shared `flagReason.ts` | Merchants can check the logic instead of trusting a badge; reusable in emails/exports |
| 2026-12-15 | Reason text uses the scan time from the report and UTC dates, not the browser clock | Server and browser render identical text (no hydration mismatch) |
| 2026-12-15 | Variant and SKU moved into the product cell, with the reason under it | Room for the sentence without an extra wide column |
| 2026-12-15 | "Not dead?" marks are per variant and stay until the merchant undoes them (no expiry); one reason from a fixed list (sells elsewhere, seasonal, new/pre-order, bundle/part, other) | Simple to explain; fixed reasons can be counted to find which detection rule misfires |
| 2026-12-15 | Marked variants drop out of the levels, `deadVariants`, the auto rule, the digest and the trend; they're listed in their own "Marked not dead" tab | A merchant who says "not dead" must never see the app mark it down |
| 2026-12-15 | False-flag rate = marked ÷ (listed + marked), shown on the page; each `ScanRun` stores `flaggedCount` and `markedNotDeadCount` | Our detection-quality metric, per shop and over time |
| 2026-12-15 | `FlagFeedback` rows keep the level, reason sentence and window at the time of marking; undo sets `undoneAt`, the row is kept | Lets us study false flags later without guessing what the app showed |
| 2026-12-15 | Marking/unmarking works before onboarding is finished | It changes no prices |
| 2026-12-15 | P5.5 multi-location = where flagged stock sits (stock per location, value = price × units there), not per-location sales | Stock per location only needs `read_inventory`; sales per location would need fulfillment locations on every order (unfulfilled orders have none) and a much heavier orders query |
| 2026-12-15 | Added `read_locations` scope (location names only) | `InventoryLevel.location.name` is refused without it (docs say `read_inventory` is enough; the live API disagrees). Standard scope, no Shopify approval; auto-granted on the dev store. Without it the page shows "Location <id>" |
| 2026-12-15 | Stock per location is read in a second pass, only for listed variants and only when the shop has 2+ locations (`locationsCount`); dead stock page only, not the daily job | Adding levels to the main variants query would break the 1,000-point limit; `nodes(ids:)` costs ~1 point per variant (measured) |
| 2026-12-15 | Up to 20 locations per variant; more → "totals may be low" note | Covers almost every SMB; the note keeps it honest |
| 2026-12-15 | Picking a location filters the list and shows units/value there; clearance still changes the one Shopify price, and the page says so | Shopify prices are per variant, not per location |
| 2026-12-15 | UI testing without a tunnel: `npm run dev -- --config localhost --use-localhost` with a git-ignored `shopify.app.localhost.toml` (no webhook/event subscriptions) | Cloudflare quick tunnels can be down for hours; Shopify rejects localhost webhook URIs. Webhooks don't fire in this mode; plain `npm run dev` restores them |
| 2026-12-16 | Plans, prices, limits and trial live in `app/lib/plans.ts`; the Billing API config in `shopify.server.ts` is generated from it | One list for the config, the Plans page and the P6.2 gates |
| 2026-12-16 | Billing API (code-defined plans), not Managed Pricing | As planned; works with test charges from code. Both need public distribution |
| 2026-12-16 | Test charges when `shop.plan.partnerDevelopment` is true, not by environment; test subscriptions count only on development stores | Dev stores (incl. App Review's) can't pay real charges; a stray test charge can't unlock a real store |
| 2026-12-16 | One 14-day trial per shop, counted from the first paid subscription (`Subscription.firstPaidAt`, never moves forward); later subscriptions get the remaining days | Cancel-and-resubscribe must not restart the trial |
| 2026-12-16 | Plan switches apply immediately (`APPLY_IMMEDIATELY`); Shopify prorates. Switching to Free cancels the subscription (prorated) after a confirm dialog | Predictable for merchants; no "pending downgrade" state to track |
| 2026-12-16 | Shopify is the source of truth; `Subscription` row is a cache refreshed on the Plans page, in actions before acting, by `app_subscriptions/update` and by the daily scan | Gates (P6.2) read the cache without an API call; a missed webhook heals within a day |
| 2026-12-16 | Plan cards follow the P6.2 line: auto rule, weekly digest and multi-location on Growth+; Starter = more variants. What "variants" counts is decided in P6.2 | Keep P6.1 to billing; enforcement and the limit's meaning together |
| 2026-12-16 | Dev app "clearance - local" set to **public distribution** (never listed); the App Store app will be a separate production app (P10.1) | Shopify refuses the Billing API, even test charges, without public distribution; `npm run dev` rewrites the dev app's URLs, so it can't double as the live app |
| 2026-12-16 | On return from Shopify's approval page, read the `charge_id` subscription's status and wait (≤ ~4 s) while PENDING/ACCEPTED; banner by status (active / declined / still confirming / none for a since-cancelled charge) | Shopify activates the charge a moment after redirecting; reading too early showed "not approved" for an approved charge |
| 2026-12-16 | Plan variant limit = in-stock variants of active products scanned (Free 200 · Starter 1,000 · Growth 5,000 · Scale unlimited); the scan stops at the limit, oldest first (Shopify ID order), and the page says so with Shopify's in-stock count | Matches store size, easy to explain and fair to bill on; a stable "first N" keeps daily scans comparable |
| 2026-12-16 | Hitting the plan limit is not a "partial scan" (`truncated` stays for the safety caps) | The limited set is the same every day, so streaks for the auto rule stay valid |
| 2026-12-16 | Gates (`FEATURE_MIN_PLAN` in plans.ts): auto rule, weekly digest, multi-location → Growth+. Enforced where the work runs (rule, digest, location scan read the cached plan); Settings and Dead stock show what's locked with a link to Plans | UI-only gates are easy to bypass; one table to change if pricing changes |
| 2026-12-16 | Downgrade keeps the merchant's settings: a saved rule is paused (not switched off) and resumes after an upgrade; turning the rule on is refused below Growth | No surprise data loss; nothing runs that the plan doesn't include |
| 2026-12-16 | One route `/webhooks/compliance` for the three privacy topics, HMAC checked by `authenticate.webhook` (forged → 401) | Shopify allows one URI for all compliance topics; App Review tests the 401 |
| 2026-12-16 | `customers/redact` replaces the order IDs on `ClearanceSale` with a one-way per-shop hash instead of deleting the rows | We hold no customer details (orders/create uses `include_fields`); the order ID is the only link. Hashing breaks it while keeping cash-recovered totals and the duplicate-sale guard |
| 2026-12-16 | `customers/data_request` only records how many of our rows matched; nothing is sent to the customer | Nothing we hold identifies the customer beyond what the merchant already has in Shopify |
| 2026-12-16 | `shop/redact` deletes every row for the shop in all tables in one transaction; `ComplianceRequest` (topic, counts, time; no customer or order IDs) is kept as proof | Required by Shopify; the log shows the request was honoured |
| 2026-12-16 | On uninstall keep the shop data until `shop/redact`; delete it ourselves 7 days after uninstall if `shop/redact` never arrives (`ShopInstall.purgeAfter`, daily job, logged as `UNINSTALL_PURGE`) | Shopify asks apps to delete on `shop/redact` (48 h later, skipped if the shop reinstalls); the fallback covers a missed webhook |
| 2026-12-16 | Reinstall (`afterAuth` hook) clears the purge date; the purge also skips any shop that has an offline session again | A merchant who comes back within the window keeps settings, history and cash-recovered totals |
| 2026-12-16 | Uninstall resets the cached plan to Free but keeps `firstPaidAt` | Shopify cancels the app subscription on uninstall; reinstalling must not give a second trial |
| 2026-12-16 | Prices still lowered at uninstall stay lowered (the token is revoked, we can't change them) | Can't be avoided from the app; to be covered in the listing/FAQ and a "revert before uninstalling" note (P7.3 / P9) |
| 2026-12-16 | Privacy policy is a public page in the app (`/privacy`), not an external doc; retention numbers come from code constants | One deploy keeps policy and behaviour in step; Shopify needs a public URL for the listing |
| 2026-12-16 | Support address comes from `SUPPORT_EMAIL` (placeholder in dev, required in production) | Domain depends on the final name (P10.1); no personal address in code |
| 2026-12-16 | Policy promises database backups are overwritten within 30 days | Needed for a true deletion statement; P9.4 backup rotation must keep to it |
| 2026-12-16 | Help page warns when variants are still on clearance before uninstall; no reply-time promise yet | Lowered prices stay after uninstall; support capacity is unknown before launch |
| 2026-12-16 | Bulk Operations only where pages would hit their caps (mode "auto" in the daily scan: > 2,000 orders or > 5,000 in-stock variants with no lower plan limit); page loads stay paged until P8.2 | Bulk has a fixed delay of several seconds (8 s vs 2 s on the dev store); small stores stay fast |
| 2026-12-16 | Poll `bulkOperation(id)` (quick checks, then slower; 30 min timeout then cancel) instead of the `bulk_operations/finish` webhook | The scan runs in a background job that waits anyway; Shopify says webhook delivery isn't guaranteed, so polling would be needed regardless |
| 2026-12-16 | Any bulk failure falls back to paged reads (capped, marked truncated) and is logged with the reason | Shopify withdraws bulk access after 60 days without use, and it needs an IP allowlist; a scan must never fail because of that |
| 2026-12-16 | Bulk variants are sorted by numeric ID before classifying | Same order as paged reads, so the plan limit picks the same variants |
| 2026-12-16 | Bulk queries need an IP allowlist in the Dev Dashboard. Dev app: the developer's current home IP (update it if it changes); production app: the OCI server's fixed IP (P9) | Shopify requires it to enable bulk queries |
| 2026-12-16 | Dead stock page: scan in a background job, wait up to 3 s, else show progress and poll every second | Small stores see no change; big stores (bulk, minutes) get feedback instead of a timed-out request |
| 2026-12-16 | Finished scans reused for 30 min per shop + window + "include new" (inputs fingerprinted: exclusions, plan limit, locations); cleared after apply/revert/restore; Rescan button | Marking, tab switches and returning to the page don't rescan a big store; price changes always show fresh numbers |
| 2026-12-16 | "Not dead" marks applied after the scan (`applyMarks`), not inside it. A marked variant keeps its scanned level (e.g. Seasonal if it sold last season) but stays out of every count | Lets a cached scan serve mark/unmark instantly; the old "marked stays Dead" was a side effect, not a rule |
| 2026-12-16 | Scan jobs live in memory, so the app must run as ONE Node process (PM2 fork mode, 1 instance) | No queue/Redis needed at this size; several processes would each scan separately |
| 2026-12-17 | "Big store?" check counts ALL variants (`productVariantsCount(limit: null)`), not in-stock ones | Shopify ignores the stock filter on the count and caps it at 10,000 without `limit: null`; counting all can only pick bulk a little early, never too late |
| 2026-12-17 | Dead stock table shows 100 rows per page (client-side paging) | 10,000 Polaris rows at once froze the admin frame; paging keeps tabs, totals and location filter unchanged |
| 2026-12-17 | The loader still sends every flagged variant to the browser (several MB at 10k); server-side paging deferred | Works at 10k in testing; revisit if beta stores are larger or slower |
| 2026-12-17 | Server OS: Ubuntu 24.04 (arm64) on OCI, not Oracle Linux; Node 24 LTS from NodeSource (same major as local) | Ubuntu has the widest Node/Nginx/Certbot docs; Node major matches development |
| 2026-12-17 | Server DB: MariaDB 10.11 (Ubuntu package). Local XAMPP is MariaDB 10.4 (end of life) — upgrade local to 10.11 before launch to keep "same engine and version" | No supported 10.4 package exists for Ubuntu 24.04; Prisma migrations so far use nothing that differs |
| 2026-12-17 | Node listens on 127.0.0.1:3000 (`HOST`), only Nginx is public; env loaded with `node --env-file=.env` in PM2 | No direct access to the app port; no dotenv package needed |
| 2026-12-17 | `package-lock.json` is committed (removed from the template's .gitignore) | `npm ci` on the server installs exactly the tested versions |
| 2026-12-17 | Only 22, 80 and 443 open to the internet; app port 3000 and DB 3306 stay closed in both firewalls | Nginx is the only public entry; the DB is reached through an SSH tunnel |
| 2026-12-17 | Deploys build on the server from git (`deploy.sh`), checked out detached at a ref; no CI/CD or Docker yet | One small server; a rollback is `deploy.sh <previous sha>` while migrations stay backward compatible |
| 2026-12-17 | Accept ~2 s downtime per deploy (one fork-mode process restarts); no zero-downtime reload | A second process isn't allowed (in-memory scan jobs, P8.2); Shopify retries webhooks that fail |
| 2026-12-17 | Server reads the repo with a read-only GitHub deploy key for the app user | No personal token on the server; access limited to this repo, read only |
| 2026-12-17 | Cron reads `CRON_SECRET` from `.env` via `deploy/cron-daily-scan.sh`, not written in the crontab | One place for the secret; `crontab -l` doesn't reveal it |
| 2026-12-17 | Public `GET /healthz` (200 "ok" / 503 when the DB is down) | Deploy script waits on it; the P9.5 uptime monitor will use it |
| 2026-12-17 | Production is a separate Shopify app; its `shopify.app.production.toml` is generated from `shopify.app.toml` (`--check` before every `shopify app deploy`) | The dev app keeps working with tunnels/localhost; webhooks and scopes can't drift between the two |
| 2026-12-17 | Backups encrypted with age to a public key; the private key never on the server | Dumps contain shop access tokens; a server break-in can't read old backups |
| 2026-12-17 | Off-server copy in OCI Object Storage (Always Free), written by the VM's instance principal with create/inspect only; lifecycle deletes after 29 days; 7 days kept on the VM | No access keys on the server; the server can't delete backups; matches the 30-day promise in the privacy policy |
| 2026-12-17 | Dumps without `CREATE DATABASE` (restore into any name); restore test on the PC before ticking P9.4 | An untested backup isn't a backup; testing must not overwrite local data |
| 2026-12-17 | Error reporting in-house (`reportError` → PM2 log + throttled email via the existing SMTP), no Sentry-style service for now | No new processor of merchant data to disclose; enough at beta size; revisit if volume grows |
| 2026-12-17 | Redirects, thrown Responses, 4xx route errors and aborted requests are not reported | Bots probing random paths would otherwise use up the 10-emails-per-hour budget |
| 2026-12-17 | Monitoring = external uptime check on `/healthz` + heartbeats (dead man's switch) for the daily scan and backup | Each catches what the others can't: a down VM sends no email, a stopped cron throws no error |
| 2026-12-17 | Name stays open; Stalo and Clearo dropped after screening; Idlo kept only as a fallback (likely not registrable as a trademark) | Existing software trademarks / apps with the same or similar name; an unregistrable brand can't stop copycats |
| 2026-12-17 | Listing name = brand first, ≤ 30 characters; "{Name} – Dead Stock Clearance" only if the brand has ≤ 7 characters, else "{Name} – Dead Stock" | Shopify App Store rule 4.1 / best practice 5.A.1 |
| 2026-12-17 | App icon is symbol-only (price tag + down-then-up arrow), rendered from SVG by a script | Shopify discourages text in icons; survives the naming decision; re-renderable without design tools |
| 2026-12-17 | Beta merchants install the public production app from a **limited-visibility** listing; custom distribution rejected | Custom distribution = one store/Plus org per app, no Shopify billing, can't be switched later; a limited listing becomes fully visible without reinstalls |
| 2026-12-17 | Keep the Shopify Billing API (not the newer Shopify App Pricing) | Plans, gates and charge flow are built and tested (P6); App Pricing opt-in is one-way; both satisfy requirement 1.2.1 |
| 2026-12-17 | Beta offer = Scale free for 90 days via a `BetaAccess` row; effective plan = higher of paid plan and active grant | No fake charges or discount codes; a merchant can subscribe during the beta and keep the plan; expiry needs no job — the date is checked on each request |
| 2026-12-17 | Beta grants are managed with a CLI script on the server, no admin UI | 10–25 shops; no admin login to build and secure |
| 2026-12-17 | Beta grants are deleted on shop/redact like all shop data (churn/conversion counts: anonymous counters, P10.3) | Privacy promise (P7) beats metrics convenience |
| 2026-12-17 | Launch metrics from anonymous monthly counters (`MetricCounter`: month, key, value — no shop domain) plus live tables; no event log with shop IDs | Shop data must go on shop/redact, but churn and conversion need uninstalled shops; aggregate counts aren't merchant data |
| 2026-12-17 | Churn = paying shops lost in a month ÷ paying at month start (snapshot by the first daily scan of the month); conversion = per install-month cohort, first real charge ever (resubscribing isn't a second conversion) | Matches the P10.4 targets; cohorts stop new installs from hiding a low conversion rate |
| 2026-12-17 | Dev stores and test charges never counted; dev status from `shop.plan.partnerDevelopment` at install and on every plan sync; unknown status counts | App reviewers and our own testing would otherwise inflate installs |
| 2026-12-17 | False-flag target ≤ 10% (proposal, not from the business case) | Gives P10.4 a quality bar next to conversion and churn; revisit with beta data |
| 2026-12-17 | Metrics read via a CRON_SECRET internal route + `deploy/metrics.sh` on the server, no dashboard | Same as beta grants: few shops, no admin login to build and secure |
| 2026-12-17 | Go/no-go report gives a suggestion (GO / NO-GO / WAIT), never decides; a criterion below its minimum data is "too little data", not met or missed | 10–25 beta shops give 1–3 paying shops: a percentage from that is noise; the decision stays with us and is recorded in docs/GO-NO-GO.md |
| 2026-12-17 | Conversion counts only cohorts whose install month ended ≥ 120 days ago | Beta shops get 90 days free + 14-day trial; younger cohorts would read as ~0% |
| 2026-12-17 | With churn still "too little data", GO is allowed if conversion and false flags are met and the day-80 interviews back it; a price-changing/restore bug is a NO-GO regardless | Churn can't be measured on a few shops before launch; wrong prices break trust faster than any metric shows |
| 2026-12-17 | No shop-domain form in production (public page and `/auth/login`); kept outside production for local testing | App Store requirement 2.3.1: install only from Shopify surfaces |
| 2026-12-17 | Keep the "Include new products" switch as a normal feature (label without "for testing"); testing instructions point reviewers to it | Review stores only have new products, so detection would show nothing; product age can't be faked |
| 2026-12-17 | One Admin API version everywhere: 2026-10 (app, webhooks, events, codegen); upgrade all together | 2027-01 wasn't stable yet; mixed versions mean webhook payloads and queries can differ in shape |
| 2026-12-18 | Domain `pxlnxt-apps.com` (Hostinger), a company domain rather than one named after the app; app host `deadstock.pxlnxt-apps.com` (proposed, can change until the first deploy) | The server and production app no longer wait for the final name; a rename later needs no new URL; other apps can use other subdomains |
| 2026-12-18 | Future apps share one VM: per app its own repo, subdomain, Linux user, folder, port and database (DEPLOY.md); deploy scripts stay specific to this app until a second one exists | One free VM is enough to start; separate users and databases keep the apps apart; generalising now would be guesswork |
| 2026-12-18 | Deploy scripts work on OCI and on a plain Ubuntu VPS (Hostinger KVM 2 is the fallback while OCI A1 is out of capacity); the host is decided when a server exists | Same steps and user (`ubuntu`) on both; `prepare-vps.sh` covers the root login, `open-ports.sh` picks iptables or ufw |
| 2026-12-18 | Off OCI, backups still go to the OCI bucket, through a write-only upload link (pre-authenticated request) plus a 14-day retention rule | No new account or cost, a copy at another company, and the server still can't read or delete backups. Trade-off: the link expires yearly; the heartbeat reports it |

## 8. Open questions

- Final app name (domain settled 2026-12-18: `pxlnxt-apps.com`) — dev app currently "clearance - local". Screened 2026-12-17 (docs/LISTING.md §1): Stalo and Clearo clash with existing marks/apps; Idlo is usable but likely not registrable (Article 6ter IGO abbreviation); Driftstock cleanest so far. Listing name max 30 characters, brand first: with " – Dead Stock Clearance" the brand can have 7 characters at most. Official trademark search before using the name in the listing.
- Host: OCI or Hostinger. On Hostinger, update *Service providers* on the privacy page before the first deploy (DEPLOY.md, Before you start).
- Legal entity name/address for the privacy policy, real `SUPPORT_EMAIL`, and a review of the policy text before listing *(P7.3)*
- Email provider for the digest *(P4.3: any SMTP provider works; pick one before deploy and set up SPF/DKIM for the sending domain)*
- Should auto-rules be Starter or Growth only?
- Per-location sales ("dead in Warehouse B, selling in Store A")? Needs fulfillment/POS locations per order; decide after beta feedback (P5.5 shows stock per location only).
- Do we support stores with multiple currencies / markets in v1? *(P1.6: percentage price lists work; fixed market prices are skipped. Applying to fixed prices too would need `write_markets` / price list updates.)*