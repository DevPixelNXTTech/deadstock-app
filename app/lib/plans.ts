/**
 * Plans and prices (P6.1). Shared (not *.server) so the Plans page can show
 * them; shopify.server.ts builds the Billing API config from the same list.
 *
 * The plan names below are also the Shopify subscription names (what the
 * merchant sees on Shopify's approval page and their bill), so renaming one
 * orphans existing subscriptions: add an alias in PLAN_BY_NAME instead.
 */

export const PLAN_IDS = ["FREE", "STARTER", "GROWTH", "SCALE"] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type PaidPlanId = Exclude<PlanId, "FREE">;

export const TRIAL_DAYS = 14;
export const CURRENCY = "USD";

export interface PlanInfo {
	id: PlanId;
	/** Subscription name in Shopify (Billing API plan key). */
	name: string;
	/** USD per 30 days. */
	price: number;
	/** Variants the app works on; null = unlimited. Enforced in P6.2. */
	variantLimit: number | null;
	/** Shown on the Plans page; enforced in P6.2 (PLAN.md: auto-rules, digest, multi-location on Growth+). */
	features: string[];
}

export const PLANS: Record<PlanId, PlanInfo> = {
	FREE: {
		id: "FREE",
		name: "Free",
		price: 0,
		variantLimit: 200,
		features: ["Dead, at-risk and slow stock with reasons", "Manual clearance with one-click revert", "Automatic price restore", "Cash recovered report"],
	},
	STARTER: {
		id: "STARTER",
		name: "Starter",
		price: 12,
		variantLimit: 1000,
		features: ["Everything in Free", "5× more variants"],
	},
	GROWTH: {
		id: "GROWTH",
		name: "Growth",
		price: 29,
		variantLimit: 5000,
		features: ["Everything in Starter", "Automatic clearance rule", "Weekly email digest", "Multi-location view"],
	},
	SCALE: {
		id: "SCALE",
		name: "Scale",
		price: 59,
		variantLimit: null,
		features: ["Everything in Growth", "No variant limit"],
	},
};

export const PAID_PLAN_IDS = PLAN_IDS.filter((p): p is PaidPlanId => p !== "FREE");

/** Shopify subscription name → plan. */
const PLAN_BY_NAME = new Map(PLAN_IDS.map((id) => [PLANS[id].name, id] as const));
export const planFromSubscriptionName = (name: string): PlanId | null => PLAN_BY_NAME.get(name) ?? null;

export const isPaidPlan = (id: string): id is PaidPlanId => (PAID_PLAN_IDS as readonly string[]).includes(id);

/** Higher index = more expensive. */
export const planRank = (id: PlanId) => PLAN_IDS.indexOf(id);

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Trial days a new paid subscription gets. One 14-day trial per shop,
 * counted from the first time it was on a paid plan, so cancelling and
 * resubscribing (or switching plans) doesn't restart it.
 */
export function trialDaysLeft(firstPaidAt: Date | null, now: Date = new Date()): number {
	if (!firstPaidAt) return TRIAL_DAYS;
	const used = Math.floor((now.getTime() - firstPaidAt.getTime()) / DAY_MS);
	return Math.max(0, TRIAL_DAYS - used);
}

export const formatVariantLimit = (limit: number | null) =>
	limit == null ? "Unlimited variants" : `Up to ${limit.toLocaleString("en-US")} variants`;

/**
 * Feature gates (P6.2): the cheapest plan that includes each feature.
 * Checked where the work happens (auto rule, digest, location scan), not only in the UI.
 */
export const FEATURE_MIN_PLAN = {
	AUTO_RULE: "GROWTH",
	DIGEST: "GROWTH",
	MULTI_LOCATION: "GROWTH",
} as const satisfies Record<string, PlanId>;
export type Feature = keyof typeof FEATURE_MIN_PLAN;

export const hasFeature = (plan: PlanId, feature: Feature) => planRank(plan) >= planRank(FEATURE_MIN_PLAN[feature]);

/** "Growth" — the plan name to show next to a locked feature. */
export const planNameFor = (feature: Feature) => PLANS[FEATURE_MIN_PLAN[feature]].name;

/** P10.2: free access during the private beta (scripts/beta.mjs grants it). */
export interface BetaGrant {
	plan: PlanId;
	endsAt: Date;
}

/** Days before the beta ends from which the app warns the merchant. */
export const BETA_WARN_DAYS = 14;

export const isBetaActive = (grant: BetaGrant | null, now: Date = new Date()): grant is BetaGrant =>
	grant !== null && grant.endsAt.getTime() > now.getTime();

/** The plan the app acts on: the paid plan, raised to the beta plan while the beta runs. */
export function effectivePlan(paid: PlanId, grant: BetaGrant | null, now: Date = new Date()): PlanId {
	return isBetaActive(grant, now) && planRank(grant.plan) > planRank(paid) ? grant.plan : paid;
}

/** Whole days left until `end` (rounded up; 0 once it has passed). */
export const daysUntil = (end: Date, now: Date = new Date()) =>
	Math.max(0, Math.ceil((end.getTime() - now.getTime()) / 86_400_000));
