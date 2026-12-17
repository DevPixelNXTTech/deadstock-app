/**
 * Mandatory privacy webhooks (P7.1): customers/data_request, customers/redact, shop/redact.
 *
 * What we hold: no customer details at all (orders/create uses include_fields, so
 * no names, emails or addresses ever reach us). The only customer-linked value is
 * the Shopify order ID on `ClearanceSale` rows (units and revenue of a cleared
 * variant sold in that order), used for "cash recovered" and to avoid counting a
 * webhook twice.
 *
 * Laravel analogy: like a GDPR "export / anonymise / purge" service class that
 * your webhook controller calls.
 */

import { createHash } from "node:crypto";
import prisma from "../db.server";

/** Shopify topics, plus UNINSTALL_PURGE: our own fallback deletion when shop/redact never came (P7.2). */
export type ComplianceTopic = "CUSTOMERS_DATA_REQUEST" | "CUSTOMERS_REDACT" | "SHOP_REDACT" | "UNINSTALL_PURGE";

const REDACTED_PREFIX = "redacted:";

/**
 * One-way replacement for an order ID. Deterministic per shop, so the
 * (itemId, orderId) uniqueness that stops double counting still holds, but the
 * order (and so the customer) can't be looked up from it.
 */
export const redactedOrderId = (shop: string, orderId: string) =>
	REDACTED_PREFIX + createHash("sha256").update(`${shop}:${orderId}`).digest("hex").slice(0, 40);

/** Order IDs from a webhook payload (numbers or strings) → strings as stored. */
export const orderIdsFrom = (value: unknown): string[] =>
	Array.isArray(value)
		? [...new Set(value.filter((v) => typeof v === "number" || typeof v === "string").map(String))].filter((v) =>
				/^\d+$/.test(v),
			)
		: [];

async function log(shop: string, topic: ComplianceTopic, ordersCount: number, rowsFound: number) {
	await prisma.complianceRequest.create({
		data: { shop, topic, ordersCount, rowsFound, completedAt: new Date() },
	});
}

/**
 * customers/data_request: the merchant must give the customer their data. We
 * hold none of their details; the only related rows are clearance sales for
 * the listed orders, which the merchant already has in Shopify. Record what
 * matched so support can answer the merchant if asked.
 */
export async function handleCustomerDataRequest(shop: string, orderIds: string[]) {
	const rowsFound = orderIds.length
		? await prisma.clearanceSale.count({ where: { shop, orderId: { in: orderIds } } })
		: 0;
	await log(shop, "CUSTOMERS_DATA_REQUEST", orderIds.length, rowsFound);
	return { rowsFound };
}

/** customers/redact: replace the customer's order IDs with one-way hashes; totals stay correct. */
export async function handleCustomerRedact(shop: string, orderIds: string[]) {
	let rowsFound = 0;
	await prisma.$transaction(async (tx) => {
		for (const orderId of orderIds) {
			const res = await tx.clearanceSale.updateMany({
				where: { shop, orderId },
				data: { orderId: redactedOrderId(shop, orderId) },
			});
			rowsFound += res.count;
		}
	});
	await log(shop, "CUSTOMERS_REDACT", orderIds.length, rowsFound);
	return { rowsFound };
}

/**
 * shop/redact (48 hours after uninstall, if not reinstalled): delete everything
 * we hold for the shop. The ComplianceRequest log is kept as the record that
 * the deletion happened.
 */
export async function deleteShopData(shop: string, topic: "SHOP_REDACT" | "UNINSTALL_PURGE" = "SHOP_REDACT") {
	const counts = await prisma.$transaction([
		prisma.clearanceSale.deleteMany({ where: { shop } }),
		prisma.clearanceItem.deleteMany({ where: { shop } }),
		prisma.clearanceAction.deleteMany({ where: { shop } }),
		prisma.scanRun.deleteMany({ where: { shop } }),
		prisma.flagFeedback.deleteMany({ where: { shop } }),
		prisma.shopSettings.deleteMany({ where: { shop } }),
		prisma.subscription.deleteMany({ where: { shop } }),
		prisma.session.deleteMany({ where: { shop } }),
		prisma.shopInstall.deleteMany({ where: { shop } }),
		prisma.betaAccess.deleteMany({ where: { shop } }),
	]);
	const rowsFound = counts.reduce((sum, c) => sum + c.count, 0);
	await log(shop, topic, 0, rowsFound);
	return { rowsFound };
}
