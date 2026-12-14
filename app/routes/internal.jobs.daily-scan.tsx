import { createHash, timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs } from "react-router";
import { isDailyScanRunning, runDailyScan } from "../jobs/dailyScan.server";

/**
 * POST /internal/jobs/daily-scan — called once a day by OS cron (P4.1).
 *
 *   curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" \
 *     http://127.0.0.1:3000/internal/jobs/daily-scan
 *
 * 202 = started (results go to the log), 409 = a run is already in progress.
 * Add ?wait=1 to wait for the run and get the results as JSON.
 * Not part of the embedded app: no Shopify session, protected by CRON_SECRET.
 */
const MIN_SECRET_LENGTH = 32;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  if (secret.length < MIN_SECRET_LENGTH) return null; // not configured
  const header = request.headers.get("Authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  // Hash both so lengths match, then compare in constant time.
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const loader = () => json(405, { error: "Use POST" });

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") return json(405, { error: "Use POST" });

  const auth = authorized(request);
  if (auth === null) return json(503, { error: "CRON_SECRET is not set (min. 32 characters)" });
  if (!auth) return json(401, { error: "Unauthorized" });

  if (isDailyScanRunning()) return json(409, { error: "A daily scan is already running" });

  const run = runDailyScan();
  if (new URL(request.url).searchParams.get("wait") === "1") return json(200, await run);

  // Don't let an error in the background run crash the process; it is logged per shop.
  run.catch((error) => console.error("[daily-scan] failed", error));
  return json(202, { started: true });
};
