import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { recordOrderSales, restoreSoldItems, type OrderPayload } from "../lib/sales.server";
import { reportError } from "../lib/alerts.server";

/**
 * orders/create:
 *  1. count sales of variants that are on clearance (P2.1)
 *  2. restore the original price of items that reached the restore threshold (P2.2)
 * authenticate.webhook verifies Shopify's HMAC signature and rejects anything else.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);
  const order = payload as OrderPayload;

  // Safe to receive more than once (P2.4): a sale is stored once per order and item.
  const recorded = await recordOrderSales(shop, order);
  const counted = recorded.filter((r) => !r.duplicate);
  const duplicates = recorded.length - counted.length;
  console.log(
    `Received ${topic} for ${shop}: order ${order.id}, ${counted.length} cleared variant(s) sold` +
      counted.map((r) => ` [${r.variantId} +${r.units} units, +${r.revenue}]`).join("") +
      (duplicates ? `, ${duplicates} already counted (replay)` : ""),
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
        // P9.5: a price that should be back up and isn't costs the merchant money: tell the developer.
        if (r.failed.length) {
          reportError("auto-restore", `${r.failed.length} variant(s) not restored: ${r.failed.map((f) => f.reason).join("; ")}`, { shop });
        }
      } catch (error) {
        // Return 200 anyway: items stay ACTIVE, so the next sale, a replay of
        // this order, or a manual revert restores them.
        reportError("auto-restore", error, { shop });
      }
    }
  }

  // Respond quickly; Shopify retries anything that isn't 2xx within 5 seconds.
  return new Response();
};
