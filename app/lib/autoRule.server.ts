/**
 * Automatic clearance rule (P4.4), run by the daily scan right after a shop's
 * scan was saved. Applies the merchant's approved rule through the same
 * applyClearance() as the manual button (cost and margin floor, record first,
 * reversible), recorded as source = RULE.
 *
 * Left alone on purpose:
 *  - everything, when today's scan was partial (a "dead" variant may have sold
 *    in orders we didn't read);
 *  - variants already on clearance;
 *  - variants whose last clearance the merchant reverted, or whose price they
 *    changed by hand (they took over that price);
 *  - variants the rule tried in the last 7 days and couldn't change (retried weekly);
 *  - variants a dry run already knows would be skipped (no cost, below cost or margin),
 *    so they don't add a skipped row every day.
 */
import prisma from "../db.server";
import { MAX_RULE_VARIANTS_PER_RUN } from "./autoRule";
import { applyClearance, LIVE_ITEM_STATUSES } from "./clearance.server";
import { skipReasonFor, toCents } from "./clearance";
import type { AdminGraphql, DeadStockReport } from "./deadStock.server";
import { numericId } from "./digest.server";
import { getShopSettings } from "./settings.server";
import { getPlan } from "./billing.server";
import { hasFeature, planNameFor } from "./plans";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Cron time and scan length vary; a scan 23h50m ago still counts as "a day ago". */
const SLACK_MS = 12 * HOUR_MS;
/** How far before the cutoff we look for the scan that proves "already dead back then". */
const ANCHOR_LOOKBACK_DAYS = 3;
const RETRY_AFTER_DAYS = 7;

export type AutoRuleOutcome =
	| { status: "off" }
	| { status: "skipped"; reason: string }
	| { status: "ran"; eligible: number; actionId: string | null; applied: number; skipped: number; failed: number }
	| { status: "failed"; error: string };

const idSet = (json: unknown): Set<number> | null =>
	Array.isArray(json) ? new Set(json.filter((x): x is number => typeof x === "number")) : null;

/**
 * Variants that were on the dead list `days` days ago and in every full scan
 * since (missed days don't break a streak, partial scans are ignored).
 */
export async function variantsDeadFor(shop: string, days: number, now: Date): Promise<Set<number>> {
	const scans = await prisma.scanRun.findMany({
		where: {
			shop,
			truncated: false,
			createdAt: { gte: new Date(now.getTime() - (days + ANCHOR_LOOKBACK_DAYS) * DAY_MS), lte: now },
		},
		orderBy: { createdAt: "asc" },
		select: { createdAt: true, deadVariantIds: true },
	});
	const withIds = scans
		.map((s) => ({ at: s.createdAt.getTime(), ids: idSet(s.deadVariantIds) }))
		.filter((s): s is { at: number; ids: Set<number> } => s.ids !== null);

	const cutoff = now.getTime() - days * DAY_MS + SLACK_MS;
	// The newest full scan at or before the cutoff (scans are oldest first).
	let anchorIndex = -1;
	withIds.forEach((s, i) => {
		if (s.at <= cutoff) anchorIndex = i;
	});
	if (anchorIndex < 0) return new Set();

	const result = new Set(withIds[anchorIndex].ids);
	for (const later of withIds.slice(anchorIndex + 1)) {
		for (const id of result) if (!later.ids.has(id)) result.delete(id);
	}
	return result;
}

export interface AutoRuleArgs {
	shop: string;
	graphql: AdminGraphql;
	report: DeadStockReport;
	now?: Date;
	/** Replaceable in tests. */
	apply?: typeof applyClearance;
}

export async function runAutoRule({
	shop,
	graphql,
	report,
	now = new Date(),
	apply = applyClearance,
}: AutoRuleArgs): Promise<AutoRuleOutcome> {
	try {
		const s = await getShopSettings(shop);
		if (!s.autoRuleEnabled || !s.autoRuleApprovedAt) return { status: "off" };
		// P6.2: Growth and up. The saved rule is kept, so it resumes after an upgrade.
		if (!hasFeature(await getPlan(shop), "AUTO_RULE")) {
			return { status: "skipped", reason: `needs the ${planNameFor("AUTO_RULE")} plan` };
		}
		if (!s.onboardingDone) return { status: "skipped", reason: "onboarding not finished" };
		if (report.truncated) return { status: "skipped", reason: "partial scan" };

		// 1. Dead long enough.
		const longDead = await variantsDeadFor(shop, s.autoRuleDaysDead, now);
		const candidates = report.deadVariants.filter((v) => longDead.has(numericId(v.variantId)));
		if (candidates.length === 0) return { status: "ran", eligible: 0, actionId: null, applied: 0, skipped: 0, failed: 0 };
		const ids = candidates.map((v) => v.variantId);

		// 2. What happened to these variants before.
		const history = await prisma.clearanceItem.findMany({
			where: { shop, variantId: { in: ids }, status: { not: "SKIPPED" } },
			orderBy: { action: { createdAt: "desc" } },
			select: { variantId: true, status: true },
		});
		const latest = new Map<string, string>();
		for (const h of history) if (!latest.has(h.variantId)) latest.set(h.variantId, h.status);
		const handsOff = new Set(
			[...latest].filter(([, status]) => LIVE_ITEM_STATUSES.includes(status) || status === "REVERTED" || status === "RELEASED").map(([id]) => id),
		);

		const recentTries = await prisma.clearanceItem.findMany({
			where: {
				shop,
				variantId: { in: ids },
				status: { in: ["SKIPPED", "FAILED"] },
				action: { source: "RULE", createdAt: { gte: new Date(now.getTime() - RETRY_AFTER_DAYS * DAY_MS) } },
			},
			select: { variantId: true },
		});
		for (const t of recentTries) handsOff.add(t.variantId);

		// 3. Dry run with the scan's prices and costs (applyClearance re-checks with fresh data).
		const eligible = candidates.filter(
			(v) =>
				!handsOff.has(v.variantId) &&
				skipReasonFor({
					priceCents: toCents(v.price),
					unitCost: v.unitCost,
					discountPct: s.autoRuleDiscountPct,
					onClearance: false,
					minMarginPct: s.minMarginPct,
				}) === null,
		);
		if (eligible.length === 0) return { status: "ran", eligible: 0, actionId: null, applied: 0, skipped: 0, failed: 0 };

		// 4. Apply, biggest value first (the report is sorted that way).
		const batch = eligible.slice(0, MAX_RULE_VARIANTS_PER_RUN).map((v) => v.variantId);
		const result = await apply(graphql, shop, batch, s.autoRuleDiscountPct, "RULE");
		return {
			status: "ran",
			eligible: eligible.length,
			actionId: result.actionId,
			applied: result.applied.length,
			skipped: result.skipped.length,
			failed: result.failed.length,
		};
	} catch (error) {
		return { status: "failed", error: error instanceof Error ? error.message : String(error) };
	}
}
