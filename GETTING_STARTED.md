# DeadStock app – getting started

This is Shopify's official React Router app template with a first feature added:
a **Dead stock** page that lists in-stock products with no sales in the last 30/45/60 days,
sorted by the value tied up in them.

## Run it on your dev store

1. Install Node.js 22.12 or newer, and have MySQL 8 running.
2. Set `DATABASE_URL` in `.env` (e.g. `mysql://root:PASSWORD@localhost:3306/deadstock`).
   Prisma creates the database if it doesn't exist.
3. In this folder run:
   ```
   npm install
   npx prisma migrate deploy
   npm run dev
   ```
4. The Shopify CLI opens your browser to sign in to your Partner account.
   - When it asks, choose **create a new app** and give it a name (e.g. "DeadStock").
   - Pick your development store.
5. Press **P** in the terminal to open the app, approve the permissions,
   then click **Dead stock** in the app's left menu.

## Seeing results on a fresh dev store

On a new dev store every product is newer than 60 days, so the page skips them by default.
Click **Include new products (for testing)** to see them. To test sales, place a few test orders
for some products (Settings → Payments → enable the Bogus Gateway) – those products will drop off the list.

## What was changed from the template

- `app/lib/deadStock.server.ts` – detection logic (orders + product variants via the GraphQL Admin API)
- `app/routes/app.dead-stock.tsx` – the Dead stock page (Polaris web components)
- `app/routes/app.tsx` – menu link; the template's "Additional page" was removed
- `shopify.app.toml` – scopes now `write_products,read_orders,read_inventory`

## Limits of this first version

- `read_orders` only gives the last 60 days of orders. 90/120-day windows need the
  `read_all_orders` scope, which Shopify has to approve.
- It scans up to 2,000 orders and 5,000 variants per page load. Bigger stores should move to
  Bulk Operations.
- Value is price × quantity (retail value), not cost.
