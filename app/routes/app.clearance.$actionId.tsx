import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { getAction, getShopInfo } from "../lib/clearanceHistory.server";
import { ACTION_STATUS, ITEM_STATUS, actionDisplayStatus, skipReasonText } from "../lib/clearance";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const { timeZone, currencyCode } = await getShopInfo(admin.graphql);
  const action = await getAction(session.shop, params.actionId ?? "", timeZone);
  if (!action) throw new Response("Clearance action not found", { status: 404 });
  return { action, shop: session.shop, currencyCode };
};

export default function ClearanceActionPage() {
  const { action, shop, currencyCode } = useLoaderData<typeof loader>();
  const price = (amount: string | null) =>
    amount == null ? "—" : new Intl.NumberFormat("en", { style: "currency", currency: currencyCode }).format(Number(amount));
  const storeHandle = shop.replace(".myshopify.com", "");
  const productUrl = (gid: string) =>
    `https://admin.shopify.com/store/${storeHandle}/products/${gid.split("/").pop()}`;
  const status = ACTION_STATUS[actionDisplayStatus(action.status, action.counts)] ?? {
    label: action.status,
    tone: "neutral" as const,
  };

  return (
    <s-page heading={`${action.discountPct}% clearance · ${action.createdAt}`}>
      <s-link slot="breadcrumb-actions" href="/app/clearance">
        Clearance history
      </s-link>

      <s-section heading="Summary">
        <s-stack direction="inline" gap="large" alignItems="center">
          <s-badge tone={status.tone}>{status.label}</s-badge>
          {Object.entries(action.counts).map(([key, n]) => (
            <s-text key={key}>{`${ITEM_STATUS[key]?.label ?? key}: ${n}`}</s-text>
          ))}
          <s-text>{action.source === "RULE" ? "Applied by rule" : "Applied manually"}</s-text>
          {action.revertedAt && <s-text>{`Reverted ${action.revertedAt}`}</s-text>}
        </s-stack>
      </s-section>

      <s-section heading="Variants" padding="none">
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Product</s-table-header>
            <s-table-header>Status</s-table-header>
            <s-table-header format="currency">Original price</s-table-header>
            <s-table-header format="currency">Original compare-at</s-table-header>
            <s-table-header format="currency">Clearance price</s-table-header>
            <s-table-header format="currency">Cost</s-table-header>
            <s-table-header format="numeric">Stock at apply</s-table-header>
            <s-table-header>Note</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {action.items.map((i) => {
              const s = ITEM_STATUS[i.status] ?? { label: i.status, tone: "neutral" as const };
              const changed = i.status !== "SKIPPED" && i.status !== "FAILED";
              return (
                <s-table-row key={i.id}>
                  <s-table-cell>
                    {i.productId ? (
                      <s-link href={productUrl(i.productId)} target="_blank">
                        {i.title}
                      </s-link>
                    ) : (
                      i.title
                    )}
                  </s-table-cell>
                  <s-table-cell>
                    <s-badge tone={s.tone}>{s.label}</s-badge>
                  </s-table-cell>
                  <s-table-cell>{price(i.originalPrice)}</s-table-cell>
                  <s-table-cell>{price(i.originalCompareAtPrice)}</s-table-cell>
                  <s-table-cell>{changed ? price(i.newPrice) : "—"}</s-table-cell>
                  <s-table-cell>{price(i.unitCost)}</s-table-cell>
                  <s-table-cell>{i.quantityAtApply}</s-table-cell>
                  <s-table-cell>
                    {i.restoredAt ? `Restored ${i.restoredAt}` : skipReasonText(i.skipReason)}
                  </s-table-cell>
                </s-table-row>
              );
            })}
          </s-table-body>
        </s-table>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
