import type { ActionFunctionArgs } from "react-router";
import { json, refuseUnlessCron } from "../lib/internalAuth.server";
import { resetAlertThrottle, reportError } from "../lib/alerts.server";

/**
 * POST /internal/jobs/test-alert — P9.5: send one test error report, to check ALERT_EMAIL + SMTP
 * on the server. Same protection as the daily scan (CRON_SECRET; Nginx blocks /internal/).
 *
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" http://127.0.0.1:3000/internal/jobs/test-alert
 */
export const loader = () => json(405, { error: "Use POST" });

export const action = async ({ request }: ActionFunctionArgs) => {
  const refused = refuseUnlessCron(request);
  if (refused) return refused;
  // A test must not be swallowed by the hourly throttle, nor count against it afterwards.
  resetAlertThrottle();
  const emailed = reportError("test-alert", "Test alert: if you can read this, error emails work.", {
    host: new URL(request.url).host,
  });
  resetAlertThrottle();
  return json(200, {
    logged: true,
    emailed,
    note: emailed ? "Check the ALERT_EMAIL inbox (and the PM2 log for 'alert email failed')." : "No email: NODE_ENV isn't production or ALERT_EMAIL is empty.",
  });
};
