/* global process */
// P10.2 — manage private-beta access (free plan until a date). Developer tool, not part of the app.
//
//   node scripts/beta.mjs list
//   node scripts/beta.mjs add <shop>.myshopify.com [--days 90 | --until 2027-03-31] [--plan SCALE]
//   node scripts/beta.mjs end <shop>.myshopify.com          (ends it now; the row stays for P10.3)
//
// On the server: cd /srv/deadstock && sudo -u deadstock node --env-file=.env scripts/beta.mjs list
// A grant can be added before the shop installs the app; it applies from the first page load.
// `add` on an existing grant changes its plan/end date (extend or shorten).
import { PrismaClient } from "@prisma/client";

const PLAN_IDS = ["FREE", "STARTER", "GROWTH", "SCALE"]; // same order as app/lib/plans.ts
const DEFAULT_DAYS = 90;

const [command, shopArg, ...rest] = process.argv.slice(2);
const flag = (name) => {
	const i = rest.indexOf(name);
	return i >= 0 ? rest[i + 1] : undefined;
};
const fail = (message) => {
	console.error(message);
	process.exit(1);
};
const day = (d) => d.toISOString().slice(0, 10);

function shopOrFail(value) {
	const shop = (value ?? "").trim().toLowerCase();
	if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)) fail("Give the shop's permanent domain, e.g. my-store.myshopify.com.");
	return shop;
}

const prisma = new PrismaClient();
try {
	const now = new Date();
	if (command === "list") {
		const rows = await prisma.betaAccess.findMany({ orderBy: { createdAt: "asc" } });
		const installs = new Map(
			(await prisma.shopInstall.findMany({ where: { shop: { in: rows.map((r) => r.shop) } } })).map((i) => [i.shop, i]),
		);
		if (!rows.length) console.log("No beta shops.");
		for (const r of rows) {
			const active = r.endsAt > now;
			const left = Math.ceil((r.endsAt.getTime() - now.getTime()) / 86_400_000);
			const inst = installs.get(r.shop);
			const installState = !inst ? "not installed yet" : inst.uninstalledAt ? `uninstalled ${day(inst.uninstalledAt)}` : "installed";
			console.log(
				`${r.shop.padEnd(40)} ${r.plan.padEnd(8)} ${active ? `until ${day(r.endsAt)} (${left} d left)` : `ended ${day(r.endsAt)}`}  · ${installState}`,
			);
		}
	} else if (command === "add") {
		const shop = shopOrFail(shopArg);
		const plan = (flag("--plan") ?? "SCALE").toUpperCase();
		if (!PLAN_IDS.includes(plan) || plan === "FREE") fail(`--plan must be one of ${PLAN_IDS.slice(1).join(", ")}.`);
		let endsAt;
		if (flag("--until")) {
			const until = flag("--until");
			if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) fail("--until YYYY-MM-DD");
			endsAt = new Date(`${until}T23:59:59Z`); // through the end of that day (UTC)
		} else {
			const days = Number(flag("--days") ?? DEFAULT_DAYS);
			if (!Number.isInteger(days) || days < 1 || days > 366) fail("--days: 1 to 366");
			endsAt = new Date(now.getTime() + days * 86_400_000);
		}
		if (endsAt <= now) fail("The end date is in the past.");
		const row = await prisma.betaAccess.upsert({
			where: { shop },
			create: { shop, plan, endsAt },
			update: { plan, endsAt },
		});
		console.log(`${row.shop}: ${row.plan} free until ${day(row.endsAt)}.`);
	} else if (command === "end") {
		const shop = shopOrFail(shopArg);
		const found = await prisma.betaAccess.findUnique({ where: { shop } });
		if (!found) fail(`${shop} has no beta grant.`);
		await prisma.betaAccess.update({ where: { shop }, data: { endsAt: now } });
		console.log(`${shop}: beta ended now; the shop is back on its paid plan (or Free).`);
	} else {
		fail("Usage: node scripts/beta.mjs list | add <shop> [--days N | --until YYYY-MM-DD] [--plan PLAN] | end <shop>");
	}
} finally {
	await prisma.$disconnect();
}
