# App review submission (P10.5)

Two steps, in this order (see docs/BETA.md §1):

1. **Submit for review with limited visibility** → beta merchants install from the listing URL.
2. **After the P10.4 GO** → make the listing fully visible, ask beta merchants for reviews.

Listing text, name rules, icon and screenshots: `docs/LISTING.md`.

## 1. Requirements self-audit (2026-12-17)

Checked against the [App Store requirements](https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements)
(page read 2026-12-17). Only requirements that apply to an embedded admin app with billing are listed;
sales-channel, payments, checkout, theme, POS, subscription and similar sections don't apply.
Re-check the page right before submitting; it changes without a version number.

| Req. | What it asks | Status | Evidence / what's left |
|---|---|---|---|
| 1.1.1 | Session tokens; works without third-party cookies/local storage (incognito) | ✅ code | Template auth (`authenticate.admin`), no `localStorage`/`sessionStorage`/`document.cookie` in app code. **Do:** open the production app once in a Chrome incognito window. |
| 1.1.4 | Only factual information | ✅ | Cash recovered = real sales of cleared items (P2) |
| 1.2.1 | Billing API or App Pricing | ✅ | Shopify Billing API (P6, decision 2026-12-17) |
| 1.2.2 | Charges accept/decline; approval asked again after reinstall | ✅ | Uninstall resets the cached plan to Free (`markUninstalled`); Plans page asks for approval again |
| 1.2.3 | Up/downgrade without support or reinstall; charges in admin history | ✅ | Plans page: change plan, cancel → Free (`billing.cancel`, prorated) |
| 1.3.1 | No incentives for reviews; neutral wording | ✅ | No in-app review prompts. Beta emails ask neutrally, after the beta, not tied to the free plan (docs/BETA.md §6 q8) |
| 2.1.1–2.1.2 | No errors that block the review | ⚠️ | Reviewers' stores have only new products → nothing is "dead" by default. Testing instructions (§2) tell them to use **Include new products**; label no longer says "(for testing)". **Do:** full run on the production app before submitting. |
| 2.1.3 | Operable through a UI | ✅ | All features in the embedded admin UI |
| 2.1.4 | Synced data accurate | ✅ | Prices written via `productVariantsBulkUpdate`, read back from Shopify; restore and revert tested (P1–P2) |
| 2.2.1 / 2.2.2 | Uses Shopify APIs; embedded experience | ✅ | Everything inside the admin; weekly email links back into the app |
| 2.2.3 | Latest App Bridge, script first | ✅ | Template `AppProvider` injects `app-bridge.js` first. **Do:** check the production page source once. |
| 2.2.4 | GraphQL Admin API only | ✅ | No REST calls (`admin.rest` unused) |
| 2.3.1 | Install only from Shopify surfaces; never ask for a shop domain | ✅ fixed | The template's public page and `/auth/login` asked for a shop domain. Now: production shows no form (only "open it from your Shopify admin"); Shopify's own `?shop=` redirect to OAuth still works. Checked on a production build. |
| 2.3.2–2.3.4 | OAuth immediately on (re)install, then the app UI | ✅ | Shopify-managed install (scopes in `shopify.app.toml`); onboarding starts after auth. **Do:** reinstall test on the production app. |
| 3.1.1 | Valid TLS everywhere | ⏳ | Let's Encrypt on the VM (P9.1–P9.3, not run yet) |
| 3.1.2 | Expiring offline tokens | ✅ | `future.expiringOfflineAccessTokens: true` |
| 3.2 | Only necessary scopes; be ready to justify | ✅ | See §3 for the justification text |
| 3.2.1 | `read_all_orders` only if needed | ✅ | Not requested (P5.2 waits for it; would need justification then) |
| — | Protected customer data | ⏳ | `read_orders` needs the protected customer data request in the Partner Dashboard **for the production app** (done for the dev app in P2.1). Answer as before: no customer fields used; orders webhook limited with `include_fields`. |
| 4.1.1 / 4.1.2 | TOML name = listing name; distinctive brand | ⏳ | Generated from `APP_NAME` (P9.4); name still open (P10.1) |
| 4.2.x / 4.3.x / 4.4.x | Pricing only in Pricing details; no stats, claims, testimonials; real UI screenshots | ⏳ | Drafts in docs/LISTING.md follow these; screenshots after the name |
| 4.3.8 | State required permissions / geography | ✅ | No geographic limits; listing mentions it reads orders and changes prices (LISTING.md) |
| 4.5.2 | No leftover sales-channel config | ✅ | None configured |
| 4.5.3 | Screencast of onboarding + core features, English | ⏳ | Script in §4; record on the production app |
| 4.5.4 / 4.5.5 | Credentials in testing instructions | ✅ n/a | No separate login; Shopify auth only (say so in §2) |
| 4.5.6 | Emergency developer contact | ⏳ | Partner Dashboard → account settings (your action) |

Other things noticed while auditing:

- **API versions aligned (2026-12-17):** app (`ApiVersion.October26`), webhooks and events all on `2026-10`
  (webhooks were on `2027-01`, not yet stable). Checked: config pushed to the dev app, test orders/create and
  customers/data_request webhooks at 2026-10 delivered and handled. When upgrading later, change all three
  together (`shopify.server.ts`, `.graphqlrc.ts`, both `api_version` lines in `shopify.app.toml`).
- Public page at the app URL now has the app's name, a short description, privacy policy and support
  email, instead of the template placeholder text.

## 2. Testing instructions (paste into the submission form)

> **No separate account is needed**: the app uses Shopify login only.
>
> 1. Install the app. You land on the onboarding screen; check the starting settings (detection window, discount, minimum margin) and click **Finish setup**.
> 2. Open **Dead stock**. A new test store has only recently created products, which the app skips by
>    default (a product can't be "dead" before it is older than the window). Click **Include new products**
>    to list them.
> 3. Select one or two variants and click **Apply 20% clearance to N**, then confirm. Products without a cost are skipped
>    on purpose: the app never discounts below cost. To include a product, set its **Cost per item** in
>    the product's variant first.
> 4. Check the product in the admin: price lowered, original price shown as compare-at price.
> 5. Create a test order for one cleared variant (Orders → Create order → mark as paid). Within a minute the
>    price returns to the original, and Home shows the sale under **Cash recovered**.
> 6. **Clearance history** → open the clearance → **Revert all** (or **Revert** per variant) puts the prices back.
> 7. **Plans**: choose any plan to see the Shopify approval screen (test charges on development stores).
> 8. **Settings**: detection window, discount, minimum margin, exclusions, automatic clearance (Growth plan
>    and up), weekly email.
>
> Demo store with data: {demo store URL} — collaborator access on request.
> Privacy policy: https://deadstock.pxlnxt-apps.com/privacy. Support: {SUPPORT_EMAIL}.

Check every step against the production app before submitting; fix the wording if a label changed.

## 3. Scope justification

| Scope | Why |
|---|---|
| `write_products` | Lower the price and set the compare-at price of the variants the merchant puts on clearance, and restore them (`productVariantsBulkUpdate`). Also reads products, variants, costs and collections for detection and exclusions. |
| `read_orders` | Detect which variants sold in the window (no sale = dead stock) and count sales of cleared items to restore prices and report cash recovered. No customer fields are read; the orders webhook uses `include_fields` (id, created_at, test, currency, line_items). |
| `read_inventory` | Stock quantity per variant and location: only variants in stock can be dead, and value tied up = price × quantity. |
| `read_locations` | Location names for the per-location stock view (multi-location stores). |

## 4. Screencast script (≈ 4–5 minutes, English, production app on the demo store)

| # | Show | Say / caption |
|---|---|---|
| 1 | App Store listing → Install → permissions screen | "Install from the listing; Shopify asks for permissions first." |
| 2 | Onboarding | "Pick how long without a sale counts as dead stock." |
| 3 | Dead stock page: levels, value tied up, reasons | "Variants in stock with no sale in the window, ranked by value tied up." |
| 4 | Mark one item "not dead" (reason: seasonal) | "Merchants can tell the app it's wrong; that item stops being flagged." |
| 5 | Select variants → Apply 20% clearance → confirm dialog | "Markdowns only on approval, never below cost plus the minimum margin." |
| 6 | Product in admin: new price + compare-at | "Price lowered, original kept as compare-at price." |
| 7 | Create test order → back to the app | "When a cleared item sells, its price is restored automatically." |
| 8 | Home: Cash recovered, trend | "Sales of cleared items, in the store's currency." |
| 9 | Clearance history → Revert all | "Every change can be undone in one click." |
| 10 | Settings: auto rule, exclusions, weekly email | "Optional automatic clearance with the same safeguards." |
| 11 | Plans → choose plan → approval screen → back | "Billing through Shopify; change or cancel any time." |
| 12 | Help page | "Support contact and what happens to data on uninstall." |

## 5. Demo store

- Development store on the production app, ~30 products: some with cost set and some without (shows the
  "skipped: no cost" safeguard), 2 locations, a few orders.
- Products are new, so "Include new products" is needed (step 2 above). Real age can't be faked
  (`createdAt` is set by Shopify).
- Add a staff/collaborator account only if Shopify asks for it.

## 6. Submission steps (your actions in the Partner Dashboard)

1. Production app deployed and working (DEPLOY.md, P9.x), `npm run deploy:shopify`.
2. Protected customer data request for the production app (§1).
3. Emergency developer contact (§1, 4.5.6).
4. Listing: name, icon (`docs/listing/icon-1200.png`), screenshots, text (LISTING.md), pricing details,
   privacy policy URL, support email, **visibility: limited**.
5. Testing instructions (§2), screencast (§4), scope answers (§3).
6. Submit. Answer reviewer emails within 1–2 working days; fixes go out through the normal deploy.
7. Approved → start the beta (docs/BETA.md). After the P10.4 GO → switch the listing to fully visible.
