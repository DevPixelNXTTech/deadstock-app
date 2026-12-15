/**
 * Weekly digest email (P4.3): builds subject, HTML and plain text from plain
 * data. No database or Shopify calls here, so it can be tested on its own
 * (like a Laravel Mailable's build() fed with fixed data).
 *
 * Email HTML rules: tables + inline styles only (Gmail/Outlook strip <style>
 * and ignore flexbox), and every merchant/product string is escaped.
 */
import { APP_NAME } from "./brand";

export interface DigestItem {
	productTitle: string;
	variantTitle: string;
	sku: string | null;
	quantity: number;
	tiedUpValue: number;
}

export interface DigestSales {
	units: number;
	/** "12.34" in the shop currency */
	revenue: string;
	orders: number;
}

export interface DigestData {
	shopName: string;
	timeZone: string;
	currencyCode: string;
	/** Start of the period (last digest); null for the first digest. */
	periodStart: Date | null;
	now: Date;
	windowDays: number;
	deadCount: number;
	tiedUpValue: number;
	/** Last week's numbers; null for the first digest. Value is null if the currency changed. */
	previous: { deadCount: number; tiedUpValue: number | null } | null;
	/**
	 * Variants that became dead since last week, most value first (at most
	 * MAX_ITEMS), or null when there is nothing to compare with: then `items`
	 * holds the biggest dead variants instead.
	 */
	newDeadCount: number | null;
	items: DigestItem[];
	/** Variants on last week's list that aren't dead any more; null if unknown. */
	noLongerDead: number | null;
	recovered: { period: DigestSales; allTime: DigestSales };
	/** Automatic clearance rule (P4.4): variants it marked down this period; null when the rule is off and did nothing. */
	autoCleared?: { count: number; discountPct: number; daysDead: number; enabled: boolean } | null;
	truncated: boolean;
	links: { deadStock: string; settings: string };
}

export interface DigestEmail {
	subject: string;
	html: string;
	text: string;
}

export const MAX_ITEMS = 10;

const INK = "#303030";
const INK_2 = "#616161";
const LINE = "#e3e3e3";

export function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function buildDigest(d: DigestData): DigestEmail {
	const money = (n: number) =>
		new Intl.NumberFormat("en-US", { style: "currency", currency: d.currencyCode }).format(n);
	const day = (date: Date) =>
		new Intl.DateTimeFormat("en-US", { timeZone: d.timeZone, month: "short", day: "numeric", year: "numeric" }).format(date);

	const first = d.previous === null;
	const periodLabel = d.periodStart ? `${day(d.periodStart)} – ${day(d.now)}` : day(d.now);

	// "+3 since last week" style changes; nothing for the first digest.
	const countChange = d.previous ? change(d.deadCount - d.previous.deadCount, (n) => n.toLocaleString("en-US")) : null;
	const valueChange =
		d.previous && d.previous.tiedUpValue !== null
			? change(Math.round((d.tiedUpValue - d.previous.tiedUpValue) * 100) / 100, money)
			: null;

	const subject =
		first || d.newDeadCount === null
		? `Dead stock summary: ${plural(d.deadCount, "variant")}, ${money(d.tiedUpValue)} tied up`
		: d.newDeadCount
			? `Dead stock this week: ${d.newDeadCount.toLocaleString("en-US")} new, ${money(d.tiedUpValue)} tied up`
			: `Dead stock this week: nothing new, ${money(d.tiedUpValue)} tied up`;

	const listHeading =
		d.newDeadCount === null
			? "Biggest dead variants"
			: d.newDeadCount === 0
				? "No new dead variants this week"
				: `New dead variants this week (${d.newDeadCount.toLocaleString("en-US")})`;
	const moreCount = (d.newDeadCount ?? d.deadCount) - d.items.length;

	const recoveredLabel = d.periodStart ? "Cash recovered this week" : "Cash recovered, last 7 days";
	const recoveredDetail = `${plural(d.recovered.period.units, "unit")} in ${plural(d.recovered.period.orders, "order")} · ${money(Number(d.recovered.allTime.revenue))} all time`;

	const notes: string[] = [];
	if (d.autoCleared) {
		const a = d.autoCleared;
		notes.push(
			a.count > 0
				? `Automatic clearance marked down ${plural(a.count, "variant")} this week.`
				: `Automatic clearance (${a.discountPct}% off after ${a.daysDead} days dead) is on; nothing new qualified this week.`,
		);
	}
	if (d.noLongerDead) {
		notes.push(
			`${plural(d.noLongerDead, "variant")} from last week ${d.noLongerDead === 1 ? "is" : "are"} no longer dead stock (sold, sold out, or excluded).`,
		);
	}
	if (d.truncated) {
		notes.push("This store is large, so the scan stopped early and these numbers are partial.");
	}
	const basis = `Dead = in stock, active, and no orders in the last ${d.windowDays} days. Value is at retail price.`;

	// ---------- plain text ----------
	const text = [
		`${APP_NAME} – weekly summary for ${d.shopName}`,
		periodLabel,
		"",
		`Dead variants: ${d.deadCount.toLocaleString("en-US")}${countChange ? ` (${countChange.text} since last week)` : ""}`,
		`Value tied up: ${money(d.tiedUpValue)}${valueChange ? ` (${valueChange.text} since last week)` : ""}`,
		`${recoveredLabel}: ${money(Number(d.recovered.period.revenue))} (${recoveredDetail})`,
		"",
		listHeading,
		...d.items.map(
			(i) =>
				`- ${itemName(i)}${i.sku ? ` [${i.sku}]` : ""}: ${plural(i.quantity, "unit")}, ${money(i.tiedUpValue)}`,
		),
		...(moreCount > 0 ? [`…and ${moreCount.toLocaleString("en-US")} more`] : []),
		"",
		...notes,
		...(notes.length ? [""] : []),
		`Review dead stock: ${d.links.deadStock}`,
		"",
		basis,
		`You get this email because the weekly summary is on. Turn it off in Settings: ${d.links.settings}`,
	].join("\n");

	// ---------- HTML ----------
	const e = escapeHtml;
	// Inline-block boxes: three in a row on desktop, they wrap on a phone
	// (email clients don't reliably support media queries).
	const stat = (label: string, value: string, sub: string | null) => `
      <div style="display:inline-block;vertical-align:top;box-sizing:border-box;width:176px;min-height:118px;margin:0 4px 8px 0;padding:12px;border:1px solid ${LINE};border-radius:8px;">
        <div style="font-size:13px;color:${INK_2};">${e(label)}</div>
        <div style="font-size:20px;font-weight:600;color:${INK};padding-top:4px;">${e(value)}</div>
        ${sub ? `<div style="font-size:12px;color:${INK_2};padding-top:4px;">${e(sub)}</div>` : ""}
      </div>`;

	const rows = d.items
		.map(
			(i) => `
        <tr>
          <td style="padding:8px 0;border-top:1px solid ${LINE};color:${INK};">
            ${e(i.productTitle)}${variantSuffix(i) ? `<span style="color:${INK_2};"> · ${e(variantSuffix(i))}</span>` : ""}
            ${i.sku ? `<div style="font-size:12px;color:${INK_2};">SKU ${e(i.sku)}</div>` : ""}
          </td>
          <td align="right" style="padding:8px 0 8px 12px;border-top:1px solid ${LINE};color:${INK};white-space:nowrap;">${i.quantity.toLocaleString("en-US")}</td>
          <td align="right" style="padding:8px 0 8px 12px;border-top:1px solid ${LINE};color:${INK};white-space:nowrap;">${e(money(i.tiedUpValue))}</td>
        </tr>`,
		)
		.join("");

	const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#f1f1f1;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f1f1;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.45;color:${INK};">
  <tr><td style="padding:24px 24px 8px;">
    <div style="font-size:13px;color:${INK_2};">${e(APP_NAME)}</div>
    <h1 style="margin:4px 0 0;font-size:20px;font-weight:600;color:${INK};">Weekly summary for ${e(d.shopName)}</h1>
    <div style="font-size:13px;color:${INK_2};padding-top:2px;">${e(periodLabel)}</div>
  </td></tr>
  <tr><td style="padding:16px 20px 8px 24px;">
    ${stat("Dead variants", d.deadCount.toLocaleString("en-US"), countChange ? `${countChange.text} since last week` : null)}${stat("Value tied up", money(d.tiedUpValue), valueChange ? `${valueChange.text} since last week` : null)}${stat(recoveredLabel, money(Number(d.recovered.period.revenue)), recoveredDetail)}
  </td></tr>
  <tr><td style="padding:8px 24px 0;">
    <h2 style="margin:0 0 4px;font-size:15px;font-weight:600;color:${INK};">${e(listHeading)}</h2>
    ${
			d.items.length
				? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;">
      <tr>
        <th align="left" style="padding:6px 0;font-size:12px;font-weight:500;color:${INK_2};">Product</th>
        <th align="right" style="padding:6px 0 6px 12px;font-size:12px;font-weight:500;color:${INK_2};">Units</th>
        <th align="right" style="padding:6px 0 6px 12px;font-size:12px;font-weight:500;color:${INK_2};">Value</th>
      </tr>${rows}
    </table>
    ${moreCount > 0 ? `<div style="padding-top:6px;font-size:13px;color:${INK_2};">…and ${moreCount.toLocaleString("en-US")} more</div>` : ""}`
				: ""
		}
  </td></tr>
  ${notes.map((n) => `<tr><td style="padding:12px 24px 0;font-size:13px;color:${INK_2};">${e(n)}</td></tr>`).join("")}
  <tr><td style="padding:20px 24px;">
    <a href="${e(d.links.deadStock)}" style="display:inline-block;background:${INK};color:#ffffff;text-decoration:none;font-weight:600;padding:10px 16px;border-radius:8px;">Review dead stock</a>
  </td></tr>
  <tr><td style="padding:16px 24px 24px;border-top:1px solid ${LINE};font-size:12px;color:${INK_2};">
    ${e(basis)}<br>
    You get this email because the weekly summary is on. <a href="${e(d.links.settings)}" style="color:${INK_2};">Turn it off in Settings</a>.
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

	return { subject, html, text };
}

const variantSuffix = (i: DigestItem) => (i.variantTitle && i.variantTitle !== "Default Title" ? i.variantTitle : "");
const itemName = (i: DigestItem) => (variantSuffix(i) ? `${i.productTitle} – ${variantSuffix(i)}` : i.productTitle);

function change(delta: number, fmt: (n: number) => string): { text: string } {
	if (delta === 0) return { text: "no change" };
	return { text: `${delta > 0 ? "+" : "−"}${fmt(Math.abs(delta))}` };
}
