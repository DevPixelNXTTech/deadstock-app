import { useEffect } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { getAction, getShopInfo } from "../lib/clearanceHistory.server";
import { revertClearance } from "../lib/clearance.server";
import { ACTION_STATUS, ITEM_STATUS, actionDisplayStatus, skipReasonText } from "../lib/clearance";

const REVERT_MODAL_ID = "revert-action-modal";
/** Items that are still discounted by this action and can be reverted. */
const REVERTABLE = ["ACTIVE", "PENDING"];

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const { timeZone, currencyCode } = await getShopInfo(admin.graphql);
  const clearance = await getAction(session.shop, params.actionId ?? "", timeZone);
  if (!clearance) throw new Response("Clearance action not found", { status: 404 });
  return { clearance, shop: session.shop, currencyCode };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  if (form.get("intent") !== "revert") return { error: "Unknown request." };

  // No itemId → revert every live item in the action.
  const itemId = form.get("itemId");
  try {
    const result = await revertClearance(
      admin.graphql,
      session.shop,
      params.actionId ?? "",
      typeof itemId === "string" && itemId ? [itemId] : undefined,
    );
    if (!result) return { error: "Clearance action not found." };
    return { result };
  } catch (e) {
    // Items whose price wasn't restored stay live, so this can simply be retried.
    console.error("revertClearance failed", e);
    return { error: `Revert could not finish: ${e instanceof Error ? e.message : String(e)}. Nothing still on clearance was lost; try again.` };
  }
};

export default function ClearanceActionPage() {
  const { clearance, shop, currencyCode } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();

  const price = (amount: string | null) =>
    amount == null ? "—" : new Intl.NumberFormat("en", { style: "currency", currency: currencyCode }).format(Number(amount));
  const storeHandle = shop.replace(".myshopify.com", "");
  const productUrl = (gid: string) =>
    `https://admin.shopify.com/store/${storeHandle}/products/${gid.split("/").pop()}`;
  const status = ACTION_STATUS[actionDisplayStatus(clearance.status, clearance.counts)] ?? {
    label: clearance.status,
    tone: "neutral" as const,
  };

  const revertable = clearance.items.filter((i) => REVERTABLE.includes(i.status));
  const busy = fetcher.state !== "idle";
  /** Which item is being reverted right now ("" = the whole action). */
  const pendingItem = busy ? String(fetcher.formData?.get("itemId") ?? "") : null;
  const result = fetcher.data && "result" in fetcher.data ? fetcher.data.result : null;
  const error = fetcher.data && "error" in fetcher.data ? fetcher.data.error : null;

  useEffect(() => {
    if (result && result.reverted.length > 0) {
      shopify.toast.show(`Reverted ${result.reverted.length} variant${result.reverted.length === 1 ? "" : "s"}`);
    }
  }, [result, shopify]);

  const revert = (itemId?: string) =>
    fetcher.submit({ intent: "revert", itemId: itemId ?? "" }, { method: "POST" });

  const note = (i: (typeof clearance.items)[number]) => {
    if (i.status === "REVERTED" && i.restoredAt) return `Reverted ${i.restoredAt}`;
    if (i.status === "RESTORED_SOLD" && i.restoredAt) return `Sold; price restored ${i.restoredAt}`;
    return skipReasonText(i.skipReason);
  };

  return (
    <s-page heading={`${clearance.discountPct}% clearance · ${clearance.createdAt}`}>
      <s-link slot="breadcrumb-actions" href="/app/clearance">
        Clearance history
      </s-link>
      {revertable.length > 0 && (
        <s-button
          slot="primary-action"
          tone="critical"
          commandFor={REVERT_MODAL_ID}
          command="--show"
          disabled={busy || undefined}
          loading={pendingItem === "" || undefined}
        >
          {`Revert all (${revertable.length})`}
        </s-button>
      )}

      {error && (
        <s-banner tone="critical" heading="Revert failed">
          {error}
        </s-banner>
      )}

      {result && (
        <s-banner
          tone={result.failed.length ? "critical" : result.released.length ? "warning" : "success"}
          heading={`${result.reverted.length} reverted${result.released.length ? `, ${result.released.length} left as changed in Shopify` : ""}${result.failed.length ? `, ${result.failed.length} failed` : ""}`}
        >
          <s-stack direction="block" gap="small-200">
            {result.reverted.map((l) => (
              <s-text key={l.itemId}>{`✓ ${l.title}${l.reason ? ` (${l.reason})` : ""}`}</s-text>
            ))}
            {result.released.map((l) => (
              <s-text key={l.itemId}>{`Not changed: ${l.title}. Its price was edited in Shopify after clearance. ${l.reason ?? ""}`}</s-text>
            ))}
            {result.failed.map((l) => (
              <s-text key={l.itemId}>{`Failed: ${l.title}: ${l.reason ?? ""}. Still on clearance; try again.`}</s-text>
            ))}
          </s-stack>
        </s-banner>
      )}

      <s-section heading="Summary">
        <s-stack direction="inline" gap="large" alignItems="center">
          <s-badge tone={status.tone}>{status.label}</s-badge>
          {Object.entries(clearance.counts).map(([key, n]) => (
            <s-text key={key}>{`${ITEM_STATUS[key]?.label ?? key}: ${n}`}</s-text>
          ))}
          <s-text>{clearance.source === "RULE" ? "Applied by rule" : "Applied manually"}</s-text>
          {clearance.revertedAt && (
            <s-text>{`${clearance.status === "CLOSED" ? "Finished" : "Reverted"} ${clearance.revertedAt}`}</s-text>
          )}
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
            <s-table-header>Action</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {clearance.items.map((i) => {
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
                  <s-table-cell>{note(i)}</s-table-cell>
                  <s-table-cell>
                    {REVERTABLE.includes(i.status) ? (
                      <s-button
                        variant="secondary"
                        disabled={busy || undefined}
                        loading={pendingItem === i.id || undefined}
                        onClick={() => revert(i.id)}
                      >
                        Revert
                      </s-button>
                    ) : (
                      "—"
                    )}
                  </s-table-cell>
                </s-table-row>
              );
            })}
          </s-table-body>
        </s-table>
      </s-section>

      <s-modal id={REVERT_MODAL_ID} heading={`Revert ${revertable.length} variant${revertable.length === 1 ? "" : "s"}?`}>
        <s-stack direction="block" gap="base">
          <s-paragraph>These go back to their exact price and compare-at from before the clearance:</s-paragraph>
          <s-stack direction="block" gap="small-200">
            {revertable.map((i) => (
              <s-text key={i.id}>
                {`${i.title}: ${price(i.newPrice)} → ${price(i.originalPrice)}, compare-at ${price(i.originalCompareAtPrice)}`}
              </s-text>
            ))}
          </s-stack>
          <s-paragraph>
            If a price was edited in Shopify since the clearance, that variant is left as it is so your change isn&apos;t overwritten.
          </s-paragraph>
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          tone="critical"
          commandFor={REVERT_MODAL_ID}
          command="--hide"
          onClick={() => revert()}
        >
          Revert all
        </s-button>
        <s-button slot="secondary-actions" commandFor={REVERT_MODAL_ID} command="--hide">
          Cancel
        </s-button>
      </s-modal>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
