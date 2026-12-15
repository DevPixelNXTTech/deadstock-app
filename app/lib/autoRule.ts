/**
 * Automatic clearance rule (P4.4), shared by the server and the browser.
 *
 * One rule per shop: "X% off once a variant has been dead for Y days".
 * "Dead for Y days" counts days on the dead list (daily scans), on top of the
 * detection window, so 30 days with a 60-day window means ~90 days unsold.
 *
 * Turning the rule on, or changing it while on, needs the merchant's explicit
 * approval (rule 3 in PLAN.md): the form must carry `autoRuleApprove`.
 */
import { MAX_DISCOUNT_PCT, MIN_DISCOUNT_PCT } from "./clearance";

export const ALLOWED_RULE_DAYS = [7, 14, 30, 60, 90] as const;
/** Most variants the rule changes in one daily run; the rest wait for the next day. */
export const MAX_RULE_VARIANTS_PER_RUN = 250;

export interface AutoRuleValues {
	autoRuleEnabled: boolean;
	autoRuleDiscountPct: number;
	autoRuleDaysDead: number;
}

export interface AutoRuleSaved extends AutoRuleValues {
	autoRuleApprovedAt: Date | string | null;
}

export type AutoRuleErrors = Partial<Record<keyof AutoRuleValues | "autoRuleApprove", string>>;

/** True when saving `next` changes what the rule would do, so it needs a fresh approval. */
export function needsApproval(next: AutoRuleValues, saved: AutoRuleSaved): boolean {
	if (!next.autoRuleEnabled) return false;
	return (
		!saved.autoRuleEnabled ||
		!saved.autoRuleApprovedAt ||
		next.autoRuleDiscountPct !== saved.autoRuleDiscountPct ||
		next.autoRuleDaysDead !== saved.autoRuleDaysDead
	);
}

/**
 * Validates the rule fields of the Settings form against the saved rule.
 * Returns the values to save and whether this save is a (new) approval.
 */
export function validateAutoRule(
	form: { get(name: string): FormDataEntryValue | null },
	saved: AutoRuleSaved,
): { values: AutoRuleValues; approved: boolean; errors: null } | { values: null; approved: false; errors: AutoRuleErrors } {
	const errors: AutoRuleErrors = {};
	const text = (name: string) => String(form.get(name) ?? "").trim();
	const num = (name: string) => (text(name) === "" ? NaN : Number(text(name)));

	const autoRuleEnabled = form.get("autoRuleEnabled") != null;

	const autoRuleDiscountPct = num("autoRuleDiscountPct");
	if (!Number.isInteger(autoRuleDiscountPct) || autoRuleDiscountPct < MIN_DISCOUNT_PCT || autoRuleDiscountPct > MAX_DISCOUNT_PCT) {
		errors.autoRuleDiscountPct = `Enter a whole number from ${MIN_DISCOUNT_PCT} to ${MAX_DISCOUNT_PCT}`;
	}

	const autoRuleDaysDead = num("autoRuleDaysDead");
	if (!(ALLOWED_RULE_DAYS as readonly number[]).includes(autoRuleDaysDead)) {
		errors.autoRuleDaysDead = `Choose ${ALLOWED_RULE_DAYS.join(", ")} days`;
	}

	if (Object.keys(errors).length > 0) return { values: null, approved: false, errors };

	const values = { autoRuleEnabled, autoRuleDiscountPct, autoRuleDaysDead };
	const approval = needsApproval(values, saved);
	if (approval && form.get("autoRuleApprove") == null) {
		return {
			values: null,
			approved: false,
			errors: { autoRuleApprove: "Tick this box to approve automatic price changes" },
		};
	}
	return { values, approved: approval, errors: null };
}
