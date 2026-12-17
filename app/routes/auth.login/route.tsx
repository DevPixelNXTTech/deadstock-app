import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";

import { login } from "../../shopify.server";
import { loginErrorMessage } from "./error.server";

/**
 * Template login form. Shopify's library still uses this route to start OAuth (`?shop=…`), but
 * App Store requirement 2.3.1 forbids asking merchants for a shop domain, so production shows
 * no form — only a pointer to the Shopify admin (P10.5).
 */
const formAllowed = () => process.env.NODE_ENV !== "production";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const errors = loginErrorMessage(await login(request));

  return { errors, showForm: formAllowed() };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  if (!formAllowed()) return { errors: {} as ReturnType<typeof loginErrorMessage> };
  const errors = loginErrorMessage(await login(request));

  return {
    errors,
  };
};

export default function Auth() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [shop, setShop] = useState("");
  const { errors } = actionData || loaderData;

  if (!loaderData.showForm) {
    return (
      <>
        <script src="https://cdn.shopify.com/shopifycloud/polaris.js" />
        <s-page>
          <s-section heading="Open the app from Shopify">
            <s-paragraph>
              Install the app from the Shopify App Store, then open it from Apps in your Shopify admin.
            </s-paragraph>
          </s-section>
        </s-page>
      </>
    );
  }

  return (
    <>
      <script src="https://cdn.shopify.com/shopifycloud/polaris.js" />
      <s-page>
        <Form method="post">
        <s-section heading="Log in">
          <s-text-field
            name="shop"
            label="Shop domain"
            details="example.myshopify.com"
            value={shop}
            onChange={(e) => setShop(e.currentTarget.value)}
            autocomplete="on"
            error={errors.shop}
          ></s-text-field>
          <s-button type="submit">Log in</s-button>
        </s-section>
        </Form>
      </s-page>
    </>
  );
}
