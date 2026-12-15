/**
 * Shop settings. Reading never creates a row: a shop that hasn't saved
 * settings yet gets the schema defaults (like Laravel's firstOrNew without save).
 */
import { Prisma, type ShopSettings } from "@prisma/client";
import prisma from "../db.server";
import { run, type AdminGraphql } from "./deadStock.server";
import type { AutoRuleValues } from "./autoRule";
import type { SettingsValues } from "./settings";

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
	onboardingCompletedAt: null,
	lastDigestSentAt: null,
	autoRuleEnabled: false,
	autoRuleDiscountPct: 20,
	autoRuleDaysDead: 30,
	autoRuleApprovedAt: null,
};

export async function getShopSettings(shop: string): Promise<Omit<ShopSettings, "updatedAt">> {
	const row = await prisma.shopSettings.findUnique({ where: { shop } });
	return row ?? { shop, ...DEFAULT_SETTINGS };
}

/** JSON column → string[] (null or anything unexpected → []). */
const stringList = (json: unknown): string[] =>
	Array.isArray(json) ? json.filter((x): x is string => typeof x === "string") : [];

/** Settings as plain values for forms and detection. */
export async function getSettingsValues(shop: string): Promise<SettingsValues> {
	const s = await getShopSettings(shop);
	return {
		windowDays: s.windowDays,
		defaultDiscountPct: s.defaultDiscountPct,
		minMarginPct: s.minMarginPct,
		restoreAfterSales: s.restoreAfterSales,
		excludedTags: stringList(s.excludedTags),
		excludedCollections: stringList(s.excludedCollections),
		digestEmail: s.digestEmail,
		digestEnabled: s.digestEnabled,
	};
}

/** Insert or update (Laravel's updateOrCreate). Values must come from validateSettings(). */
export async function saveShopSettings(shop: string, values: SettingsValues) {
	const data = {
		...values,
		// Empty lists are stored as SQL NULL, the same as "never set".
		excludedTags: values.excludedTags.length ? values.excludedTags : Prisma.DbNull,
		excludedCollections: values.excludedCollections.length ? values.excludedCollections : Prisma.DbNull,
	};
	await prisma.shopSettings.upsert({ where: { shop }, create: { shop, ...data }, update: data });
}

/**
 * Save the automatic clearance rule (P4.4). `approved` = the merchant ticked
 * "I approve" for exactly these values; the time is kept as proof of consent.
 */
export async function saveAutoRule(shop: string, values: AutoRuleValues, approved: boolean) {
	const data = { ...values, ...(approved ? { autoRuleApprovedAt: new Date() } : {}) };
	await prisma.shopSettings.upsert({ where: { shop }, create: { shop, ...data }, update: data });
}

/**
 * Onboarding (P3.4): save the merchant's first settings and record their
 * explicit approval. Until this has run, no clearance can be applied.
 */
export async function completeOnboarding(shop: string, values: SettingsValues) {
	const data = {
		...values,
		excludedTags: values.excludedTags.length ? values.excludedTags : Prisma.DbNull,
		excludedCollections: values.excludedCollections.length ? values.excludedCollections : Prisma.DbNull,
		onboardingDone: true,
		onboardingCompletedAt: new Date(),
	};
	await prisma.shopSettings.upsert({ where: { shop }, create: { shop, ...data }, update: data });
}

export async function isOnboarded(shop: string) {
	return (await getShopSettings(shop)).onboardingDone;
}

export interface CollectionRef {
	id: string;
	title: string;
}

/** Titles for the saved collection IDs; deleted collections are dropped. */
export async function getCollections(graphql: AdminGraphql, ids: string[]): Promise<CollectionRef[]> {
	if (ids.length === 0) return [];
	const data = await run<{ nodes: ({ id: string; title: string } | null)[] }>(
		graphql,
		`#graphql
      query CollectionTitles($ids: [ID!]!) {
        nodes(ids: $ids) { ... on Collection { id title } }
      }`,
		{ ids },
	);
	return data.nodes.filter((n): n is CollectionRef => !!n?.id);
}
