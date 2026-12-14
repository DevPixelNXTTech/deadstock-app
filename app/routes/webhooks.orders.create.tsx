import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { recordOrderSales, type OrderPayload } from "../lib/sales.server";

/**
 * orders/create: count sales of variants that are on clearance (P2.1).
 * authenticate.webhook verifies Shopify's HMAC signature and rejects anything else.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const order = payload as OrderPayload;

  const recorded = await recordOrderSales(shop, order);
  console.log(
    `Received ${topic} for ${shop}: order ${order.id}, ${recorded.length} cleared variant(s) sold` +
      recorded.map((r) => ` [${r.variantId} +${r.units} units, +${r.revenue}]`).join(""),
  );

  // Respond quickly; Shopify retries anything that isn't 2xx within 5 seconds.
  return new Response();
};
