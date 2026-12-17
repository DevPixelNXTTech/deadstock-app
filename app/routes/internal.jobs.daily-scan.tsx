import type { ActionFunctionArgs } from "react-router";
import { isDailyScanRunning, runDailyScan } from "../jobs/dailyScan.server";
import { json, refuseUnlessCron } from "../lib/internalAuth.server";
import { reportError } from "../lib/alerts.server";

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
export const loader = () => json(405, { error: "Use POST" });

export const action = async ({ request }: ActionFunctionArgs) => {
  const refused = refuseUnlessCron(request);
  if (refused) return refused;

  if (isDailyScanRunning()) return json(409, { error: "A daily scan is already running" });

  const run = runDailyScan();
  if (new URL(request.url).searchParams.get("wait") === "1") return json(200, await run);

  // Don't let an error in the background run crash the process; it is logged per shop.
  run.catch((error) => reportError("daily-scan", error));
  return json(202, { started: true });
};
