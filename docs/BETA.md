# Private beta (P10.2)

Goal: 10–25 real merchants use the app for about 90 days. The beta should tell us whether detection is
accurate (few false flags), whether merchants act on it, and whether they would pay (feeds P10.3 / P10.4).

## 1. How merchants get the app

Real merchants can't install the dev app ("clearance - local"). Of the two install routes:

| Route | Verdict |
|---|---|
| **Custom distribution** (install link per store) | Rejected. Works for one store or one Plus organization only, can't use Shopify billing, and the distribution method can't be changed later. |
| **Public app, listing with limited visibility** | **Used.** Installable from the listing URL, not searchable in the App Store, and can be made fully visible after the beta without reinstalling. Needs Shopify's app review first. |

That means the order is:

1. Production app + server (P9.1–P9.5, P9.4 production app).
2. Listing + app review with **limited visibility** (the review part of P10.5 moves before the beta).
3. Beta: send the listing URL to beta merchants, grant beta access (below).
4. After P10.4 "go": switch the listing to fully visible and ask beta merchants for reviews (rest of P10.5).

## 2. Beta offer

- **Scale plan free during the beta** (default 90 days), no charge, no card.
  Granted per shop with `scripts/beta.mjs`; stored in the `BetaAccess` table.
- The app uses whichever is higher: the paid plan or the beta plan (`effectivePlan` in `app/lib/plans.ts`).
  Billing stays on the Shopify Billing API, so a merchant can pick a paid plan at any time (and keeps it after the beta).
- 14 days before the end, the Home and Plans pages show a "beta ends in N days" banner with a link to Plans.
- At the end, the shop falls back to its paid plan or Free. Nothing in the store changes: prices on clearance
  still restore automatically, and features above the plan simply lock (same as a downgrade, P6.3).

## 3. Granting access (on the server)

Run as the app user in `/srv/deadstock`, so the production `.env` is used:

```bash
cd /srv/deadstock
node --env-file=.env scripts/beta.mjs list
node --env-file=.env scripts/beta.mjs add some-store.myshopify.com              # 90 days of Scale
node --env-file=.env scripts/beta.mjs add some-store.myshopify.com --days 120
node --env-file=.env scripts/beta.mjs add some-store.myshopify.com --until 2027-04-30
node --env-file=.env scripts/beta.mjs end some-store.myshopify.com              # ends now, row kept
```

- Shop must be the `*.myshopify.com` domain (shown in the Shopify admin URL / app's Help page), not the custom domain.
- A grant can be added before the merchant installs; `list` shows whether the shop is installed.
- Running `add` again for the same shop replaces the end date (use it to extend).
- Grants are deleted with the rest of the shop's data on `shop/redact` (48 h after uninstall).

## 4. Who to recruit

Aim for a mix, not just friends' stores:

- 10–25 stores on Shopify with **at least ~200 variants** and **at least ~3 months of orders** (otherwise there is nothing to detect).
- Mix of verticals: apparel/shoes (sizes and colours → lots of slow variants), home/gifts (seasonal), beauty or accessories.
- At least 3 stores with **more than one location**, at least 2 with **over 5,000 variants** (bulk scan path, P8).
- Owners or managers who make pricing decisions and will answer a few questions.

Channels: own network, Shopify Community forums, Facebook/Reddit groups for Shopify merchants (follow each group's rules
on self-promotion), Shopify Partner Slack/Discord, agencies with several merchant clients.

### Message draft

> Subject: Free beta: find the stock that isn't selling in your Shopify store
>
> Hi {first name},
>
> I'm building a Shopify app that finds dead and slow-moving stock, puts it on clearance only when you approve,
> and puts the price back automatically once it sells again. It also shows how much cash those sales brought back.
>
> I'm looking for {10–25} stores to try it free for 90 days (all features, no card) and tell me where it gets things
> wrong. It takes about 10 minutes to install and look at the first results; after that, a short check-in every few weeks.
>
> Nothing changes in your store unless you click to apply it, and every price change can be undone in one click.
>
> Interested? Reply and I'll send the install link.
>
> {name}

(Use `APP_NAME` once the name is final; no brand in this draft on purpose.)

## 5. Onboarding checklist (per merchant)

1. Merchant replies → note their shop domain in the beta sheet (see §7).
2. `beta.mjs add <shop>` on the server.
3. Send the limited-visibility listing URL + a 3-line how-to: open Dead stock → check the list → apply a test clearance on 1–2 items.
4. After the first scan, look at their result counts together (call or screenshare if they want) and ask question 1 below.
5. Calendar reminders: day 14, day 45, day 80 check-ins.

## 6. Feedback questions

Day 14:
1. Of the items flagged as dead, which ones are **not** dead to you (seasonal, new, made to order, other)? → false-flag rate
2. Did you apply a clearance? If not, what stopped you?
3. What did you expect the app to do that it didn't?

Day 45:
4. Has anything sold on clearance? Does the "cash recovered" figure match what you'd expect?
5. Did any price restore surprise you?
6. Would the weekly email make you open the app?

Day 80 (before the end):
7. Would you pay for it? Which plan from the Plans page fits your store, and is the price right?
8. Can we quote you / would you leave a review when the app goes public?

## 7. What to track (input for P10.3)

**In the app** — `deploy/metrics.sh` on the server (see DEPLOY.md) prints:

- per installed shop: plan, beta end, onboarded, clearances, cash recovered (all time / 30 days), false-flag rate
- overall false-flag rate (latest scan per shop: marked "not dead" ÷ (still listed + marked)) and the reasons
- per month: installs, reinstalls, uninstalls, paying at month start, started/stopped paying, churn, cohort conversion
  (and how many converted while their beta was still running)

The month figures are anonymous counters that survive the deletion of an uninstalled shop's data; dev stores and test
charges are never counted. Beta conversion is skewed by design (a free Scale plan delays paying), so read the
"(in beta)" column and the cohorts whose beta has ended.

**Outside the app** — a short sheet per beta shop (not in the app database, not in git: it holds names and emails):

| Field | Source |
|---|---|
| Shop domain, contact, vertical, variant count, locations | onboarding |
| "Not really dead" items they named on the day-14 call, and why | question 1 (cross-check with the in-app marks) |
| Answers to the day-45 / day-80 questions; would pay? which plan? | check-ins |
| Uninstall date and reason, if they tell us | email / call |

## 8. End of beta

- Day 76 (14 days before): banners appear in the app; send a short email with the same message and a thank-you.
- Day 90: grant expires automatically. Shops on Free keep detection and manual clearance up to 200 variants.
- Shops that helped a lot: extend with `beta.mjs add <shop> --days N` (decide case by case; note it in the sheet).
