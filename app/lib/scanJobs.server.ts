/**
 * Background scans for the Dead stock page (P8.2).
 *
 * The page no longer blocks on a scan: it starts one here (or reuses a
 * running/recent one), waits a few seconds, and otherwise shows progress and
 * polls. Small stores finish within the wait, so they see no difference.
 *
 * Results are kept in memory per shop + window + "include new", without the
 * merchant's "not dead" marks (applied on read, see applyMarks), so marking a
 * variant doesn't rescan. Anything that changes prices (apply, revert, restore)
 * calls invalidateScans; settings changes give a different fingerprint.
 *
 * Laravel analogy: a queued job plus Cache::remember, but in-process. This
 * assumes ONE Node process (PM2 fork mode, see PLAN.md); with several, each
 * would keep its own scans.
 */

import type { DeadStockReport, ScanProgress } from "./deadStock.server";
import { newScanProgress } from "./deadStock.server";
import { reportError } from "./alerts.server";

/** Finished scans are reused this long (the page shows "Scanned N min ago" + Rescan). */
export const SCAN_MAX_AGE_MS = 30 * 60 * 1000;
/** Keep at most this many finished scans in memory (oldest dropped first). */
const MAX_CACHED = 50;

export interface ScanJob {
	key: string;
	shop: string;
	fingerprint: string;
	startedAt: number;
	finishedAt: number | null;
	progress: ScanProgress;
	report: DeadStockReport | null;
	error: string | null;
	promise: Promise<void>;
}

const jobs = new Map<string, ScanJob>();

export const scanKey = (shop: string, windowDays: number, includeNew: boolean) =>
	`${shop}|${windowDays}|${includeNew ? 1 : 0}`;

/**
 * The scan for `key`: a running one with the same inputs, a finished one
 * younger than SCAN_MAX_AGE_MS, or a new one started with `run`.
 * `fingerprint` = everything else the result depends on (exclusions, plan…).
 */
export function getOrStartScan(
	shop: string,
	key: string,
	fingerprint: string,
	run: (progress: ScanProgress) => Promise<DeadStockReport>,
	options: { force?: boolean; now?: number } = {},
): ScanJob {
	const now = options.now ?? Date.now();
	const existing = jobs.get(key);
	if (existing && existing.fingerprint === fingerprint && !options.force) {
		const running = existing.finishedAt === null;
		const fresh = existing.report && now - (existing.finishedAt ?? 0) < SCAN_MAX_AGE_MS;
		if (running || fresh) return existing;
	}

	const progress = newScanProgress();
	const job: ScanJob = {
		key,
		shop,
		fingerprint,
		startedAt: now,
		finishedAt: null,
		progress,
		report: null,
		error: null,
		promise: Promise.resolve(),
	};
	job.promise = run(progress).then(
		(report) => {
			job.report = report;
			job.finishedAt = Date.now();
		},
		(e) => {
			job.error = e instanceof Error ? e.message : String(e);
			job.finishedAt = Date.now();
			reportError("scan", e, { job: key });
			// Don't keep failures: the next page load tries again.
			if (jobs.get(key) === job) jobs.delete(key);
		},
	);
	jobs.set(key, job);
	prune();
	return job;
}

/** Wait up to `ms` for the job to finish. True when it has. */
export async function waitForScan(job: ScanJob, ms: number): Promise<boolean> {
	if (job.finishedAt !== null) return true;
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([job.promise, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
	clearTimeout(timer);
	return job.finishedAt !== null;
}

/** Forget the shop's scans (prices changed). A scan still running finishes but isn't reused. */
export function invalidateScans(shop: string) {
	for (const [key, job] of jobs) if (job.shop === shop) jobs.delete(key);
}

/** Drop the oldest finished scans beyond MAX_CACHED (running ones are kept). */
function prune() {
	const finished = [...jobs.values()].filter((j) => j.finishedAt !== null);
	if (jobs.size <= MAX_CACHED || finished.length === 0) return;
	finished.sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
	for (const j of finished.slice(0, jobs.size - MAX_CACHED)) jobs.delete(j.key);
}

/** Tests only. */
export const _jobsForTests = jobs;
