/**
 * Cash recovered (P2.3): units sold and revenue from items while they were on
 * clearance, from the ClearanceSale rows written by the orders/create webhook.
 */
import prisma from "../db.server";
import { TREND_DAYS, type TrendPoint } from "./trend";

export { TREND_DAYS, type TrendPoint };

export interface SalesTotals {
	units: number;
	/** Shop currency, "12.34". */
	revenue: string;
	orders: number;
}

export interface CashRecovered {
	allTime: SalesTotals;
	last30Days: SalesTotals;
	/** Variants currently on clearance (price lowered by us). */
	onClearance: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Clearance sales since `since` (all time if omitted). */
export async function getSalesTotals(shop: string, since?: Date): Promise<SalesTotals> {
	const where = { shop, ...(since ? { orderedAt: { gte: since } } : {}) };
	const [sum, orders] = await Promise.all([
		prisma.clearanceSale.aggregate({ where, _sum: { units: true, revenue: true } }),
		// Distinct orders (an order can contain several cleared items).
		prisma.clearanceSale.groupBy({ by: ["orderId"], where }),
	]);
	return {
		units: sum._sum.units ?? 0,
		revenue: (sum._sum.revenue ?? 0).toFixed(2),
		orders: orders.length,
	};
}

export async function getCashRecovered(shop: string, now = new Date()): Promise<CashRecovered> {
	const [allTime, last30Days, onClearance] = await Promise.all([
		getSalesTotals(shop),
		getSalesTotals(shop, new Date(now.getTime() - 30 * DAY_MS)),
		prisma.clearanceItem.count({ where: { shop, status: "ACTIVE" } }),
	]);
	return { allTime, last30Days, onClearance };
}


/** YYYY-MM-DD of `date` in the shop's time zone (en-CA formats dates that way). */
export const localDate = (date: Date, timeZone: string) =>
	new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);

/**
 * Dead-stock trend (P4.2): one point per shop-local day for the last
 * TREND_DAYS days, using the last scan of each day. Days without a scan are
 * simply missing (no invented points).
 */
export async function getScanTrend(shop: string, timeZone: string, now = new Date()): Promise<TrendPoint[]> {
	const runs = await prisma.scanRun.findMany({
		where: { shop, createdAt: { gte: new Date(now.getTime() - TREND_DAYS * DAY_MS) } },
		orderBy: { createdAt: "asc" },
	});
	const byDay = new Map<string, TrendPoint>();
	for (const r of runs) {
		// Ascending order, so a later scan on the same day replaces an earlier one.
		byDay.set(localDate(r.createdAt, timeZone), {
			date: localDate(r.createdAt, timeZone),
			deadCount: r.deadCount,
			tiedUpValue: Number(r.tiedUpValue),
			windowDays: r.windowDays,
			truncated: r.truncated,
		});
	}
	return [...byDay.values()];
}
