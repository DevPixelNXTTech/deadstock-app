/**
 * Clearance history (P1.4): read-only queries for past clearance actions.
 * Prisma Decimals are turned into "12.34" strings here so they serialise
 * cleanly to the browser.
 */
import prisma from "../db.server";
import { run, type AdminGraphql } from "./deadStock.server";

export const ACTIONS_PER_PAGE = 25;

type ItemCounts = Record<string, number>;

export interface ActionSummary {
	id: string;
	createdAt: string;
	discountPct: number;
	status: string;
	source: string;
	totalItems: number;
	counts: ItemCounts;
}

export interface ActionItemRow {
	id: string;
	productId: string;
	variantId: string;
	title: string;
	status: string;
	skipReason: string | null;
	originalPrice: string;
	originalCompareAtPrice: string | null;
	newPrice: string;
	unitCost: string | null;
	quantityAtApply: number;
	restoredAt: string | null;
}

type DecimalLike = { toFixed(digits: number): string };
const money = (d: DecimalLike | null) => (d == null ? null : d.toFixed(2));

/** Shop time zone and currency, so dates and prices show in store terms. */
export async function getShopInfo(graphql: AdminGraphql) {
	const data = await run<{ shop: { ianaTimezone: string; currencyCode: string } }>(
		graphql,
		`#graphql
      query ShopInfo { shop { ianaTimezone currencyCode } }`,
		{},
	);
	return { timeZone: data.shop.ianaTimezone, currencyCode: data.shop.currencyCode };
}

export function formatDateTime(date: Date, timeZone: string) {
	return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone }).format(date);
}

async function countsByAction(actionIds: string[]) {
	const groups = await prisma.clearanceItem.groupBy({
		by: ["actionId", "status"],
		where: { actionId: { in: actionIds } },
		_count: { _all: true },
	});
	const result = new Map<string, ItemCounts>();
	for (const g of groups) {
		const counts = result.get(g.actionId) ?? {};
		counts[g.status] = g._count._all;
		result.set(g.actionId, counts);
	}
	return result;
}

export async function listActions(shop: string, page: number, timeZone: string) {
	const [total, actions] = await Promise.all([
		prisma.clearanceAction.count({ where: { shop } }),
		prisma.clearanceAction.findMany({
			where: { shop },
			orderBy: { createdAt: "desc" },
			skip: (page - 1) * ACTIONS_PER_PAGE,
			take: ACTIONS_PER_PAGE,
		}),
	]);
	const counts = await countsByAction(actions.map((a) => a.id));

	const rows: ActionSummary[] = actions.map((a) => {
		const c = counts.get(a.id) ?? {};
		return {
			id: a.id,
			createdAt: formatDateTime(a.createdAt, timeZone),
			discountPct: a.discountPct,
			status: a.status,
			source: a.source,
			totalItems: Object.values(c).reduce((s, n) => s + n, 0),
			counts: c,
		};
	});

	return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / ACTIONS_PER_PAGE)) };
}

export async function getAction(shop: string, id: string, timeZone: string) {
	// Filter by shop as well as id, so one store can never open another store's action.
	const action = await prisma.clearanceAction.findFirst({
		where: { id, shop },
		include: { items: { orderBy: { title: "asc" } } },
	});
	if (!action) return null;

	const items: ActionItemRow[] = action.items.map((i) => ({
		id: i.id,
		productId: i.productId,
		variantId: i.variantId,
		title: i.title,
		status: i.status,
		skipReason: i.skipReason,
		originalPrice: money(i.originalPrice)!,
		originalCompareAtPrice: money(i.originalCompareAtPrice),
		newPrice: money(i.newPrice)!,
		unitCost: money(i.unitCost),
		quantityAtApply: i.quantityAtApply,
		restoredAt: i.restoredAt ? formatDateTime(i.restoredAt, timeZone) : null,
	}));

	const counts: ItemCounts = {};
	for (const i of items) counts[i.status] = (counts[i.status] ?? 0) + 1;

	return {
		id: action.id,
		createdAt: formatDateTime(action.createdAt, timeZone),
		revertedAt: action.revertedAt ? formatDateTime(action.revertedAt, timeZone) : null,
		discountPct: action.discountPct,
		status: action.status,
		source: action.source,
		counts,
		items,
	};
}
