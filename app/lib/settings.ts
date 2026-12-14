/**
 * Shop settings rules, shared by the server (validation) and the browser
 * (field limits). Think of validateSettings() as a Laravel FormRequest:
 * the server always re-validates, whatever the browser sent.
 */
import { MAX_DISCOUNT_PCT, MIN_DISCOUNT_PCT } from "./clearance";

/** read_orders only returns the last 60 days of orders, so no longer windows yet. */
export const ALLOWED_WINDOWS = [30, 45, 60] as const;
export const MIN_MARGIN_PCT = 0;
export const MAX_MARGIN_PCT = 500;
export const MIN_RESTORE_AFTER = 1;
export const MAX_RESTORE_AFTER = 1000;
export const MAX_EXCLUDED_TAGS = 50;
export const MAX_TAG_LENGTH = 255; // Shopify's tag limit
export const MAX_EXCLUDED_COLLECTIONS = 50;

export interface SettingsValues {
	windowDays: number;
	defaultDiscountPct: number;
	minMarginPct: number;
	restoreAfterSales: number;
	excludedTags: string[];
	excludedCollections: string[];
	digestEmail: string | null;
	digestEnabled: boolean;
}

export type SettingsErrors = Partial<Record<keyof SettingsValues, string>>;

const isWholeNumberIn = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

/** "Summer, clearance ,summer" → ["Summer", "clearance"] (trimmed, no duplicates ignoring case). */
export function parseTags(input: string): string[] {
	const seen = new Set<string>();
	const tags: string[] = [];
	for (const raw of input.split(",")) {
		const tag = raw.trim();
		if (!tag || seen.has(tag.toLowerCase())) continue;
		seen.add(tag.toLowerCase());
		tags.push(tag);
	}
	return tags;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COLLECTION_GID_RE = /^gid:\/\/shopify\/Collection\/\d+$/;

/** Validates the settings form. Returns the cleaned values, or field errors. */
export function validateSettings(form: {
	get(name: string): FormDataEntryValue | null;
}): { values: SettingsValues; errors: null } | { values: null; errors: SettingsErrors } {
	const errors: SettingsErrors = {};
	const text = (name: string) => String(form.get(name) ?? "").trim();
	const num = (name: string) => (text(name) === "" ? NaN : Number(text(name)));

	const windowDays = num("windowDays");
	if (!(ALLOWED_WINDOWS as readonly number[]).includes(windowDays)) {
		errors.windowDays = `Choose ${ALLOWED_WINDOWS.join(", ")} days`;
	}

	const defaultDiscountPct = num("defaultDiscountPct");
	if (!isWholeNumberIn(defaultDiscountPct, MIN_DISCOUNT_PCT, MAX_DISCOUNT_PCT)) {
		errors.defaultDiscountPct = `Enter a whole number from ${MIN_DISCOUNT_PCT} to ${MAX_DISCOUNT_PCT}`;
	}

	const minMarginPct = num("minMarginPct");
	if (!isWholeNumberIn(minMarginPct, MIN_MARGIN_PCT, MAX_MARGIN_PCT)) {
		errors.minMarginPct = `Enter a whole number from ${MIN_MARGIN_PCT} to ${MAX_MARGIN_PCT}`;
	}

	const restoreAfterSales = num("restoreAfterSales");
	if (!isWholeNumberIn(restoreAfterSales, MIN_RESTORE_AFTER, MAX_RESTORE_AFTER)) {
		errors.restoreAfterSales = `Enter a whole number from ${MIN_RESTORE_AFTER} to ${MAX_RESTORE_AFTER}`;
	}

	const excludedTags = parseTags(text("excludedTags"));
	if (excludedTags.length > MAX_EXCLUDED_TAGS) {
		errors.excludedTags = `Up to ${MAX_EXCLUDED_TAGS} tags`;
	} else if (excludedTags.some((t) => t.length > MAX_TAG_LENGTH)) {
		errors.excludedTags = `Tags can be at most ${MAX_TAG_LENGTH} characters`;
	}

	let excludedCollections: string[] = [];
	try {
		const parsed: unknown = JSON.parse(text("excludedCollections") || "[]");
		if (!Array.isArray(parsed) || !parsed.every((id) => typeof id === "string" && COLLECTION_GID_RE.test(id))) {
			throw new Error("bad collection list");
		}
		excludedCollections = [...new Set(parsed as string[])];
		if (excludedCollections.length > MAX_EXCLUDED_COLLECTIONS) {
			errors.excludedCollections = `Up to ${MAX_EXCLUDED_COLLECTIONS} collections`;
		}
	} catch {
		errors.excludedCollections = "Pick collections again";
	}

	const digestEnabled = form.get("digestEnabled") != null;
	const digestEmail = text("digestEmail");
	if (digestEmail && (digestEmail.length > 254 || !EMAIL_RE.test(digestEmail))) {
		errors.digestEmail = "Enter a valid email address";
	}

	if (Object.keys(errors).length > 0) return { values: null, errors };
	return {
		values: {
			windowDays,
			defaultDiscountPct,
			minMarginPct,
			restoreAfterSales,
			excludedTags,
			excludedCollections,
			digestEmail: digestEmail || null,
			digestEnabled,
		},
		errors: null,
	};
}
