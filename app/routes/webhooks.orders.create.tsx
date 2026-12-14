import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { recordOrderSales, restoreSoldItems, type OrderPayload } from "../lib/sales.server";

/**
 * orders/create:
 *  1. count sales of variants that are on clearance (P2.1)
 *  2. restore the original price of items that reached the restore threshold (P2.2)
 * authenticate.webhook verifies Shopify's HMAC signature and rejects anything else.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);
  const order = payload as OrderPayload;

  const recorded = await recordOrderSales(shop, order);
  console.log(
    `Received ${topic} for ${shop}: order ${order.id}, ${recorded.length} cleared variant(s) sold` +
      recorded.map((r) => ` [${r.variantId} +${r.units} units, +${r.revenue}]`).join(""),
  );

  if (recorded.length > 0) {
    if (!admin) {
      // No offline session (e.g. app uninstalled): nothing we can change in Shopify.
      console.warn(`Auto restore skipped for ${shop}: no admin session`);
    } else {
      try {
        const r = await restoreSoldItems(admin.graphql, shop, recorded);
        console.log(
          `Auto restore for ${shop}: ${r.restored.length} restored, ${r.released.length} released, ${r.failed.length} failed` +
            [...r.failed].map((f) => ` [${f.title}: ${f.reason}]`).join(""),
        );
      } catch (error) {
        // Don't fail the webhook: a retry would count the sale twice (P2.4).
        // Items stay ACTIVE, so the next sale or a manual revert restores them.
        console.error(`Auto restore failed for ${shop}:`, error);
      }
    }
  }

  // Respond quickly; Shopify retries anything that isn't 2xx within 5 seconds.
  return new Response();
};
