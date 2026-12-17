# App Store listing (P10.1, used again in P10.5)

Status (2026-12-17): **name not chosen yet** (`APP_NAME` in `app/lib/brand.ts` is still the generic
"Dead Stock Clearance"). Everything here is written so the name drops in at `{Name}`.

## 1. Name

**Rules** (Shopify App Store requirements 4.1, best practices 5.A.1):
- **30 characters at most**, brand **first** (not a generic descriptor first), distinctive, not
  confusingly similar to another app, developer or brand.
- The name in `shopify.app.toml` and in the listing must match or share their words.

**What that means for "{Name} – Dead Stock Clearance"** (CLAUDE.md format): the suffix
" – Dead Stock Clearance" is 23 characters, so **the brand can have at most 7**.
Longer brands need a shorter suffix, e.g. "{Name} – Dead Stock" (13 characters for the brand).
`APP_NAME` alone ("Dead Stock Clearance") can't be the listing name: it's a generic descriptor.

**Screening of the candidates** (quick checks on 2026-12-17, not a legal clearance):

| Name | Domains (no NS record = likely free) | Clashes found | Verdict |
|---|---|---|---|
| Idlo | .com taken; .app, .io, .co free | "IDLO" = International Development Law Organization, notified under Paris Convention **Article 6ter** (protected IGO abbreviation): trademark offices refuse marks containing it | Usable, but likely **can't be registered** as a trademark |
| Stalo | .com, .app, .co taken; .io free | **Live US registration STALO, class 42** (software/SaaS), Stalo Group LLC; another in class 10; a Brazilian AI customer-service SaaS | No |
| Clearo | .com, .app, .io taken; .co free | "Clearo" AI productivity app (Capterra); CLEARO2 registered in the UK; many "Clear…" clearance apps on Shopify (ClearShelf, ClearStock, Clearix, ClearanceAI, Clearance Flow) | No |
| Driftstock | .com taken; .app, .io free | none found; nearest: "Driftwatch" (inventory sync app) | Cleanest so far; 10 letters → needs the short suffix |
| Recoupa | .com taken; .app, .io free | two "Recoup" Shopify apps (chargebacks), RECOUP filings for software | No |
| StockRevive | .com taken; .app, .io free | "Nimvexa Stock Revival", a dead-stock app (Sept 2026) | No |

Before buying a domain: search the chosen name in the USPTO, EUIPO and WIPO Global Brand Database
(or ask a trademark attorney), classes 9 and 42.

**When the name is chosen:** set `APP_NAME`, run `make-production-toml.mjs` (listing name comes from it),
check the 30-character limit, then take the screenshots (the admin sidebar shows the app's name).

## 2. Listing text (drafts, counted)

| Field | Limit | Draft | Length |
|---|---|---|---|
| App name | 30 | `{Name} – Dead Stock Clearance` (brand ≤ 7) or `{Name} – Dead Stock` | — |
| Card subtitle | none stated; benefits, no keywords/stats | Find dead stock, clear it with safe markdowns, restore prices when it sells | 75 |
| Introduction | 100 | Turn stuck inventory back into cash with markdowns you approve and prices that restore themselves. | 98 |

**Details** (500; 464 used):
> Finds variants that have not sold in 30, 45 or 60 days and shows why each one is flagged. Seasonal sellers and slow but steady items are kept apart from dead stock, so you do not discount the wrong products. You choose what to clear: the app lowers the price, keeps the original as the compare-at price and stops at the price floor you set from your cost. When a cleared item sells, its price is restored automatically, and every change can be undone in one click.

**Features** (80 each):
1. Flags dead, at-risk and slow variants with the reason for each one (66)
2. Keeps seasonal and steady sellers out of your clearance list (60)
3. Markdowns with compare-at price, a cost-based floor and one-click undo (70)
4. Restores the original price automatically when an item sells again (66)
5. Shows the cash recovered from every cleared item (48)
6. Stock by location, a weekly email summary and an optional automatic rule (72)

**Search terms** (5): dead stock · slow moving inventory · clearance · markdown · overstock

**Categories/tags**: pick the inventory / merchandising and pricing categories that match; no extras (4.3.5).

**Pricing details** (only place prices may appear; billing = recurring, one plan marked Free; from `app/lib/plans.ts`):

| Plan | Price | Variants | Adds |
|---|---|---|---|
| Free | $0 | 200 | dead/at-risk/slow stock with reasons, manual clearance + revert, automatic price restore, cash recovered |
| Starter | $12 / 30 days | 1,000 | everything in Free |
| Growth | $29 / 30 days | 5,000 | automatic clearance rule, weekly email digest, multi-location view |
| Scale | $59 / 30 days | unlimited | everything in Growth |

14-day free trial on paid plans. Plan changes inside the app, no support contact needed (1.2.3: already true).

**Never in the listing, icon or images** (top rejection causes): statistics or results ("recover 30%…"),
"the best / the only / the first", guarantees, testimonials or reviews, prices outside Pricing details,
Shopify logos or trademarks, features the app doesn't have, other apps of ours.

## 3. Icon

`docs/listing/icon.svg` → `docs/listing/icon-1200.png` (`node docs/listing/render-icon.mjs`, uses headless
Chrome/Edge, checks the size). 1200×1200 PNG, no text, square (Shopify rounds the corners), bold colours:
a price tag with an arrow that goes down (markdown) and back up (sold, price restored).
Name-independent, so it survives any naming decision. Colours: `#1B4D3E` green, `#F4F1E8` cream, `#E0592A` orange.

## 4. Screenshots (take after the name is set and on the production app)

1600×900 (16:9), 3–6 desktop images, at least one of the real UI; no browser window or desktop, no
personal data, no prices/reviews/statistics, no Shopify trademarks, no near-duplicates; alt text for each.

| # | Screen | Shows | Alt text (draft) |
|---|---|---|---|
| 1 | Dead stock, Dead tab | flagged variants with reasons, value tied up | List of dead variants with the reason each one was flagged |
| 2 | Dead stock, Seasonal tab | why a variant is *not* treated as dead | Seasonal variants kept out of the clearance list |
| 3 | Apply clearance (confirmation) | discount, compare-at, cost floor, preview | Markdown preview with compare-at price and cost floor |
| 4 | Clearance history / action detail | restored items, cash recovered, revert | Cleared items with cash recovered and one-click revert |
| 5 | Settings | window, discount, floor, exclusions | Settings for detection window, discount and exclusions |
| 6 | Location view | stock per location | Dead stock broken down by store location |

Demo data: a development store with realistic products (not "P83 Load Test"), some sales in the window,
one seasonal pattern, two locations. Capture at 1600×900 content size, crop to the admin + app area.

**Feature media**: a 2–3 minute promotional video is preferred; otherwise one 1600×900 image with a single
focal point on a solid background (contrast ≥ 4.5:1), alt text, no Shopify logo, not repeating the subtitle.

## 5. Review submission (P10.5)

- **Screencast** (English): install → onboarding → scan → apply clearance → simulated sale → automatic
  restore → revert. Expected result stated for each step.
- **Testing instructions**: the app uses Shopify login only (no separate account), so no credentials;
  say which demo store has the data and how to trigger a sale.
- **Demo store URL** with short instructions; **privacy policy** = `https://<domain>/privacy`;
  **emergency developer contact** in the Partner Dashboard; support email = `SUPPORT_EMAIL`.

Sources: [App Store requirements](https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements),
[Listing best practices](https://shopify.dev/docs/apps/launch/shopify-app-store/best-practices) (read 2026-12-17).
