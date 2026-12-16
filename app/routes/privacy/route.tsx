import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";

import { APP_NAME } from "../../lib/brand";
import { DATA_RETENTION, supportEmail } from "../../lib/support.server";

import styles from "./styles.module.css";

/**
 * P7.3: public privacy policy at /privacy (no login; linked from the App Store
 * listing and the in-app Help page). Retention numbers come from the code
 * (support.server.ts), so the policy says what the app actually does.
 * Change LAST_UPDATED whenever the text changes.
 */
const LAST_UPDATED = "16 December 2026";

export const meta: MetaFunction = () => [{ title: `Privacy policy – ${APP_NAME}` }];

export const loader = async () => ({
  email: supportEmail(),
  retention: DATA_RETENTION,
});

export default function Privacy() {
  const { email, retention } = useLoaderData<typeof loader>();
  const mail = <a href={`mailto:${email}`}>{email}</a>;

  return (
    <main className={styles.page}>
      <article className={styles.doc}>
        <h1>Privacy policy</h1>
        <p className={styles.updated}>
          {APP_NAME} · Last updated {LAST_UPDATED}
        </p>

        <p>
          {APP_NAME} (&ldquo;the app&rdquo;, &ldquo;we&rdquo;) is a Shopify app
          that finds slow-moving and unsold stock in a Shopify store and helps
          the merchant clear it with reversible markdowns. This policy explains
          what data the app accesses when a merchant installs it, what we keep,
          and how it is deleted. Questions: {mail}.
        </p>

        <h2>What the app accesses</h2>
        <p>With the permissions the merchant approves at install, the app reads and uses:</p>
        <ul>
          <li>
            <strong>Products and variants</strong>: titles, prices, compare-at
            prices, unit costs, tags, collections and status. The app changes
            prices and compare-at prices only for clearances the merchant
            approves, and restores them.
          </li>
          <li>
            <strong>Inventory and locations</strong>: stock quantities and
            location names.
          </li>
          <li>
            <strong>Orders</strong>: only the order ID, date, test flag,
            currency and line items (which variants sold, how many, at what
            price), to detect what has stopped selling and to count sales of
            cleared items.
          </li>
          <li>
            <strong>Store details</strong>: store name, currency, time zone,
            plan type and the store contact email (used only as the default
            address for the weekly summary).
          </li>
        </ul>

        <h2>What the app does not collect</h2>
        <ul>
          <li>
            No customer names, email addresses, phone numbers or addresses.
            Order data reaches us with those fields removed.
          </li>
          <li>No payment details. Billing for the app is handled by Shopify.</li>
          <li>No details of store staff accounts.</li>
          <li>No tracking or advertising cookies, and no analytics on shoppers.</li>
        </ul>

        <h2>What we store</h2>
        <ul>
          <li>The store&rsquo;s domain and the access token Shopify issues to the app.</li>
          <li>The merchant&rsquo;s settings, including the email address entered for the weekly summary.</li>
          <li>
            Clearance history: which variants were marked down, their original
            and new prices and unit cost, and when prices were restored.
          </li>
          <li>
            Sales of cleared items: order ID, quantity, revenue and date, to
            show the cash recovered.
          </li>
          <li>Daily scan summaries (counts and values) and variants the merchant marked as &ldquo;not dead&rdquo;.</li>
          <li>The store&rsquo;s app plan and trial dates.</li>
          <li>A record of each privacy request received from Shopify (type, date and counts only).</li>
        </ul>

        <h2>How the data is used</h2>
        <p>
          Only to provide the app&rsquo;s features to the merchant who installed
          it: detecting dead stock, applying and reverting clearances,
          restoring prices, reporting results and sending the weekly summary
          the merchant turned on. We do not sell data, use it for advertising,
          or share it with other merchants.
        </p>

        <h2>Service providers</h2>
        <ul>
          <li><strong>Shopify</strong>: the platform the app runs on, and app billing.</li>
          <li><strong>Oracle Cloud Infrastructure</strong>: the server and database that host the app.</li>
          <li><strong>Our email delivery provider</strong>: sends the weekly summary, if turned on.</li>
        </ul>

        <h2>Retention and deletion</h2>
        <ul>
          <li>Data is kept while the app is installed.</li>
          <li>
            When the app is uninstalled, the access token is deleted at once.
            The rest of the store&rsquo;s data is deleted when Shopify sends its
            deletion request, {retention.shopRedactHours} hours after uninstall,
            and in any case within {retention.purgeAfterDays} days, unless the
            store reinstalls the app before then.
          </li>
          <li>Database backups are overwritten within {retention.backupDays} days.</li>
          <li>
            When Shopify forwards a customer&rsquo;s deletion request, the order
            IDs linked to that customer are replaced with an irreversible code
            straight away. Sales totals stay correct; the orders can no longer
            be linked to the customer.
          </li>
        </ul>

        <h2>Your rights</h2>
        <p>
          Merchants can ask for a copy of their data, a correction or deletion
          at any time: email {mail} from the store&rsquo;s contact address and
          include the store&rsquo;s myshopify.com domain.
        </p>
        <p>
          Shoppers: the store you bought from decides how your data is used.
          Please contact the store first. Requests a store makes through Shopify
          (data access or erasure) reach us automatically and are handled as
          described above.
        </p>

        <h2>Security</h2>
        <p>
          All traffic uses HTTPS. Requests from Shopify are verified by their
          signature. The database is not reachable from the internet, and
          access tokens never leave the server.
        </p>

        <h2>Changes</h2>
        <p>
          If this policy changes, the date at the top changes too.
        </p>

        <h2>Contact</h2>
        <p>{mail}</p>
      </article>
    </main>
  );
}
