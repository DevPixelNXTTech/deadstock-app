/**
 * P10.2 — private beta grants. Read here; written by scripts/beta.mjs (developer only).
 * The plan rules (higher of paid and beta plan, while it runs) live in plans.ts so pages can use them.
 */
import prisma from "../db.server";
import { PLAN_IDS, type BetaGrant, type PlanId } from "./plans";

const isPlanId = (v: string): v is PlanId => (PLAN_IDS as readonly string[]).includes(v);

/** The shop's beta grant, active or not; null when it never had one (or the row is unusable). */
export async function getBetaGrant(shop: string): Promise<BetaGrant | null> {
	const row = await prisma.betaAccess.findUnique({ where: { shop }, select: { plan: true, endsAt: true } });
	return row && isPlanId(row.plan) ? { plan: row.plan, endsAt: row.endsAt } : null;
}
