/**
 * "Not dead" marks (P5.4): saving, undoing, and reading them back for
 * detection and for the false-flag metric.
 */
import prisma from "../db.server";
import type { NotDeadReason } from "./feedback";

export interface MarkInfo {
	reason: string;
	level: string;
	markedAt: string;
}

/** Active marks for a shop: variant GID → when and why. */
export async function getActiveMarks(shop: string): Promise<Map<string, MarkInfo>> {
	const rows = await prisma.flagFeedback.findMany({
		where: { shop, undoneAt: null },
		orderBy: { createdAt: "asc" },
		select: { variantId: true, reason: true, level: true, createdAt: true },
	});
	return new Map(rows.map((r) => [r.variantId, { reason: r.reason, level: r.level, markedAt: r.createdAt.toISOString() }]));
}

export interface MarkInput {
	variantId: string;
	productId: string;
	title: string;
	level: string;
	reason: NotDeadReason;
	windowDays: number;
}

/**
 * Mark a variant "not dead". Marking it again while a mark is active only
 * updates the reason (one active mark per variant).
 */
export async function markNotDead(shop: string, input: MarkInput) {
	const active = await prisma.flagFeedback.findFirst({ where: { shop, variantId: input.variantId, undoneAt: null } });
	if (active) {
		await prisma.flagFeedback.update({ where: { id: active.id }, data: { reason: input.reason } });
		return active.id;
	}
	const row = await prisma.flagFeedback.create({ data: { shop, ...input, title: input.title.slice(0, 500) } });
	return row.id;
}

/** Undo: the variant can be listed again. The row is kept for the metric. */
export async function undoNotDead(shop: string, variantId: string) {
	const { count } = await prisma.flagFeedback.updateMany({
		where: { shop, variantId, undoneAt: null },
		data: { undoneAt: new Date() },
	});
	return count;
}

export interface FalseFlagStats {
	/** Marks ever made, including undone ones. */
	marks: number;
	active: number;
	byReason: Record<string, number>;
	byLevel: Record<string, number>;
	/** From the latest daily scan: listed vs. marked. */
	latestScan: { flagged: number; marked: number; at: string } | null;
}

/** For us (support, quality reviews): how often merchants disagree with detection. */
export async function getFalseFlagStats(shop: string): Promise<FalseFlagStats> {
	const [rows, latest] = await Promise.all([
		prisma.flagFeedback.findMany({ where: { shop }, select: { reason: true, level: true, undoneAt: true } }),
		prisma.scanRun.findFirst({ where: { shop }, orderBy: { createdAt: "desc" } }),
	]);
	const byReason: Record<string, number> = {};
	const byLevel: Record<string, number> = {};
	for (const r of rows) {
		byReason[r.reason] = (byReason[r.reason] ?? 0) + 1;
		byLevel[r.level] = (byLevel[r.level] ?? 0) + 1;
	}
	return {
		marks: rows.length,
		active: rows.filter((r) => !r.undoneAt).length,
		byReason,
		byLevel,
		latestScan: latest
			? { flagged: latest.flaggedCount, marked: latest.markedNotDeadCount, at: latest.createdAt.toISOString() }
			: null,
	};
}
