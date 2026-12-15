/**
 * Daily dead-stock scan for every installed shop (P4.1).
 *
 * Run by OS cron through POST /internal/jobs/daily-scan (see GETTING_STARTED.md).
 * Like a Laravel scheduled command: no request/merchant is involved, so each
 * shop is reached through its offline session (unauthenticated.admin).
 *
 * Shops are scanned one at a time to stay well inside Shopify's rate limits;
 * one shop failing (uninstalled, token revoked, API error) doesn't stop the rest.
 * Each successful scan is saved as a ScanRun (P4.2) for the home page trend.
 */
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import { findDeadStock, type AdminGraphql } from "../lib/deadStock.server";
import { getSettingsValues } from "../lib/settings.server";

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
	ms: number;
}

export interface DailyScanResult {
	startedAt: string;
	finishedAt: string;
	shops: ShopScanResult[];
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

export async function scanShop(shop: string, adminFor: AdminForShop = offlineAdmin): Promise<ShopScanResult> {
	const started = Date.now();
	try {
		const graphql = await adminFor(shop);
		const settings = await getSettingsValues(shop);
		const report = await findDeadStock(graphql, settings.windowDays, false, {
			tags: settings.excludedTags,
			collectionIds: settings.excludedCollections,
		});
		await prisma.scanRun.create({
			data: {
				shop,
				windowDays: report.windowDays,
				deadCount: report.deadVariants.length,
				tiedUpValue: report.totalTiedUpValue.toFixed(2),
				currencyCode: report.currencyCode,
				ordersScanned: report.ordersScanned,
				variantsChecked: report.variantsInStock,
				truncated: report.truncated,
			},
		});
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
export function runDailyScan(adminFor: AdminForShop = offlineAdmin): Promise<DailyScanResult> {
	if (running) return running;
	running = (async () => {
		const startedAt = new Date().toISOString();
		const shops = await shopsToScan();
		console.log(`[daily-scan] started: ${shops.length} shop(s)`);
		const results: ShopScanResult[] = [];
		for (const shop of shops) {
			const r = await scanShop(shop, adminFor);
			results.push(r);
			console.log(
				r.ok
					? `[daily-scan] ${shop}: ${r.deadCount} dead, ${r.tiedUpValue} ${r.currencyCode} tied up` +
							` (${r.windowDays}d, ${r.variantsChecked} variants, ${r.ordersScanned} orders${r.truncated ? ", truncated" : ""}) in ${r.ms}ms`
					: `[daily-scan] ${shop}: FAILED ${r.error}`,
			);
		}
		const finishedAt = new Date().toISOString();
		console.log(`[daily-scan] finished: ${results.filter((r) => r.ok).length}/${results.length} ok`);
		return { startedAt, finishedAt, shops: results };
	})().finally(() => {
		running = null;
	});
	return running;
}
