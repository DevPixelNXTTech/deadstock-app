/**
 * Stock status levels (P5.1), shared by the server and the browser.
 *
 * Every in-stock variant gets a level from its sales in the detection window:
 *   DEAD      no sales in the window
 *   AT_RISK   sells, but the stock on hand lasts more than AT_RISK_AFTER_DAYS
 *   SLOW      the stock on hand lasts more than SLOW_AFTER_DAYS
 *   HEALTHY   everything else
 *   SEASONAL  would be DEAD, but sold in the same season last year (P5.2,
 *             needs read_all_orders): listed, but never cleared automatically
 *
 * "Days of stock left" = quantity ÷ (units sold ÷ days observed).
 * Sell-through = sold ÷ (sold + on hand). For a fixed window the two say the
 * same thing (sell-through = window ÷ (window + days left)), so the level is
 * decided by days left and sell-through is shown because merchants know it.
 */

export const STOCK_LEVELS = ["DEAD", "AT_RISK", "SLOW", "SEASONAL", "HEALTHY"] as const;
export type StockLevel = (typeof STOCK_LEVELS)[number];
/** Levels listed on the Dead stock page (healthy stock is only counted). */
export const FLAGGED_LEVELS = ["DEAD", "AT_RISK", "SLOW", "SEASONAL"] as const satisfies readonly StockLevel[];

/**
 * Seasonality guard (P5.2): "the same season last year" = from SEASON_BEFORE_DAYS
 * before to SEASON_AFTER_DAYS after today's date one year ago, so an item that
 * sold in the coming weeks last year isn't called dead now.
 */
export const SEASON_BEFORE_DAYS = 30;
export const SEASON_AFTER_DAYS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Last year's season around `now`. Uses 365 days, so the dates may be one day off in a leap year. */
export function lastYearSeason(now: Date): { from: Date; to: Date } {
	const lastYear = now.getTime() - 365 * DAY_MS;
	return {
		from: new Date(lastYear - SEASON_BEFORE_DAYS * DAY_MS),
		to: new Date(lastYear + SEASON_AFTER_DAYS * DAY_MS),
	};
}

export const SLOW_AFTER_DAYS = 90;
export const AT_RISK_AFTER_DAYS = 180;

export const LEVEL_INFO: Record<
	StockLevel,
	{ label: string; tone: "critical" | "warning" | "caution" | "success" | "info"; description: string }
> = {
	DEAD: { label: "Dead", tone: "critical", description: "No sales in the window" },
	AT_RISK: { label: "At risk", tone: "warning", description: `Selling, but stock lasts over ${AT_RISK_AFTER_DAYS} days` },
	SLOW: { label: "Slow", tone: "caution", description: `Stock lasts ${SLOW_AFTER_DAYS}–${AT_RISK_AFTER_DAYS} days` },
	SEASONAL: { label: "Seasonal", tone: "info", description: "No sales now, but sold this season last year" },
	HEALTHY: { label: "Healthy", tone: "success", description: `Stock lasts up to ${SLOW_AFTER_DAYS} days` },
};

export interface StockHealth {
	level: StockLevel;
	/** null when nothing sold (would be infinite). */
	daysOfStockLeft: number | null;
	/** 0–100, whole percent. */
	sellThroughPct: number;
}

/**
 * @param unitsSold    units sold during the observed days
 * @param quantity     on hand now (> 0)
 * @param daysObserved length of the window (or the product's age, if younger)
 */
export function classify(unitsSold: number, quantity: number, daysObserved: number): StockHealth {
	const sold = Math.max(0, unitsSold);
	const sellThroughPct = sold + quantity > 0 ? Math.round((sold / (sold + quantity)) * 100) : 0;
	if (sold === 0) return { level: "DEAD", daysOfStockLeft: null, sellThroughPct: 0 };

	const perDay = sold / Math.max(1, daysObserved);
	const daysOfStockLeft = Math.round(quantity / perDay);
	const level: StockLevel =
		daysOfStockLeft > AT_RISK_AFTER_DAYS ? "AT_RISK" : daysOfStockLeft > SLOW_AFTER_DAYS ? "SLOW" : "HEALTHY";
	return { level, daysOfStockLeft, sellThroughPct };
}
