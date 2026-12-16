import type { ActionFunctionArgs } from "react-router";
import { authenticate, unauthenticated } from "../shopify.server";
import { syncPlan } from "../lib/billing.server";

/**
 * P6.1: a subscription was approved, cancelled, declined, frozen or expired.
 * The payload tells us which one changed, but the shop could have several, so
 * re-read the full state from Shopify instead of trusting a single event.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  console.log(`Received ${topic} webhook for ${shop}`);
  try {
    const { admin } = await unauthenticated.admin(shop);
    await syncPlan(admin.graphql, shop);
  } catch (e) {
    // No offline session (e.g. already uninstalled): nothing to sync. Return 200 so Shopify doesn't retry forever.
    console.error(`Plan sync failed for ${shop}:`, e instanceof Error ? e.message : String(e));
  }
  return new Response();
};
