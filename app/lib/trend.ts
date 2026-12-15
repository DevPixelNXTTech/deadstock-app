/**
 * Dead-stock trend types/constants shared by the server (stats.server.ts) and
 * the home page. Keep server-only imports out: a route component may not use
 * values from a *.server module (React Router strips those from the browser).
 */
export const TREND_DAYS = 90;

export interface TrendPoint {
	/** Shop-local date, YYYY-MM-DD. */
	date: string;
	deadCount: number;
	tiedUpValue: number;
	windowDays: number;
	truncated: boolean;
}
