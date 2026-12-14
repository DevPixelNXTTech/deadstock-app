/**
 * Shop settings. Reading never creates a row: a shop that hasn't saved
 * settings yet gets the schema defaults (like Laravel's firstOrNew without save).
 */
import type { ShopSettings } from "@prisma/client";
import prisma from "../db.server";

export const DEFAULT_SETTINGS: Omit<ShopSettings, "shop" | "updatedAt"> = {
	windowDays: 60,
	defaultDiscountPct: 20,
	minMarginPct: 0,
	restoreAfterSales: 1,
	excludedTags: null,
	excludedCollections: null,
	digestEmail: null,
	digestEnabled: true,
	onboardingDone: false,
};

export async function getShopSettings(shop: string): Promise<Omit<ShopSettings, "updatedAt">> {
	const row = await prisma.shopSettings.findUnique({ where: { shop } });
	return row ?? { shop, ...DEFAULT_SETTINGS };
}
