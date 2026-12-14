/**
 * Clearance helpers shared by the server and the browser.
 * Keep this file free of server-only imports (Prisma, Shopify auth).
 */

export const MIN_DISCOUNT_PCT = 1;
export const MAX_DISCOUNT_PCT = 90;
/** `nodes(ids:)` accepts at most 250 IDs per request. */
export const MAX_VARIANTS_PER_ACTION = 250;
export const PRESET_DISCOUNTS = [10, 20, 30];

export type SkipReason =
	| "NO_COST"
	| "BELOW_COST"
	| "BELOW_MARGIN"
	| "ALREADY_ON_CLEARANCE"
	| "VARIANT_DELETED"
	| "PRODUCT_NOT_ACTIVE"
	| "FIXED_MARKET_PRICE"
	| "ZERO_PRICE"
	/** Older rows, from before deleted and inactive were split. */
	| "NOT_AVAILABLE";

export const SKIP_REASON_LABELS: Record<SkipReason, string> = {
	NO_COST: "No unit cost set in Shopify",
	BELOW_COST: "Discounted price would be below cost",
	BELOW_MARGIN: "Discounted price would be below your minimum margin",
	ALREADY_ON_CLEARANCE: "Already on clearance",
	VARIANT_DELETED: "Variant was deleted in Shopify",
	PRODUCT_NOT_ACTIVE: "Product is archived or draft",
	FIXED_MARKET_PRICE: "Has a fixed price in a market price list, so the clearance wouldn't show there",
	ZERO_PRICE: "Price is zero",
	NOT_AVAILABLE: "Variant deleted or product not active",
};

/** Work in whole cents so 19.99 * 0.8 doesn't become 15.991999… */
export const toCents = (amount: string | number) => Math.round(Number(amount) * 100);
export const fromCents = (cents: number) => (cents / 100).toFixed(2);

/** Discounted price in cents, rounded to the nearest cent. */
export function discountedCents(priceCents: number, discountPct: number) {
	return Math.round((priceCents * (100 - discountPct)) / 100);
}

/**
 * Lowest allowed clearance price in cents: cost plus the minimum margin
 * (Settings, P3.3). Rounded up, so the price never lands a cent under.
 * Integer maths: cost 12.34 at 15% → ceil(1234 × 115 / 100) = 1420 (14.20).
 */
export function floorCents(unitCost: string | number, minMarginPct: number) {
	return Math.ceil((toCents(unitCost) * (100 + minMarginPct)) / 100);
}

export function isValidDiscount(pct: number) {
	return Number.isInteger(pct) && pct >= MIN_DISCOUNT_PCT && pct <= MAX_DISCOUNT_PCT;
}

/**
 * Why a variant can't be discounted, or null if it can.
 * The server repeats this check with fresh data from Shopify before applying.
 */
export function skipReasonFor(opts: {
	priceCents: number;
	unitCost: string | number | null;
	discountPct: number;
	onClearance: boolean;
	/** Minimum margin over cost, in percent (Settings). 0 = only never below cost. */
	minMarginPct?: number;
}): SkipReason | null {
	if (opts.onClearance) return "ALREADY_ON_CLEARANCE";
	if (opts.priceCents <= 0) return "ZERO_PRICE";
	if (opts.unitCost == null) return "NO_COST";
	const newCents = discountedCents(opts.priceCents, opts.discountPct);
	if (newCents < toCents(opts.unitCost)) return "BELOW_COST";
	if (newCents < floorCents(opts.unitCost, opts.minMarginPct ?? 0)) return "BELOW_MARGIN";
	return null;
}

export type BadgeTone = "neutral" | "info" | "success" | "caution" | "warning" | "critical";

/** ClearanceItem.status → label and badge tone. */
export const ITEM_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
	PENDING: { label: "Pending", tone: "caution" },
	ACTIVE: { label: "On clearance", tone: "success" },
	FAILED: { label: "Failed", tone: "critical" },
	SKIPPED: { label: "Skipped", tone: "neutral" },
	RESTORED_SOLD: { label: "Sold, price restored", tone: "info" },
	REVERTED: { label: "Reverted", tone: "info" },
	RELEASED: { label: "Price changed in Shopify", tone: "warning" },
};

/** ClearanceAction.status → label and badge tone. */
export const ACTION_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
	APPLIED: { label: "Applied", tone: "success" },
	PARTIALLY_REVERTED: { label: "Partly restored", tone: "caution" },
	REVERTED: { label: "Reverted", tone: "info" },
	/** Nothing left on clearance and at least one item sold (price restored automatically). */
	CLOSED: { label: "Finished", tone: "info" },
	NOTHING_APPLIED: { label: "Nothing applied", tone: "neutral" },
};

/** Statuses where the price in Shopify was actually changed by this action. */
export const CHANGED_STATUSES = ["ACTIVE", "RESTORED_SOLD", "REVERTED", "RELEASED"];

/**
 * Status to show for an action. An action where every item was skipped or
 * failed is stored as APPLIED but changed nothing, so say so.
 */
export function actionDisplayStatus(status: string, counts: Record<string, number>) {
	const changed = CHANGED_STATUSES.reduce((s, k) => s + (counts[k] ?? 0), 0) + (counts.PENDING ?? 0);
	if (status === "APPLIED" && changed === 0) return "NOTHING_APPLIED";
	return status;
}

/** Turns a skipReason value into readable text (API errors keep their message). */
export function skipReasonText(reason: string | null) {
	if (!reason) return "";
	if (reason in SKIP_REASON_LABELS) return SKIP_REASON_LABELS[reason as SkipReason];
	// Stored as "FIXED_MARKET_PRICE: <price list names>".
	if (reason.startsWith("FIXED_MARKET_PRICE:")) {
		return `Has a fixed price in ${reason.slice("FIXED_MARKET_PRICE:".length).trim()}, so the clearance wouldn't show there`;
	}
	if (reason.startsWith("API_ERROR:")) return `Shopify error: ${reason.slice("API_ERROR:".length).trim()}`;
	if (reason === "PRICE_CHANGED_BY_MERCHANT") return "Price was changed in Shopify after clearance, so it was left as is";
	return reason;
}
