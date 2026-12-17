/**
 * Launch metrics (P10.3): false-flag rate, install → paid conversion, monthly churn,
 * cash recovered per store. Read by us (not merchants) through
 * `POST /internal/jobs/metrics` on the server (deploy/metrics.sh).
 *
 * Two sources:
 *  1. Live tables (ShopInstall, Subscription, ScanRun, FlagFeedback, ClearanceSale) for shops
 *     that are installed now: per-shop detail, false flags, cash recovered.
 *  2. Anonymous monthly counters (MetricCounter) for everything that must outlive a shop's
 *     data: shop/redact deletes every row of an uninstalled shop, so churn and conversion
 *     can't be counted from live tables afterwards. Counters hold no shop domain.
 *
 * Counter keys (month = UTC "YYYY-MM"):
 *  - installs / reinstalls / uninstalls      — in the month it happened
 *  - paidGained / paidLost                   — a shop started / stopped paying (real charges only)
 *  - converted / convertedInBeta             — under the shop's INSTALL month (cohort): first real charge ever
 *  - installedAtStart / paidAtStart          — snapshot written by the first daily scan of the month
 *
 * Development stores (and test charges) are never counted. Counting never breaks the
 * caller: install, billing and uninstall work the same if the metrics table fails.
 *
 * Laravel analogy: a tiny `metrics` table bumped from model observers, and an
 * artisan-style report command (here an internal route, since the code is TypeScript).
 */
import prisma from "../db.server";
import { reportError } from "./alerts.server";
import { getBetaGrant } from "./beta.server";
import { isBetaActive, PLANS, type PlanId } from "./plans";

const DAY_MS = 24 * 60 * 60 * 1000;

/** P10.4 business-case targets. */
export const TARGETS = { conversionPct: 12, monthlyChurnPct: 5, falseFlagPct: 10 } as const;

/**
 * P10.4: how much data a criterion needs before the report calls it met or missed.
 * Below these, a percentage from a handful of shops is noise, so the answer is "too little data".
 */
export const MIN_DATA = {
	/** Installs in cohorts old enough to have decided (see MATURE_COHORT_DAYS). */
	conversionInstalls: 20,
	/** Complete months with a paying-at-start snapshot, and paying shop-months summed over them. */
	churnMonths: 2,
	churnShopMonths: 10,
	/** Shops with a scan, and items detection put on the list (latest scan per shop). */
	falseFlagShops: 5,
	falseFlagItems: 200,
} as const;

/**
 * A cohort counts for conversion once its install month ended this many days ago:
 * 90-day beta + 14-day trial + some slack. Earlier, its shops simply haven't been asked to pay yet.
 */
export const MATURE_COHORT_DAYS = 120;

export type CounterKey =
	| "installs"
	| "reinstalls"
	| "uninstalls"
	| "paidGained"
	| "paidLost"
	| "converted"
	| "convertedInBeta"
	| "installedAtStart"
	| "paidAtStart";

/** "2027-01" for a date (UTC). */
export const monthKey = (date: Date) => date.toISOString().slice(0, 7);

/** The `count` months ending with `now`'s month, oldest first. */
export function lastMonths(count: number, now: Date = new Date()): string[] {
	const out: string[] = [];
	for (let i = count - 1; i >= 0; i--) {
		const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
		out.push(monthKey(d));
	}
	return out;
}

export async function bumpCounter(key: CounterKey, month: string, by = 1) {
	const where = { month_key: { month, key } };
	try {
		await prisma.metricCounter.upsert({ where, create: { month, key, value: by }, update: { value: { increment: by } } });
	} catch {
		// Two first bumps of the same row at once: one create loses; the row exists now.
		await prisma.metricCounter.update({ where, data: { value: { increment: by } } });
	}
}

/** Never let a metrics problem break install, billing or uninstall. */
async function safely(what: string, fn: () => Promise<void>) {
	try {
		await fn();
	} catch (e) {
		reportError("metrics", e, { what });
	}
}

const isRealPaid = (sub: { plan: string; test: boolean } | null | undefined) => !!sub && sub.plan !== "FREE" && !sub.test;

/**
 * afterAuth: a new install or a reinstall (call BEFORE the ShopInstall row is updated).
 * `devStore` null = the API call failed; counted, since most stores are real.
 */
export async function recordInstall(
	existing: { uninstalledAt: Date | null } | null,
	devStore: boolean | null,
	now: Date = new Date(),
) {
	if (devStore === true) return;
	if (existing && !existing.uninstalledAt) return; // re-auth of an installed shop
	await safely("install", () => bumpCounter(existing ? "reinstalls" : "installs", monthKey(now)));
}

/**
 * app/uninstalled (first delivery only; call BEFORE the subscription cache is reset).
 */
export async function recordUninstall(
	install: { devStore: boolean | null } | null,
	sub: { plan: string; test: boolean } | null,
	now: Date = new Date(),
) {
	if (install?.devStore === true) return;
	await safely("uninstall", async () => {
		await bumpCounter("uninstalls", monthKey(now));
		if (isRealPaid(sub)) await bumpCounter("paidLost", monthKey(now));
	});
}

/**
 * syncPlan: compare the cached subscription before and after. Counts a shop that
 * starts or stops paying, and its first real charge ever under its install month.
 */
export async function recordPlanChange(
	shop: string,
	before: { plan: string; test: boolean; firstPaidAt: Date | null } | null,
	after: { plan: string; test: boolean },
	isDevStore: boolean,
	now: Date = new Date(),
) {
	if (isDevStore) return;
	const was = isRealPaid(before);
	const is = isRealPaid(after);
	if (was === is) return;
	await safely("plan change", async () => {
		if (was) {
			await bumpCounter("paidLost", monthKey(now));
			return;
		}
		await bumpCounter("paidGained", monthKey(now));
		// firstPaidAt never resets (P6.1), so a resubscribe isn't a second conversion.
		if (!before?.firstPaidAt) {
			const install = await prisma.shopInstall.findUnique({ where: { shop }, select: { installedAt: true } });
			const cohort = monthKey(install?.installedAt ?? now);
			await bumpCounter("converted", cohort);
			if (isBetaActive(await getBetaGrant(shop), now)) await bumpCounter("convertedInBeta", cohort);
		}
	});
}

/** Installed (not uninstalled) shops that aren't known dev stores. */
async function liveShops() {
	const rows = await prisma.shopInstall.findMany({
		// Not `NOT { devStore: true }`: in SQL that is never true for NULL (status unknown) rows.
		where: { uninstalledAt: null, OR: [{ devStore: null }, { devStore: false }] },
		orderBy: { installedAt: "asc" },
	});
	return rows;
}

/**
 * Daily scan: on the first run of a month, store how many shops were installed and
 * paying at its start (the churn denominator). Later runs that month do nothing.
 */
export async function snapshotMonthStart(now: Date = new Date()) {
	const month = monthKey(now);
	if (await prisma.metricCounter.findUnique({ where: { month_key: { month, key: "paidAtStart" } } })) return;
	const shops = (await liveShops()).map((s) => s.shop);
	const paid = await prisma.subscription.count({ where: { shop: { in: shops }, plan: { not: "FREE" }, test: false } });
	await prisma.metricCounter.createMany({
		data: [
			{ month, key: "installedAtStart", value: shops.length },
			{ month, key: "paidAtStart", value: paid },
		],
		skipDuplicates: true,
	});
}

// ---------------------------------------------------------------- report

export interface ShopMetrics {
	shop: string;
	installedAt: string;
	devStore: boolean | null;
	paidPlan: PlanId;
	betaUntil: string | null;
	onboarded: boolean;
	clearances: number;
	currency: string | null;
	recoveredAllTime: string;
	recovered30d: string;
	/** Latest daily scan: still listed vs. marked "not dead" by the merchant. */
	flagged: number | null;
	markedNotDead: number | null;
	falseFlagPct: number | null;
}

export interface MonthMetrics {
	month: string;
	installs: number;
	reinstalls: number;
	uninstalls: number;
	installedAtStart: number | null;
	paidAtStart: number | null;
	paidGained: number;
	paidLost: number;
	/** paidLost / paidAtStart; null without a snapshot or with 0 paying at the start. */
	churnPct: number | null;
	/** Cohort: shops installed this month that ever paid / installs this month. */
	converted: number;
	convertedInBeta: number;
	conversionPct: number | null;
}

export interface MetricsReport {
	generatedAt: string;
	targets: typeof TARGETS;
	live: {
		shops: number;
		paying: number;
		inBeta: number;
		onboarded: number;
		withClearance: number;
		falseFlag: { flagged: number; marked: number; pct: number | null; shopsWithScan: number };
		notDeadReasons: Record<string, number>;
		recoveredByCurrency: Record<string, { shops: number; allTime: string; last30d: string; medianPerShop: string }>;
	};
	months: MonthMetrics[];
	perShop: ShopMetrics[];
	verdict: Verdict;
}

export type CriterionStatus = "met" | "missed" | "too little data";

export interface Criterion {
	name: string;
	target: string;
	value: number | null;
	status: CriterionStatus;
	/** What the number is based on, or what is still missing. */
	basis: string;
}

export interface Verdict {
	/** GO: every criterion met. NO-GO: one missed with enough data. WAIT: otherwise. A suggestion — the decision is ours. */
	suggestion: "GO" | "NO-GO" | "WAIT";
	criteria: Criterion[];
}

/** First day of the month after `month` ("2027-01" → 2027-02-01 UTC). */
const monthEnd = (month: string) => {
	const [y, m] = month.split("-").map(Number);
	return new Date(Date.UTC(y, m, 1));
};

/** P10.4: apply the business-case targets to the report, with minimum-data rules. */
export function assessGoNoGo(months: MonthMetrics[], falseFlag: { flagged: number; marked: number; shopsWithScan: number }, now: Date = new Date()): Verdict {
	const thisMonth = monthKey(now);

	// Conversion: pooled over mature cohorts (install month ended ≥ MATURE_COHORT_DAYS ago).
	const mature = months.filter((m) => now.getTime() - monthEnd(m.month).getTime() >= MATURE_COHORT_DAYS * DAY_MS);
	const installs = mature.reduce((n, m) => n + m.installs, 0);
	const converted = mature.reduce((n, m) => n + m.converted, 0);
	const conv = pct(converted, installs);
	const conversion: Criterion = {
		name: "Install → paid conversion",
		target: `≥ ${TARGETS.conversionPct}%`,
		value: conv,
		status: installs < MIN_DATA.conversionInstalls ? "too little data" : conv! >= TARGETS.conversionPct ? "met" : "missed",
		basis:
			installs < MIN_DATA.conversionInstalls
				? `${installs} of ${MIN_DATA.conversionInstalls} installs in cohorts ≥ ${MATURE_COHORT_DAYS} days old`
				: `${converted} of ${installs} installs in cohorts ≥ ${MATURE_COHORT_DAYS} days old`,
	};

	// Churn: pooled over complete months that have a paying-at-start snapshot.
	const complete = months.filter((m) => m.month < thisMonth && m.paidAtStart !== null && m.paidAtStart > 0);
	const shopMonths = complete.reduce((n, m) => n + m.paidAtStart!, 0);
	const lost = complete.reduce((n, m) => n + m.paidLost, 0);
	const churnPct = pct(lost, shopMonths);
	const enoughChurn = complete.length >= MIN_DATA.churnMonths && shopMonths >= MIN_DATA.churnShopMonths;
	const churn: Criterion = {
		name: "Monthly churn (paying shops)",
		target: `≤ ${TARGETS.monthlyChurnPct}%`,
		value: churnPct,
		status: !enoughChurn ? "too little data" : churnPct! <= TARGETS.monthlyChurnPct ? "met" : "missed",
		basis: `${lost} lost of ${shopMonths} paying shop-months over ${complete.length} complete month(s)` +
			(enoughChurn ? "" : ` (needs ≥ ${MIN_DATA.churnMonths} months and ≥ ${MIN_DATA.churnShopMonths} shop-months)`),
	};

	const ff = pct(falseFlag.marked, falseFlag.flagged);
	const enoughFf = falseFlag.shopsWithScan >= MIN_DATA.falseFlagShops && falseFlag.flagged >= MIN_DATA.falseFlagItems;
	const falseFlags: Criterion = {
		name: "False flags",
		target: `≤ ${TARGETS.falseFlagPct}%`,
		value: ff,
		status: !enoughFf ? "too little data" : ff! <= TARGETS.falseFlagPct ? "met" : "missed",
		basis: `${falseFlag.marked} of ${falseFlag.flagged} flagged items, ${falseFlag.shopsWithScan} shops` +
			(enoughFf ? "" : ` (needs ≥ ${MIN_DATA.falseFlagShops} shops and ≥ ${MIN_DATA.falseFlagItems} items)`),
	};

	const criteria = [conversion, churn, falseFlags];
	const suggestion = criteria.some((c) => c.status === "missed") ? "NO-GO" : criteria.every((c) => c.status === "met") ? "GO" : "WAIT";
	return { suggestion, criteria };
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

export function median(values: number[]): number {
	if (values.length === 0) return 0;
	const s = [...values].sort((a, b) => a - b);
	const mid = Math.floor(s.length / 2);
	return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export async function buildMetricsReport(now: Date = new Date(), monthsBack = 12): Promise<MetricsReport> {
	const installs = await liveShops();
	const shopIds = installs.map((s) => s.shop);
	const since30 = new Date(now.getTime() - 30 * DAY_MS);

	const [subs, betas, settings, actionCounts, salesAll, sales30, marks] = await Promise.all([
		prisma.subscription.findMany({ where: { shop: { in: shopIds } } }),
		prisma.betaAccess.findMany({ where: { shop: { in: shopIds } } }),
		prisma.shopSettings.findMany({ where: { shop: { in: shopIds } }, select: { shop: true, onboardingDone: true } }),
		prisma.clearanceAction.groupBy({ by: ["shop"], where: { shop: { in: shopIds } }, _count: { _all: true } }),
		prisma.clearanceSale.groupBy({ by: ["shop"], where: { shop: { in: shopIds } }, _sum: { revenue: true } }),
		prisma.clearanceSale.groupBy({ by: ["shop"], where: { shop: { in: shopIds }, orderedAt: { gte: since30 } }, _sum: { revenue: true } }),
		prisma.flagFeedback.groupBy({ by: ["reason"], where: { shop: { in: shopIds }, undoneAt: null }, _count: { _all: true } }),
	]);
	const by = <T extends { shop: string }>(rows: T[]) => new Map(rows.map((r) => [r.shop, r]));
	const subOf = by(subs);
	const betaOf = by(betas);
	const settingsOf = by(settings);
	const actionsOf = new Map(actionCounts.map((r) => [r.shop, r._count._all]));
	const allOf = new Map(salesAll.map((r) => [r.shop, Number(r._sum.revenue ?? 0)]));
	const d30Of = new Map(sales30.map((r) => [r.shop, Number(r._sum.revenue ?? 0)]));

	const perShop: ShopMetrics[] = [];
	for (const inst of installs) {
		const latest = await prisma.scanRun.findFirst({
			where: { shop: inst.shop },
			orderBy: { createdAt: "desc" },
			select: { flaggedCount: true, markedNotDeadCount: true, currencyCode: true },
		});
		const sub = subOf.get(inst.shop);
		const beta = betaOf.get(inst.shop);
		const activeBeta = beta && isBetaActive({ plan: beta.plan as PlanId, endsAt: beta.endsAt }, now) ? beta : null;
		const paidPlan: PlanId = isRealPaid(sub) && sub!.plan in PLANS ? (sub!.plan as PlanId) : "FREE";
		perShop.push({
			shop: inst.shop,
			installedAt: inst.installedAt.toISOString().slice(0, 10),
			devStore: inst.devStore,
			paidPlan,
			betaUntil: activeBeta ? activeBeta.endsAt.toISOString().slice(0, 10) : null,
			onboarded: settingsOf.get(inst.shop)?.onboardingDone ?? false,
			clearances: actionsOf.get(inst.shop) ?? 0,
			currency: latest?.currencyCode ?? null,
			recoveredAllTime: (allOf.get(inst.shop) ?? 0).toFixed(2),
			recovered30d: (d30Of.get(inst.shop) ?? 0).toFixed(2),
			flagged: latest?.flaggedCount ?? null,
			markedNotDead: latest?.markedNotDeadCount ?? null,
			falseFlagPct: latest ? pct(latest.markedNotDeadCount, latest.flaggedCount + latest.markedNotDeadCount) : null,
		});
	}

	// False flags: of everything detection put on the list (latest scan per shop), the share
	// the merchant marked "not dead". Marked variants are already off the list, hence the sum.
	const scanned = perShop.filter((s) => s.flagged !== null);
	const flagged = scanned.reduce((n, s) => n + s.flagged! + s.markedNotDead!, 0);
	const marked = scanned.reduce((n, s) => n + s.markedNotDead!, 0);

	// Cash recovered: shops are only comparable within one currency.
	const recoveredByCurrency: MetricsReport["live"]["recoveredByCurrency"] = {};
	const groups = new Map<string, ShopMetrics[]>();
	for (const s of perShop.filter((x) => x.currency && x.clearances > 0)) {
		groups.set(s.currency!, [...(groups.get(s.currency!) ?? []), s]);
	}
	for (const [currency, list] of groups) {
		recoveredByCurrency[currency] = {
			shops: list.length,
			allTime: list.reduce((n, s) => n + Number(s.recoveredAllTime), 0).toFixed(2),
			last30d: list.reduce((n, s) => n + Number(s.recovered30d), 0).toFixed(2),
			medianPerShop: median(list.map((s) => Number(s.recoveredAllTime))).toFixed(2),
		};
	}

	const monthList = lastMonths(monthsBack, now);
	const counters = await prisma.metricCounter.findMany({ where: { month: { in: monthList } } });
	const get = (month: string, key: CounterKey) => counters.find((c) => c.month === month && c.key === key)?.value;
	const months: MonthMetrics[] = monthList.map((month) => {
		const paidAtStart = get(month, "paidAtStart") ?? null;
		const paidLost = get(month, "paidLost") ?? 0;
		const installsM = get(month, "installs") ?? 0;
		const converted = get(month, "converted") ?? 0;
		return {
			month,
			installs: installsM,
			reinstalls: get(month, "reinstalls") ?? 0,
			uninstalls: get(month, "uninstalls") ?? 0,
			installedAtStart: get(month, "installedAtStart") ?? null,
			paidAtStart,
			paidGained: get(month, "paidGained") ?? 0,
			paidLost,
			churnPct: paidAtStart ? pct(paidLost, paidAtStart) : null,
			converted,
			convertedInBeta: get(month, "convertedInBeta") ?? 0,
			conversionPct: pct(converted, installsM),
		};
	});

	return {
		generatedAt: now.toISOString(),
		targets: TARGETS,
		live: {
			shops: perShop.length,
			paying: perShop.filter((s) => s.paidPlan !== "FREE").length,
			inBeta: perShop.filter((s) => s.betaUntil).length,
			onboarded: perShop.filter((s) => s.onboarded).length,
			withClearance: perShop.filter((s) => s.clearances > 0).length,
			falseFlag: { flagged, marked, pct: pct(marked, flagged), shopsWithScan: scanned.length },
			notDeadReasons: Object.fromEntries(marks.map((m) => [m.reason, m._count._all])),
			recoveredByCurrency,
		},
		months,
		perShop,
		verdict: assessGoNoGo(months, { flagged, marked, shopsWithScan: scanned.length }, now),
	};
}

/** Plain-text version for the terminal. */
export function formatMetricsReport(r: MetricsReport): string {
	const show = (v: number | null, suffix = "%") => (v === null ? "–" : `${v}${suffix}`);
	const verdict = (v: number | null, target: number, higherIsBetter: boolean) =>
		v === null ? "" : (higherIsBetter ? v >= target : v <= target) ? "  ok" : "  BELOW TARGET";
	const lines: string[] = [];
	lines.push(`Metrics ${r.generatedAt.slice(0, 16).replace("T", " ")} UTC (dev stores excluded)`, "");

	lines.push(`GO / NO-GO (P10.4): ${r.verdict.suggestion} — a suggestion from the numbers; see docs/GO-NO-GO.md`);
	lines.push(
		...table([
			["criterion", "target", "now", "status", "based on"],
			...r.verdict.criteria.map((c) => [c.name, c.target, show(c.value), c.status, c.basis]),
		]),
		"",
	);

	const l = r.live;
	lines.push(
		"NOW",
		`  Installed shops ${l.shops} · paying ${l.paying} · in beta ${l.inBeta} · onboarded ${l.onboarded} · applied a clearance ${l.withClearance}`,
		`  False flags     ${show(l.falseFlag.pct)} (${l.falseFlag.marked} marked "not dead" of ${l.falseFlag.flagged} flagged, ${l.falseFlag.shopsWithScan} shops; target ≤ ${r.targets.falseFlagPct}%)${verdict(l.falseFlag.pct, r.targets.falseFlagPct, false)}`,
	);
	const reasons = Object.entries(l.notDeadReasons).sort((a, b) => b[1] - a[1]);
	if (reasons.length) lines.push(`  Reasons         ${reasons.map(([k, v]) => `${k} ${v}`).join(", ")}`);
	const currencies = Object.entries(l.recoveredByCurrency);
	if (currencies.length === 0) lines.push("  Cash recovered  – (no shop has applied a clearance yet)");
	for (const [cur, c] of currencies) {
		lines.push(`  Cash recovered  ${cur}: ${c.allTime} all time, ${c.last30d} last 30 days, median ${c.medianPerShop} per shop (${c.shops} shops)`);
	}

	lines.push("", `BY MONTH (conversion = shops installed that month that ever paid; target ≥ ${r.targets.conversionPct}% · churn = paying shops lost / paying at month start; target ≤ ${r.targets.monthlyChurnPct}%)`);
	const header = ["month", "inst", "reinst", "uninst", "paid@start", "+paid", "-paid", "churn", "converted", "(in beta)", "conv"];
	const rows = r.months
		.filter((m) => m.installs || m.reinstalls || m.uninstalls || m.paidAtStart !== null || m.paidGained || m.paidLost || m.converted)
		.map((m) => [
			m.month,
			String(m.installs),
			String(m.reinstalls),
			String(m.uninstalls),
			m.paidAtStart === null ? "–" : String(m.paidAtStart),
			String(m.paidGained),
			String(m.paidLost),
			show(m.churnPct),
			String(m.converted),
			String(m.convertedInBeta),
			show(m.conversionPct),
		]);
	if (rows.length === 0) lines.push("  (no events yet)");
	else lines.push(...table([header, ...rows]));
	lines.push("  Recent cohorts are still converting; read conversion for months at least one trial + beta length old.");

	lines.push("", "SHOPS");
	if (r.perShop.length === 0) lines.push("  (none)");
	else
		lines.push(
			...table([
				["shop", "installed", "plan", "beta until", "onboarded", "clearances", "recovered (all / 30d)", "false flags"],
				...r.perShop.map((s) => [
					s.shop.replace(/\.myshopify\.com$/, "") + (s.devStore === null ? " (?)" : ""),
					s.installedAt,
					PLANS[s.paidPlan].name,
					s.betaUntil ?? "–",
					s.onboarded ? "yes" : "no",
					String(s.clearances),
					s.currency ? `${s.recoveredAllTime} / ${s.recovered30d} ${s.currency}` : "–",
					s.falseFlagPct === null ? "–" : `${s.falseFlagPct}% (${s.markedNotDead}/${s.flagged! + s.markedNotDead!})`,
				]),
			]),
		);
	if (r.perShop.some((s) => s.devStore === null)) lines.push("  (?) = dev-store status not known yet (set at the next install or plan sync)");
	return lines.join("\n") + "\n";
}

function table(rows: string[][]): string[] {
	const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
	return rows.map((r) => "  " + r.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd());
}
