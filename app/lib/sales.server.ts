/**
 * Sales of cleared items (P2.1).
 *
 * The orders/create webhook calls recordOrderSales() with the order payload.
 * For every line item whose variant is currently on clearance (an ACTIVE
 * ClearanceItem), units sold and revenue are added to that item. This is the
 * data behind auto price restore (P2.2) and "cash recovered" (P2.3).
 *
 * Only order and line-item fields are used; no customer data is read or stored.
 */
import prisma from "../db.server";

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
	variantId: string;
	units: number;
	revenue: string;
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
		select: { id: true, variantId: true },
	});

	const recorded: RecordedSale[] = [];
	for (const item of items) {
		const sale = byVariant.get(item.variantId)!;
		const revenue = (sale.cents / 100).toFixed(2);
		await prisma.clearanceItem.update({
			where: { id: item.id },
			data: {
				unitsSoldSinceApply: { increment: sale.units },
				revenueSinceApply: { increment: revenue },
			},
		});
		recorded.push({ itemId: item.id, variantId: item.variantId, units: sale.units, revenue });
	}
	return recorded;
}
