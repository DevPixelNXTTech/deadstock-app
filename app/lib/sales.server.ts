/**
 * Sales of cleared items (P2.1).
 *
 * The orders/create webhook calls recordOrderSales() with the order payload.
 * For every line item whose variant is currently on clearance (an ACTIVE
 * ClearanceItem), units sold and revenue are added to that item. This is the
 * data behind auto price restore (P2.2) and "cash recovered" (P2.3).
 *
 * restoreSoldItems() then puts the original price back on items that reached
 * the shop's restoreAfterSales threshold (P2.2).
 *
 * Only order and line-item fields are used; no customer data is read or stored.
 */
import { Prisma } from "@prisma/client";
import prisma from "../db.server";
import type { AdminGraphql } from "./deadStock.server";
import { revertClearance, type RevertLine } from "./clearance.server";
import { getShopSettings } from "./settings.server";

/** The part of the REST-style orders/create payload we use. */
export interface OrderPayload {
	id: number;
	created_at: string;
	test?: boolean;
	line_items?: {
		variant_id: number | null;
		quantity: number;
		price?: string;
		price_set?: { shop_money?: { amount: string } };
		total_discount?: string;
		total_discount_set?: { shop_money?: { amount: string } };
	}[];
}

export interface RecordedSale {
	itemId: string;
	actionId: string;
	variantId: string;
	units: number;
	revenue: string;
	/** Units sold since the clearance was applied, including this order. */
	totalUnits: number;
	/**
	 * This order was already counted for this item (webhook retry/replay, P2.4):
	 * nothing was added, but the item is still checked for auto restore in case
	 * the first delivery failed before restoring.
	 */
	duplicate: boolean;
}

const variantGid = (id: number) => `gid://shopify/ProductVariant/${id}`;

/**
 * Line revenue in shop currency, in cents: unit price × quantity minus the
 * line's discounts. Shop-money amounts are used so multi-currency orders
 * add up in one currency.
 */
function lineRevenueCents(line: NonNullable<OrderPayload["line_items"]>[number]) {
	const unit = Number(line.price_set?.shop_money?.amount ?? line.price ?? 0);
	const discount = Number(line.total_discount_set?.shop_money?.amount ?? line.total_discount ?? 0);
	return Math.max(0, Math.round(unit * 100) * line.quantity - Math.round(discount * 100));
}

const isPrismaError = (error: unknown, code: string) =>
	error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;

/**
 * MySQL can answer parallel inserts of the same unique key (the same order
 * delivered twice at once) with a deadlock (P2034) instead of a duplicate-key
 * error. Retrying is safe: the retry then sees the duplicate (P2002).
 */
async function withDeadlockRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await fn();
		} catch (error) {
			if (attempt >= attempts || !isPrismaError(error, "P2034")) throw error;
			await new Promise((r) => setTimeout(r, 50 * attempt + Math.random() * 50));
		}
	}
}

export async function recordOrderSales(shop: string, order: OrderPayload): Promise<RecordedSale[]> {
	// Several lines can carry the same variant; add them up first.
	const byVariant = new Map<string, { units: number; cents: number }>();
	for (const line of order.line_items ?? []) {
		if (!line.variant_id || line.quantity <= 0) continue;
		const key = variantGid(line.variant_id);
		const prev = byVariant.get(key) ?? { units: 0, cents: 0 };
		byVariant.set(key, { units: prev.units + line.quantity, cents: prev.cents + lineRevenueCents(line) });
	}
	if (byVariant.size === 0) return [];

	const orderedAt = new Date(order.created_at);
	const items = await prisma.clearanceItem.findMany({
		where: {
			shop,
			status: "ACTIVE",
			variantId: { in: [...byVariant.keys()] },
			// A late or retried webhook for an order placed before the clearance must not count.
			action: { createdAt: { lte: orderedAt } },
		},
		select: { id: true, variantId: true, actionId: true },
	});

	const recorded: RecordedSale[] = [];
	for (const item of items) {
		const sale = byVariant.get(item.variantId)!;
		const revenue = (sale.cents / 100).toFixed(2);
		try {
			// Sale row and item counters change together (like DB::transaction in Laravel).
			const updated = await withDeadlockRetry(() => prisma.$transaction([
				prisma.clearanceSale.create({
					data: {
						shop,
						itemId: item.id,
						orderId: String(order.id),
						units: sale.units,
						revenue,
						orderedAt,
					},
				}),
				prisma.clearanceItem.update({
					where: { id: item.id },
					data: {
						unitsSoldSinceApply: { increment: sale.units },
						revenueSinceApply: { increment: revenue },
					},
					select: { unitsSoldSinceApply: true },
				}),
			]).then(([, item]) => item));
			recorded.push({
				itemId: item.id,
				actionId: item.actionId,
				variantId: item.variantId,
				units: sale.units,
				revenue,
				totalUnits: updated.unitsSoldSinceApply,
				duplicate: false,
			});
		} catch (error) {
			// Unique (itemId, orderId): this order was already counted (webhook replay).
			// The transaction rolled back, so the counters are unchanged.
			if (!isPrismaError(error, "P2002")) throw error;
			const current = await prisma.clearanceItem.findUnique({
				where: { id: item.id },
				select: { unitsSoldSinceApply: true },
			});
			recorded.push({
				itemId: item.id,
				actionId: item.actionId,
				variantId: item.variantId,
				units: 0,
				revenue: "0.00",
				totalUnits: current?.unitsSoldSinceApply ?? 0,
				duplicate: true,
			});
		}
	}
	return recorded;
}

export interface RestoreResult {
	restored: RevertLine[];
	/** Price was edited in Shopify since the clearance: left alone. */
	released: RevertLine[];
	/** Shopify call failed: item stays ACTIVE, the next sale tries again. */
	failed: RevertLine[];
}

/**
 * Restore the original price/compare-at of sold items once they reach the
 * shop's restoreAfterSales threshold (P2.2). Uses the same safe path as a
 * manual revert: a price the merchant changed by hand is never overwritten.
 */
export async function restoreSoldItems(
	graphql: AdminGraphql,
	shop: string,
	sales: RecordedSale[],
): Promise<RestoreResult> {
	const result: RestoreResult = { restored: [], released: [], failed: [] };
	if (sales.length === 0) return result;

	const { restoreAfterSales } = await getShopSettings(shop);
	const due = sales.filter((s) => s.totalUnits >= Math.max(1, restoreAfterSales));

	// revertClearance works per action; one order can touch several actions.
	const byAction = new Map<string, string[]>();
	for (const s of due) byAction.set(s.actionId, [...(byAction.get(s.actionId) ?? []), s.itemId]);

	for (const [actionId, itemIds] of byAction) {
		const r = await revertClearance(graphql, shop, actionId, itemIds, "RESTORED_SOLD");
		if (!r) continue;
		result.restored.push(...r.reverted);
		result.released.push(...r.released);
		result.failed.push(...r.failed);
	}
	return result;
}
