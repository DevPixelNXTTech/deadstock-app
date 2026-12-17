import { useEffect } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { syncPlan, waitForChargeStatus } from "../lib/billing.server";
import { getBetaGrant } from "../lib/beta.server";
import {
  BETA_WARN_DAYS,
  PLAN_IDS,
  PLANS,
  daysUntil,
  isBetaActive,
  TRIAL_DAYS,
  formatVariantLimit,
  isPaidPlan,
  planRank,
  trialDaysLeft,
  type PlanId,
} from "../lib/plans";

const CANCEL_MODAL_ID = "cancel-plan-modal";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  // Shopify adds charge_id when the merchant comes back from the approval page.
  // Read that charge's status first: an approved one turns ACTIVE a moment later.
  const chargeId = new URL(request.url).searchParams.get("charge_id");
  const chargeStatus = chargeId ? await waitForChargeStatus(admin.graphql, chargeId) : null;
  const [state, grant] = await Promise.all([syncPlan(admin.graphql, session.shop), getBetaGrant(session.shop)]);
  // P10.2: the beta plan while it runs (days computed here, not in render).
  const now = new Date();
  const beta = isBetaActive(grant, now)
    ? { plan: grant.plan, endsAt: grant.endsAt.toISOString(), daysLeft: daysUntil(grant.endsAt, now) }
    : null;
  // Banner for the charge in the URL. It stays in the URL after later actions, so a charge
  // that has since been cancelled or expired gets no banner.
  const returned =
    chargeStatus === "ACTIVE" || chargeStatus === "DECLINED"
      ? chargeStatus
      : chargeStatus === "PENDING" || chargeStatus === "ACCEPTED"
        ? "PENDING"
        : null;
  return {
    plan: state.plan,
    status: state.status,
    test: state.test,
    isDevStore: state.isDevStore,
    trialEndsAt: state.trialEndsAt?.toISOString() ?? null,
    currentPeriodEnd: state.currentPeriodEnd?.toISOString() ?? null,
    trialLeft: trialDaysLeft(state.firstPaidAt),
    returned,
    beta,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, billing, session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = form.get("intent");
  // Fresh from Shopify: never act on a stale cached plan.
  const state = await syncPlan(admin.graphql, session.shop);

  if (intent === "subscribe") {
    const target = String(form.get("plan") ?? "");
    if (!isPaidPlan(target)) return { error: "Unknown plan." };
    if (target === state.plan) return { error: `You're already on ${PLANS[target].name}.` };
    const storeHandle = session.shop.replace(".myshopify.com", "");
    try {
      // Throws a redirect to Shopify's approval page; Shopify sends the merchant back to returnUrl.
      await billing.request({
        plan: PLANS[target].name,
        isTest: state.isDevStore,
        trialDays: trialDaysLeft(state.firstPaidAt),
        // eslint-disable-next-line no-undef
        returnUrl: `https://admin.shopify.com/store/${storeHandle}/apps/${process.env.SHOPIFY_API_KEY}/app/plans`,
      });
    } catch (e) {
      if (e instanceof Response) throw e; // the redirect
      const details = (e as { errorData?: unknown }).errorData;
      console.error("billing.request failed", e instanceof Error ? e.message : e, JSON.stringify(details));
      return { error: "Shopify couldn't start the subscription. Please try again, or contact support." };
    }
  }

  if (intent === "cancel") {
    if (!state.subscriptionId) return { error: "You're already on Free." };
    await billing.cancel({ subscriptionId: state.subscriptionId, isTest: state.test, prorate: true });
    await syncPlan(admin.graphql, session.shop);
    return { cancelled: true };
  }

  return { error: "Unknown action." };
};

/** "Dec 30, 2026"; UTC so server and browser render the same text. */
const shortDate = (iso: string) =>
  new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(
    new Date(iso),
  );

export default function PlansPage() {
  const { plan, isDevStore, test, trialEndsAt, currentPeriodEnd, trialLeft, returned, beta } =
    useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const busy = fetcher.state !== "idle";
  // The plan being requested, while the request is in flight.
  const pending = busy ? fetcher.formData?.get("plan") : null;
  const inTrial = trialEndsAt != null && new Date(trialEndsAt) > new Date();

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if ("cancelled" in fetcher.data) shopify.toast.show("You're on the Free plan now");
    if ("error" in fetcher.data && fetcher.data.error) shopify.toast.show(fetcher.data.error, { isError: true });
  }, [fetcher.state, fetcher.data, shopify]);

  const subscribe = (id: PlanId) => {
    fetcher.submit({ intent: "subscribe", plan: id }, { method: "POST" });
  };

  const buttonLabel = (id: PlanId) => {
    if (id === "FREE") return "Switch to Free";
    const verb = planRank(id) > planRank(plan) ? "Upgrade" : "Switch";
    if (plan === "FREE" && trialLeft === TRIAL_DAYS) return `Start ${TRIAL_DAYS}-day free trial`;
    return `${verb} to ${PLANS[id].name}`;
  };

  return (
    <s-page heading="Plans">
      {returned === "ACTIVE" && plan !== "FREE" && (
        <s-banner tone="success" heading={`You're on ${PLANS[plan].name}`}>
          Thanks! Your plan is active{inTrial && trialEndsAt ? `; the free trial runs until ${shortDate(trialEndsAt)}` : ""}.
        </s-banner>
      )}
      {returned === "DECLINED" && (
        <s-banner tone="warning" heading="Plan not changed">
          {`The charge wasn't approved, so you're still on ${PLANS[plan].name}.`}
        </s-banner>
      )}
      {returned === "PENDING" && (
        <s-banner tone="info" heading="Confirming your plan">
          Shopify is still confirming the new plan. Refresh this page in a minute.
        </s-banner>
      )}

      {beta && (
        <s-banner
          tone={beta.daysLeft <= BETA_WARN_DAYS ? "warning" : "info"}
          heading={`Beta: ${PLANS[beta.plan].name} is free until ${shortDate(beta.endsAt)}`}
        >
          {`Thanks for testing! Every ${PLANS[beta.plan].name} feature is on, at no charge, until ${shortDate(beta.endsAt)} ` +
            `(${beta.daysLeft} ${beta.daysLeft === 1 ? "day" : "days"} left). You don't need a paid plan during the beta. ` +
            `Afterwards you're on ${PLANS[plan].name}` +
            (plan === "FREE" ? "; to keep paid features, choose a plan before the beta ends. " : ". ") +
            "Paid plans are billed from the day you choose them."}
        </s-banner>
      )}

      <s-section heading="Your plan">
        <s-stack direction="block" gap="small-200">
          <s-text type="strong">{`${PLANS[plan].name} · ${formatVariantLimit(PLANS[plan].variantLimit)}`}</s-text>
          {plan !== "FREE" && inTrial && trialEndsAt && (
            <s-text>{`Free trial until ${shortDate(trialEndsAt)}. You won't be charged if you switch to Free before then.`}</s-text>
          )}
          {plan !== "FREE" && !inTrial && currentPeriodEnd && (
            <s-text color="subdued">{`Renews on ${shortDate(currentPeriodEnd)}.`}</s-text>
          )}
          {plan === "FREE" && trialLeft > 0 && (
            <s-text color="subdued">{`Paid plans start with a ${trialLeft}-day free trial.`}</s-text>
          )}
          {plan === "FREE" && trialLeft === 0 && (
            <s-text color="subdued">You&apos;ve used your free trial, so paid plans are billed from the first day.</s-text>
          )}
          {(isDevStore || test) && (
            <s-text color="subdued">Development store: charges are test charges, nothing is billed.</s-text>
          )}
          <s-text color="subdued">
            Charges are billed by Shopify every 30 days, in USD, on your Shopify invoice. Switching plans takes effect
            right away; Shopify credits the unused part of the old plan.
          </s-text>
        </s-stack>
      </s-section>

      <s-section heading="Choose a plan">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
          {PLAN_IDS.map((id) => {
            const p = PLANS[id];
            const current = id === plan;
            return (
              <s-box key={id} padding="base" border="base" borderRadius="base">
                <s-stack direction="block" gap="base">
                  <s-stack direction="inline" gap="small-200" alignItems="center">
                    <s-heading>{p.name}</s-heading>
                    {current && <s-badge tone="success">Current</s-badge>}
                    {beta?.plan === id && !current && <s-badge tone="info">Free in beta</s-badge>}
                  </s-stack>
                  <s-text type="strong">{p.price === 0 ? "Free" : `$${p.price} / 30 days`}</s-text>
                  <s-text color="subdued">{formatVariantLimit(p.variantLimit)}</s-text>
                  <s-unordered-list>
                    {p.features.map((f) => (
                      <s-list-item key={f}>{f}</s-list-item>
                    ))}
                  </s-unordered-list>
                  {current ? (
                    <s-button disabled>Current plan</s-button>
                  ) : id === "FREE" ? (
                    <s-button commandFor={CANCEL_MODAL_ID} command="--show" disabled={busy || undefined}>
                      {buttonLabel(id)}
                    </s-button>
                  ) : (
                    <s-button
                      variant={planRank(id) > planRank(plan) ? "primary" : "secondary"}
                      onClick={() => subscribe(id)}
                      disabled={busy || undefined}
                      loading={pending === id || undefined}
                    >
                      {buttonLabel(id)}
                    </s-button>
                  )}
                </s-stack>
              </s-box>
            );
          })}
        </div>
      </s-section>

      <s-modal id={CANCEL_MODAL_ID} heading="Switch to Free?">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            {`Your ${PLANS[plan].name} subscription is cancelled right away and Shopify credits the unused days. `}
            Paid features stop working, but nothing in your store changes: prices on clearance stay as they are and
            still restore automatically.
          </s-paragraph>
          {trialLeft > 0 && trialLeft < TRIAL_DAYS && (
            <s-paragraph>{`If you come back to a paid plan, the remaining ${trialLeft} trial days still apply.`}</s-paragraph>
          )}
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          tone="critical"
          commandFor={CANCEL_MODAL_ID}
          command="--hide"
          onClick={() => {
            fetcher.submit({ intent: "cancel" }, { method: "POST" });
          }}
        >
          Switch to Free
        </s-button>
        <s-button slot="secondary-actions" commandFor={CANCEL_MODAL_ID} command="--hide">
          Keep {PLANS[plan].name}
        </s-button>
      </s-modal>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
