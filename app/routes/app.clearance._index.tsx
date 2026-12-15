import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { getShopInfo, listActions } from "../lib/clearanceHistory.server";
import { ACTION_STATUS, CHANGED_STATUSES, actionDisplayStatus } from "../lib/clearance";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const page = Math.max(1, Math.floor(Number(url.searchParams.get("page")) || 1));

  const { timeZone } = await getShopInfo(admin.graphql);
  return listActions(session.shop, page, timeZone);
};

/** "3 changed · 2 skipped · 1 failed" for one action. */
function countsText(counts: Record<string, number>) {
  const changed = CHANGED_STATUSES.reduce((s, k) => s + (counts[k] ?? 0), 0);
  const parts = [`${changed} changed`];
  if (counts.SKIPPED) parts.push(`${counts.SKIPPED} skipped`);
  if (counts.FAILED) parts.push(`${counts.FAILED} failed`);
  if (counts.PENDING) parts.push(`${counts.PENDING} pending`);
  return parts.join(" · ");
}

export default function ClearanceHistoryPage() {
  const { rows, total, page, pageCount } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Clearance history">
      <s-section padding="none">
        {rows.length === 0 ? (
          <s-box padding="base">
            <s-stack direction="block" gap="base">
              <s-paragraph>No clearance actions yet.</s-paragraph>
              <s-button href="/app/dead-stock">Find dead stock</s-button>
            </s-stack>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Date</s-table-header>
              <s-table-header format="numeric">Discount</s-table-header>
              <s-table-header format="numeric">Variants</s-table-header>
              <s-table-header>Result</s-table-header>
              <s-table-header>Status</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {rows.map((a) => {
                const status = ACTION_STATUS[actionDisplayStatus(a.status, a.counts)] ?? {
                  label: a.status,
                  tone: "neutral" as const,
                };
                return (
                  <s-table-row key={a.id}>
                    <s-table-cell>
                      <s-stack direction="inline" gap="small-200" alignItems="center">
                        <s-link href={`/app/clearance/${a.id}`}>{a.createdAt}</s-link>
                        {a.source === "RULE" && <s-badge tone="info">Automatic</s-badge>}
                      </s-stack>
                    </s-table-cell>
                    <s-table-cell>{`${a.discountPct}%`}</s-table-cell>
                    <s-table-cell>{a.totalItems}</s-table-cell>
                    <s-table-cell>{countsText(a.counts)}</s-table-cell>
                    <s-table-cell>
                      <s-badge tone={status.tone}>{status.label}</s-badge>
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      {pageCount > 1 && (
        <s-stack direction="inline" gap="base" alignItems="center">
          <s-button href={`/app/clearance?page=${page - 1}`} disabled={page <= 1 || undefined}>
            Previous
          </s-button>
          <s-text>{`Page ${page} of ${pageCount} · ${total} actions`}</s-text>
          <s-button href={`/app/clearance?page=${page + 1}`} disabled={page >= pageCount || undefined}>
            Next
          </s-button>
        </s-stack>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
