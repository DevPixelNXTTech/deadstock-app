/**
 * Clearance action (P1.3).
 *
 * Lowers the price of selected dead variants by a percentage and sets the
 * compare-at price to the original price, so the storefront shows a
 * strike-through sale price.
 *
 * Rules (see PLAN.md, section 3):
 *  - Never set a price below the variant's unit cost. No cost → skip.
 *  - Record first, apply second: every item is saved (PENDING) before
 *    Shopify is called, then marked ACTIVE or FAILED.
 *  - Prices are always re-read from Shopify here; the browser only sends IDs.
 */
import prisma from "../db.server";
import { run, type AdminGraphql } from "./deadStock.server";
import { getShopSettings } from "./settings.server";
import { discountedCents, fromCents, skipReasonFor, skipReasonText, toCents, type SkipReason } from "./clearance";
import { invalidateScans } from "./scanJobs.server";

/** Item statuses that mean "this variant is currently on clearance". */
export const LIVE_ITEM_STATUSES = ["PENDING", "ACTIVE"];

export interface ApplyLine {
	variantId: string;
	title: string;
	originalPrice: string;
	newPrice: string | null;
	unitCost: string | null;
	reason?: string;
}

export interface ApplyResult {
	actionId: string;
	discountPct: number;
	applied: ApplyLine[];
	skipped: ApplyLine[];
	failed: ApplyLine[];
}

const VARIANTS_BY_ID_QUERY = `#graphql
  query ClearanceVariants($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on ProductVariant {
        id
        title
        price
        compareAtPrice
        inventoryQuantity
        inventoryItem { unitCost { amount } }
        product { id title status }
      }
    }
  }`;

const BULK_UPDATE_MUTATION = `#graphql
  mutation ClearanceApply($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      productVariants { id price compareAtPrice }
      userErrors { field message }
    }
  }`;

type VariantNode = {
	id: string;
	title: string;
	price: string;
	compareAtPrice: string | null;
	inventoryQuantity: number | null;
	inventoryItem: { unitCost: { amount: string } | null } | null;
	product: { id: string; title: string; status: string };
};

type PriceUpdate = { id: string; price: string; compareAtPrice: string | null };

/**
 * Set price and compare-at for variants of one product. Returns an error
 * message, or null on success. The call is all-or-nothing per product.
 */
async function updateVariantPrices(graphql: AdminGraphql, productId: string, variants: PriceUpdate[]) {
	try {
		type MutationData = {
			productVariantsBulkUpdate: { userErrors: { field: string[] | null; message: string }[] };
		};
		const res = await run<MutationData>(graphql, BULK_UPDATE_MUTATION, { productId, variants });
		const userErrors = res.productVariantsBulkUpdate.userErrors;
		return userErrors.length > 0 ? userErrors.map((e) => e.message).join("; ") : null;
	} catch (e) {
		return e instanceof Error ? e.message : String(e);
	}
}

// ---------------------------------------------------------------------------
// Markets: fixed prices
// ---------------------------------------------------------------------------

const PRICE_LISTS_QUERY = `#graphql
  query ClearancePriceLists {
    priceLists(first: 50) { nodes { id name currency fixedPricesCount } }
  }`;

const FIXED_PRICES_QUERY = `#graphql
  query ClearanceFixedPrices($id: ID!, $query: String!) {
    priceList(id: $id) {
      prices(first: 50, originType: FIXED, query: $query) { nodes { variant { id } } }
    }
  }`;

/** Variants per `variant_id:` search query; keeps the query string short. */
const FIXED_PRICE_CHUNK = 50;

/**
 * Variants that have a fixed price in a market price list, mapped to the
 * lists' names, e.g. "Canada (CAD)". Lowering the base price doesn't change a
 * fixed price, so the clearance wouldn't show in that market.
 * Costs one small query when the store has no fixed prices (most stores).
 */
export async function findFixedMarketPrices(graphql: AdminGraphql, variantIds: string[]) {
	const result = new Map<string, string[]>();
	if (variantIds.length === 0) return result;

	type ListsData = { priceLists: { nodes: { id: string; name: string; currency: string; fixedPricesCount: number }[] } };
	const lists = (await run<ListsData>(graphql, PRICE_LISTS_QUERY, {})).priceLists.nodes.filter((l) => l.fixedPricesCount > 0);

	for (const list of lists) {
		for (let i = 0; i < variantIds.length; i += FIXED_PRICE_CHUNK) {
			const chunk = variantIds.slice(i, i + FIXED_PRICE_CHUNK);
			const query = chunk.map((id) => `variant_id:${id.split("/").pop()}`).join(" OR ");
			type PricesData = { priceList: { prices: { nodes: { variant: { id: string } | null }[] } } | null };
			const data = await run<PricesData>(graphql, FIXED_PRICES_QUERY, { id: list.id, query });
			for (const p of data.priceList?.prices.nodes ?? []) {
				if (!p.variant) continue;
				result.set(p.variant.id, [...(result.get(p.variant.id) ?? []), `${list.name} (${list.currency})`]);
			}
		}
	}
	return result;
}

function displayTitle(v: VariantNode) {
	return v.title === "Default Title" ? v.product.title : `${v.product.title} – ${v.title}`;
}

async function applyClearanceImpl(
	graphql: AdminGraphql,
	shop: string,
	variantIds: string[],
	discountPct: number,
	/** MANUAL = merchant clicked Apply; RULE = the automatic clearance rule (P4.4). */
	source: "MANUAL" | "RULE" = "MANUAL",
): Promise<ApplyResult> {
	// 1. Read current prices and costs from Shopify, and the margin floor from
	//    Settings (never trust the browser for either).
	const { minMarginPct } = await getShopSettings(shop);
	const data = await run<{ nodes: (VariantNode | null)[] }>(graphql, VARIANTS_BY_ID_QUERY, { ids: variantIds });
	const byId = new Map<string, VariantNode>();
	for (const node of data.nodes) {
		if (node?.id) byId.set(node.id, node);
	}

	const live = await prisma.clearanceItem.findMany({
		where: { shop, variantId: { in: variantIds }, status: { in: LIVE_ITEM_STATUSES } },
		select: { variantId: true },
	});
	const alreadyLive = new Set(live.map((i) => i.variantId));

	const activeIds = [...byId.values()].filter((v) => v.product.status === "ACTIVE").map((v) => v.id);
	const fixedMarketPrices = await findFixedMarketPrices(graphql, activeIds);

	// 2. Decide what happens to each variant.
	type Planned = {
		variantId: string;
		productId: string;
		title: string;
		originalPrice: string;
		originalCompareAtPrice: string | null;
		newPrice: string | null;
		unitCost: string | null;
		quantityAtApply: number;
		/** A SkipReason, or "FIXED_MARKET_PRICE: <lists>". */
		skipReason: string | null;
	};
	const planned: Planned[] = variantIds.map((variantId) => {
		const v = byId.get(variantId);
		if (!v || v.product.status !== "ACTIVE") {
			const reason: SkipReason = v ? "PRODUCT_NOT_ACTIVE" : "VARIANT_DELETED";
			return {
				variantId,
				productId: v?.product.id ?? "",
				title: v ? displayTitle(v) : variantId,
				originalPrice: v?.price ?? "0",
				originalCompareAtPrice: v?.compareAtPrice ?? null,
				newPrice: null,
				unitCost: null,
				quantityAtApply: v?.inventoryQuantity ?? 0,
				skipReason: reason,
			};
		}

		const priceCents = toCents(v.price);
		const costAmount = v.inventoryItem?.unitCost?.amount ?? null;
		const newCents = discountedCents(priceCents, discountPct);
		const fixedIn = fixedMarketPrices.get(variantId);
		const skipReason =
			skipReasonFor({
				priceCents,
				unitCost: costAmount,
				discountPct,
				onClearance: alreadyLive.has(variantId),
				minMarginPct,
			}) ?? (fixedIn ? `FIXED_MARKET_PRICE: ${fixedIn.join(", ")}`.slice(0, 191) : null);

		return {
			variantId,
			productId: v.product.id,
			title: displayTitle(v),
			originalPrice: fromCents(priceCents),
			originalCompareAtPrice: v.compareAtPrice,
			newPrice: fromCents(newCents),
			unitCost: costAmount == null ? null : fromCents(toCents(costAmount)),
			quantityAtApply: v.inventoryQuantity ?? 0,
			skipReason,
		};
	});

	// 3. Record everything before touching the store.
	const action = await prisma.clearanceAction.create({
		data: {
			shop,
			discountPct,
			status: "APPLIED",
			source,
			items: {
				create: planned.map((p) => ({
					shop,
					productId: p.productId,
					variantId: p.variantId,
					title: p.title,
					originalPrice: p.originalPrice,
					originalCompareAtPrice: p.originalCompareAtPrice,
					newPrice: p.newPrice ?? p.originalPrice,
					unitCost: p.unitCost,
					quantityAtApply: p.quantityAtApply,
					status: p.skipReason ? "SKIPPED" : "PENDING",
					skipReason: p.skipReason,
				})),
			},
		},
	});

	// 4. Apply, one productVariantsBulkUpdate call per product.
	const toApply = planned.filter((p) => !p.skipReason);
	const byProduct = new Map<string, Planned[]>();
	for (const p of toApply) {
		byProduct.set(p.productId, [...(byProduct.get(p.productId) ?? []), p]);
	}

	const applied: ApplyLine[] = [];
	const failed: ApplyLine[] = [];

	for (const [productId, items] of byProduct) {
		const ids = items.map((i) => i.variantId);
		const error = await updateVariantPrices(
			graphql,
			productId,
			items.map((i) => ({ id: i.variantId, price: i.newPrice!, compareAtPrice: i.originalPrice })),
		);

		await prisma.clearanceItem.updateMany({
			where: { actionId: action.id, variantId: { in: ids } },
			data: error ? { status: "FAILED", skipReason: `API_ERROR: ${error}`.slice(0, 191) } : { status: "ACTIVE" },
		});

		for (const i of items) {
			const line = { variantId: i.variantId, title: i.title, originalPrice: i.originalPrice, newPrice: i.newPrice, unitCost: i.unitCost };
			if (error) failed.push({ ...line, reason: error });
			else applied.push(line);
		}
	}

	const skipped: ApplyLine[] = planned
		.filter((p) => p.skipReason)
		.map((p) => ({
			variantId: p.variantId,
			title: p.title,
			originalPrice: p.originalPrice,
			newPrice: p.newPrice,
			unitCost: p.unitCost,
			reason: skipReasonText(p.skipReason),
		}));

	return { actionId: action.id, discountPct, applied, skipped, failed };
}

// ---------------------------------------------------------------------------
// Revert (P1.5)
// ---------------------------------------------------------------------------

export interface RevertLine {
	itemId: string;
	title: string;
	reason?: string;
}

export interface RevertResult {
	reverted: RevertLine[];
	/** Price was changed in Shopify after clearance: left alone, no longer tracked. */
	released: RevertLine[];
	failed: RevertLine[];
}

const sameMoney = (a: string | null, b: string | null) =>
	a == null || b == null ? a == null && b == null : toCents(a) === toCents(b);

/**
 * Put clearance items back to their exact original price and compare-at.
 *
 * For each live item (ACTIVE or PENDING) the current price in Shopify decides
 * what happens:
 *  - still the clearance price/compare-at  → restore the originals (REVERTED)
 *  - already the original price/compare-at → nothing to change (REVERTED)
 *  - anything else (merchant edited it)    → leave it alone (RELEASED,
 *    PRICE_CHANGED_BY_MERCHANT) so we never overwrite the merchant's change
 *  - variant deleted                       → nothing to restore (REVERTED, VARIANT_DELETED)
 *
 * @param itemIds revert only these items; omit to revert the whole action.
 * @param outcome status for restored items: REVERTED (merchant clicked Revert)
 *   or RESTORED_SOLD (auto restore after a sale, P2.2).
 */
async function revertClearanceImpl(
	graphql: AdminGraphql,
	shop: string,
	actionId: string,
	itemIds?: string[],
	outcome: "REVERTED" | "RESTORED_SOLD" = "REVERTED",
): Promise<RevertResult | null> {
	const action = await prisma.clearanceAction.findFirst({ where: { id: actionId, shop }, select: { id: true } });
	if (!action) return null;

	const items = await prisma.clearanceItem.findMany({
		where: {
			actionId,
			shop,
			status: { in: LIVE_ITEM_STATUSES },
			...(itemIds ? { id: { in: itemIds } } : {}),
		},
	});

	const result: RevertResult = { reverted: [], released: [], failed: [] };
	if (items.length === 0) {
		await refreshActionStatus(actionId);
		return result;
	}

	const data = await run<{ nodes: (VariantNode | null)[] }>(graphql, VARIANTS_BY_ID_QUERY, {
		ids: items.map((i) => i.variantId),
	});
	const current = new Map<string, VariantNode>();
	for (const node of data.nodes) if (node?.id) current.set(node.id, node);

	const now = new Date();
	const toRestore = new Map<string, { itemId: string; title: string; update: PriceUpdate }[]>();

	for (const item of items) {
		const v = current.get(item.variantId);
		const originalPrice = item.originalPrice.toFixed(2);
		const originalCompareAt = item.originalCompareAtPrice?.toFixed(2) ?? null;
		const clearancePrice = item.newPrice.toFixed(2);

		if (!v) {
			await prisma.clearanceItem.update({
				where: { id: item.id },
				data: { status: "REVERTED", skipReason: "VARIANT_DELETED", restoredAt: now },
			});
			result.reverted.push({ itemId: item.id, title: item.title, reason: "Variant no longer exists" });
			continue;
		}

		const stillOnClearance = sameMoney(v.price, clearancePrice) && sameMoney(v.compareAtPrice, originalPrice);
		const alreadyOriginal = sameMoney(v.price, originalPrice) && sameMoney(v.compareAtPrice, originalCompareAt);

		if (alreadyOriginal) {
			await prisma.clearanceItem.update({ where: { id: item.id }, data: { status: outcome, restoredAt: now } });
			result.reverted.push({ itemId: item.id, title: item.title });
		} else if (stillOnClearance) {
			const list = toRestore.get(item.productId) ?? [];
			list.push({
				itemId: item.id,
				title: item.title,
				update: { id: item.variantId, price: originalPrice, compareAtPrice: originalCompareAt },
			});
			toRestore.set(item.productId, list);
		} else {
			await prisma.clearanceItem.update({
				where: { id: item.id },
				data: { status: "RELEASED", skipReason: "PRICE_CHANGED_BY_MERCHANT" },
			});
			result.released.push({
				itemId: item.id,
				title: item.title,
				reason: `Now ${v.price}${v.compareAtPrice ? ` (compare-at ${v.compareAtPrice})` : ""}; left unchanged`,
			});
		}
	}

	// One productVariantsBulkUpdate call per product.
	for (const [productId, list] of toRestore) {
		const error = await updateVariantPrices(
			graphql,
			productId,
			list.map((l) => l.update),
		);
		if (error) {
			// Prices weren't changed, so the items stay live and can be retried.
			for (const l of list) result.failed.push({ itemId: l.itemId, title: l.title, reason: error });
			continue;
		}
		await prisma.clearanceItem.updateMany({
			where: { id: { in: list.map((l) => l.itemId) } },
			data: { status: outcome, restoredAt: now },
		});
		for (const l of list) result.reverted.push({ itemId: l.itemId, title: l.title });
	}

	await refreshActionStatus(actionId);
	return result;
}

/**
 * APPLIED while every changed item is still live, PARTIALLY_REVERTED once some
 * are closed. When none are live: CLOSED if any item sold (auto restore),
 * otherwise REVERTED.
 */
async function refreshActionStatus(actionId: string) {
	const items = await prisma.clearanceItem.findMany({ where: { actionId }, select: { status: true } });
	const live = items.filter((i) => LIVE_ITEM_STATUSES.includes(i.status)).length;
	const closedStatuses = ["REVERTED", "RELEASED", "RESTORED_SOLD"];
	const closed = items.filter((i) => closedStatuses.includes(i.status)).length;
	if (closed === 0) return;

	const anySold = items.some((i) => i.status === "RESTORED_SOLD");
	const status = live > 0 ? "PARTIALLY_REVERTED" : anySold ? "CLOSED" : "REVERTED";
	// Only write on a change, so revertedAt keeps the time it was first fully closed.
	await prisma.clearanceAction.updateMany({
		where: { id: actionId, status: { not: status } },
		data: live === 0 ? { status, revertedAt: new Date() } : { status },
	});
}

/**
 * P8.2: prices changed, so cached Dead stock scans for the shop are out of date.
 * Cleared after the change (also when it fails part-way, as some prices may have moved).
 */
export async function applyClearance(...args: Parameters<typeof applyClearanceImpl>): Promise<ApplyResult> {
	try {
		return await applyClearanceImpl(...args);
	} finally {
		invalidateScans(args[1]);
	}
}

export async function revertClearance(...args: Parameters<typeof revertClearanceImpl>): Promise<RevertResult | null> {
	try {
		return await revertClearanceImpl(...args);
	} finally {
		invalidateScans(args[1]);
	}
}
