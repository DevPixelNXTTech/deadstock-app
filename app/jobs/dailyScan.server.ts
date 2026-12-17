/**
 * Daily dead-stock scan for every installed shop (P4.1).
 *
 * Run by OS cron through POST /internal/jobs/daily-scan (see GETTING_STARTED.md).
 * Like a Laravel scheduled command: no request/merchant is involved, so each
 * shop is reached through its offline session (unauthenticated.admin).
 *
 * Shops are scanned one at a time to stay well inside Shopify's rate limits;
 * one shop failing (uninstalled, token revoked, API error) doesn't stop the rest.
 * Each successful scan is saved as a ScanRun (P4.2) for the home page trend,
 * then the automatic clearance rule runs if the merchant approved one (P4.4),
 * then the weekly digest is sent if it is due (P4.3). Rule and digest problems
 * are logged but don't mark the scan as failed.
 */
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import { findDeadStock, type AdminGraphql } from "../lib/deadStock.server";
import { getSettingsValues } from "../lib/settings.server";
import { getActiveMarks } from "../lib/feedback.server";
import { getPlan, syncPlan } from "../lib/billing.server";
import { snapshotMonthStart } from "../lib/metrics.server";
import { PLANS } from "../lib/plans";
import { FLAGGED_LEVELS } from "../lib/stockLevels";
import { numericId, sendWeeklyDigestIfDue, type DigestOutcome } from "../lib/digest.server";
import type { SendEmail } from "../lib/email.server";
import { runAutoRule, type AutoRuleOutcome } from "../lib/autoRule.server";
import { purgeUninstalledShops } from "../lib/install.server";
import { pingHeartbeat, reportError } from "../lib/alerts.server";
import type { applyClearance } from "../lib/clearance.server";

export interface ShopScanResult {
	shop: string;
	ok: boolean;
	error?: string;
	windowDays?: number;
	deadCount?: number;
	tiedUpValue?: number;
	currencyCode?: string;
	ordersScanned?: number;
	variantsChecked?: number;
	truncated?: boolean;
	autoRule?: AutoRuleOutcome;
	digest?: DigestOutcome;
	ms: number;
}

export interface DailyScanResult {
	startedAt: string;
	finishedAt: string;
	shops: ShopScanResult[];
	/** P7.2: uninstalled shops whose data was deleted this run (shop/redact never came). */
	purged: string[];
}

/** Shops with an offline session (installed) that finished onboarding. */
export async function shopsToScan(): Promise<string[]> {
	const sessions = await prisma.session.findMany({
		where: { isOnline: false },
		select: { shop: true },
		distinct: ["shop"],
	});
	const installed = sessions.map((s) => s.shop);
	if (installed.length === 0) return [];
	const onboarded = await prisma.shopSettings.findMany({
		where: { shop: { in: installed }, onboardingDone: true },
		select: { shop: true },
	});
	return onboarded.map((s) => s.shop).sort();
}

/** Offline Admin GraphQL client for a shop. Replaceable in tests. */
export type AdminForShop = (shop: string) => Promise<AdminGraphql>;

const offlineAdmin: AdminForShop = async (shop) => (await unauthenticated.admin(shop)).admin.graphql;

export async function scanShop(
	shop: string,
	adminFor: AdminForShop = offlineAdmin,
	send?: SendEmail,
	apply?: typeof applyClearance,
): Promise<ShopScanResult> {
	const started = Date.now();
	try {
		const graphql = await adminFor(shop);
		// P6.1: refresh the cached plan daily in case a webhook was missed. Never fails the scan.
		await syncPlan(graphql, shop).catch((e) =>
			console.warn(`Plan sync failed for ${shop}:`, e instanceof Error ? e.message : String(e)),
		);
		const settings = await getSettingsValues(shop);
		const plan = await getPlan(shop);
		const report = await findDeadStock(
			graphql,
			settings.windowDays,
			false,
			{
				tags: settings.excludedTags,
				collectionIds: settings.excludedCollections,
				notDeadVariantIds: [...(await getActiveMarks(shop)).keys()],
			},
			// P8.1: Bulk Operations where the paged caps would cut the scan short.
			{ variantLimit: PLANS[plan].variantLimit, mode: "auto" },
		);
		const { sources } = report;
		if (sources.orders === "bulk" || sources.variants === "bulk" || sources.bulkFallback) {
			console.log(`[daily-scan] ${shop}: orders ${sources.orders}, variants ${sources.variants}${sources.bulkFallback ? ` (bulk failed: ${sources.bulkFallback})` : ""}`);
		}
		const scanRun = await prisma.scanRun.create({
			data: {
				shop,
				windowDays: report.windowDays,
				deadCount: report.deadVariants.length,
				tiedUpValue: report.totalTiedUpValue.toFixed(2),
				currencyCode: report.currencyCode,
				ordersScanned: report.ordersScanned,
				variantsChecked: report.variantsInStock,
				truncated: report.truncated,
				deadVariantIds: report.deadVariants.map((v) => numericId(v.variantId)),
				// P5.4 quality metric: listed vs. marked "not dead" by the merchant.
				flaggedCount: FLAGGED_LEVELS.reduce((sum, l) => sum + report.levels[l].count, 0),
				markedNotDeadCount: report.markedNotDead.count,
			},
		});
		const autoRule = await runAutoRule({ shop, graphql, report, apply });
		const digest = await sendWeeklyDigestIfDue({ shop, graphql, report, scanRunId: scanRun.id, send });
		return {
			shop,
			ok: true,
			windowDays: report.windowDays,
			deadCount: report.deadVariants.length,
			tiedUpValue: report.totalTiedUpValue,
			currencyCode: report.currencyCode,
			ordersScanned: report.ordersScanned,
			variantsChecked: report.variantsInStock,
			truncated: report.truncated,
			autoRule,
			digest,
			ms: Date.now() - started,
		};
	} catch (error) {
		return {
			shop,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
			ms: Date.now() - started,
		};
	}
}

let running: Promise<DailyScanResult> | null = null;

/** True while a run is in progress in this process. */
export const isDailyScanRunning = () => running !== null;

/**
 * Scan every shop once. A second call while a run is in progress gets the
 * same run instead of starting another.
 */
export function runDailyScan(adminFor: AdminForShop = offlineAdmin, send?: SendEmail): Promise<DailyScanResult> {
	if (running) return running;
	running = (async () => {
		const startedAt = new Date().toISOString();
		// P10.3: churn denominator, once per month. Never fails the run.
		await snapshotMonthStart().catch((e) => reportError("metrics", e, { what: "month snapshot" }));
		const shops = await shopsToScan();
		console.log(`[daily-scan] started: ${shops.length} shop(s)`);
		const results: ShopScanResult[] = [];
		for (const shop of shops) {
			const r = await scanShop(shop, adminFor, send);
			results.push(r);
			console.log(
				r.ok
					? `[daily-scan] ${shop}: ${r.deadCount} dead, ${r.tiedUpValue} ${r.currencyCode} tied up` +
							` (${r.windowDays}d, ${r.variantsChecked} variants, ${r.ordersScanned} orders${r.truncated ? ", truncated" : ""}) in ${r.ms}ms`
					: `[daily-scan] ${shop}: FAILED ${r.error}`,
			);
			if (r.autoRule && r.autoRule.status !== "off") console.log(`[daily-scan] ${shop}: auto rule ${describeAutoRule(r.autoRule)}`);
			if (r.digest) console.log(`[daily-scan] ${shop}: digest ${describeDigest(r.digest)}`);
			// P9.5: failures also go to the developer (throttled), not only to the log.
			if (!r.ok) reportError("daily-scan", r.error, { shop });
			if (r.ok && r.autoRule?.status === "failed") reportError("auto-rule", r.autoRule.error, { shop });
			if (r.ok && r.digest?.status === "failed") reportError("weekly-digest", r.digest.error, { shop });
		}
		// P7.2: fallback deletion for uninstalled shops. Never fails the run.
		let purgeFailed = false;
		const purged = await purgeUninstalledShops().catch((e) => {
			purgeFailed = true;
			reportError("uninstall-purge", e);
			return [] as string[];
		});
		if (purged.length) console.log(`[daily-scan] purged data of ${purged.length} uninstalled shop(s): ${purged.join(", ")}`);
		const finishedAt = new Date().toISOString();
		const okCount = results.filter((r) => r.ok).length;
		console.log(`[daily-scan] finished: ${okCount}/${results.length} ok`);
		// P9.5: "it ran" signal for an external monitor; a missing ping means cron or the app is down.
		await pingHeartbeat(process.env.HEARTBEAT_DAILY_SCAN_URL, okCount === results.length && !purgeFailed);
		return { startedAt, finishedAt, shops: results, purged };
	})().finally(() => {
		running = null;
	});
	return running;
}

/** Log text for an auto-rule outcome. */
function describeAutoRule(a: AutoRuleOutcome) {
	if (a.status === "ran") {
		return a.eligible === 0
			? "nothing to do"
			: `${a.applied} applied, ${a.skipped} skipped, ${a.failed} failed (${a.eligible} eligible, action ${a.actionId})`;
	}
	if (a.status === "skipped") return `skipped (${a.reason})`;
	if (a.status === "failed") return `FAILED ${a.error}`;
	return "off";
}

/** Log text for a digest outcome. The recipient address is left out of the logs. */
function describeDigest(d: DigestOutcome) {
	if (d.status === "sent") return d.savedTo ? `saved to ${d.savedTo} (no SMTP_URL)` : "sent";
	if (d.status === "skipped") return `skipped (${d.reason})`;
	return `FAILED ${d.error}`;
}
