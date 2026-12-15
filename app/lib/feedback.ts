/**
 * "Not dead" feedback (P5.4), shared by the server and the browser.
 *
 * The merchant can tell us a listed variant isn't really dead/slow. It is then
 * left out of dead stock (and so of the auto rule and digest) until they undo
 * it, and every mark counts towards our false-flag rate: the quality metric
 * for detection (PLAN.md, P5.4).
 */

export const NOT_DEAD_REASONS = {
	SELLS_ELSEWHERE: "Sells in store, wholesale or another channel",
	SEASONAL: "Seasonal item; its season is coming",
	NEW_OR_PREORDER: "New, restocked or on pre-order",
	BUNDLE_OR_PART: "Sold as part of a bundle or kit",
	OTHER: "Other reason",
} as const;

export type NotDeadReason = keyof typeof NOT_DEAD_REASONS;

export const isNotDeadReason = (value: unknown): value is NotDeadReason =>
	typeof value === "string" && Object.hasOwn(NOT_DEAD_REASONS, value);

/** Share of listed variants the merchant marked "not dead", 0–100 (null when nothing listed). */
export function falseFlagRatePct(listed: number, marked: number): number | null {
	if (listed + marked <= 0) return null;
	return Math.round((marked / (listed + marked)) * 1000) / 10;
}
