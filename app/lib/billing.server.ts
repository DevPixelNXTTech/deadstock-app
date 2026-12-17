/**
 * Billing state (P6.1). Shopify's app subscriptions are the source of truth;
 * the `Subscription` row is a cache so pages and the daily job can read the
 * plan without an API call. Refreshed by `syncPlan` on the Plans page, by the
 * app_subscriptions/update webhook and by the daily scan.
 *
 * Laravel analogy: like Cashier's `subscriptions` table, but Shopify (not
 * Stripe) bills the merchant and we only mirror the result.
 */

import prisma from "../db.server";
import { run, type AdminGraphql } from "./deadStock.server";
import { effectivePlan, isPaidPlan, planFromSubscriptionName, planRank, type PlanId } from "./plans";
import { getBetaGrant } from "./beta.server";
import { recordPlanChange } from "./metrics.server";

const DAY_MS = 24 * 60 * 60 * 1000;

const BILLING_STATE_QUERY = `#graphql
  query BillingState {
    shop { plan { partnerDevelopment } }
    currentAppInstallation {
      activeSubscriptions { id name status test trialDays createdAt currentPeriodEnd }
    }
  }`;

interface ShopifySubscription {
	id: string;
	name: string;
	status: string;
	test: boolean;
	trialDays: number;
	createdAt: string;
	currentPeriodEnd: string | null;
}

export interface PlanState {
	plan: PlanId;
	subscriptionId: string | null;
	status: string | null;
	test: boolean;
	trialEndsAt: Date | null;
	currentPeriodEnd: Date | null;
	firstPaidAt: Date | null;
	/** Development stores get test charges (no real money). */
	isDevStore: boolean;
}

/**
 * The subscription that decides the plan: active, one of our plan names, and
 * a test charge only on a development store. Highest plan wins if several.
 */
export function pickSubscription(subs: ShopifySubscription[], isDevStore: boolean) {
	return (
		subs
			.filter((s) => s.status === "ACTIVE" && isPaidPlan(planFromSubscriptionName(s.name) ?? "") && (!s.test || isDevStore))
			.sort((a, b) => planRank(planFromSubscriptionName(b.name)!) - planRank(planFromSubscriptionName(a.name)!))[0] ?? null
	);
}

/** Read the plan from Shopify and update the cache. */
export async function syncPlan(graphql: AdminGraphql, shop: string): Promise<PlanState> {
	type Data = {
		shop: { plan: { partnerDevelopment: boolean } | null };
		currentAppInstallation: { activeSubscriptions: ShopifySubscription[] };
	};
	const data = await run<Data>(graphql, BILLING_STATE_QUERY, {});
	const isDevStore = data.shop.plan?.partnerDevelopment ?? false;
	const sub = pickSubscription(data.currentAppInstallation.activeSubscriptions, isDevStore);

	const existing = await prisma.subscription.findUnique({ where: { shop } });
	const createdAt = sub ? new Date(sub.createdAt) : null;
	// Earliest paid start we know of; never moves forward, so the trial can't restart.
	const firstPaidAt =
		existing?.firstPaidAt && createdAt
			? new Date(Math.min(existing.firstPaidAt.getTime(), createdAt.getTime()))
			: (existing?.firstPaidAt ?? createdAt);

	const state = {
		plan: sub ? planFromSubscriptionName(sub.name)! : ("FREE" as PlanId),
		subscriptionId: sub?.id ?? null,
		status: sub?.status ?? null,
		test: sub?.test ?? false,
		trialEndsAt: sub && createdAt && sub.trialDays > 0 ? new Date(createdAt.getTime() + sub.trialDays * DAY_MS) : null,
		currentPeriodEnd: sub?.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null,
		firstPaidAt,
	};
	await prisma.subscription.upsert({
		where: { shop },
		create: { shop, ...state, syncedAt: new Date() },
		update: { ...state, syncedAt: new Date() },
	});
	// P10.3: count starts/stops of real payments; remember dev-store status for the metrics.
	await recordPlanChange(shop, existing, state, isDevStore);
	await prisma.shopInstall.updateMany({ where: { shop, OR: [{ devStore: null }, { devStore: !isDevStore }] }, data: { devStore: isDevStore } });
	return { ...state, isDevStore };
}

/** Cached plan (no API call); Free when never synced. For feature gates (P6.2). */
export async function getPlan(shop: string, now: Date = new Date()): Promise<PlanId> {
	const [row, beta] = await Promise.all([
		prisma.subscription.findUnique({ where: { shop }, select: { plan: true } }),
		getBetaGrant(shop),
	]);
	const paid: PlanId = row && (row.plan === "FREE" || isPaidPlan(row.plan)) ? (row.plan as PlanId) : "FREE";
	// P10.2: every feature gate and limit goes through here, so a beta grant applies everywhere.
	return effectivePlan(paid, beta, now);
}

const SUBSCRIPTION_STATUS_QUERY = `#graphql
  query SubscriptionStatus($id: ID!) { node(id: $id) { ... on AppSubscription { id status } } }`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Status of the charge the merchant just approved or declined (Shopify adds
 * `charge_id` to the return URL). Shopify activates an approved subscription
 * a moment after the redirect, so wait while it is still PENDING/ACCEPTED.
 * Returns null for an unknown charge.
 */
export async function waitForChargeStatus(
	graphql: AdminGraphql,
	chargeId: string,
	{ tries = 6, delayMs = 750 } = {},
): Promise<string | null> {
	if (!/^\d+$/.test(chargeId)) return null;
	const id = `gid://shopify/AppSubscription/${chargeId}`;
	let status: string | null = null;
	for (let i = 0; i < tries; i++) {
		const data = await run<{ node: { status?: string } | null }>(graphql, SUBSCRIPTION_STATUS_QUERY, { id });
		status = data.node?.status ?? null;
		if (status !== "PENDING" && status !== "ACCEPTED") return status;
		await sleep(delayMs);
	}
	return status;
}
