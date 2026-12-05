/**
 * Clearance helpers shared by the server and the browser.
 * Keep this file free of server-only imports (Prisma, Shopify auth).
 */

export const MIN_DISCOUNT_PCT = 1;
export const MAX_DISCOUNT_PCT = 90;
/** `nodes(ids:)` accepts at most 250 IDs per request. */
export const MAX_VARIANTS_PER_ACTION = 250;
export const PRESET_DISCOUNTS = [10, 20, 30];

export type SkipReason = "NO_COST" | "BELOW_COST" | "ALREADY_ON_CLEARANCE" | "NOT_AVAILABLE" | "ZERO_PRICE";

export const SKIP_REASON_LABELS: Record<SkipReason, string> = {
	NO_COST: "No unit cost set in Shopify",
	BELOW_COST: "Discounted price would be below cost",
	ALREADY_ON_CLEARANCE: "Already on clearance",
	NOT_AVAILABLE: "Variant deleted or product not active",
	ZERO_PRICE: "Price is zero",
};

/** Work in whole cents so 19.99 * 0.8 doesn't become 15.991999… */
export const toCents = (amount: string | number) => Math.round(Number(amount) * 100);
export const fromCents = (cents: number) => (cents / 100).toFixed(2);

/** Discounted price in cents, rounded to the nearest cent. */
export function discountedCents(priceCents: number, discountPct: number) {
	return Math.round((priceCents * (100 - discountPct)) / 100);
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
}): SkipReason | null {
	if (opts.onClearance) return "ALREADY_ON_CLEARANCE";
	if (opts.priceCents <= 0) return "ZERO_PRICE";
	if (opts.unitCost == null) return "NO_COST";
	if (discountedCents(opts.priceCents, opts.discountPct) < toCents(opts.unitCost)) return "BELOW_COST";
	return null;
}
