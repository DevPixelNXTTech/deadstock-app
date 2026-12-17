import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { getShopInfo } from "../lib/clearanceHistory.server";
import { getCashRecovered, getScanTrend, type SalesTotals } from "../lib/stats.server";
import { TREND_DAYS, type TrendPoint } from "../lib/trend";
import { TrendChart } from "../components/TrendChart";
import { getBetaGrant } from "../lib/beta.server";
import { BETA_WARN_DAYS, PLANS, daysUntil, isBetaActive } from "../lib/plans";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [cash, shop, grant] = await Promise.all([
    getCashRecovered(session.shop),
    getShopInfo(admin.graphql),
    getBetaGrant(session.shop),
  ]);
  const trend = await getScanTrend(session.shop, shop.timeZone);
  // P10.2: remind beta merchants in the last two weeks (the Plans page explains the rest).
  const now = new Date();
  const betaEnding =
    isBetaActive(grant, now) && daysUntil(grant.endsAt, now) <= BETA_WARN_DAYS
      ? { plan: grant.plan, endsAt: grant.endsAt.toISOString(), daysLeft: daysUntil(grant.endsAt, now) }
      : null;
  return { cash, currencyCode: shop.currencyCode, trend, betaEnding };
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

const longDate = (date: string) =>
  new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" }).format(Date.parse(`${date}T00:00:00Z`));

function DeadStockTrend({ trend, currencyCode }: { trend: TrendPoint[]; currencyCode: string }) {
  const count = (n: number) => new Intl.NumberFormat("en").format(n);
  const money = (n: number) => new Intl.NumberFormat("en", { style: "currency", currency: currencyCode }).format(n);
  const compactMoney = (n: number) =>
    new Intl.NumberFormat("en", { style: "currency", currency: currencyCode, notation: "compact" }).format(n);

  if (trend.length < 2) {
    return (
      <s-section heading="Dead stock trend">
        <s-paragraph>
          {trend.length === 0
            ? "The trend appears after the daily scans have run on two days."
            : `First daily scan done (${longDate(trend[0].date)}: ${count(trend[0].deadCount)} dead variants, ${money(trend[0].tiedUpValue)} tied up). The trend appears after the next one.`}
        </s-paragraph>
      </s-section>
    );
  }

  const latest = trend[trend.length - 1];
  return (
    <s-section heading="Dead stock trend">
      <s-stack direction="block" gap="base">
        <s-text color="subdued">{`Daily scans, last ${TREND_DAYS} days. Each point is the last scan of that day.`}</s-text>
        {/* Plain CSS grid: two columns, one column on narrow screens. */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 16 }}>
          <div style={{ minWidth: 0 }}>
            <s-text color="subdued">Dead variants</s-text>
            <s-heading>{count(latest.deadCount)}</s-heading>
            <TrendChart
              label="Dead variants"
              points={trend.map((p) => ({ date: p.date, value: p.deadCount }))}
              format={count}
            />
          </div>
          <div style={{ minWidth: 0 }}>
            <s-text color="subdued">Value tied up (at retail)</s-text>
            <s-heading>{money(latest.tiedUpValue)}</s-heading>
            <TrendChart
              label="Value tied up"
              points={trend.map((p) => ({ date: p.date, value: p.tiedUpValue }))}
              format={money}
              axisFormat={compactMoney}
            />
          </div>
        </div>
        <details>
          <summary style={{ cursor: "pointer" }}>Show as table</summary>
          <s-table>
            <s-table-header-row>
              <s-table-header>Date</s-table-header>
              <s-table-header format="numeric">Dead variants</s-table-header>
              <s-table-header format="currency">Value tied up</s-table-header>
              <s-table-header format="numeric">Window</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {[...trend].reverse().map((p) => (
                <s-table-row key={p.date}>
                  <s-table-cell>{`${longDate(p.date)}${p.truncated ? " (partial scan)" : ""}`}</s-table-cell>
                  <s-table-cell>{count(p.deadCount)}</s-table-cell>
                  <s-table-cell>{money(p.tiedUpValue)}</s-table-cell>
                  <s-table-cell>{`${p.windowDays} days`}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </details>
      </s-stack>
    </s-section>
  );
}

export default function Index() {
  const { cash, currencyCode, trend, betaEnding } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Overview">
      {betaEnding && (
        <s-banner tone="warning" heading={`The beta ends in ${betaEnding.daysLeft} ${betaEnding.daysLeft === 1 ? "day" : "days"}`}>
          <s-stack direction="block" gap="small-200">
            <s-text>
              {`Your free ${PLANS[betaEnding.plan].name} access ends on ${longDate(betaEnding.endsAt.slice(0, 10))}. ` +
                "Nothing in your store changes then; prices on clearance still restore automatically."}
            </s-text>
            <s-link href="/app/plans">Choose a plan to keep paid features</s-link>
          </s-stack>
        </s-banner>
      )}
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
      <DeadStockTrend trend={trend} currencyCode={currencyCode} />
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
