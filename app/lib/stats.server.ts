/**
 * Cash recovered (P2.3): units sold and revenue from items while they were on
 * clearance, from the ClearanceSale rows written by the orders/create webhook.
 */
import prisma from "../db.server";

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

async function totals(shop: string, since?: Date): Promise<SalesTotals> {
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
		totals(shop),
		totals(shop, new Date(now.getTime() - 30 * DAY_MS)),
		prisma.clearanceItem.count({ where: { shop, status: "ACTIVE" } }),
	]);
	return { allTime, last30Days, onClearance };
}
