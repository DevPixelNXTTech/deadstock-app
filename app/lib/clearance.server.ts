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
import { SKIP_REASON_LABELS, discountedCents, fromCents, skipReasonFor, toCents, type SkipReason } from "./clearance";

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

function displayTitle(v: VariantNode) {
	return v.title === "Default Title" ? v.product.title : `${v.product.title} – ${v.title}`;
}

export async function applyClearance(
	graphql: AdminGraphql,
	shop: string,
	variantIds: string[],
	discountPct: number,
): Promise<ApplyResult> {
	// 1. Read current prices and costs from Shopify (never trust the browser).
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
		skipReason: SkipReason | null;
	};
	const planned: Planned[] = variantIds.map((variantId) => {
		const v = byId.get(variantId);
		if (!v || v.product.status !== "ACTIVE") {
			return {
				variantId,
				productId: v?.product.id ?? "",
				title: v ? displayTitle(v) : variantId,
				originalPrice: v?.price ?? "0",
				originalCompareAtPrice: v?.compareAtPrice ?? null,
				newPrice: null,
				unitCost: null,
				quantityAtApply: v?.inventoryQuantity ?? 0,
				skipReason: "NOT_AVAILABLE",
			};
		}

		const priceCents = toCents(v.price);
		const costAmount = v.inventoryItem?.unitCost?.amount ?? null;
		const newCents = discountedCents(priceCents, discountPct);
		const skipReason = skipReasonFor({
			priceCents,
			unitCost: costAmount,
			discountPct,
			onClearance: alreadyLive.has(variantId),
		});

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
		let error: string | null = null;
		try {
			type MutationData = {
				productVariantsBulkUpdate: { userErrors: { field: string[] | null; message: string }[] };
			};
			const res = await run<MutationData>(graphql, BULK_UPDATE_MUTATION, {
				productId,
				variants: items.map((i) => ({ id: i.variantId, price: i.newPrice, compareAtPrice: i.originalPrice })),
			});
			const userErrors = res.productVariantsBulkUpdate.userErrors;
			if (userErrors.length > 0) error = userErrors.map((e) => e.message).join("; ");
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}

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
			reason: SKIP_REASON_LABELS[p.skipReason as SkipReason],
		}));

	return { actionId: action.id, discountPct, applied, skipped, failed };
}
