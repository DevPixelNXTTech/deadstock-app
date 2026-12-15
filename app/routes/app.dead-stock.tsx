import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { findDeadStock } from "../lib/deadStock.server";
import { LIVE_ITEM_STATUSES, applyClearance } from "../lib/clearance.server";
import { getSettingsValues, isOnboarded } from "../lib/settings.server";
import { ALLOWED_WINDOWS } from "../lib/settings";
import {
  MAX_DISCOUNT_PCT,
  MAX_VARIANTS_PER_ACTION,
  MIN_DISCOUNT_PCT,
  PRESET_DISCOUNTS,
  SKIP_REASON_LABELS,
  discountedCents,
  floorCents,
  isValidDiscount,
  skipReasonFor,
  toCents,
} from "../lib/clearance";
import { flagReason } from "../lib/flagReason";
import { AT_RISK_AFTER_DAYS, FLAGGED_LEVELS, LEVEL_INFO, SLOW_AFTER_DAYS, STOCK_LEVELS } from "../lib/stockLevels";

type FlaggedLevel = (typeof FLAGGED_LEVELS)[number];

const MODAL_ID = "apply-clearance-modal";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const settings = await getSettingsValues(session.shop);
  const requested = Number(url.searchParams.get("days"));
  const windowDays = (ALLOWED_WINDOWS as readonly number[]).includes(requested) ? requested : settings.windowDays;

  // Useful on a fresh dev store, where every product is newer than the window.
  const includeNew = url.searchParams.get("includeNew") === "1";
  const report = await findDeadStock(admin.graphql, windowDays, includeNew, {
    tags: settings.excludedTags,
    collectionIds: settings.excludedCollections,
  });
  const shop = session.shop;

  const live = await prisma.clearanceItem.findMany({
    where: { shop, status: { in: LIVE_ITEM_STATUSES } },
    select: { variantId: true },
  });
  const onClearanceIds = [...new Set(live.map((i) => i.variantId))];

  return {
    report,
    shop,
    includeNew,
    onClearanceIds,
    defaultDiscountPct: settings.defaultDiscountPct,
    minMarginPct: settings.minMarginPct,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  // Hard guarantee (P3.4): no price changes before the merchant approved in onboarding,
  // whatever the browser does.
  if (!(await isOnboarded(session.shop))) {
    return { error: "Finish onboarding first: the app needs your approval before it changes any price." };
  }
  const form = await request.formData();

  const discountPct = Number(form.get("discountPct"));
  if (!isValidDiscount(discountPct)) {
    return { error: `Discount must be a whole number from ${MIN_DISCOUNT_PCT} to ${MAX_DISCOUNT_PCT}%.` };
  }

  const variantIds = [...new Set(form.getAll("variantId").map(String))].filter((id) =>
    id.startsWith("gid://shopify/ProductVariant/"),
  );
  if (variantIds.length === 0) return { error: "Select at least one variant." };
  if (variantIds.length > MAX_VARIANTS_PER_ACTION) {
    return { error: `Select at most ${MAX_VARIANTS_PER_ACTION} variants at a time.` };
  }

  try {
    const result = await applyClearance(admin.graphql, session.shop, variantIds, discountPct);
    return { result };
  } catch (e) {
    // Fails before any price changes only if the first Shopify read or the
    // database write fails; per-product errors are returned in `result.failed`.
    console.error("applyClearance failed", e);
    return { error: `Clearance could not be applied: ${e instanceof Error ? e.message : String(e)}` };
  }
};

/** "Dec 15, 2025"; fixed locale and UTC so server and browser render the same text. */
const shortDate = (iso: string) =>
  new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(iso));

function money(value: number, currency: string) {
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(value);
}

type CheckboxLike = HTMLElement & { checked: boolean; value: string };

export default function DeadStockPage() {
  const { report, shop, includeNew, onClearanceIds, defaultDiscountPct, minMarginPct } =
    useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const storeHandle = shop.replace(".myshopify.com", "");
  const productUrl = (gid: string) =>
    `https://admin.shopify.com/store/${storeHandle}/products/${gid.split("/").pop()}`;

  const onClearance = useMemo(() => new Set(onClearanceIds), [onClearanceIds]);
  const excludedTotal = report.excluded.byTag + report.excluded.byCollection;
  // Which level's table is shown (switching doesn't rescan the store).
  const [level, setLevel] = useState<FlaggedLevel>("DEAD");
  const rows = report.flaggedVariants.filter((v) => v.level === level);
  const reasonContext = {
    windowDays: report.windowDays,
    scannedAt: report.scannedAt,
    seasonFrom: report.seasonality.from,
    seasonTo: report.seasonality.to,
  };
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Start from the discount in Settings; a non-preset value shows in the custom field.
  const [discountPct, setDiscountPct] = useState(defaultDiscountPct);
  const [customPct, setCustomPct] = useState(
    PRESET_DISCOUNTS.includes(defaultDiscountPct) ? "" : String(defaultDiscountPct),
  );
  const tableRef = useRef<HTMLDivElement>(null);
  const customRef = useRef<HTMLDivElement>(null);

  const submitting = fetcher.state !== "idle";
  const result = fetcher.data && "result" in fetcher.data ? fetcher.data.result : null;
  const error = fetcher.data && "error" in fetcher.data ? fetcher.data.error : null;

  // React 18 doesn't wire onChange on custom elements, so listen for the
  // Polaris checkbox's native "change" event ourselves (capture phase).
  useEffect(() => {
    const el = tableRef.current;
    if (!el) return;
    const onChange = (event: Event) => {
      const target = event.target as CheckboxLike;
      if (target.tagName !== "S-CHECKBOX" || !target.value) return;
      setSelected((prev) => {
        const next = new Set(prev);
        if (target.checked) next.add(target.value);
        else next.delete(target.value);
        return next;
      });
    };
    el.addEventListener("change", onChange, true);
    return () => el.removeEventListener("change", onChange, true);
  }, []);

  // Keep the checkboxes in sync when the selection changes from code
  // (select all, clear, after applying).
  useEffect(() => {
    tableRef.current?.querySelectorAll<CheckboxLike>("s-checkbox").forEach((box) => {
      box.checked = selected.has(box.value);
    });
  }, [selected, report, level]);

  // Custom discount field.
  useEffect(() => {
    const el = customRef.current;
    if (!el) return;
    const onInput = (event: Event) => {
      const value = (event.target as HTMLElement & { value: string }).value ?? "";
      setCustomPct(value);
      const pct = Number(value);
      if (value !== "" && isValidDiscount(pct)) setDiscountPct(pct);
    };
    el.addEventListener("input", onInput, true);
    el.addEventListener("change", onInput, true);
    return () => {
      el.removeEventListener("input", onInput, true);
      el.removeEventListener("change", onInput, true);
    };
  }, []);

  // Confirm a successful apply with a toast.
  useEffect(() => {
    if (!result) return;
    if (result.applied.length > 0) {
      shopify.toast.show(`Clearance applied to ${result.applied.length} variant${result.applied.length === 1 ? "" : "s"}`);
    }
  }, [result, shopify]);

  const selectable = rows.filter((v) => !onClearance.has(v.variantId));
  // The selection can span levels (e.g. dead and at-risk variants together).
  const selectedRows = report.flaggedVariants.filter((v) => selected.has(v.variantId));
  const preview = selectedRows.map((v) => {
    const priceCents = toCents(v.price);
    const reason = skipReasonFor({
      priceCents,
      unitCost: v.unitCost,
      discountPct,
      onClearance: onClearance.has(v.variantId),
      minMarginPct,
    });
    return { ...v, newPrice: discountedCents(priceCents, discountPct) / 100, reason };
  });
  const willChange = preview.filter((p) => !p.reason);
  const willSkip = preview.filter((p) => p.reason);
  const customInvalid = customPct !== "" && !isValidDiscount(Number(customPct));

  const variantLabel = (v: { productTitle: string; variantTitle: string }) =>
    v.variantTitle === "Default Title" ? v.productTitle : `${v.productTitle} – ${v.variantTitle}`;

  const apply = () => {
    const data = new FormData();
    data.set("discountPct", String(discountPct));
    for (const id of selected) data.append("variantId", id);
    fetcher.submit(data, { method: "POST" });
    setSelected(new Set());
  };

  return (
    <s-page heading="Dead stock">
      <s-section heading="Summary">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            Products in stock, grouped by their sales in the <s-text type="strong">last {report.windowDays} days</s-text>:
            dead = no sales; at risk and slow = selling, but the stock on hand lasts more than{" "}
            {AT_RISK_AFTER_DAYS} or {SLOW_AFTER_DAYS} days at that rate.
            {includeNew ? " Including products created within that window (judged on their age)." : " Products created within that window are skipped."}
          </s-paragraph>
          <s-stack direction="inline" gap="base">
            {ALLOWED_WINDOWS.map((d) => (
              <s-button key={d} href={`/app/dead-stock?days=${d}${includeNew ? "&includeNew=1" : ""}`} variant={d === report.windowDays ? "primary" : "secondary"}>
                {`${d} days`}
              </s-button>
            ))}
            <s-button
              variant="tertiary"
              href={`/app/dead-stock?days=${report.windowDays}${includeNew ? "" : "&includeNew=1"}`}
            >
              {includeNew ? "Skip new products" : "Include new products (for testing)"}
            </s-button>
          </s-stack>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
            {STOCK_LEVELS.map((l) => (
              <s-box key={l} padding="base" border="base" borderRadius="base">
                <s-stack direction="block" gap="small-200">
                  <s-stack direction="inline">
                    <s-badge tone={LEVEL_INFO[l].tone}>{LEVEL_INFO[l].label}</s-badge>
                  </s-stack>
                  <s-text type="strong">{`${report.levels[l].count} variant${report.levels[l].count === 1 ? "" : "s"}`}</s-text>
                  <s-text color="subdued">{`${money(report.levels[l].value, report.currencyCode)} at retail`}</s-text>
                  <s-text color="subdued">{LEVEL_INFO[l].description}</s-text>
                </s-stack>
              </s-box>
            ))}
          </div>
          {report.seasonality.status === "ON" ? (
            <s-text color="subdued">
              {`Seasonality check is on: items with no sales now that sold between ${shortDate(report.seasonality.from)} and ${shortDate(report.seasonality.to)} are listed as Seasonal and never cleared automatically.`}
            </s-text>
          ) : (
            <s-text color="subdued">
              Seasonality check is off: the app needs access to orders older than 60 days to see last year&apos;s
              sales, so seasonal items may show up as dead.
            </s-text>
          )}
          <s-stack direction="inline" gap="large">
            <s-text color="subdued">Variants in stock checked: {report.variantsInStock}</s-text>
            <s-text color="subdued">Orders scanned: {report.ordersScanned}</s-text>
          </s-stack>
          {excludedTotal > 0 && (
            <s-text color="subdued">
              {`${excludedTotal} more dead variant${excludedTotal === 1 ? " is" : "s are"} hidden by your exclusions` +
                ` (${[
                  report.excluded.byTag && `${report.excluded.byTag} by tag`,
                  report.excluded.byCollection && `${report.excluded.byCollection} by collection`,
                ]
                  .filter(Boolean)
                  .join(", ")}). `}
              <s-link href="/app/settings">Change exclusions</s-link>
            </s-text>
          )}
          {report.truncated && (
            <s-banner tone="warning" heading="Partial scan">
              This store has more orders or products than a single page load can scan. Results may be incomplete.
            </s-banner>
          )}
        </s-stack>
      </s-section>

      {error && (
        <s-banner tone="critical" heading="Clearance not applied">
          {error}
        </s-banner>
      )}

      {result && (
        <s-banner
          tone={result.failed.length > 0 ? "critical" : result.applied.length > 0 ? "success" : "warning"}
          heading={`${result.discountPct}% clearance: ${result.applied.length} applied, ${result.skipped.length} skipped${result.failed.length ? `, ${result.failed.length} failed` : ""}`}
        >
          <s-stack direction="block" gap="small-200">
            {result.applied.map((l) => (
              <s-text key={l.variantId}>
                ✓ {l.title}: {money(Number(l.originalPrice), report.currencyCode)} → {money(Number(l.newPrice), report.currencyCode)}
              </s-text>
            ))}
            {result.skipped.map((l) => (
              <s-text key={l.variantId}>
                Skipped {l.title}: {l.reason}
              </s-text>
            ))}
            {result.failed.map((l) => (
              <s-text key={l.variantId}>
                Failed {l.title}: {l.reason}
              </s-text>
            ))}
            <s-link href={`/app/clearance/${result.actionId}`}>View details in clearance history</s-link>
          </s-stack>
        </s-banner>
      )}

      <s-section heading="Clearance">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            Select variants below, pick a discount, then apply. The price is lowered and the original price is shown
            as the compare-at (strike-through) price. Variants without a unit cost, or that would drop below{" "}
            {minMarginPct > 0 ? `cost plus your ${minMarginPct}% minimum margin` : "cost"}, are skipped.
          </s-paragraph>
          <s-stack direction="inline" gap="base" alignItems="end">
            {PRESET_DISCOUNTS.map((pct) => (
              <s-button
                key={pct}
                variant={customPct === "" && discountPct === pct ? "primary" : "secondary"}
                onClick={() => {
                  setCustomPct("");
                  setDiscountPct(pct);
                }}
              >
                {`${pct}% off`}
              </s-button>
            ))}
            <div ref={customRef}>
              <s-number-field
                label="Custom %"
                defaultValue={customPct}
                min={MIN_DISCOUNT_PCT}
                max={MAX_DISCOUNT_PCT}
                step={1}
                suffix="%"
                error={customInvalid ? `Enter ${MIN_DISCOUNT_PCT}–${MAX_DISCOUNT_PCT}` : undefined}
              />
            </div>
          </s-stack>
          <s-stack direction="inline" gap="base" alignItems="center">
            <s-button
              variant="primary"
              commandFor={MODAL_ID}
              command="--show"
              disabled={selected.size === 0 || submitting || customInvalid || undefined}
              loading={submitting || undefined}
            >
              {`Apply ${discountPct}% clearance${selected.size ? ` to ${selected.size}` : ""}`}
            </s-button>
            <s-button
              variant="tertiary"
              disabled={selectable.length === 0 || undefined}
              onClick={() => setSelected(new Set(selectable.slice(0, MAX_VARIANTS_PER_ACTION).map((v) => v.variantId)))}
            >
              Select all
            </s-button>
            <s-button variant="tertiary" disabled={selected.size === 0 || undefined} onClick={() => setSelected(new Set())}>
              Clear selection
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>

      <s-section heading={`${LEVEL_INFO[level].label} stock, highest value first`} padding="none">
        <s-box padding="base">
          <s-stack direction="inline" gap="small-200">
            {FLAGGED_LEVELS.map((l) => (
              <s-button
                key={l}
                variant={l === level ? "primary" : "secondary"}
                onClick={() => setLevel(l)}
                accessibilityLabel={`Show ${LEVEL_INFO[l].label.toLowerCase()} stock`}
              >
                {`${LEVEL_INFO[l].label} (${report.levels[l].count})`}
              </s-button>
            ))}
          </s-stack>
        </s-box>
        {rows.length === 0 ? (
          <s-box padding="base">
            <s-paragraph>{`No ${LEVEL_INFO[level].label.toLowerCase()} stock found for this window.`}</s-paragraph>
          </s-box>
        ) : (
          <div ref={tableRef}>
            <s-table>
              <s-table-header-row>
                <s-table-header>Select</s-table-header>
                <s-table-header listSlot="primary">Product and why it&apos;s listed</s-table-header>
                <s-table-header format="numeric">In stock</s-table-header>
                <s-table-header format="currency">Price</s-table-header>
                <s-table-header format="currency">Cost</s-table-header>
                <s-table-header format="numeric">{`Sold (${report.windowDays}d)`}</s-table-header>
                <s-table-header format="numeric">Stock lasts</s-table-header>
                <s-table-header format="numeric">Sell-through</s-table-header>
                {level === "SEASONAL" && <s-table-header format="numeric">Sold last season</s-table-header>}
                <s-table-header format="currency">Value tied up</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {rows.map((v) => (
                  <s-table-row key={v.variantId}>
                    <s-table-cell>
                      {onClearance.has(v.variantId) ? (
                        <s-badge tone="info">On clearance</s-badge>
                      ) : (
                        <s-checkbox value={v.variantId} accessibilityLabel={`Select ${variantLabel(v)}`} />
                      )}
                    </s-table-cell>
                    <s-table-cell>
                      <div style={{ minWidth: 240, maxWidth: 420 }}>
                        <s-stack direction="block" gap="small-300">
                          <s-link href={productUrl(v.productId)} target="_blank">{v.productTitle}</s-link>
                          {(v.variantTitle !== "Default Title" || v.sku) && (
                            <s-text color="subdued">
                              {[v.variantTitle !== "Default Title" && v.variantTitle, v.sku && `SKU ${v.sku}`]
                                .filter(Boolean)
                                .join(" · ")}
                            </s-text>
                          )}
                          <s-text>{flagReason(v, reasonContext)}</s-text>
                        </s-stack>
                      </div>
                    </s-table-cell>
                    <s-table-cell>{v.quantity}</s-table-cell>
                    <s-table-cell>{money(v.price, report.currencyCode)}</s-table-cell>
                    <s-table-cell>{v.unitCost == null ? "—" : money(v.unitCost, report.currencyCode)}</s-table-cell>
                    <s-table-cell>{v.unitsSold}</s-table-cell>
                    <s-table-cell>{v.daysOfStockLeft == null ? "No sales" : `${v.daysOfStockLeft} days`}</s-table-cell>
                    <s-table-cell>{`${v.sellThroughPct}%`}</s-table-cell>
                    {level === "SEASONAL" && <s-table-cell>{v.lastSeasonUnits}</s-table-cell>}
                    <s-table-cell>
                      <s-badge tone={LEVEL_INFO[v.level].tone}>{money(v.tiedUpValue, report.currencyCode)}</s-badge>
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          </div>
        )}
      </s-section>

      <s-modal id={MODAL_ID} heading={`Apply ${discountPct}% clearance?`}>
        <s-stack direction="block" gap="base">
          {willChange.length > 0 ? (
            <s-stack direction="block" gap="small-200">
              <s-text type="strong">{`These ${willChange.length} variant${willChange.length === 1 ? "" : "s"} will change:`}</s-text>
              {willChange.map((p) => (
                <s-text key={p.variantId}>
                  {variantLabel(p)}: {money(p.price, report.currencyCode)} → {money(p.newPrice, report.currencyCode)}
                  {" "}(compare-at {money(p.price, report.currencyCode)})
                </s-text>
              ))}
            </s-stack>
          ) : (
            <s-paragraph>None of the selected variants can be discounted by {discountPct}%.</s-paragraph>
          )}
          {willSkip.length > 0 && (
            <s-stack direction="block" gap="small-200">
              <s-text type="strong">{`These ${willSkip.length} will be skipped:`}</s-text>
              {willSkip.map((p) => (
                <s-text key={p.variantId}>
                  {variantLabel(p)}: {p.reason ? SKIP_REASON_LABELS[p.reason] : ""}
                  {p.reason === "BELOW_MARGIN" && p.unitCost != null
                    ? ` (${money(p.price, report.currencyCode)} → ${money(p.newPrice, report.currencyCode)}; lowest allowed ${money(
                        floorCents(p.unitCost, minMarginPct) / 100,
                        report.currencyCode,
                      )})`
                    : ""}
                </s-text>
              ))}
            </s-stack>
          )}
          <s-paragraph>
            Original prices are saved first, so this change can be reverted exactly. Prices are re-checked in Shopify
            when you apply; variants with a fixed price in a market price list are skipped.
          </s-paragraph>
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          commandFor={MODAL_ID}
          command="--hide"
          disabled={willChange.length === 0 || undefined}
          onClick={apply}
        >
          {`Apply to ${willChange.length}`}
        </s-button>
        <s-button slot="secondary-actions" commandFor={MODAL_ID} command="--hide">
          Cancel
        </s-button>
      </s-modal>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
