/**
 * Dead-stock detection (MVP).
 *
 * A variant counts as "dead" when ALL of these are true:
 *  - its product is ACTIVE
 *  - it has stock on hand (inventoryQuantity > 0)
 *  - its product was created before the look-back window started
 *    (so brand-new products are not flagged unfairly)
 *  - it appears in no order created during the look-back window
 *  - its product has none of the shop's excluded tags and is in none of the
 *    excluded collections (Settings, P3.2)
 *
 * Note: with the `read_orders` scope Shopify only returns the last 60 days
 * of orders. Longer windows (90/120 days) need the `read_all_orders`
 * scope, which Shopify must approve for your app.
 */

export type AdminGraphql = (
	query: string,
	options?: { variables?: Record<string, unknown> },
) => Promise<Response>;

export interface DeadVariant {
	variantId: string;
	productId: string;
	productTitle: string;
	variantTitle: string;
	sku: string | null;
	price: number;
	/** Unit cost from the inventory item; null when the merchant hasn't set one */
	unitCost: number | null;
	quantity: number;
	/** price x quantity, i.e. value at retail price */
	tiedUpValue: number;
	productCreatedAt: string;
}

/** Products the merchant never wants flagged (from Settings). */
export interface Exclusions {
	tags: string[];
	collectionIds: string[];
}

export interface DeadStockReport {
	windowDays: number;
	since: string;
	ordersScanned: number;
	variantsInStock: number;
	deadVariants: DeadVariant[];
	totalTiedUpValue: number;
	currencyCode: string;
	/** true if we stopped early because of the page cap */
	truncated: boolean;
	/** Dead variants left out because of the merchant's exclusions. */
	excluded: { byTag: number; byCollection: number };
}

// Keep each request well under Shopify's 1,000-point query cost limit.
const ORDERS_PAGE_SIZE = 20;
const LINE_ITEMS_PER_ORDER = 40;
const VARIANTS_PAGE_SIZE = 100;
// Safety caps so one page load can't run forever on a big store.
// For large stores, move to Bulk Operations (bulkOperationRunQuery).
const MAX_ORDER_PAGES = 100; // 2,000 orders
const MAX_VARIANT_PAGES = 50; // 5,000 variants
const COLLECTION_PRODUCTS_PAGE_SIZE = 250; // ~250 cost points per page
const MAX_COLLECTION_PAGES = 20; // 5,000 products per excluded collection

const ORDERS_QUERY = `#graphql
  query DeadStockOrders($first: Int!, $after: String, $query: String!, $lineItems: Int!) {
    orders(first: $first, after: $after, query: $query) {
      pageInfo { hasNextPage endCursor }
      nodes {
        lineItems(first: $lineItems) {
          nodes { variant { id } }
        }
      }
    }
  }`;

const VARIANTS_QUERY = `#graphql
  query DeadStockVariants($first: Int!, $after: String) {
    shop { currencyCode }
    productVariants(first: $first, after: $after, query: "inventory_quantity:>0") {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        title
        sku
        price
        inventoryQuantity
        inventoryItem { unitCost { amount } }
        product { id title status createdAt tags }
      }
    }
  }`;

const COLLECTION_PRODUCTS_QUERY = `#graphql
  query ExcludedCollectionProducts($id: ID!, $first: Int!, $after: String) {
    collection(id: $id) {
      products(first: $first, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id }
      }
    }
  }`;

const MAX_THROTTLE_RETRIES = 3;

const isThrottled = (message: string) => /THROTTLED|Throttled/.test(message);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run one Admin GraphQL request and return `data`. Throws on GraphQL errors.
 * Throttled requests (Shopify's leaky-bucket rate limit) are retried up to
 * three times, waiting 1s, 2s, then 4s.
 */
export async function run<T>(graphql: AdminGraphql, query: string, variables: Record<string, unknown>): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		let message: string;
		try {
			const res = await graphql(query, { variables });
			const json = (await res.json()) as { data?: T | null; errors?: unknown };
			if (json.data) return json.data;
			message = `Shopify GraphQL error: ${JSON.stringify(json.errors)}`;
		} catch (e) {
			// Network failures, and errors the Shopify client throws instead of returning.
			message = `Shopify request failed: ${e instanceof Error ? e.message : String(e)}`;
		}
		if (isThrottled(message) && attempt < MAX_THROTTLE_RETRIES) {
			await sleep(1000 * 2 ** attempt);
			continue;
		}
		throw new Error(message);
	}
}

/** Collect the IDs of every variant sold since `sinceIso`. */
async function getSoldVariantIds(graphql: AdminGraphql, sinceIso: string) {
	const sold = new Set<string>();
	let after: string | null = null;
	let ordersScanned = 0;
	let truncated = false;

	for (let page = 0; page < MAX_ORDER_PAGES; page++) {
		type Data = {
			orders: {
				pageInfo: { hasNextPage: boolean; endCursor: string | null };
				nodes: { lineItems: { nodes: { variant: { id: string } | null }[] } }[];
			};
		};
		const data: Data = await run<Data>(graphql, ORDERS_QUERY, {
			first: ORDERS_PAGE_SIZE,
			after,
			query: `created_at:>='${sinceIso}' AND -status:cancelled`,
			lineItems: LINE_ITEMS_PER_ORDER,
		});

		for (const order of data.orders.nodes) {
			ordersScanned++;
			for (const li of order.lineItems.nodes) {
				if (li.variant) sold.add(li.variant.id);
			}
		}

		if (!data.orders.pageInfo.hasNextPage) break;
		after = data.orders.pageInfo.endCursor;
		if (page === MAX_ORDER_PAGES - 1) truncated = true;
	}

	return { sold, ordersScanned, truncated };
}

/** IDs of every product in the excluded collections. Deleted collections are ignored. */
async function getProductIdsInCollections(graphql: AdminGraphql, collectionIds: string[]) {
	const productIds = new Set<string>();
	let truncated = false;

	for (const id of collectionIds) {
		let after: string | null = null;
		for (let page = 0; page < MAX_COLLECTION_PAGES; page++) {
			type Data = {
				collection: {
					products: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { id: string }[] };
				} | null;
			};
			const data: Data = await run<Data>(graphql, COLLECTION_PRODUCTS_QUERY, {
				id,
				first: COLLECTION_PRODUCTS_PAGE_SIZE,
				after,
			});
			if (!data.collection) break; // deleted since it was excluded
			for (const p of data.collection.products.nodes) productIds.add(p.id);

			if (!data.collection.products.pageInfo.hasNextPage) break;
			after = data.collection.products.pageInfo.endCursor;
			if (page === MAX_COLLECTION_PAGES - 1) truncated = true;
		}
	}
	return { productIds, truncated };
}

export async function findDeadStock(
	graphql: AdminGraphql,
	windowDays: number,
	includeNewProducts = false,
	exclusions: Exclusions = { tags: [], collectionIds: [] },
): Promise<DeadStockReport> {
	const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
	const sinceIso = since.toISOString();

	const { sold, ordersScanned, truncated: ordersTruncated } = await getSoldVariantIds(graphql, sinceIso);
	const { productIds: excludedProducts, truncated: collectionsTruncated } = await getProductIdsInCollections(
		graphql,
		exclusions.collectionIds,
	);
	// Shopify treats tags case-insensitively, so do we.
	const excludedTags = new Set(exclusions.tags.map((t) => t.toLowerCase()));
	const excluded = { byTag: 0, byCollection: 0 };

	const deadVariants: DeadVariant[] = [];
	let variantsInStock = 0;
	let currencyCode = "USD";
	let after: string | null = null;
	let variantsTruncated = false;

	for (let page = 0; page < MAX_VARIANT_PAGES; page++) {
		type Data = {
			shop: { currencyCode: string };
			productVariants: {
				pageInfo: { hasNextPage: boolean; endCursor: string | null };
				nodes: {
					id: string;
					title: string;
					sku: string | null;
					price: string;
					inventoryQuantity: number | null;
					inventoryItem: { unitCost: { amount: string } | null } | null;
					product: { id: string; title: string; status: string; createdAt: string; tags: string[] };
				}[];
			};
		};
		const data: Data = await run<Data>(graphql, VARIANTS_QUERY, { first: VARIANTS_PAGE_SIZE, after });
		currencyCode = data.shop.currencyCode;

		for (const v of data.productVariants.nodes) {
			const qty = v.inventoryQuantity ?? 0;
			if (qty <= 0 || v.product.status !== "ACTIVE") continue;
			variantsInStock++;

			const tooNew = !includeNewProducts && new Date(v.product.createdAt) > since;
			if (tooNew || sold.has(v.id)) continue;

			// Exclusions are checked last, so the counts are "dead, but excluded".
			if (v.product.tags.some((t) => excludedTags.has(t.toLowerCase()))) {
				excluded.byTag++;
				continue;
			}
			if (excludedProducts.has(v.product.id)) {
				excluded.byCollection++;
				continue;
			}

			const price = Number(v.price);
			const cost = v.inventoryItem?.unitCost?.amount;
			deadVariants.push({
				variantId: v.id,
				productId: v.product.id,
				productTitle: v.product.title,
				variantTitle: v.title,
				sku: v.sku,
				price,
				unitCost: cost == null ? null : Number(cost),
				quantity: qty,
				tiedUpValue: Math.round(price * qty * 100) / 100,
				productCreatedAt: v.product.createdAt,
			});
		}

		if (!data.productVariants.pageInfo.hasNextPage) break;
		after = data.productVariants.pageInfo.endCursor;
		if (page === MAX_VARIANT_PAGES - 1) variantsTruncated = true;
	}

	deadVariants.sort((a, b) => b.tiedUpValue - a.tiedUpValue);
	const totalTiedUpValue = Math.round(deadVariants.reduce((s, v) => s + v.tiedUpValue, 0) * 100) / 100;

	return {
		windowDays,
		since: sinceIso,
		ordersScanned,
		variantsInStock,
		deadVariants,
		totalTiedUpValue,
		currencyCode,
		truncated: ordersTruncated || variantsTruncated || collectionsTruncated,
		excluded,
	};
}
