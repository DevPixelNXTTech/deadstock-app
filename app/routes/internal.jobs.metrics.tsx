import type { ActionFunctionArgs } from "react-router";
import { json, refuseUnlessCron } from "../lib/internalAuth.server";
import { buildMetricsReport, formatMetricsReport } from "../lib/metrics.server";

/**
 * POST /internal/jobs/metrics — P10.3 launch metrics for us (not merchants).
 * Same protection as the daily scan (CRON_SECRET; Nginx blocks /internal/ from outside).
 * Plain text by default, `?format=json` for the raw numbers. On the server: deploy/metrics.sh.
 */
export const loader = () => json(405, { error: "Use POST" });

export const action = async ({ request }: ActionFunctionArgs) => {
  const refused = refuseUnlessCron(request);
  if (refused) return refused;
  const url = new URL(request.url);
  const months = Math.min(36, Math.max(1, Number(url.searchParams.get("months")) || 12));
  const report = await buildMetricsReport(new Date(), months);
  if (url.searchParams.get("format") === "json") return json(200, report);
  return new Response(formatMetricsReport(report), { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
