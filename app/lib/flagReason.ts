/**
 * "Why flagged" (P5.3): one plain sentence per listed variant, built from the
 * same numbers the level was decided on, so the merchant can check our logic
 * instead of trusting a badge. Shared: the Dead stock page renders it, and the
 * digest or exports can reuse it.
 */
import { AT_RISK_AFTER_DAYS, SLOW_AFTER_DAYS, type StockLevel } from "./stockLevels";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReasonInput {
	level: StockLevel;
	unitsSold: number;
	quantity: number;
	daysOfStockLeft: number | null;
	lastSeasonUnits: number;
	productCreatedAt: string;
}

export interface ReasonContext {
	windowDays: number;
	/** When the scan ran (ISO); fixed, so server and browser build the same text. */
	scannedAt: string;
	seasonFrom: string;
	seasonTo: string;
}

const n = (x: number) => x.toLocaleString("en-US");
const units = (x: number) => `${n(x)} unit${x === 1 ? "" : "s"}`;
const day = (iso: string) =>
	new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(iso));

export function flagReason(v: ReasonInput, ctx: ReasonContext): string {
	const ageDays = Math.floor((new Date(ctx.scannedAt).getTime() - new Date(v.productCreatedAt).getTime()) / DAY_MS);
	const young = ageDays < ctx.windowDays;
	const period = !young
		? `in the last ${n(ctx.windowDays)} days`
		: ageDays < 1
			? "since it was added today"
			: `in the ${n(ageDays)} day${ageDays === 1 ? "" : "s"} since it was added`;
	const stock = `${units(v.quantity)} in stock`;

	switch (v.level) {
		case "DEAD":
			return `No sales ${period}, with ${stock}.` + (young ? "" : ` Product added ${day(v.productCreatedAt)}.`);
		case "SEASONAL":
			return (
				`No sales ${period}, but ${units(v.lastSeasonUnits)} sold between ${day(ctx.seasonFrom)} and ${day(ctx.seasonTo)}, ` +
				"so its season may be coming. Not cleared automatically."
			);
		case "AT_RISK":
		case "SLOW": {
			const limit = v.level === "AT_RISK" ? AT_RISK_AFTER_DAYS : SLOW_AFTER_DAYS;
			return (
				`${units(v.unitsSold)} sold ${period}. At that rate the ${stock} last about ${n(v.daysOfStockLeft ?? 0)} days ` +
				`(over ${limit} counts as ${v.level === "AT_RISK" ? "at risk" : "slow"}).`
			);
		}
		default:
			return `${units(v.unitsSold)} sold ${period}; the ${stock} last about ${n(v.daysOfStockLeft ?? 0)} days.`;
	}
}
