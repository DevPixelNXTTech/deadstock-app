/**
 * Support contact and the data-handling numbers the privacy policy and Help
 * page promise (P7.3). Read from here so the text can't drift from the code.
 *
 * SUPPORT_EMAIL is configuration (like EMAIL_FROM): the domain isn't chosen
 * until the final app name is (P10.1). Development falls back to a placeholder;
 * production refuses to show a placeholder.
 */

import { PURGE_AFTER_DAYS } from "./install.server";

const DEV_PLACEHOLDER = "support@example.com";

export function supportEmail(): string {
	const value = process.env.SUPPORT_EMAIL?.trim();
	if (value) return value;
	if (process.env.NODE_ENV === "production") throw new Error("SUPPORT_EMAIL is not set");
	return DEV_PLACEHOLDER;
}

/** Public URL of the privacy policy (also goes in the App Store listing). */
export const privacyPolicyUrl = () => `${(process.env.SHOPIFY_APP_URL ?? "").replace(/\/$/, "")}/privacy`;

export const DATA_RETENTION = {
	/** Shopify sends shop/redact this long after uninstall (unless the shop reinstalls). */
	shopRedactHours: 48,
	/** Our own deletion if shop/redact never arrives (P7.2). */
	purgeAfterDays: PURGE_AFTER_DAYS,
	/** Database backups are overwritten after this many days (P9.4 must keep to it). */
	backupDays: 30,
} as const;
