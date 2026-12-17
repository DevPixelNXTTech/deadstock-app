import prisma from "../db.server";

/**
 * GET /healthz — public liveness check (P9.3 deploy script, P9.5 uptime monitor).
 * 200 "ok" when the app runs and the database answers; 503 otherwise.
 * Like a Laravel `/up` route. Reveals nothing about shops or settings.
 */
export const loader = async () => {
	const headers = { "Content-Type": "text/plain", "Cache-Control": "no-store" };
	try {
		await prisma.$queryRaw`SELECT 1`;
		return new Response("ok", { status: 200, headers });
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		// Prisma messages span several lines (and start with one); keep the log to one line.
		console.error("[healthz] database check failed:", reason.replace(/\s+/g, " ").trim().slice(0, 300));
		return new Response("database unavailable", { status: 503, headers });
	}
};
