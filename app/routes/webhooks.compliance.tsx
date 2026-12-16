import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import {
  deleteShopData,
  handleCustomerDataRequest,
  handleCustomerRedact,
  orderIdsFrom,
} from "../lib/compliance.server";

/**
 * P7.1: the three mandatory privacy webhooks, one route.
 * authenticate.webhook checks Shopify's HMAC signature and answers 401 to
 * anything forged, which the App Store review tests for.
 * Logs never include customer IDs, emails or order IDs, only counts.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const body = (payload ?? {}) as Record<string, unknown>;

  switch (topic) {
    case "CUSTOMERS_DATA_REQUEST": {
      const orders = orderIdsFrom(body.orders_requested);
      const { rowsFound } = await handleCustomerDataRequest(shop, orders);
      console.log(`${topic} for ${shop}: ${orders.length} orders, ${rowsFound} clearance sale rows`);
      break;
    }
    case "CUSTOMERS_REDACT": {
      const orders = orderIdsFrom(body.orders_to_redact);
      const { rowsFound } = await handleCustomerRedact(shop, orders);
      console.log(`${topic} for ${shop}: ${orders.length} orders, ${rowsFound} rows redacted`);
      break;
    }
    case "SHOP_REDACT": {
      const { rowsFound } = await deleteShopData(shop);
      console.log(`${topic} for ${shop}: ${rowsFound} rows deleted`);
      break;
    }
    default:
      console.warn(`Unexpected compliance topic ${topic} for ${shop}`);
  }

  return new Response();
};
