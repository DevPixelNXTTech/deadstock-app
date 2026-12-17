/**
 * Dead-stock detection, with status levels (P5.1: dead / at risk / slow /
 * healthy, see stockLevels.ts).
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
 * Variants that did sell are classified by days of stock left instead of
 * being dropped; `deadVariants` still holds only the dead ones, so the daily
 * job, auto rule and digest keep working on dead stock.
 *
 * Seasonality guard (P5.2): when the app has `read_all_orders`, dead variants
 * that sold in the same season last year become SEASONAL instead of DEAD.
 *
 * Note: with the `read_orders` scope Shopify only returns the last 60 days
 * of orders. Longer windows (90/120 days) need the `read_all_orders`
 * scope, which Shopify must approve for your app.
 *
 * Data sources (P8.1): orders and variants are read page by page (fast for
 * small stores, capped at 2,000 orders / 5,000 variants), or with a Bulk
 * Operation (no cap, takes longer). mode "auto" (daily scan) picks bulk only
 * for the part that would hit its cap, and falls back to pages if bulk fails.
 */

import { classify, FLAGGED_LEVELS, lastYearSeason, STOCK_LEVELS, type StockLevel } from "./stockLevels";
import { summarizeByLocation, type LocationStock, type LocationSummary } from "./locations";
import { BulkError, runBulkQuery, type BulkOptions } from "./bulk.server";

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
	/** Units sold in the window (P5.1). */
	unitsSold: number;
	level: StockLevel;
	/** At the current sales rate; null when nothing sold. */
	daysOfStockLeft: number | null;
	sellThroughPct: number;
	/** Units sold in last year's season (P5.2); 0 when not checked. */
	lastSeasonUnits: number;
	/** The merchant marked it "not dead" (P5.4): listed separately, never in deadVariants. */
	markedNotDead: boolean;
	/** Stock per location (P5.5); empty unless asked for and the shop has 2+ locations. */
	byLocation: LocationStock[];
}

/** Same shape for every level; `DeadVariant` is kept as the name used by the dead-stock code. */
export type StockVariant = DeadVariant;

/** Products the merchant never wants flagged (from Settings). */
export interface Exclusions {
	tags: string[];
	collectionIds: string[];
	/** Variants the merchant marked "not dead" (P5.4). */
	notDeadVariantIds?: string[];
}

export interface DeadStockReport {
	windowDays: number;
	since: string;
	/** When this scan ran (ISO). */
	scannedAt: string;
	ordersScanned: number;
	variantsInStock: number;
	/** Level DEAD only (used by the daily job, auto rule, digest). */
	deadVariants: DeadVariant[];
	/** Dead, at-risk and slow variants: by level, then highest value first. */
	flaggedVariants: StockVariant[];
	/** Count and value at retail for every level, healthy included (marked variants not counted). */
	levels: Record<StockLevel, { count: number; value: number }>;
	/** Variants that would be listed, but the merchant marked "not dead" (P5.4). */
	markedNotDead: { count: number; value: number };
	/** Value tied up in dead stock. */
	totalTiedUpValue: number;
	currencyCode: string;
	/** true if we stopped early because of the page cap */
	truncated: boolean;
	/** Dead variants left out because of the merchant's exclusions. */
	excluded: { byTag: number; byCollection: number };
	/**
	 * Seasonality guard (P5.2). NO_ACCESS = the app hasn't been granted
	 * read_all_orders, so orders from last year can't be read.
	 */
	seasonality: { status: "ON" | "NO_ACCESS"; from: string; to: string; ordersScanned: number };
	/**
	 * Where flagged stock sits (P5.5), biggest dead value first. Empty unless
	 * `withLocations` was asked for and the shop has 2+ locations.
	 */
	locations: LocationSummary[];
	/** A variant is stocked at more locations than we read, so location numbers are low. */
	locationsPartial: boolean;
	/**
	 * Plan limit (P6.2): in-stock variants scanned. `reached` = the scan stopped at
	 * `limit`; `storeTotal` = Shopify's count of ALL variants (any stock, any
	 * product status; Shopify can't count in-stock ones), only read when the limit was reached.
	 */
	variantLimit: { limit: number; reached: boolean; storeTotal: number | null; storeTotalAtLeast: boolean } | null;
	/** How orders and variants were read (P8.1); `bulkFallback` = why bulk was given up for pages. */
	sources: { orders: DataSource; variants: DataSource; bulkFallback: string | null };
}

export type DataSource = "paged" | "bulk";
export type ScanMode = "paged" | "auto" | "bulk";

export interface ScanOptions {
	/** Read stock per location for listed variants (dead stock page only; costs extra requests). */
	withLocations?: boolean;
	/** Stop after this many in-stock variants of active products (plan limit, P6.2); null = no limit. */
	variantLimit?: number | null;
	/**
	 * P8.1: "paged" (default, page loads), "auto" (daily scan: bulk only where
	 * the paged caps would be hit) or "bulk" (always). Bulk failures fall back to paged.
	 */
	mode?: ScanMode;
	/** Bulk polling/download settings (tests). */
	bulk?: BulkOptions;
	/** P8.2: updated in place while the scan runs, for the progress view. */
	progress?: ScanProgress;
}

/** What a running scan is doing (P8.2). Counts are records read so far. */
export interface ScanProgress {
	phase: "starting" | "orders" | "variants" | "seasonality" | "locations" | "done";
	ordersRead: number;
	variantsRead: number;
	/** Shopify's count of all variants (in stock or not), when known (auto mode on big stores). */
	variantsTotal: number | null;
	/** Reading with a bulk operation (Shopify prepares a file first). */
	bulk: boolean;
	/** Records in Shopify's bulk file so far, while it is being prepared. */
	bulkObjects: number;
}

export const newScanProgress = (): ScanProgress => ({
	phase: "starting",
	ordersRead: 0,
	variantsRead: 0,
	variantsTotal: null,
	bulk: false,
	bulkObjects: 0,
});

// Keep each request well under Shopify's 1,000-point query cost limit.
const ORDERS_PAGE_SIZE = 20;
const LINE_ITEMS_PER_ORDER = 40;
const VARIANTS_PAGE_SIZE = 100;
// Safety caps so one page load can't run forever on a big store.
// Above these, the daily scan uses Bulk Operations (mode "auto", P8.1).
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
          nodes { quantity variant { id } }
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

// Stock per location: ~1 cost point per variant (measured on the dev store).
const LOCATION_BATCH_SIZE = 100;
const LEVELS_PER_VARIANT = 20;

const LOCATIONS_COUNT_QUERY = `#graphql
  query LocationsCount { locationsCount { count } }`;

const STOCK_BY_LOCATION_QUERY = `#graphql
  query StockByLocation($ids: [ID!]!, $levels: Int!) {
    nodes(ids: $ids) {
      ... on ProductVariant {
        id
        inventoryItem {
          inventoryLevels(first: $levels) {
            pageInfo { hasNextPage }
            nodes { location { id } quantities(names: ["available"]) { quantity } }
          }
        }
      }
    }
  }`;

// Needs `read_locations`; without it the names fall back to "Location <id>".
const LOCATION_NAMES_QUERY = `#graphql
  query LocationNames($ids: [ID!]!) { nodes(ids: $ids) { ... on Location { id name } } }`;

const ORDERS_COUNT_QUERY = `#graphql
  query DeadStockOrdersCount($query: String!) { ordersCount(query: $query) { count precision } }`;

const SHOP_CURRENCY_QUERY = `#graphql
  query ShopCurrency { shop { currencyCode } }`;

// Bulk versions of ORDERS_QUERY / VARIANTS_QUERY (no paging, no caps; connections need edges { node }).
const bulkOrdersQuery = (search: string) => `{
  orders(query: ${JSON.stringify(search)}) {
    edges { node { id lineItems { edges { node { quantity variant { id } } } } } }
  }
}`;

const BULK_VARIANTS_QUERY = `{
  productVariants(query: "inventory_quantity:>0") {
    edges { node {
      id title sku price inventoryQuantity
      inventoryItem { unitCost { amount } }
      product { id title status createdAt tags }
    } }
  }
}`;

// All variants, exact. productVariantsCount can't filter by stock or product status (Shopify ignores
// inventory_quantity there with an "invalid search field" warning, found in P8.3), and without
// limit: null it stops at 10,000 ("AT_LEAST").
const VARIANTS_COUNT_QUERY = `#graphql
  query StoreVariantsCount { productVariantsCount(limit: null) { count precision } }`;

const ACCESS_SCOPES_QUERY = `#graphql
  query AppAccessScopes { currentAppInstallation { accessScopes { handle } } }`;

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
const DAY_MS = 24 * 60 * 60 * 1000;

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

/** True when the app may read orders older than 60 days. */
async function hasAllOrdersAccess(graphql: AdminGraphql) {
	type Data = { currentAppInstallation?: { accessScopes?: { handle: string }[] } | null };
	const data = await run<Data>(graphql, ACCESS_SCOPES_QUERY, {});
	return (data.currentAppInstallation?.accessScopes ?? []).some((s) => s.handle === "read_all_orders");
}

type UnitsSold = { sold: Map<string, number>; ordersScanned: number; truncated: boolean; source: DataSource; fallback: string | null };

/** Bulk-or-paged decision and fallback shared by orders and variants. */
async function withBulk<T>(
	useBulk: boolean,
	bulk: () => Promise<T>,
	paged: () => Promise<T>,
	what: string,
): Promise<{ value: T; source: DataSource; fallback: string | null }> {
	if (useBulk) {
		try {
			return { value: await bulk(), source: "bulk", fallback: null };
		} catch (e) {
			if (!(e instanceof BulkError)) throw e;
			console.warn(`Bulk ${what} failed (${e.code}), reading pages instead: ${e.message}`);
			return { value: await paged(), source: "paged", fallback: e.code };
		}
	}
	return { value: await paged(), source: "paged", fallback: null };
}

/** Units sold per variant in the orders matching `search` (Shopify order search syntax). */
async function getUnitsSold(
	graphql: AdminGraphql,
	search: string,
	mode: ScanMode = "paged",
	bulk: BulkOptions = {},
	progress: ScanProgress = newScanProgress(),
): Promise<UnitsSold> {
	let useBulk = mode === "bulk";
	if (mode === "auto") {
		type Data = { ordersCount: { count: number; precision: string } | null };
		const data = await run<Data>(graphql, ORDERS_COUNT_QUERY, { query: search });
		const c = data.ordersCount;
		useBulk = !!c && (c.count > MAX_ORDER_PAGES * ORDERS_PAGE_SIZE || c.precision === "AT_LEAST");
	}
	const r = await withBulk(
		useBulk,
		() => {
			progress.bulk = true;
			return getUnitsSoldBulk(graphql, search, withBulkProgress(bulk, progress), progress);
		},
		() => {
			progress.bulk = false;
			return getUnitsSoldPaged(graphql, search, progress);
		},
		"orders",
	);
	return { ...r.value, source: r.source, fallback: r.fallback };
}

/** Show "Shopify is preparing N records" while a bulk file is being built. */
const withBulkProgress = (bulk: BulkOptions, progress: ScanProgress): BulkOptions => ({
	...bulk,
	onStatus: (objects) => {
		progress.bulkObjects = objects;
		bulk.onStatus?.(objects);
	},
});

async function getUnitsSoldBulk(graphql: AdminGraphql, search: string, bulk: BulkOptions, progress: ScanProgress) {
	const sold = new Map<string, number>();
	let ordersScanned = 0;
	await runBulkQuery(
		graphql,
		bulkOrdersQuery(search),
		(line) => {
			if (!line.__parentId) {
				ordersScanned++; // an order
				progress.ordersRead++;
				return;
			}
			const variantId = (line.variant as { id?: string } | null)?.id;
			if (variantId) sold.set(variantId, (sold.get(variantId) ?? 0) + (Number(line.quantity) || 0));
		},
		bulk,
	);
	return { sold, ordersScanned, truncated: false };
}

async function getUnitsSoldPaged(graphql: AdminGraphql, search: string, progress: ScanProgress) {
	const sold = new Map<string, number>();
	let after: string | null = null;
	let ordersScanned = 0;
	let truncated = false;

	for (let page = 0; page < MAX_ORDER_PAGES; page++) {
		type Data = {
			orders: {
				pageInfo: { hasNextPage: boolean; endCursor: string | null };
				nodes: { lineItems: { nodes: { quantity: number; variant: { id: string } | null }[] } }[];
			};
		};
		const data: Data = await run<Data>(graphql, ORDERS_QUERY, {
			first: ORDERS_PAGE_SIZE,
			after,
			query: search,
			lineItems: LINE_ITEMS_PER_ORDER,
		});

		for (const order of data.orders.nodes) {
			ordersScanned++;
			progress.ordersRead++;
			for (const li of order.lineItems.nodes) {
				if (li.variant) sold.set(li.variant.id, (sold.get(li.variant.id) ?? 0) + (Number(li.quantity) || 0));
			}
		}

		if (!data.orders.pageInfo.hasNextPage) break;
		after = data.orders.pageInfo.endCursor;
		if (page === MAX_ORDER_PAGES - 1) truncated = true;
	}

	return { sold, ordersScanned, truncated };
}

/**
 * Fill `byLocation` for each variant and return location names.
 * Skipped (returns null) when the shop has a single location.
 */
async function loadStockByLocation(graphql: AdminGraphql, variants: StockVariant[]) {
	const { locationsCount } = await run<{ locationsCount: { count: number } | null }>(graphql, LOCATIONS_COUNT_QUERY, {});
	if (!locationsCount || locationsCount.count < 2) return null;

	const byId = new Map(variants.map((v) => [v.variantId, v]));
	const ids = [...byId.keys()];
	let partial = false;
	for (let i = 0; i < ids.length; i += LOCATION_BATCH_SIZE) {
		type Data = {
			nodes: ({
				id: string;
				inventoryItem: {
					inventoryLevels: {
						pageInfo: { hasNextPage: boolean };
						nodes: { location: { id: string } | null; quantities: { quantity: number }[] }[];
					};
				} | null;
			} | null)[];
		};
		const data = await run<Data>(graphql, STOCK_BY_LOCATION_QUERY, {
			ids: ids.slice(i, i + LOCATION_BATCH_SIZE),
			levels: LEVELS_PER_VARIANT,
		});
		for (const node of data.nodes) {
			const v = node && byId.get(node.id);
			const levels = node?.inventoryItem?.inventoryLevels;
			if (!v || !levels) continue;
			if (levels.pageInfo.hasNextPage) partial = true;
			v.byLocation = levels.nodes
				.map((l) => ({ locationId: l.location?.id ?? "", available: Number(l.quantities[0]?.quantity) || 0 }))
				.filter((l) => l.locationId && l.available > 0)
				.sort((a, b) => b.available - a.available);
		}
	}

	const names = new Map<string, string>();
	const locationIds = [...new Set(variants.flatMap((v) => v.byLocation.map((l) => l.locationId)))];
	try {
		for (let i = 0; i < locationIds.length; i += LOCATION_BATCH_SIZE) {
			type Data = { nodes: ({ id: string; name: string } | null)[] };
			const data = await run<Data>(graphql, LOCATION_NAMES_QUERY, { ids: locationIds.slice(i, i + LOCATION_BATCH_SIZE) });
			for (const n of data.nodes) if (n?.id && n.name) names.set(n.id, n.name);
		}
	} catch (e) {
		// Usually a missing read_locations scope (not yet re-approved); IDs are shown instead.
		console.warn("Location names unavailable:", e instanceof Error ? e.message : String(e));
	}
	return { names, partial };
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

type VariantNode = {
	id: string;
	title: string;
	sku: string | null;
	price: string;
	inventoryQuantity: number | null;
	inventoryItem: { unitCost: { amount: string } | null } | null;
	product: { id: string; title: string; status: string; createdAt: string; tags: string[] };
};

/** Paged reads stop here (MAX_VARIANT_PAGES × VARIANTS_PAGE_SIZE). */
const PAGED_VARIANT_CAP = MAX_VARIANT_PAGES * VARIANTS_PAGE_SIZE;

/** Compare Shopify GIDs by their numeric ID (string compare would put 10 before 9). */
export function compareGid(a: string, b: string) {
	const na = a.slice(a.lastIndexOf("/") + 1);
	const nb = b.slice(b.lastIndexOf("/") + 1);
	return na.length - nb.length || (na < nb ? -1 : na > nb ? 1 : 0);
}

/** Shopify's count of all variants (any stock, any status; an upper bound for in-stock). Null if the count fails. */
async function countVariants(graphql: AdminGraphql) {
	try {
		type Data = { productVariantsCount: { count: number; precision: string } | null };
		const data = await run<Data>(graphql, VARIANTS_COUNT_QUERY, {});
		const c = data.productVariantsCount;
		return c ? { count: c.count, atLeast: c.precision === "AT_LEAST" } : null;
	} catch (e) {
		// Used for the "about N variants" text and the bulk decision; never fail the scan over it.
		console.warn("In-stock variant count failed:", e instanceof Error ? e.message : String(e));
		return null;
	}
}

export async function findDeadStock(
	graphql: AdminGraphql,
	windowDays: number,
	includeNewProducts = false,
	exclusions: Exclusions = { tags: [], collectionIds: [] },
	options: ScanOptions = {},
): Promise<DeadStockReport> {
	const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
	const sinceIso = since.toISOString();

	const now = Date.now();
	const mode = options.mode ?? "paged";
	const progress = options.progress ?? newScanProgress();
	progress.phase = "orders";
	const orders = await getUnitsSold(graphql, `created_at:>='${sinceIso}' AND -status:cancelled`, mode, options.bulk, progress);
	const { sold, ordersScanned, truncated: ordersTruncated } = orders;
	let bulkFallback = orders.fallback;
	const { productIds: excludedProducts, truncated: collectionsTruncated } = await getProductIdsInCollections(
		graphql,
		exclusions.collectionIds,
	);
	// Shopify treats tags case-insensitively, so do we.
	const excludedTags = new Set(exclusions.tags.map((t) => t.toLowerCase()));
	const excluded = { byTag: 0, byCollection: 0 };

	const flaggedVariants: StockVariant[] = [];
	const levels = Object.fromEntries(STOCK_LEVELS.map((l) => [l, { count: 0, value: 0 }])) as DeadStockReport["levels"];
	const flagged = new Set<StockLevel>(FLAGGED_LEVELS);
	let variantsInStock = 0;
	let currencyCode = "USD";
	let after: string | null = null;
	let variantsTruncated = false;
	const limit = options.variantLimit ?? null;
	let limitReached = false;

	/** Classify one variant. Returns false when the plan limit is reached (stop reading). */
	const consider = (v: VariantNode): boolean => {
		progress.variantsRead++;
		const qty = v.inventoryQuantity ?? 0;
		if (qty <= 0 || v.product.status !== "ACTIVE") return true;
		// Plan limit: the first `limit` in-stock variants (Shopify's ID order, oldest first).
		if (limit != null && variantsInStock >= limit) {
			limitReached = true;
			return false;
		}
		variantsInStock++;

		const createdAt = new Date(v.product.createdAt);
		const tooNew = !includeNewProducts && createdAt > since;
		if (tooNew) return true;

		// A product younger than the window is judged on the days it has existed.
		const ageDays = (now - createdAt.getTime()) / DAY_MS;
		const daysObserved = Math.max(1, Math.min(windowDays, ageDays));
		const unitsSold = sold.get(v.id) ?? 0;
		const health = classify(unitsSold, qty, daysObserved);

		// Exclusions apply to every level; the counts shown are "dead, but excluded".
		const isDead = health.level === "DEAD";
		if (v.product.tags.some((t) => excludedTags.has(t.toLowerCase()))) {
			if (isDead) excluded.byTag++;
			return true;
		}
		if (excludedProducts.has(v.product.id)) {
			if (isDead) excluded.byCollection++;
			return true;
		}

		const price = Number(v.price);
		const tiedUpValue = Math.round(price * qty * 100) / 100;
		levels[health.level].count++;
		levels[health.level].value += tiedUpValue;
		if (!flagged.has(health.level)) return true;

		const cost = v.inventoryItem?.unitCost?.amount;
		flaggedVariants.push({
			variantId: v.id,
			productId: v.product.id,
			productTitle: v.product.title,
			variantTitle: v.title,
			sku: v.sku,
			price,
			unitCost: cost == null ? null : Number(cost),
			quantity: qty,
			tiedUpValue,
			productCreatedAt: v.product.createdAt,
			unitsSold,
			...health,
			lastSeasonUnits: 0,
			markedNotDead: false, // set by applyMarks
			byLocation: [],
		});
		return true;
	};

	const readPaged = async () => {
		progress.bulk = false;
		progress.variantsRead = 0;
		for (let page = 0; page < MAX_VARIANT_PAGES; page++) {
			type Data = {
				shop: { currencyCode: string };
				productVariants: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: VariantNode[] };
			};
			const data: Data = await run<Data>(graphql, VARIANTS_QUERY, { first: VARIANTS_PAGE_SIZE, after });
			currencyCode = data.shop.currencyCode;
			for (const v of data.productVariants.nodes) if (!consider(v)) return;
			if (!data.productVariants.pageInfo.hasNextPage) return;
			after = data.productVariants.pageInfo.endCursor;
			if (page === MAX_VARIANT_PAGES - 1) variantsTruncated = true;
		}
	};

	const readBulk = async () => {
		progress.bulk = true;
		progress.bulkObjects = 0;
		const nodes: VariantNode[] = [];
		await runBulkQuery(graphql, BULK_VARIANTS_QUERY, (line) => nodes.push(line as unknown as VariantNode), withBulkProgress(options.bulk ?? {}, progress));
		currencyCode = (await run<{ shop: { currencyCode: string } }>(graphql, SHOP_CURRENCY_QUERY, {})).shop.currencyCode;
		// Same order as the paged read (ID order), so the plan limit picks the same variants.
		nodes.sort((a, b) => compareGid(a.id, b.id));
		for (const v of nodes) if (!consider(v)) return;
	};

	// Bulk for variants only when pages could stop at the cap before the plan limit does.
	// The count includes out-of-stock variants, so this may pick bulk a little early; never too late.
	let variantsCount: { count: number; atLeast: boolean } | null = null;
	let useBulkVariants = mode === "bulk";
	if (mode === "auto" && (limit == null || limit > PAGED_VARIANT_CAP)) {
		variantsCount = await countVariants(graphql);
		progress.variantsTotal = variantsCount?.count ?? null;
		useBulkVariants = !!variantsCount && (variantsCount.count > PAGED_VARIANT_CAP || variantsCount.atLeast);
	}
	progress.phase = "variants";
	const variantsRead = await withBulk(useBulkVariants, readBulk, readPaged, "variants");
	bulkFallback ??= variantsRead.fallback;

	// Seasonality guard: dead now, but sold in last year's season → SEASONAL.
	const season = lastYearSeason(new Date(now));
	const seasonality: DeadStockReport["seasonality"] = {
		status: "NO_ACCESS",
		from: season.from.toISOString(),
		to: season.to.toISOString(),
		ordersScanned: 0,
	};
	let seasonTruncated = false;
	if (await hasAllOrdersAccess(graphql)) {
		seasonality.status = "ON";
		const dead = flaggedVariants.filter((v) => v.level === "DEAD");
		if (dead.length > 0) {
			progress.phase = "seasonality";
			const lastSeason = await getUnitsSold(
				graphql,
				`created_at:>='${seasonality.from}' AND created_at:<='${seasonality.to}' AND -status:cancelled`,
				mode,
				options.bulk,
				progress,
			);
			bulkFallback ??= lastSeason.fallback;
			seasonality.ordersScanned = lastSeason.ordersScanned;
			seasonTruncated = lastSeason.truncated;
			for (const v of dead) {
				const units = lastSeason.sold.get(v.variantId) ?? 0;
				if (units === 0) continue;
				v.level = "SEASONAL";
				v.lastSeasonUnits = units;
				levels.DEAD.count--;
				levels.DEAD.value -= v.tiedUpValue;
				levels.SEASONAL.count++;
				levels.SEASONAL.value += v.tiedUpValue;
			}
		}
	}

	let storeTotal: number | null = null;
	let storeTotalAtLeast = false;
	if (limitReached) {
		const c = variantsCount ?? (await countVariants(graphql));
		storeTotal = c?.count ?? null;
		storeTotalAtLeast = c?.atLeast ?? false;
	}

	// Multi-location view (P5.5): only for the listed variants, never for healthy ones.
	let locations: LocationSummary[] = [];
	let locationsPartial = false;
	if (options.withLocations && flaggedVariants.length > 0) {
		progress.phase = "locations";
		const stock = await loadStockByLocation(graphql, flaggedVariants);
		if (stock) {
			locations = summarizeByLocation(flaggedVariants, stock.names);
			locationsPartial = stock.partial;
		}
	}

	const levelOrder = (l: StockLevel) => STOCK_LEVELS.indexOf(l);
	flaggedVariants.sort((a, b) => levelOrder(a.level) - levelOrder(b.level) || b.tiedUpValue - a.tiedUpValue);
	for (const l of STOCK_LEVELS) levels[l].value = Math.round(levels[l].value * 100) / 100;
	const deadVariants = flaggedVariants.filter((v) => v.level === "DEAD");
	const totalTiedUpValue = levels.DEAD.value;
	progress.phase = "done";

	const report: DeadStockReport = {
		windowDays,
		since: sinceIso,
		scannedAt: new Date(now).toISOString(),
		ordersScanned,
		variantsInStock,
		deadVariants,
		flaggedVariants,
		levels,
		markedNotDead: { count: 0, value: 0 },
		totalTiedUpValue,
		currencyCode,
		truncated: ordersTruncated || variantsTruncated || collectionsTruncated || seasonTruncated,
		excluded,
		seasonality,
		locations,
		locationsPartial,
		variantLimit: limit == null ? null : { limit, reached: limitReached, storeTotal, storeTotalAtLeast },
		sources: { orders: orders.source, variants: variantsRead.source, bulkFallback },
	};
	return applyMarks(report, exclusions.notDeadVariantIds ?? []);
}

/**
 * Apply the merchant's "not dead" marks (P5.4) to a scan result. Marked
 * variants stay listed (Marked tab) but leave their level's count and value,
 * the dead list and the location summary.
 *
 * Kept separate from the scan (P8.2) so a cached scan can be reused when
 * the merchant marks or unmarks a variant: no rescan needed. Never changes
 * `report`; expects one without marks.
 */
export function applyMarks(report: DeadStockReport, notDeadVariantIds: Iterable<string>): DeadStockReport {
	const notDead = new Set(notDeadVariantIds);
	if (notDead.size === 0) return report;
	const levels = Object.fromEntries(STOCK_LEVELS.map((l) => [l, { ...report.levels[l] }])) as DeadStockReport["levels"];
	const markedNotDead = { count: 0, value: 0 };
	const flaggedVariants = report.flaggedVariants.map((v) => {
		if (!notDead.has(v.variantId)) return v;
		levels[v.level].count--;
		levels[v.level].value -= v.tiedUpValue;
		markedNotDead.count++;
		markedNotDead.value += v.tiedUpValue;
		return { ...v, markedNotDead: true };
	});
	const round = (n: number) => Math.round(n * 100) / 100;
	for (const l of STOCK_LEVELS) levels[l].value = round(levels[l].value);
	markedNotDead.value = round(markedNotDead.value);
	const names = new Map(report.locations.map((l) => [l.id, l.name]));
	return {
		...report,
		levels,
		markedNotDead,
		flaggedVariants,
		deadVariants: flaggedVariants.filter((v) => v.level === "DEAD" && !v.markedNotDead),
		totalTiedUpValue: levels.DEAD.value,
		locations: report.locations.length ? summarizeByLocation(flaggedVariants, names) : report.locations,
	};
}

/** Number of active locations (for the "multi-location view on Growth" hint). */
export async function getLocationsCount(graphql: AdminGraphql) {
	const data = await run<{ locationsCount: { count: number } | null }>(graphql, LOCATIONS_COUNT_QUERY, {});
	return data.locationsCount?.count ?? 0;
}
