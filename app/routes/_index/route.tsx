import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { redirect, Form, useLoaderData } from "react-router";

import { login } from "../../shopify.server";
import { APP_NAME } from "../../lib/brand";
import { supportEmail } from "../../lib/support.server";

import styles from "./styles.module.css";

/**
 * Public page at the app URL (P10.5; replaces the template placeholder). Merchants never need
 * it: the app opens inside the Shopify admin. App Store requirement 2.3.1 forbids asking for a
 * shop domain, so the template's "Log in" form is shown only outside production (local testing).
 */
export const meta: MetaFunction = () => [{ title: APP_NAME }];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);

  if (url.searchParams.get("shop")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }

  return {
    showForm: Boolean(login) && process.env.NODE_ENV !== "production",
    email: supportEmail(),
  };
};

export default function App() {
  const { showForm, email } = useLoaderData<typeof loader>();

  return (
    <div className={styles.index}>
      <div className={styles.content}>
        <h1 className={styles.heading}>{APP_NAME}</h1>
        <p className={styles.text}>
          Find the stock that isn&rsquo;t selling, clear it with markdowns you
          approve, and get full prices back once it sells.
        </p>
        <p>
          This is a Shopify app. Install it from the Shopify App Store, then
          open it from <strong>Apps</strong> in your Shopify admin.
        </p>
        {showForm && (
          <Form className={styles.form} method="post" action="/auth/login">
            <label className={styles.label}>
              <span>Shop domain (development only)</span>
              <input className={styles.input} type="text" name="shop" />
              <span>e.g: my-shop-domain.myshopify.com</span>
            </label>
            <button className={styles.button} type="submit">
              Log in
            </button>
          </Form>
        )}
        <ul className={styles.list}>
          <li>
            <strong>Finds dead and slow stock</strong>. Variants with stock and
            no sales in your chosen window, ranked by the value tied up in them.
          </li>
          <li>
            <strong>Clears it on your terms</strong>. Markdowns only when you
            approve them, never below your cost, and every change can be
            undone in one click.
          </li>
          <li>
            <strong>Shows what came back</strong>. Prices restore automatically
            once an item sells, and the app reports the cash recovered.
          </li>
        </ul>
        <p className={styles.footer}>
          <a href="/privacy">Privacy policy</a> · Support:{" "}
          <a href={`mailto:${email}`}>{email}</a>
        </p>
      </div>
    </div>
  );
}
