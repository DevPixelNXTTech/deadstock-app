/**
 * Weekly digest (P4.3): called by the daily scan right after a shop's scan.
 * Sends when the summary is on and a week has passed since the last one, so
 * no separate weekly cron is needed and a missed day just sends a day later.
 *
 * "New dead variants" = dead now but not in the scan saved just before the
 * last digest (ScanRun.deadVariantIds).
 */
import prisma from "../db.server";
import { run, type AdminGraphql, type DeadStockReport } from "./deadStock.server";
import { buildDigest, MAX_ITEMS, type DigestData } from "./digest";
import { sendEmail as defaultSendEmail, type SendEmail } from "./email.server";
import { getShopSettings } from "./settings.server";
import { getSalesTotals } from "./stats.server";
import { CHANGED_STATUSES } from "./clearance";
import { getPlan } from "./billing.server";
import { hasFeature, planNameFor } from "./plans";

const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * HOUR_MS;
/** Cron start time and scan length vary a little; don't slip a whole day because of minutes. */
const DUE_SLACK_MS = 12 * HOUR_MS;

export type DigestOutcome =
	| { status: "sent"; to: string; savedTo?: string }
	| { status: "skipped"; reason: string }
	| { status: "failed"; error: string };

export const isDigestDue = (lastSentAt: Date | null, now: Date) =>
	!lastSentAt || now.getTime() - lastSentAt.getTime() >= WEEK_MS - DUE_SLACK_MS;

/** "gid://shopify/ProductVariant/123" → 123 (compact enough to keep every ID in the ScanRun). */
export const numericId = (gid: string) => Number(gid.slice(gid.lastIndexOf("/") + 1));

const idList = (json: unknown): number[] | null =>
	Array.isArray(json) ? json.filter((x): x is number => typeof x === "number") : null;

interface ShopInfo {
	name: string;
	email: string | null;
	ianaTimezone: string;
}

const SHOP_QUERY = `#graphql
  query DigestShop { shop { name email ianaTimezone } }`;

/** Admin URL of a page in this app, e.g. appAdminUrl("x.myshopify.com", "/app/settings"). */
export function appAdminUrl(shop: string, pagePath: string) {
	const store = shop.replace(/\.myshopify\.com$/, "");
	const app = process.env.SHOPIFY_APP_HANDLE || process.env.SHOPIFY_API_KEY || "";
	return `https://admin.shopify.com/store/${encodeURIComponent(store)}/apps/${encodeURIComponent(app)}${pagePath}`;
}

export interface DigestArgs {
	shop: string;
	graphql: AdminGraphql;
	report: DeadStockReport;
	/** The ScanRun saved for `report` (not used as last week's baseline). */
	scanRunId: string;
	now?: Date;
	send?: SendEmail;
}

export async function sendWeeklyDigestIfDue({
	shop,
	graphql,
	report,
	scanRunId,
	now = new Date(),
	send = defaultSendEmail,
}: DigestArgs): Promise<DigestOutcome> {
	try {
		const settings = await getShopSettings(shop);
		if (!settings.digestEnabled) return { status: "skipped", reason: "turned off" };
		// P6.2: Growth and up.
		if (!hasFeature(await getPlan(shop), "DIGEST")) {
			return { status: "skipped", reason: `needs the ${planNameFor("DIGEST")} plan` };
		}
		if (!isDigestDue(settings.lastDigestSentAt, now)) return { status: "skipped", reason: "not due" };

		const { shop: info } = await run<{ shop: ShopInfo }>(graphql, SHOP_QUERY, {});
		const to = settings.digestEmail || info.email;
		if (!to) return { status: "skipped", reason: "no email address" };

		// Last week's scan: the latest one saved before the previous digest went out.
		const baseline = settings.lastDigestSentAt
			? await prisma.scanRun.findFirst({
					where: { shop, id: { not: scanRunId }, createdAt: { lte: settings.lastDigestSentAt } },
					orderBy: { createdAt: "desc" },
				})
			: null;
		const baselineIds = baseline ? idList(baseline.deadVariantIds) : null;
		const baselineSet = baselineIds ? new Set(baselineIds) : null;

		const newDead = baselineSet
			? report.deadVariants.filter((v) => !baselineSet.has(numericId(v.variantId)))
			: null;
		let noLongerDead: number | null = null;
		if (baselineIds) {
			const nowIds = new Set(report.deadVariants.map((v) => numericId(v.variantId)));
			noLongerDead = baselineIds.filter((id) => !nowIds.has(id)).length;
		}

		const periodStart = settings.lastDigestSentAt;
		const since = periodStart ?? new Date(now.getTime() - WEEK_MS);
		const [period, allTime, autoCount] = await Promise.all([
			getSalesTotals(shop, since),
			getSalesTotals(shop),
			// Variants the automatic rule actually changed this period (not skipped or failed).
			prisma.clearanceItem.count({
				where: { shop, status: { in: CHANGED_STATUSES }, action: { source: "RULE", createdAt: { gte: since } } },
			}),
		]);

		const data: DigestData = {
			shopName: info.name,
			timeZone: info.ianaTimezone,
			currencyCode: report.currencyCode,
			periodStart,
			now,
			windowDays: report.windowDays,
			deadCount: report.deadVariants.length,
			tiedUpValue: report.totalTiedUpValue,
			previous: baseline
				? {
						deadCount: baseline.deadCount,
						tiedUpValue:
							baseline.currencyCode === report.currencyCode ? Number(baseline.tiedUpValue) : null,
					}
				: null,
			newDeadCount: newDead ? newDead.length : null,
			// deadVariants is already sorted by value, biggest first.
			items: (newDead ?? report.deadVariants).slice(0, MAX_ITEMS),
			noLongerDead,
			recovered: { period, allTime },
			autoCleared:
				settings.autoRuleEnabled || autoCount > 0
					? {
							count: autoCount,
							discountPct: settings.autoRuleDiscountPct,
							daysDead: settings.autoRuleDaysDead,
							enabled: settings.autoRuleEnabled,
						}
					: null,
			truncated: report.truncated,
			links: {
				deadStock: appAdminUrl(shop, "/app/dead-stock"),
				settings: appAdminUrl(shop, "/app/settings"),
			},
		};

		const email = buildDigest(data);
		const result = await send({ to, ...email });
		await prisma.shopSettings.update({ where: { shop }, data: { lastDigestSentAt: now } });
		return { status: "sent", to, savedTo: result.savedTo };
	} catch (error) {
		return { status: "failed", error: error instanceof Error ? error.message : String(error) };
	}
}
