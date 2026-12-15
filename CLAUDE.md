@AGENTS.md

# Project: Dead Stock Clearance (Shopify app)

**App name is NOT final.** The dev app in the Partner Dashboard / dev store is named **"clearance - local"**.
Name candidates: Idlo (front-runner), Stalo, Clearo — listing format "<Name> – Dead Stock Clearance".
Don't hard-code a brand name in UI text, emails or code; use a single config constant (e.g. `APP_NAME`).

## What the app does
Finds dead and slow-moving stock in a Shopify store and helps clear it:
detect → merchant-approved clearance action (discount) → restore price automatically once the item sells again.

Market context: the category is crowded (15+ low-priced apps launched in 2026, almost all with 0–1 reviews).
Differentiate on **detection accuracy** (fewer false flags on seasonal / slow-but-healthy SKUs),
**multi-location visibility**, and **proof of cash recovered** — not on feature count.

## Developer
Mohammed — senior Laravel/Vue developer, learning TypeScript + React through this project.
Explain React/TypeScript/Prisma concepts with Laravel equivalents where it helps.

## Stack (decided)
- Shopify official React Router template (TypeScript), Polaris web components (`<s-page>`, `<s-table>` …), App Bridge
- Shopify GraphQL Admin API (version set in `shopify.app.toml`)
- **Prisma ORM + MySQL/MariaDB** (local DB is XAMPP, managed with phpMyAdmin; use the same engine and version on the server)
- Hosting: Oracle Cloud (OCI) Always Free Ampere VM — Node + PM2, Nginx, Let's Encrypt, MySQL on localhost.
  Not shared hosting. No phpMyAdmin/Adminer on the server; use DBeaver/HeidiSQL over an SSH tunnel.
- Editor: VS Code. Project lives in a plain folder (e.g. `C:\dev\deadstock-app`), not XAMPP/OneDrive.

## Current state
- `app/lib/deadStock.server.ts` – detection: variants with stock > 0, ACTIVE product, product older than the window,
  and no order in the window → dead. Sorted by tied-up value (price × qty, i.e. retail value).
- `app/routes/app.dead-stock.tsx` – Dead stock page; 30/45/60-day window; "Include new products (for testing)" toggle.
- `app/routes/app.tsx` – nav (Home, Dead stock). Template "Additional page" removed.
- Scopes: `write_products,read_orders,read_inventory,read_locations`.
- App runs on the dev store via `npm run dev`. Prisma switched to MySQL/MariaDB; project is in git.

## Known limits / constraints
- `read_orders` only returns the last 60 days of orders. 90/120-day windows need `read_all_orders` (Shopify approval).
- Scan caps: 2,000 orders and 5,000 variants per page load → move to Bulk Operations for large stores.
- Keep GraphQL query cost under 1,000 points per request.
- Never auto-discount below cost; first-run rules need explicit merchant approval; every price change must be reversible.

## Build plan
The detailed plan (phases, task IDs, data model, acceptance tests, decision log) is in **docs/PLAN.md**.
Read it before starting any task. When a task is finished: tick its box in docs/PLAN.md, commit with the
task ID in the message (e.g. `P1.3 apply clearance action`), and add any new decision to its Decision log.

## Roadmap summary (in order)
1. Clearance action: lower price + set compare-at price on selected dead variants (not discount codes), store original prices, one-click revert
2. Auto price restore when an item sells again
3. Settings: window, discount %, price floor, exclusions (collection/tag/product)
4. Scheduled scans + weekly email digest
5. Billing (Shopify Billing API): Free (200 variants) / Starter $12 (1,000) / Growth $29 (5,000) / Scale $59 (unlimited)
6. Mandatory privacy webhooks (customers/data_request, customers/redact, shop/redact)
7. Bulk Operations for large stores
8. Deploy to OCI
9. App Store listing + review

## Conventions
- Server-only code in `*.server.ts`; Shopify calls via `authenticate.admin(request)` → `admin.graphql`.
- Run `npm run typecheck` before calling a change done.