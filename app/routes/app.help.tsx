import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { APP_NAME } from "../lib/brand";
import { DATA_RETENTION, privacyPolicyUrl, supportEmail } from "../lib/support.server";

/**
 * P7.3: Help page. Support contact, what to do before uninstalling (prices the
 * app lowered stay lowered after uninstall, because the app loses access), and
 * what happens to the store's data.
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const onClearance = await prisma.clearanceItem.count({
    where: { shop: session.shop, status: "ACTIVE" },
  });
  return {
    shop: session.shop,
    email: supportEmail(),
    privacyUrl: privacyPolicyUrl(),
    retention: DATA_RETENTION,
    onClearance,
  };
};

export default function Help() {
  const { shop, email, privacyUrl, retention, onClearance } = useLoaderData<typeof loader>();
  const variants = (n: number) => `${n} variant${n === 1 ? "" : "s"}`;

  return (
    <s-page heading="Help">
      <s-section heading="Contact support">
        <s-paragraph>
          {"Email "}
          <s-link href={`mailto:${email}?subject=${encodeURIComponent(`${APP_NAME} – ${shop}`)}`} target="_blank">
            {email}
          </s-link>
          {". Include your store address "}
          <s-text type="strong">{shop}</s-text>
          {" so we can find your account."}
        </s-paragraph>
      </s-section>

      <s-section heading="Before you uninstall">
        {onClearance > 0 ? (
          <s-banner tone="warning" heading={`${variants(onClearance)} still on clearance`}>
            <s-paragraph>
              {"Uninstalling does not restore their prices: once the app is removed it can no longer change your store. Revert them first in "}
              <s-link href="/app/clearance">Clearance history</s-link>.
            </s-paragraph>
          </s-banner>
        ) : (
          <s-paragraph>No prices are lowered by the app right now, so uninstalling leaves your prices as they are.</s-paragraph>
        )}
        <s-paragraph>
          Your plan is cancelled automatically by Shopify when you uninstall.
        </s-paragraph>
      </s-section>

      <s-section heading="Your data">
        <s-unordered-list>
          <s-list-item>The app never receives your customers&apos; names, emails or addresses.</s-list-item>
          <s-list-item>
            {`After you uninstall, your store's data is deleted ${retention.shopRedactHours} hours later, and within ${retention.purgeAfterDays} days at the latest. Reinstalling before then keeps your settings and history.`}
          </s-list-item>
          <s-list-item>
            <s-link href={privacyUrl} target="_blank">Privacy policy</s-link>
          </s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
