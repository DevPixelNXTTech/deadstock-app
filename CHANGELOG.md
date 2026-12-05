# @shopify/shopify-app-template-react-router

## 2026.10.09
- [#295](https://github.com/Shopify/shopify-app-template-react-router/pull/295) - Update API version to 2026-10. Apps created from this template previously targeted 2025-10, which predates newer Admin API fields such as the `changeFromQuantity` compare-and-swap argument on inventory quantity mutations (available from 2026-01).

## 2026.09.03
- [#280](https://github.com/Shopify/shopify-app-template-react-router/pull/280) - Pin the React Router family to 7.18.2. 7.18.3 tightened action-origin validation to compare the full origin, which made every action return `400 Bad Request` under `shopify app dev` and, in production, behind TLS-terminating proxies that forward to the app over plain HTTP (`react-router-serve` never enables Express `trust proxy`). Fixes [#279](https://github.com/Shopify/shopify-app-template-react-router/issues/279).
- [#280](https://github.com/Shopify/shopify-app-template-react-router/pull/280) - Force `qs` to `^6.16.0` to clear [CVE-2026-82562](https://github.com/advisories/GHSA-x5fp-wj9c-mxmx) and [CVE-2026-82417](https://github.com/advisories/GHSA-4mjr-xmp4-gh2g), which reach the app transitively through `@react-router/serve` → `express@4`.

## 2026.01.08
- [#170](https://github.com/Shopify/shopify-app-template-react-router/pull/170) - Update React Router minimum version to v7.12.0

## 2025.12.11

- [#151](https://github.com/Shopify/shopify-app-template-react-router/pull/151) Update `@shopify/shopify-app-react-router` to v1.1.0 and `@shopify/shopify-app-session-storage-prisma` to v8.0.0, add refresh token fields (`refreshToken` and `refreshTokenExpires`) to Session model in Prisma schema, and adopt the `expiringOfflineAccessTokens` flag for enhanced security through token rotation. See [expiring vs non-expiring offline tokens](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/offline-access-tokens#expiring-vs-non-expiring-offline-tokens) for more information.

## 2025.10.10

- [#95](https://github.com/Shopify/shopify-app-template-react-router/pull/95) Swap the product link for [admin intents](https://shopify.dev/docs/apps/build/admin/admin-intents).

## 2025.10.02

- [#81](https://github.com/Shopify/shopify-app-template-react-router/pull/81) Add shopify global to eslint for ui extensions

## 2025.10.01

- [#79](https://github.com/Shopify/shopify-app-template-react-router/pull/78) Update API version to 2025-10.
- [#77](https://github.com/Shopify/shopify-app-template-react-router/pull/77) Update `@shopify/shopify-app-react-router` to V1.
- [#73](https://github.com/Shopify/shopify-app-template-react-router/pull/73/files) Rename @shopify/app-bridge-ui-types to @shopify/polaris-types

## 2025.08.30

- [#70](https://github.com/Shopify/shopify-app-template-react-router/pull/70/files) Upgrade `@shopify/app-bridge-ui-types` from 0.2.1 to 0.3.1.

## 2025.08.17

- [#58](https://github.com/Shopify/shopify-app-template-react-router/pull/58) Update Shopify & React Router dependencies.  Use Shopify React Router in graphqlrc, not shopify-api
- [#57](https://github.com/Shopify/shopify-app-template-react-router/pull/57) Update Webhook API version in `shopify.app.toml` to `2025-07`
- [#56](https://github.com/Shopify/shopify-app-template-react-router/pull/56) Remove local CLI from package.json in favor of global CLI installation
- [#53](https://github.com/Shopify/shopify-app-template-react-router/pull/53) Add the Shopify Dev MCP to the template

## 2025.08.16

- [#52](https://github.com/Shopify/shopify-app-template-react-router/pull/52) Use `ApiVersion.July25` rather than `LATEST_API_VERSION` in `.graphqlrc`.

## 2025.07.24

- [14](https://github.com/Shopify/shopify-app-template-react-router/pull/14/files) Add [App Bridge web components](https://shopify.dev/docs/api/app-home/app-bridge-web-components) to the template.

## July 2025

Forked the [shopify-app-template repo](https://github.com/Shopify/shopify-app-template-remix)

# @shopify/shopify-app-template-remix

## 2025.03.18

-[#998](https://github.com/Shopify/shopify-app-template-remix/pull/998) Update to Vite 6

## 2025.03.01

- [#982](https://github.com/Shopify/shopify-app-template-remix/pull/982) Add Shopify Dev Assistant extension to the VSCode extension recommendations

## 2025.01.31

- [#952](https://github.com/Shopify/shopify-app-template-remix/pull/952) Update to Shopify App API v2025-01

## 2025.01.23

- [#923](https://github.com/Shopify/shopify-app-template-remix/pull/923) Update `@shopify/shopify-app-session-storage-prisma` to v6.0.0

## 2025.01.8

- [#923](https://github.com/Shopify/shopify-app-template-remix/pull/923) Enable GraphQL autocomplete for Javascript

## 2024.12.19

- [#904](https://github.com/Shopify/shopify-app-template-remix/pull/904) bump `@shopify/app-bridge-react` to latest
-
## 2024.12.18

- [875](https://github.com/Shopify/shopify-app-template-remix/pull/875) Add Scopes Update Webhook
## 2024.12.05

- [#910](https://github.com/Shopify/shopify-app-template-remix/pull/910) Install `openssl` in Docker image to fix Prisma (see [#25817](https://github.com/prisma/prisma/issues/25817#issuecomment-2538544254))
- [#907](https://github.com/Shopify/shopify-app-template-remix/pull/907) Move `@remix-run/fs-routes` to `dependencies` to fix Docker image build
- [#899](https://github.com/Shopify/shopify-app-template-remix/pull/899) Disable v3_singleFetch flag
- [#898](https://github.com/Shopify/shopify-app-template-remix/pull/898) Enable the `removeRest` future flag so new apps aren't tempted to use the REST Admin API.

## 2024.12.04

- [#891](https://github.com/Shopify/shopify-app-template-remix/pull/891) Enable remix future flags.

## 2024.11.26

- [888](https://github.com/Shopify/shopify-app-template-remix/pull/888) Update restResources version to 2024-10

## 2024.11.06

- [881](https://github.com/Shopify/shopify-app-template-remix/pull/881) Update to the productCreate mutation to use the new ProductCreateInput type

## 2024.10.29

- [876](https://github.com/Shopify/shopify-app-template-remix/pull/876) Update shopify-app-remix to v3.4.0 and shopify-app-session-storage-prisma to v5.1.5

## 2024.10.02

- [863](https://github.com/Shopify/shopify-app-template-remix/pull/863) Update to Shopify App API v2024-10 and shopify-app-remix v3.3.2

## 2024.09.18

- [850](https://github.com/Shopify/shopify-app-template-remix/pull/850) Removed "~" import alias

## 2024.09.17

- [842](https://github.com/Shopify/shopify-app-template-remix/pull/842) Move webhook processing to individual routes

## 2024.08.19

Replaced deprecated `productVariantUpdate` with `productVariantsBulkUpdate`

## v2024.08.06

Allow `SHOP_REDACT` webhook to process without admin context

## v2024.07.16

Started tracking changes and releases using calver
@AGENTS.md

# Project: Idlo – Dead Stock Clearance (Shopify app)

Working name **Idlo** (from "idle stock"); App Store listing planned as "Idlo – Dead Stock Clearance".
Not final until the domain, App Store and trademark checks are done.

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
- **Prisma ORM + MySQL 8** (switch the datasource from the template's SQLite; use MySQL locally too)
- Hosting: Oracle Cloud (OCI) Always Free Ampere VM — Node + PM2, Nginx, Let's Encrypt, MySQL on localhost.
  Not shared hosting. No phpMyAdmin/Adminer on the server; use DBeaver/HeidiSQL over an SSH tunnel.
- Editor: VS Code. Project lives in a plain folder (e.g. `C:\dev\deadstock-app`), not XAMPP/OneDrive.

## Current state
- `app/lib/deadStock.server.ts` – detection: variants with stock > 0, ACTIVE product, product older than the window,
  and no order in the window → dead. Sorted by tied-up value (price × qty, i.e. retail value).
- `app/routes/app.dead-stock.tsx` – Dead stock page; 30/45/60-day window; "Include new products (for testing)" toggle.
- `app/routes/app.tsx` – nav (Home, Dead stock). Template "Additional page" removed.
- Scopes: `write_products,read_orders,read_inventory`.
- App runs on the dev store via `npm run dev`.

## Known limits / constraints
- `read_orders` only returns the last 60 days of orders. 90/120-day windows need `read_all_orders` (Shopify approval).
- Scan caps: 2,000 orders and 5,000 variants per page load → move to Bulk Operations for large stores.
- Keep GraphQL query cost under 1,000 points per request.
- Never auto-discount below cost; first-run rules need explicit merchant approval; every price change must be reversible.

## Roadmap (in order)
1. Clearance action: discount selected dead variants (automatic discount), store original prices, one-click revert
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
