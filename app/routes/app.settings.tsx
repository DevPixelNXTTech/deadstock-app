import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { SaveBar, useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { MAX_DISCOUNT_PCT, MIN_DISCOUNT_PCT } from "../lib/clearance";
import {
  ALLOWED_WINDOWS,
  MAX_EXCLUDED_COLLECTIONS,
  MAX_MARGIN_PCT,
  MAX_RESTORE_AFTER,
  MIN_MARGIN_PCT,
  MIN_RESTORE_AFTER,
  validateSettings,
  type SettingsErrors,
} from "../lib/settings";
import {
  getCollections,
  getSettingsValues,
  saveShopSettings,
  type CollectionRef,
} from "../lib/settings.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const settings = await getSettingsValues(session.shop);
  const collections = await getCollections(admin.graphql, settings.excludedCollections);
  return { settings, collections };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const result = validateSettings(await request.formData());
  if (result.errors) return { ok: false as const, errors: result.errors };
  await saveShopSettings(session.shop, result.values);
  return { ok: true as const, errors: null, savedAt: Date.now() };
};

const SAVE_BAR_ID = "settings-save-bar";

export default function Settings() {
  const { settings, collections: savedCollections } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const formRef = useRef<HTMLFormElement>(null);
  const [collections, setCollections] = useState<CollectionRef[]>(savedCollections);
  const errors: SettingsErrors = fetcher.data?.errors ?? {};
  const saving = fetcher.state !== "idle";

  // "Unsaved changes" without syncing state in effects: count edits, remember
  // which edit was submitted, and compare. Edits made while saving stay unsaved.
  const [editCount, setEditCount] = useState(0);
  const [submittedAt, setSubmittedAt] = useState(0);
  const [discardedAt, setDiscardedAt] = useState(0);
  const savedUpTo = !saving && fetcher.data?.ok ? submittedAt : 0;
  const dirty = editCount > Math.max(savedUpTo, discardedAt);

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if (fetcher.data.ok) shopify.toast.show("Settings saved");
    else shopify.toast.show("Check the highlighted fields", { isError: true });
  }, [fetcher.state, fetcher.data, shopify]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmittedAt(editCount);
    fetcher.submit(new FormData(event.currentTarget), { method: "post" });
  };

  // Any edit in the form shows the save bar. Polaris fields fire native
  // input/change events, which React 18 doesn't pass to onChange on custom elements.
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const onEdit = () => setEditCount((n) => n + 1);
    form.addEventListener("input", onEdit, true);
    form.addEventListener("change", onEdit, true);
    return () => {
      form.removeEventListener("input", onEdit, true);
      form.removeEventListener("change", onEdit, true);
    };
  }, []);

  // Back to the last saved values (field defaults follow the loader data).
  const discard = () => {
    formRef.current?.reset();
    setCollections(savedCollections);
    setDiscardedAt(editCount);
  };

  const collectionsChanged = (next: CollectionRef[]) => {
    setCollections(next);
    setEditCount((n) => n + 1);
  };

  const pickCollections = async () => {
    const picked = await shopify.resourcePicker({
      type: "collection",
      multiple: MAX_EXCLUDED_COLLECTIONS,
      selectionIds: collections.map((c) => ({ id: c.id })),
    });
    if (picked) collectionsChanged(picked.map((c) => ({ id: c.id, title: c.title })));
  };

  return (
    <s-page heading="Settings">
      <SaveBar id={SAVE_BAR_ID} open={dirty}>
        <button variant="primary" onClick={() => formRef.current?.requestSubmit()} {...(saving ? { loading: "" } : {})} />
        <button onClick={discard} disabled={saving} />
      </SaveBar>
      <form ref={formRef} onSubmit={submit}>
        <input type="hidden" name="excludedCollections" readOnly value={JSON.stringify(collections.map((c) => c.id))} />

        <s-section heading="Detection">
          <s-stack direction="block" gap="base">
            <s-select
              label="Dead after (no sales for)"
              name="windowDays"
              value={String(settings.windowDays)}
              details="Default window on the Dead stock page. Up to 60 days for now (Shopify order history limit)."
              error={errors.windowDays}
            >
              {ALLOWED_WINDOWS.map((d) => (
                <s-option key={d} value={String(d)} defaultSelected={d === settings.windowDays || undefined}>
                  {`${d} days`}
                </s-option>
              ))}
            </s-select>
            <s-text-field
              label="Excluded tags"
              name="excludedTags"
              defaultValue={settings.excludedTags.join(", ")}
              value={settings.excludedTags.join(", ")}
              details="Products with any of these tags are never flagged. Separate tags with commas."
              error={errors.excludedTags}
            />
            <s-stack direction="block" gap="small-200">
              <s-text>Excluded collections</s-text>
              {collections.length === 0 ? (
                <s-text color="subdued">None</s-text>
              ) : (
                <s-stack direction="block" gap="small-300">
                  {collections.map((c) => (
                    <s-stack key={c.id} direction="inline" gap="small-200" alignItems="center">
                      <s-text>{c.title}</s-text>
                      <s-button
                        variant="tertiary"
                        accessibilityLabel={`Remove ${c.title}`}
                        onClick={() => collectionsChanged(collections.filter((x) => x.id !== c.id))}
                      >
                        Remove
                      </s-button>
                    </s-stack>
                  ))}
                </s-stack>
              )}
              {errors.excludedCollections && <s-text tone="critical">{errors.excludedCollections}</s-text>}
              <s-stack direction="inline">
                <s-button onClick={pickCollections}>Choose collections</s-button>
              </s-stack>
              <s-text color="subdued">Products in these collections are never flagged.</s-text>
            </s-stack>
          </s-stack>
        </s-section>

        <s-section heading="Clearance">
          <s-stack direction="block" gap="base">
            <s-number-field
              label="Default discount"
              name="defaultDiscountPct"
              defaultValue={String(settings.defaultDiscountPct)}
              value={String(settings.defaultDiscountPct)}
              min={MIN_DISCOUNT_PCT}
              max={MAX_DISCOUNT_PCT}
              step={1}
              suffix="%"
              details="Pre-selected on the Dead stock page. You still confirm every clearance."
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
              details="A clearance never sets a price below cost plus this margin. 0 = never below cost."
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
              details="When a cleared variant sells this many units, its original price is put back automatically."
              error={errors.restoreAfterSales}
            />
          </s-stack>
        </s-section>

        <s-section heading="Weekly email">
          <s-stack direction="block" gap="base">
            <s-checkbox
              label="Send a weekly summary"
              name="digestEnabled"
              defaultChecked={settings.digestEnabled || undefined}
              checked={settings.digestEnabled || undefined}
              details="New dead stock, value tied up, and cash recovered."
            />
            <s-email-field
              label="Send to"
              name="digestEmail"
              defaultValue={settings.digestEmail ?? ""}
              value={settings.digestEmail ?? ""}
              placeholder="Store owner's email"
              details="Leave empty to use the store owner's email."
              error={errors.digestEmail}
            />
          </s-stack>
        </s-section>

      </form>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
