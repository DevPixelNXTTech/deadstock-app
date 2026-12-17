import "@shopify/shopify-app-react-router/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  BillingInterval,
  BillingReplacementBehavior,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";
import { CURRENCY, PAID_PLAN_IDS, PLANS, TRIAL_DAYS } from "./lib/plans";
import { markInstalled } from "./lib/install.server";

// P6.1: one recurring plan per paid tier, keyed by its Shopify subscription name.
// The trial is overridden per request (one trial per shop, see billing.server.ts).
const billing = Object.fromEntries(
  PAID_PLAN_IDS.map((id) => [
    PLANS[id].name,
    {
      trialDays: TRIAL_DAYS,
      replacementBehavior: BillingReplacementBehavior.ApplyImmediately,
      lineItems: [
        {
          amount: PLANS[id].price,
          currencyCode: CURRENCY,
          interval: BillingInterval.Every30Days as const,
        },
      ],
    },
  ]),
);

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: ApiVersion.October26,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.AppStore,
  billing,
  hooks: {
    // P7.2: (re)installed: record it and cancel any pending data purge.
    afterAuth: async ({ session, admin }) => {
      // P10.3: dev stores are left out of the launch metrics. Unknown (null) if the call fails.
      const devStore = await admin
        .graphql(`#graphql
          query DevStore { shop { plan { partnerDevelopment } } }`)
        .then((r) => r.json())
        .then((j: { data?: { shop?: { plan?: { partnerDevelopment?: boolean } | null } } }) => j.data?.shop?.plan?.partnerDevelopment ?? null)
        .catch(() => null);
      await markInstalled(session.shop, new Date(), devStore);
    },
  },
  future: {
    expiringOfflineAccessTokens: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),
});

export default shopify;
export const apiVersion = ApiVersion.October26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
