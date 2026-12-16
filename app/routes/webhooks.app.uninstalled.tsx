import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { markUninstalled, PURGE_AFTER_DAYS } from "../lib/install.server";

/**
 * P7.2: app/uninstalled. Deletes sessions, resets the cached plan and schedules
 * the shop's data for deletion. The data itself is deleted by shop/redact
 * (P7.1, 48 hours later) or by the daily job after PURGE_AFTER_DAYS.
 * Webhooks can arrive more than once and after the session is gone, so this
 * doesn't depend on a session and is safe to repeat.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  await markUninstalled(shop);
  console.log(`Received ${topic} webhook for ${shop}: sessions deleted, data purge in ${PURGE_AFTER_DAYS} days unless shop/redact comes first`);
  return new Response();
};
