# Go / no-go on public launch (P10.4)

The question: after the private beta (docs/BETA.md), do we make the App Store listing fully visible and
start marketing (P10.5), or fix something first?

The numbers give a **suggestion**; the decision is ours and is written down at the end of this file.

## 1. When

Earliest: when the first beta cohort is **120 days** past the end of its install month
(90-day beta + 14-day trial + slack). Before that, beta shops haven't been asked to pay yet, so
conversion reads as 0%. With a beta starting in month M, that is roughly the start of month M+5.

## 2. Criteria

`deploy/metrics.sh` (on the server) prints them at the top of the report:

| Criterion | Target | Counts only with | Source |
|---|---|---|---|
| Install → paid conversion | ≥ 12% | ≥ 20 installs in cohorts ≥ 120 days old | business case |
| Monthly churn of paying shops | ≤ 5% | ≥ 2 complete months and ≥ 10 paying shop-months | business case |
| False flags | ≤ 10% | ≥ 5 shops with a scan and ≥ 200 flagged items | our proposal (P10.3) |

- Conversion pools all mature cohorts in the report window (12 months; `--months 24` for more).
- Churn pools complete months: paying shops lost ÷ paying at month start.
- False flags: latest scan per shop, items marked "not dead" ÷ (still listed + marked).

Each criterion is **met**, **missed**, or **too little data**. The report suggests:

- **GO** — all three met
- **NO-GO** — at least one missed (with enough data)
- **WAIT** — nothing missed, but something has too little data

All targets and minimums are constants in `app/lib/metrics.server.ts` (`TARGETS`, `MIN_DATA`, `MATURE_COHORT_DAYS`).

## 3. Reading it with a small beta

10–25 beta shops at 12% conversion means 1–3 paying shops: **churn will very likely stay "too little
data"** at decision time. That's expected. Rules for that case:

- Conversion and false flags **met**, churn **too little data** → a GO is reasonable if the day-80
  interviews (docs/BETA.md §6) show that paying shops use the app weekly and say they'd keep paying.
  Launch, and track churn monthly as the first thing to watch.
- Conversion **too little data** (fewer than 20 mature installs) → recruit more beta shops or wait;
  don't decide on a percentage of 8 shops.
- A criterion only just missed (e.g. 10–12% conversion) → look at *why* before calling it a no-go:
  check the interview answers and the per-shop table.

Also check, outside the numbers:

- [ ] No open bug that changes prices wrongly or fails to restore them (any such bug = NO-GO, whatever the numbers)
- [ ] Daily scan, heartbeats and backups ran without gaps for the last 30 days (P9.4/P9.5)
- [ ] Support load: could we answer every beta email within 1 working day?
- [ ] At least 3 beta merchants willing to leave a review (question 8)
- [ ] Final name, domain and listing copy settled (P10.1)

## 4. What each outcome means

**GO**
1. Make the listing fully visible (Partner Dashboard → listing visibility); no reinstall needed for beta shops.
2. Ask the merchants who said yes to question 8 for a review.
3. Beta grants run out on their own; leave them.
4. Keep running the report monthly; churn becomes the main number.

**NO-GO** — fix the weakest criterion, then run another beta round (new cohort, same rules):

| Missed | Look at first |
|---|---|
| Conversion | Onboarding (did they apply a clearance?), plan limits vs. their variant counts, price points, the value shown on Home |
| Churn | Whether cash recovered keeps growing after month 1; whether shops run out of dead stock to clear |
| False flags | The "not dead" reasons in the report: SEASONAL → seasonality detection, NEW_OR_PREORDER → new-product rules, SELLS_ELSEWHERE → per-location sales (open question) |

**WAIT** — extend the beta for the shops in it (`scripts/beta.mjs add <shop> --days N`), recruit more,
and decide again at the next month start.

## 5. Decision record

Copy this block below for each decision (also add a line to the Decision log in PLAN.md):

```
### YYYY-MM-DD — GO | NO-GO | WAIT
Report suggestion: … (paste the GO / NO-GO table from deploy/metrics.sh)
Beta: N shops, started YYYY-MM-DD
Other checks (§3): …
Decision and why: …
Next step: …
```
