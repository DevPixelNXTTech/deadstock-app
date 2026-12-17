import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { applyMarks, findDeadStock, getLocationsCount, type ScanProgress } from "../lib/deadStock.server";
import { getOrStartScan, invalidateScans, scanKey, waitForScan } from "../lib/scanJobs.server";
import { getPlan } from "../lib/billing.server";
import { PLANS, hasFeature, planNameFor } from "../lib/plans";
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
import { NOT_DEAD_REASONS, falseFlagRatePct, isNotDeadReason } from "../lib/feedback";
import { getActiveMarks, markNotDead, undoNotDead } from "../lib/feedback.server";
import { valueAt } from "../lib/locations";
import { AT_RISK_AFTER_DAYS, FLAGGED_LEVELS, LEVEL_INFO, SLOW_AFTER_DAYS, STOCK_LEVELS } from "../lib/stockLevels";

type FlaggedLevel = (typeof FLAGGED_LEVELS)[number];
/** The tabs: one per listed level, plus the variants marked "not dead" (P5.4). */
type Tab = FlaggedLevel | "MARKED";

const MARK_MODAL_ID = "mark-not-dead-modal";
const VARIANT_GID = /^gid:\/\/shopify\/ProductVariant\/\d+$/;
const PRODUCT_GID = /^gid:\/\/shopify\/Product\/\d+$/;

const MODAL_ID = "apply-clearance-modal";
/** P8.2: how long a page load waits for the scan before showing progress instead. */
const SCAN_WAIT_MS = 3000;
/** P8.3: rows rendered per page; 10,000 Polaris rows at once froze the page. */
const ROWS_PER_PAGE = 100;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const settings = await getSettingsValues(session.shop);
  const requested = Number(url.searchParams.get("days"));
  const windowDays = (ALLOWED_WINDOWS as readonly number[]).includes(requested) ? requested : settings.windowDays;

  // Useful on a fresh dev store, where every product is newer than the window.
  const includeNew = url.searchParams.get("includeNew") === "1";
  const shop = session.shop;
  // P6.2: the plan sets how many in-stock variants are scanned and whether locations are read.
  const plan = await getPlan(shop);
  const multiLocation = hasFeature(plan, "MULTI_LOCATION");
  const variantLimit = PLANS[plan].variantLimit;
  const exclusions = { tags: settings.excludedTags, collectionIds: settings.excludedCollections };

  // P8.2: scan in the background (bulk on big stores), reuse a running or recent scan.
  // Marks are applied below, so marking a variant doesn't need a rescan.
  const job = getOrStartScan(
    shop,
    scanKey(shop, windowDays, includeNew),
    JSON.stringify({ exclusions, variantLimit, multiLocation }),
    (progress) =>
      findDeadStock(admin.graphql, windowDays, includeNew, exclusions, {
        withLocations: multiLocation,
        variantLimit,
        mode: "auto",
        progress,
      }),
  );
  await waitForScan(job, SCAN_WAIT_MS);
  if (job.error) {
    return { status: "failed" as const, error: job.error, windowDays, includeNew };
  }
  if (!job.report) {
    return {
      status: "scanning" as const,
      progress: { ...job.progress },
      elapsedSec: Math.round((Date.now() - job.startedAt) / 1000),
      windowDays,
      includeNew,
    };
  }
  const marks = await getActiveMarks(shop);
  const report = applyMarks(job.report, marks.keys());
  // On lower plans, mention the location view only to shops that have more than one location.
  const lockedLocations = multiLocation ? 0 : await getLocationsCount(admin.graphql).catch(() => 0);

  const live = await prisma.clearanceItem.findMany({
    where: { shop, status: { in: LIVE_ITEM_STATUSES } },
    select: { variantId: true },
  });
  const onClearanceIds = [...new Set(live.map((i) => i.variantId))];

  return {
    status: "ready" as const,
    report,
    // Server-side, so the server and browser render the same text.
    scannedMin: Math.max(0, Math.round((Date.now() - Date.parse(report.scannedAt)) / 60000)),
    shop,
    includeNew,
    onClearanceIds,
    marks: Object.fromEntries(marks),
    planName: PLANS[plan].name,
    lockedLocations,
    defaultDiscountPct: settings.defaultDiscountPct,
    minMarginPct: settings.minMarginPct,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = form.get("intent");

  // P8.2: drop the cached scan; the page reload after this action starts a new one.
  if (intent === "rescan") {
    invalidateScans(session.shop);
    return { rescan: true as const };
  }

  // P5.4: "not dead" feedback. Changes no prices, so no onboarding gate.
  if (intent === "markNotDead" || intent === "undoNotDead") {
    const variantId = String(form.get("variantId") ?? "");
    if (!VARIANT_GID.test(variantId)) return { feedbackError: "Unknown variant." };
    if (intent === "undoNotDead") {
      await undoNotDead(session.shop, variantId);
      return { feedback: "undone" as const };
    }
    const reason = form.get("reason");
    const productId = String(form.get("productId") ?? "");
    const level = String(form.get("level") ?? "");
    const windowDays = Number(form.get("windowDays"));
    if (!isNotDeadReason(reason)) return { feedbackError: "Pick a reason." };
    if (!PRODUCT_GID.test(productId) || !(FLAGGED_LEVELS as readonly string[]).includes(level)) {
      return { feedbackError: "Unknown variant." };
    }
    await markNotDead(session.shop, {
      variantId,
      productId,
      title: String(form.get("title") ?? "").slice(0, 500),
      level,
      reason,
      windowDays: (ALLOWED_WINDOWS as readonly number[]).includes(windowDays) ? windowDays : 0,
    });
    return { feedback: "marked" as const };
  }

  // Hard guarantee (P3.4): no price changes before the merchant approved in onboarding,
  // whatever the browser does.
  if (!(await isOnboarded(session.shop))) {
    return { error: "Finish onboarding first: the app needs your approval before it changes any price." };
  }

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

type LoaderData = ReturnType<typeof useLoaderData<typeof loader>>;
type ReadyData = Extract<LoaderData, { status: "ready" }>;

export default function DeadStockRoute() {
  const data = useLoaderData<typeof loader>();
  if (data.status === "ready") return <DeadStockPage data={data} />;
  return <ScanStatus data={data} />;
}

/** What the running scan is doing, in words. */
function progressText(p: ScanProgress, windowDays: number) {
  const n = (x: number) => x.toLocaleString("en-US");
  const preparing = (what: string) =>
    `Shopify is preparing your ${what}${p.bulkObjects ? ` (${n(p.bulkObjects)} records so far)` : ""}…`;
  switch (p.phase) {
    case "orders":
      return p.bulk && p.ordersRead === 0
        ? preparing("orders")
        : `Reading orders from the last ${windowDays} days: ${n(p.ordersRead)} so far…`;
    case "variants":
      return p.bulk && p.variantsRead === 0
        ? preparing("products")
        : `Checking in-stock variants: ${n(p.variantsRead)} so far${p.variantsTotal ? ` (your store has ${n(p.variantsTotal)} variants in total)` : ""}…`;
    case "seasonality":
      return "Checking last year's sales for seasonal items…";
    case "locations":
      return "Reading stock per location…";
    default:
      return "Starting the scan…";
  }
}

/** P8.2: shown while a scan runs in the background (big stores), or when it failed. */
function ScanStatus({ data }: { data: Exclude<LoaderData, ReadyData> }) {
  const revalidator = useRevalidator();
  const scanning = data.status === "scanning";

  // Poll: reload the loader a second after the last reload finished.
  useEffect(() => {
    if (!scanning || revalidator.state !== "idle") return;
    const timer = setTimeout(() => revalidator.revalidate(), 1000);
    return () => clearTimeout(timer);
  }, [scanning, revalidator, data]);

  return (
    <s-page heading="Dead stock">
      <s-section heading={scanning ? "Scanning your store" : "The scan didn't finish"}>
        {data.status === "scanning" ? (
          <s-stack direction="block" gap="base">
            <s-stack direction="inline" gap="base" alignItems="center">
              <s-spinner accessibilityLabel="Scanning" size="base" />
              <s-text>{progressText(data.progress, data.windowDays)}</s-text>
            </s-stack>
            <s-text color="subdued">
              {`Running for ${data.elapsedSec} s. Large stores can take a few minutes; you can leave this page and come back, the scan keeps running.`}
            </s-text>
          </s-stack>
        ) : (
          <s-banner tone="critical" heading="Scan failed">
            <s-paragraph>{data.error}</s-paragraph>
            <s-button slot="secondary-actions" onClick={() => revalidator.revalidate()}>
              Try again
            </s-button>
          </s-banner>
        )}
      </s-section>
    </s-page>
  );
}

function DeadStockPage({ data }: { data: ReadyData }) {
  const { report, shop, includeNew, onClearanceIds, marks, defaultDiscountPct, minMarginPct, planName, lockedLocations, scannedMin } =
    data;
  const rescanFetcher = useFetcher<typeof action>();
  const fetcher = useFetcher<typeof action>();
  // Separate fetcher so marking "not dead" doesn't replace the clearance result banner.
  const feedbackFetcher = useFetcher<typeof action>();
  const markFormRef = useRef<HTMLFormElement>(null);
  const [markTarget, setMarkTarget] = useState<(typeof report.flaggedVariants)[number] | null>(null);
  const shopify = useAppBridge();
  const storeHandle = shop.replace(".myshopify.com", "");
  const productUrl = (gid: string) =>
    `https://admin.shopify.com/store/${storeHandle}/products/${gid.split("/").pop()}`;

  const onClearance = useMemo(() => new Set(onClearanceIds), [onClearanceIds]);
  const excludedTotal = report.excluded.byTag + report.excluded.byCollection;
  // Which level's table is shown (switching doesn't rescan the store).
  const [selectedTab, setLevel] = useState<Tab>("DEAD");
  // After undoing the last mark the "Marked" tab disappears, so fall back to Dead.
  const level: Tab =
    selectedTab === "MARKED" && report.markedNotDead.count === 0 ? "DEAD" : selectedTab;
  // Location filter (P5.5); "" = all locations.
  const [locationId, setLocationId] = useState("");
  const locationRef = useRef<HTMLDivElement>(null);
  const locationName = (id: string) => report.locations.find((l) => l.id === id)?.name ?? "";
  const atLocation = (v: (typeof report.flaggedVariants)[number]) =>
    !locationId || v.byLocation.some((l) => l.locationId === locationId);
  const inTab = (v: (typeof report.flaggedVariants)[number], t: Tab) =>
    t === "MARKED" ? v.markedNotDead : v.level === t && !v.markedNotDead;
  const tabCount = (t: Tab) => report.flaggedVariants.filter((v) => inTab(v, t) && atLocation(v)).length;
  const rows = report.flaggedVariants.filter((v) => inTab(v, level) && atLocation(v));
  // With a location picked, biggest value at that location first.
  if (locationId) rows.sort((a, b) => valueAt(b, locationId) - valueAt(a, locationId));
  // Paging (P8.3). Back to the first page whenever the tab or location changes.
  const pageKey = `${level}|${locationId}`;
  const [pageState, setPageState] = useState({ key: pageKey, index: 0 });
  const pageCount = Math.max(1, Math.ceil(rows.length / ROWS_PER_PAGE));
  const pageIndex = pageState.key === pageKey ? Math.min(pageState.index, pageCount - 1) : 0;
  const goToPage = (index: number) => {
    setPageState({ key: pageKey, index });
    tableRef.current?.scrollIntoView({ block: "start" });
  };
  const visibleRows = rows.slice(pageIndex * ROWS_PER_PAGE, (pageIndex + 1) * ROWS_PER_PAGE);
  const tabLabel = (t: Tab) => (t === "MARKED" ? "Marked not dead" : LEVEL_INFO[t].label);
  const listedCount = FLAGGED_LEVELS.reduce((sum, l) => sum + report.levels[l].count, 0);
  const falseFlagRate = falseFlagRatePct(listedCount, report.markedNotDead.count);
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
  }, [selected, report, level, pageIndex, locationId]);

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

  // Location filter: s-select fires a native "change" event (React 18 doesn't wire onChange).
  useEffect(() => {
    const el = locationRef.current;
    if (!el) return;
    const onChange = (event: Event) => setLocationId((event.target as HTMLElement & { value: string }).value ?? "");
    el.addEventListener("change", onChange, true);
    return () => el.removeEventListener("change", onChange, true);
  }, [report.locations.length]);

  // "Not dead" feedback: toast when the server confirms; the loader reloads the lists.
  useEffect(() => {
    if (feedbackFetcher.state !== "idle" || !feedbackFetcher.data) return;
    const d = feedbackFetcher.data;
    if ("feedback" in d) shopify.toast.show(d.feedback === "marked" ? "Marked as not dead" : "Listed again");
    if ("feedbackError" in d && d.feedbackError) shopify.toast.show(d.feedbackError, { isError: true });
  }, [feedbackFetcher.state, feedbackFetcher.data, shopify]);

  const submitMark = () => {
    if (!markTarget || !markFormRef.current) return;
    const data = new FormData(markFormRef.current);
    data.set("intent", "markNotDead");
    data.set("variantId", markTarget.variantId);
    data.set("productId", markTarget.productId);
    data.set("title", variantLabel(markTarget));
    data.set("level", markTarget.level);
    data.set("windowDays", String(report.windowDays));
    feedbackFetcher.submit(data, { method: "POST" });
    // Drop it from the clearance selection: it's no longer listed.
    setSelected((prev) => {
      const next = new Set(prev);
      next.delete(markTarget.variantId);
      return next;
    });
  };

  const undoMark = (variantId: string) => {
    const data = new FormData();
    data.set("intent", "undoNotDead");
    data.set("variantId", variantId);
    feedbackFetcher.submit(data, { method: "POST" });
  };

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
          {report.markedNotDead.count > 0 && (
            <s-text color="subdued">
              {`You marked ${report.markedNotDead.count} variant${report.markedNotDead.count === 1 ? "" : "s"} as not dead` +
                (falseFlagRate == null ? "." : ` (${falseFlagRate}% of what we listed).`) +
                " They aren't counted as dead stock or cleared automatically. Your feedback helps us improve detection."}
            </s-text>
          )}
          <s-stack direction="inline" gap="large">
            <s-text color="subdued">Variants in stock checked: {report.variantsInStock}</s-text>
            <s-text color="subdued">Orders scanned: {report.ordersScanned}</s-text>
            <s-text color="subdued">{scannedMin < 1 ? "Scanned just now" : `Scanned ${scannedMin} min ago`}</s-text>
            <s-button
              variant="tertiary"
              loading={rescanFetcher.state !== "idle" || undefined}
              onClick={() => rescanFetcher.submit({ intent: "rescan" }, { method: "POST" })}
            >
              Rescan
            </s-button>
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
          {report.variantLimit?.reached && (
            <s-banner tone="warning" heading={`Only the first ${report.variantLimit.limit.toLocaleString("en-US")} variants were checked`}>
              {`Your ${planName} plan covers ${report.variantLimit.limit.toLocaleString("en-US")} in-stock variants` +
                (report.variantLimit.storeTotal != null
                  ? `; your store has ${report.variantLimit.storeTotal.toLocaleString("en-US")}${report.variantLimit.storeTotalAtLeast ? "+" : ""} variants in total, in stock or not`
                  : "") +
                ". The oldest ones are checked first, so newer products may be missing. "}
              <s-link href="/app/plans">See plans</s-link>
            </s-banner>
          )}
          {lockedLocations > 1 && (
            <s-text color="subdued">
              {`Your store has ${lockedLocations} locations. See where dead stock sits at each one on the ${planNameFor("MULTI_LOCATION")} plan. `}
              <s-link href="/app/plans">See plans</s-link>
            </s-text>
          )}
          {report.truncated && (
            <s-banner tone="warning" heading="Partial scan">
              This store has more orders or products than a single page load can scan. Results may be incomplete.
            </s-banner>
          )}
        </s-stack>
      </s-section>

      {report.locations.length > 0 && (
        <s-section heading="Where it sits" padding="none">
          <s-box padding="base">
            <s-paragraph>
              Listed stock per location, valued at retail (price × units held there). Pick a location in the list below
              to see only what it holds.
            </s-paragraph>
          </s-box>
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Location</s-table-header>
              {FLAGGED_LEVELS.map((l) => (
                <s-table-header key={l} format="currency">
                  {LEVEL_INFO[l].label}
                </s-table-header>
              ))}
            </s-table-header-row>
            <s-table-body>
              {report.locations.map((loc) => (
                <s-table-row key={loc.id}>
                  <s-table-cell>{loc.name}</s-table-cell>
                  {FLAGGED_LEVELS.map((l) => (
                    <s-table-cell key={l}>
                      {loc.levels[l].count === 0
                        ? "—"
                        : `${money(loc.levels[l].value, report.currencyCode)} (${loc.levels[l].count})`}
                    </s-table-cell>
                  ))}
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
          {report.locationsPartial && (
            <s-box padding="base">
              <s-text color="subdued">
                Some variants are stocked at more locations than one scan reads, so these totals may be low.
              </s-text>
            </s-box>
          )}
        </s-section>
      )}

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

      <s-section
        heading={level === "MARKED" ? "Marked not dead by you" : `${tabLabel(level)} stock, highest value first`}
        padding="none"
      >
        <s-box padding="base">
          <s-stack direction="block" gap="base">
            {report.locations.length > 0 && (
              <div ref={locationRef} style={{ maxWidth: 320 }}>
                <s-select label="Location" name="location" value={locationId}>
                  <s-option value="" defaultSelected={locationId === "" || undefined}>
                    All locations
                  </s-option>
                  {report.locations.map((loc) => (
                    <s-option key={loc.id} value={loc.id} defaultSelected={locationId === loc.id || undefined}>
                      {loc.name}
                    </s-option>
                  ))}
                </s-select>
              </div>
            )}
            {locationId && (
              <s-text color="subdued">
                {`Showing stock held at ${locationName(locationId)}. Prices are the same at every location, so a clearance lowers the price everywhere.`}
              </s-text>
            )}
          <s-stack direction="inline" gap="small-200">
            {FLAGGED_LEVELS.map((l) => (
              <s-button
                key={l}
                variant={l === level ? "primary" : "secondary"}
                onClick={() => setLevel(l)}
                accessibilityLabel={`Show ${LEVEL_INFO[l].label.toLowerCase()} stock`}
              >
                {`${LEVEL_INFO[l].label} (${tabCount(l)})`}
              </s-button>
            ))}
            {report.markedNotDead.count > 0 && (
              <s-button
                variant={level === "MARKED" ? "primary" : "secondary"}
                onClick={() => setLevel("MARKED")}
                accessibilityLabel="Show variants you marked as not dead"
              >
                {`Marked not dead (${tabCount("MARKED")})`}
              </s-button>
            )}
          </s-stack>
          </s-stack>
        </s-box>
        {rows.length === 0 ? (
          <s-box padding="base">
            <s-paragraph>
              {level === "MARKED"
                ? `Nothing marked as not dead${locationId ? " at this location" : ""}.`
                : `No ${tabLabel(level).toLowerCase()} stock found${locationId ? " at this location" : ""} for this window.`}
            </s-paragraph>
          </s-box>
        ) : (
          <div ref={tableRef}>
            <s-table>
              <s-table-header-row>
                <s-table-header>Select</s-table-header>
                <s-table-header listSlot="primary">Product and why it&apos;s listed</s-table-header>
                <s-table-header format="numeric">{locationId ? "In stock here" : "In stock"}</s-table-header>
                <s-table-header format="currency">Price</s-table-header>
                <s-table-header format="currency">Cost</s-table-header>
                <s-table-header format="numeric">{`Sold (${report.windowDays}d)`}</s-table-header>
                <s-table-header format="numeric">Stock lasts</s-table-header>
                <s-table-header format="numeric">Sell-through</s-table-header>
                {level === "SEASONAL" && <s-table-header format="numeric">Sold last season</s-table-header>}
                <s-table-header format="currency">{locationId ? "Value tied up here" : "Value tied up"}</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {visibleRows.map((v) => (
                  <s-table-row key={v.variantId}>
                    <s-table-cell>
                      {v.markedNotDead ? (
                        "—"
                      ) : onClearance.has(v.variantId) ? (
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
                          {!locationId && v.byLocation.length > 1 && (
                            <s-text color="subdued">
                              {v.byLocation.map((l) => `${locationName(l.locationId)}: ${l.available}`).join(" · ")}
                            </s-text>
                          )}
                          {v.markedNotDead ? (
                            <s-stack direction="inline" gap="small-200" alignItems="center">
                              <s-text color="subdued">
                                {`You marked it not dead on ${shortDate(marks[v.variantId]?.markedAt ?? report.scannedAt)}: ` +
                                  (NOT_DEAD_REASONS[marks[v.variantId]?.reason as keyof typeof NOT_DEAD_REASONS] ?? "no reason given") +
                                  "."}
                              </s-text>
                              <s-button
                                variant="tertiary"
                                onClick={() => undoMark(v.variantId)}
                                accessibilityLabel={`List ${variantLabel(v)} again`}
                              >
                                Undo
                              </s-button>
                            </s-stack>
                          ) : (
                            <s-stack direction="inline">
                              <s-button
                                variant="tertiary"
                                commandFor={MARK_MODAL_ID}
                                command="--show"
                                onClick={() => setMarkTarget(v)}
                                accessibilityLabel={`Mark ${variantLabel(v)} as not dead`}
                              >
                                Not dead?
                              </s-button>
                            </s-stack>
                          )}
                        </s-stack>
                      </div>
                    </s-table-cell>
                    <s-table-cell>
                      {locationId
                        ? `${v.byLocation.find((l) => l.locationId === locationId)?.available ?? 0} of ${v.quantity}`
                        : v.quantity}
                    </s-table-cell>
                    <s-table-cell>{money(v.price, report.currencyCode)}</s-table-cell>
                    <s-table-cell>{v.unitCost == null ? "—" : money(v.unitCost, report.currencyCode)}</s-table-cell>
                    <s-table-cell>{v.unitsSold}</s-table-cell>
                    <s-table-cell>{v.daysOfStockLeft == null ? "No sales" : `${v.daysOfStockLeft} days`}</s-table-cell>
                    <s-table-cell>{`${v.sellThroughPct}%`}</s-table-cell>
                    {level === "SEASONAL" && <s-table-cell>{v.lastSeasonUnits}</s-table-cell>}
                    <s-table-cell>
                      <s-badge tone={LEVEL_INFO[v.level].tone}>
                        {money(locationId ? valueAt(v, locationId) : v.tiedUpValue, report.currencyCode)}
                      </s-badge>
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
            {pageCount > 1 && (
              <s-stack direction="inline" gap="base" alignItems="center" justifyContent="center" padding="base">
                <s-button disabled={pageIndex === 0 || undefined} onClick={() => goToPage(pageIndex - 1)}>
                  Previous
                </s-button>
                <s-text color="subdued">
                  {`${(pageIndex * ROWS_PER_PAGE + 1).toLocaleString("en-US")}–${Math.min(rows.length, (pageIndex + 1) * ROWS_PER_PAGE).toLocaleString("en-US")} of ${rows.length.toLocaleString("en-US")}`}
                </s-text>
                <s-button disabled={pageIndex >= pageCount - 1 || undefined} onClick={() => goToPage(pageIndex + 1)}>
                  Next
                </s-button>
              </s-stack>
            )}
          </div>
        )}
      </s-section>

      <s-modal id={MARK_MODAL_ID} heading="Mark as not dead?">
        <form ref={markFormRef} onSubmit={(e) => e.preventDefault()}>
          <s-stack direction="block" gap="base">
            <s-paragraph>
              {markTarget ? `${variantLabel(markTarget)} ` : "This variant "}
              won&apos;t be listed as {markTarget ? LEVEL_INFO[markTarget.level].label.toLowerCase() : "dead"} stock, won&apos;t be
              cleared automatically and won&apos;t count in the weekly email. You can undo this in the &quot;Marked not
              dead&quot; tab.
            </s-paragraph>
            <s-select label="Why isn't it dead?" name="reason" value="SELLS_ELSEWHERE">
              {Object.entries(NOT_DEAD_REASONS).map(([value, label]) => (
                <s-option key={value} value={value} defaultSelected={value === "SELLS_ELSEWHERE" || undefined}>
                  {label}
                </s-option>
              ))}
            </s-select>
          </s-stack>
        </form>
        <s-button slot="primary-action" variant="primary" commandFor={MARK_MODAL_ID} command="--hide" onClick={submitMark}>
          Mark as not dead
        </s-button>
        <s-button slot="secondary-actions" commandFor={MARK_MODAL_ID} command="--hide">
          Cancel
        </s-button>
      </s-modal>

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
