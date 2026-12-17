/**
 * P9.5 — error reporting without a third-party error service.
 *
 *   reportError("daily-scan", error, { shop })
 *
 * Always writes ONE log line (`[error] <source> …`, stack on the following lines) to the PM2 log.
 * In production, when ALERT_EMAIL is set, it also emails the developer — throttled so a failure
 * loop can't flood the inbox: the same problem at most once per hour, at most 10 emails per hour
 * in total; the next email says how many were held back. Like Laravel's `report()` plus a mail
 * channel on the log, with a rate limiter.
 *
 * Emails carry the source, message, shop domain, request path (never the query string: it holds
 * session tokens and HMACs) and a short stack. No request bodies, no customer data.
 *
 * Never throws: reporting must not break the code path that failed.
 */
import { APP_NAME } from "./brand";
import { sendEmail, type SendEmail } from "./email.server";

export const ALERT_REPEAT_MS = 60 * 60 * 1000;
export const ALERT_MAX_PER_HOUR = 10;
const STACK_LINES = 8;

type Context = Record<string, string | number | boolean | null | undefined>;

interface AlertState {
	lastSentByKey: Map<string, number>;
	sentTimes: number[];
	held: number;
}

const state: AlertState = { lastSentByKey: new Map(), sentTimes: [], held: 0 };

/** Replaceable in tests. */
export const alertDeps: { send: SendEmail; now: () => number; to: () => string | undefined } = {
	send: sendEmail,
	now: () => Date.now(),
	to: () => (process.env.NODE_ENV === "production" ? process.env.ALERT_EMAIL : undefined) || undefined,
};

/** Clear the throttle (tests, and the test-alert route so a test is never held back). */
export function resetAlertThrottle() {
	state.lastSentByKey.clear();
	state.sentTimes = [];
	state.held = 0;
}

const messageOf = (error: unknown) =>
	(error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error) ?? String(error))
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 500);

const stackOf = (error: unknown) =>
	error instanceof Error && error.stack ? error.stack.split("\n").slice(1, 1 + STACK_LINES).join("\n") : "";

const contextText = (context: Context) =>
	Object.entries(context)
		.filter(([, v]) => v !== undefined && v !== null && v !== "")
		.map(([k, v]) => `${k}=${v}`)
		.join(" ");

/** Decide whether this problem may be emailed now; updates the throttle state. */
function mayEmail(key: string, now: number): boolean {
	state.sentTimes = state.sentTimes.filter((t) => now - t < ALERT_REPEAT_MS);
	const last = state.lastSentByKey.get(key);
	if ((last !== undefined && now - last < ALERT_REPEAT_MS) || state.sentTimes.length >= ALERT_MAX_PER_HOUR) {
		state.held++;
		return false;
	}
	state.lastSentByKey.set(key, now);
	state.sentTimes.push(now);
	if (state.lastSentByKey.size > 500) {
		for (const [k, t] of state.lastSentByKey) if (now - t >= ALERT_REPEAT_MS) state.lastSentByKey.delete(k);
	}
	return true;
}

/**
 * Log a failure and (production, ALERT_EMAIL set, not throttled) email it.
 * Returns whether an email was attempted (for tests).
 */
export function reportError(source: string, error: unknown, context: Context = {}): boolean {
	try {
		const message = messageOf(error);
		const ctx = contextText(context);
		const stack = stackOf(error);
		console.error(`[error] ${source}${ctx ? ` ${ctx}` : ""}: ${message}${stack ? `\n${stack}` : ""}`);

		const to = alertDeps.to();
		if (!to) return false;
		// Same problem = same source + message with numbers/ids blanked (ids, counts, timings differ per call).
		const key = `${source}|${message.replace(/\d+/g, "#").slice(0, 200)}`;
		const now = alertDeps.now();
		if (!mayEmail(key, now)) return false;

		const held = state.held;
		state.held = 0;
		const lines = [`Source: ${source}`];
		if (ctx) lines.push(`Context: ${ctx}`);
		lines.push(`Time: ${new Date(now).toISOString()}`, "", message);
		if (stack) lines.push("", stack);
		if (held) lines.push("", `(${held} other error report(s) were held back by the rate limit since the last email; see the PM2 log.)`);
		lines.push("", "Full log on the server: sudo -u deadstock pm2 logs deadstock --lines 200");
		const text = lines.join("\n");
		const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
		void alertDeps
			.send({
				to,
				subject: `[${APP_NAME}] ${source}: ${message.slice(0, 90)}`,
				text,
				html: `<pre style="font:13px/1.4 monospace;white-space:pre-wrap">${escaped}</pre>`,
			})
			.catch((e) => console.error(`[error] alert email failed: ${messageOf(e)}`));
		return true;
	} catch (e) {
		console.error("[error] reportError itself failed:", e);
		return false;
	}
}

/**
 * Dead man's switch for scheduled jobs (e.g. a healthchecks.io check): GET <url> when the job
 * succeeded, <url>/fail when it ran with failures. No URL configured → nothing happens.
 * If the job doesn't run at all, the monitoring service notices the missing ping and alerts.
 */
export async function pingHeartbeat(url: string | undefined, ok: boolean, fetchImpl: typeof fetch = fetch) {
	if (!url) return;
	try {
		await fetchImpl(ok ? url : `${url.replace(/\/$/, "")}/fail`, { signal: AbortSignal.timeout(10_000) });
	} catch (e) {
		console.error(`[heartbeat] ping failed: ${messageOf(e)}`);
	}
}

/** Last resort for errors nothing caught. Registered once per process. */
const g = globalThis as typeof globalThis & { __deadstockAlertsInstalled?: boolean };
if (!g.__deadstockAlertsInstalled && process.env.NODE_ENV === "production") {
	g.__deadstockAlertsInstalled = true;
	process.on("unhandledRejection", (reason) => reportError("unhandled-rejection", reason));
	process.on("uncaughtException", (error) => {
		reportError("uncaught-exception", error);
		// State may be corrupt: give the email a moment, then exit; PM2 restarts the process.
		setTimeout(() => process.exit(1), 3000).unref();
	});
}
