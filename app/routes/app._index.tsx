import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { getShopInfo } from "../lib/clearanceHistory.server";
import { getCashRecovered, type SalesTotals } from "../lib/stats.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [cash, shop] = await Promise.all([getCashRecovered(session.shop), getShopInfo(admin.graphql)]);
  return { cash, currencyCode: shop.currencyCode };
};

function formatMoney(amount: string, currencyCode: string) {
  return new Intl.NumberFormat("en", { style: "currency", currency: currencyCode }).format(Number(amount));
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function Totals({ heading, totals, currencyCode }: { heading: string; totals: SalesTotals; currencyCode: string }) {
  return (
    <s-box padding="base" borderWidth="base" borderRadius="base">
      <s-stack direction="block" gap="small-200">
        <s-text color="subdued">{heading}</s-text>
        <s-heading>{formatMoney(totals.revenue, currencyCode)}</s-heading>
        <s-text>{`${plural(totals.units, "unit")} sold in ${plural(totals.orders, "order")}`}</s-text>
      </s-stack>
    </s-box>
  );
}

export default function Index() {
  const { cash, currencyCode } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Overview">
      <s-section heading="Cash recovered">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            Revenue from items sold while they were on clearance, after discounts, in your store currency.
          </s-paragraph>
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <Totals heading="Last 30 days" totals={cash.last30Days} currencyCode={currencyCode} />
            <Totals heading="All time" totals={cash.allTime} currencyCode={currencyCode} />
          </s-grid>
          <s-text color="subdued">
            {`${plural(cash.onClearance, "variant")} on clearance now.`}
          </s-text>
          <s-stack direction="inline" gap="base">
            <s-button href="/app/dead-stock">Find dead stock</s-button>
            <s-button href="/app/clearance" variant="tertiary">
              Clearance history
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
