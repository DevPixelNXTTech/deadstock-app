import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { findDeadStock } from "../lib/deadStock.server";

// read_orders only gives access to the last 60 days of orders.
const ALLOWED_WINDOWS = [30, 45, 60];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const requested = Number(url.searchParams.get("days"));
  const windowDays = ALLOWED_WINDOWS.includes(requested) ? requested : 60;

  // Useful on a fresh dev store, where every product is newer than the window.
  const includeNew = url.searchParams.get("includeNew") === "1";
  const report = await findDeadStock(admin.graphql, windowDays, includeNew);
  const shop = session.shop;
  return { report, shop, includeNew };
};

function money(value: number, currency: string) {
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(value);
}

export default function DeadStockPage() {
  const { report, shop, includeNew } = useLoaderData<typeof loader>();
  const storeHandle = shop.replace(".myshopify.com", "");
  const productUrl = (gid: string) =>
    `https://admin.shopify.com/store/${storeHandle}/products/${gid.split("/").pop()}`;

  return (
    <s-page heading="Dead stock">
      <s-section heading="Summary">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            Products in stock with <s-text type="strong">no sales in the last {report.windowDays} days</s-text>.
            {includeNew ? " Including products created within that window." : " Products created within that window are skipped."}
          </s-paragraph>
          <s-stack direction="inline" gap="base">
            {ALLOWED_WINDOWS.map((d) => (
              <s-button key={d} href={`/app/dead-stock?days=${d}${includeNew ? "&includeNew=1" : ""}`} variant={d === report.windowDays ? "primary" : "secondary"}>
                {`${d} days`}
              </s-button>
            ))}
            <s-button
              variant="tertiary"
              href={`/app/dead-stock?days=${report.windowDays}${includeNew ? "" : "&includeNew=1"}`}
            >
              {includeNew ? "Skip new products" : "Include new products (for testing)"}
            </s-button>
          </s-stack>
          <s-stack direction="inline" gap="large">
            <s-text>Dead variants: <s-text type="strong">{report.deadVariants.length}</s-text></s-text>
            <s-text>Value tied up (at retail): <s-text type="strong">{money(report.totalTiedUpValue, report.currencyCode)}</s-text></s-text>
            <s-text>Variants in stock checked: {report.variantsInStock}</s-text>
            <s-text>Orders scanned: {report.ordersScanned}</s-text>
          </s-stack>
          {report.truncated && (
            <s-banner tone="warning" heading="Partial scan">
              This store has more orders or products than a single page load can scan. Results may be incomplete.
            </s-banner>
          )}
        </s-stack>
      </s-section>

      <s-section heading="Dead stock, highest value first" padding="none">
        {report.deadVariants.length === 0 ? (
          <s-box padding="base">
            <s-paragraph>No dead stock found for this window.</s-paragraph>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Product</s-table-header>
              <s-table-header>Variant</s-table-header>
              <s-table-header>SKU</s-table-header>
              <s-table-header format="numeric">In stock</s-table-header>
              <s-table-header format="currency">Price</s-table-header>
              <s-table-header format="currency">Cost</s-table-header>
              <s-table-header format="currency">Value tied up</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {report.deadVariants.map((v) => (
                <s-table-row key={v.variantId}>
                  <s-table-cell>
                    <s-link href={productUrl(v.productId)} target="_blank">{v.productTitle}</s-link>
                  </s-table-cell>
                  <s-table-cell>{v.variantTitle === "Default Title" ? "-" : v.variantTitle}</s-table-cell>
                  <s-table-cell>{v.sku || "-"}</s-table-cell>
                  <s-table-cell>{v.quantity}</s-table-cell>
                  <s-table-cell>{money(v.price, report.currencyCode)}</s-table-cell>
                  <s-table-cell>{v.unitCost == null ? "—" : money(v.unitCost, report.currencyCode)}</s-table-cell>
                  <s-table-cell>
                    <s-badge tone="critical">{money(v.tiedUpValue, report.currencyCode)}</s-badge>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
