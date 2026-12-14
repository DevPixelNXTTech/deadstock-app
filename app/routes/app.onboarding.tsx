import { useEffect, type FormEvent } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { MAX_DISCOUNT_PCT, MIN_DISCOUNT_PCT } from "../lib/clearance";
import {
  ALLOWED_WINDOWS,
  MAX_MARGIN_PCT,
  MAX_RESTORE_AFTER,
  MIN_MARGIN_PCT,
  MIN_RESTORE_AFTER,
  validateSettings,
  type SettingsErrors,
} from "../lib/settings";
import { completeOnboarding, getShopSettings, getSettingsValues } from "../lib/settings.server";

/**
 * First run (P3.4): explain what the app does, pick starting settings, and get
 * the merchant's explicit approval. Until this is done every page redirects
 * here (app.tsx) and applying a clearance is refused (app.dead-stock.tsx).
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, redirect } = await authenticate.admin(request);
  if ((await getShopSettings(session.shop)).onboardingDone) throw redirect("/app");
  return { settings: await getSettingsValues(session.shop) };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, redirect } = await authenticate.admin(request);
  const form = await request.formData();
  const result = validateSettings(form);
  const errors: SettingsErrors & { approve?: string } = { ...(result.errors ?? {}) };
  if (form.get("approve") == null) errors.approve = "Tick this box to continue";
  if (result.errors || errors.approve) return { errors };

  await completeOnboarding(session.shop, result.values);
  throw redirect("/app/dead-stock");
};

export default function Onboarding() {
  const { settings } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const errors = fetcher.data?.errors ?? {};
  const saving = fetcher.state !== "idle";

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.errors) {
      shopify.toast.show("Check the highlighted fields", { isError: true });
    }
  }, [fetcher.state, fetcher.data, shopify]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    fetcher.submit(new FormData(event.currentTarget), { method: "post" });
  };

  return (
    <s-page heading="Set up clearance">
      <form onSubmit={submit}>
        {/* Settings not asked for here keep their current values (change them later in Settings). */}
        <input type="hidden" name="excludedTags" value={settings.excludedTags.join(", ")} readOnly />
        <input type="hidden" name="excludedCollections" value={JSON.stringify(settings.excludedCollections)} readOnly />
        <input type="hidden" name="digestEmail" value={settings.digestEmail ?? ""} readOnly />
        {settings.digestEnabled && <input type="hidden" name="digestEnabled" value="on" readOnly />}

        <s-section heading="How it works">
          <s-ordered-list>
            <s-list-item>
              We find dead stock: products in stock that haven&apos;t sold for the number of days you choose.
            </s-list-item>
            <s-list-item>
              You pick what to clear and confirm every clearance. Nothing is discounted without your confirmation.
            </s-list-item>
            <s-list-item>
              The price is lowered and the original shows as the compare-at (strike-through) price. Original prices
              are saved, so you can revert any time.
            </s-list-item>
            <s-list-item>
              When a cleared item sells, its original price comes back automatically.
            </s-list-item>
            <s-list-item>
              Prices never go below cost, or below cost plus your minimum margin. Variants without a cost are
              skipped.
            </s-list-item>
          </s-ordered-list>
        </s-section>

        <s-section heading="Starting settings">
          <s-stack direction="block" gap="base">
            <s-paragraph>You can change these any time in Settings.</s-paragraph>
            <s-select
              label="Dead after (no sales for)"
              name="windowDays"
              value={String(settings.windowDays)}
              error={errors.windowDays}
            >
              {ALLOWED_WINDOWS.map((d) => (
                <s-option key={d} value={String(d)} defaultSelected={d === settings.windowDays || undefined}>
                  {`${d} days`}
                </s-option>
              ))}
            </s-select>
            <s-number-field
              label="Default discount"
              name="defaultDiscountPct"
              defaultValue={String(settings.defaultDiscountPct)}
              value={String(settings.defaultDiscountPct)}
              min={MIN_DISCOUNT_PCT}
              max={MAX_DISCOUNT_PCT}
              step={1}
              suffix="%"
              error={errors.defaultDiscountPct}
            />
            <s-number-field
              label="Minimum margin over cost"
              name="minMarginPct"
              defaultValue={String(settings.minMarginPct)}
              value={String(settings.minMarginPct)}
              min={MIN_MARGIN_PCT}
              max={MAX_MARGIN_PCT}
              step={1}
              suffix="%"
              details="0 = never below cost."
              error={errors.minMarginPct}
            />
            <s-number-field
              label="Restore the price after"
              name="restoreAfterSales"
              defaultValue={String(settings.restoreAfterSales)}
              value={String(settings.restoreAfterSales)}
              min={MIN_RESTORE_AFTER}
              max={MAX_RESTORE_AFTER}
              step={1}
              suffix="units sold"
              error={errors.restoreAfterSales}
            />
          </s-stack>
        </s-section>

        <s-section heading="Your approval">
          <s-stack direction="block" gap="base">
            <s-checkbox
              name="approve"
              label="I approve price changes"
              details="The app may lower the prices of variants I select, only after I confirm each clearance, and put the original prices back when they sell or when I revert."
              error={errors.approve}
            />
            <s-stack direction="inline">
              <s-button type="submit" variant="primary" {...(saving ? { loading: true } : {})}>
                Finish setup
              </s-button>
            </s-stack>
          </s-stack>
        </s-section>
      </form>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
