/**
 * Install / uninstall bookkeeping (P7.2).
 *
 * Uninstall: Shopify revokes the token and cancels the app subscription, then
 * sends shop/redact 48 hours later unless the shop reinstalls. We delete the
 * sessions straight away, mark the shop uninstalled and keep its data until
 * shop/redact (P7.1) deletes it. If shop/redact never arrives (server down for
 * days, delivery failure), the daily job deletes it after PURGE_AFTER_DAYS.
 *
 * Laravel analogy: an "uninstalled" event listener plus a scheduled
 * `model:prune` for shops past their purge date.
 */

import prisma from "../db.server";
import { deleteShopData } from "./compliance.server";
import { recordInstall, recordUninstall } from "./metrics.server";

/** Fallback for a missed shop/redact (Shopify sends it after 2 days). */
export const PURGE_AFTER_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * After OAuth / token exchange: the shop is installed (again); cancel any pending purge.
 * `devStore` (P10.3): from the Admin API in afterAuth; undefined = not checked, keeps the stored value.
 */
export async function markInstalled(shop: string, now = new Date(), devStore?: boolean | null) {
	const existing = await prisma.shopInstall.findUnique({ where: { shop }, select: { uninstalledAt: true, devStore: true } });
	await recordInstall(existing, devStore ?? existing?.devStore ?? null, now);
	const dev = devStore === undefined || devStore === null ? {} : { devStore };
	await prisma.shopInstall.upsert({
		where: { shop },
		create: { shop, installedAt: now, ...dev },
		update: { uninstalledAt: null, purgeAfter: null, ...dev },
	});
}

/**
 * app/uninstalled: delete sessions (the token is revoked anyway), stop paid
 * features (Shopify cancels the subscription on uninstall) and schedule the
 * fallback purge. Safe to run twice: a repeat delivery keeps the first dates.
 */
export async function markUninstalled(shop: string, now = new Date()) {
	await prisma.session.deleteMany({ where: { shop } });

	const existing = await prisma.shopInstall.findUnique({ where: { shop } });
	if (!existing?.uninstalledAt) {
		// P10.3: count it once, before the cached plan is reset below.
		const sub = await prisma.subscription.findUnique({ where: { shop }, select: { plan: true, test: true } });
		await recordUninstall(existing, sub, now);
		const purgeAfter = new Date(now.getTime() + PURGE_AFTER_DAYS * DAY_MS);
		await prisma.shopInstall.upsert({
			where: { shop },
			// No row yet: installed before P7.2 existed; the real install date is unknown.
			create: { shop, installedAt: now, uninstalledAt: now, purgeAfter },
			update: { uninstalledAt: now, purgeAfter },
		});
	}

	// Cached plan back to Free; firstPaidAt stays so a reinstall doesn't get a second trial.
	await prisma.subscription.updateMany({
		where: { shop },
		data: { plan: "FREE", status: "CANCELLED", subscriptionId: null, trialEndsAt: null, currentPeriodEnd: null },
	});
}

/**
 * Daily job: delete the data of shops that were uninstalled more than
 * PURGE_AFTER_DAYS ago and are still uninstalled (no offline session).
 */
export async function purgeUninstalledShops(now = new Date()): Promise<string[]> {
	const due = await prisma.shopInstall.findMany({
		where: { uninstalledAt: { not: null }, purgeAfter: { lte: now } },
		select: { shop: true },
	});
	const purged: string[] = [];
	for (const { shop } of due) {
		// Reinstalled without afterAuth clearing the dates (shouldn't happen): keep the data.
		if (await prisma.session.count({ where: { shop, isOnline: false } })) {
			await markInstalled(shop, now);
			continue;
		}
		await deleteShopData(shop, "UNINSTALL_PURGE");
		purged.push(shop);
	}
	return purged;
}
