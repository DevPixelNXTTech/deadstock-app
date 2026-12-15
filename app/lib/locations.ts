/**
 * Multi-location view (P5.5): where flagged stock sits.
 *
 * Shared (not *.server) so the dead stock page can use the same helpers.
 * Prices in Shopify are per variant, not per location, so these numbers are
 * for visibility only: a clearance always lowers the price everywhere.
 */

import { FLAGGED_LEVELS, type StockLevel } from "./stockLevels";

export type FlaggedLevel = (typeof FLAGGED_LEVELS)[number];

/** Available units of one variant at one location (only locations with stock > 0). */
export interface LocationStock {
  locationId: string;
  available: number;
}

export interface LocationSummary {
  id: string;
  name: string;
  /** Per level: variants with stock here, and price × units here. */
  levels: Record<FlaggedLevel, { count: number; value: number }>;
  /** Sum of all flagged levels' value here. */
  totalValue: number;
}

/** "Location 83333742666" when the name can't be read (no `read_locations`). */
export const fallbackLocationName = (id: string) =>
  `Location ${id.split("/").pop()}`;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Value of a variant's stock at one location (price × units there). */
export const valueAt = (
  v: { price: number; byLocation: LocationStock[] },
  locationId: string,
) =>
  round2(
    v.price *
      (v.byLocation.find((l) => l.locationId === locationId)?.available ?? 0),
  );

/**
 * Totals per location for the flagged (and not marked "not dead") variants,
 * biggest value first. `names` maps location ID → name.
 */
export function summarizeByLocation(
  variants: {
    level: StockLevel;
    price: number;
    markedNotDead: boolean;
    byLocation: LocationStock[];
  }[],
  names: Map<string, string>,
): LocationSummary[] {
  const byId = new Map<string, LocationSummary>();
  const isFlagged = (l: StockLevel): l is FlaggedLevel =>
    (FLAGGED_LEVELS as readonly string[]).includes(l);

  for (const v of variants) {
    if (v.markedNotDead || !isFlagged(v.level)) continue;
    for (const s of v.byLocation) {
      if (s.available <= 0) continue;
      let loc = byId.get(s.locationId);
      if (!loc) {
        loc = {
          id: s.locationId,
          name: names.get(s.locationId) ?? fallbackLocationName(s.locationId),
          levels: Object.fromEntries(
            FLAGGED_LEVELS.map((l) => [l, { count: 0, value: 0 }]),
          ) as LocationSummary["levels"],
          totalValue: 0,
        };
        byId.set(s.locationId, loc);
      }
      const value = v.price * s.available;
      loc.levels[v.level].count++;
      loc.levels[v.level].value += value;
      loc.totalValue += value;
    }
  }

  const result = [...byId.values()];
  for (const loc of result) {
    loc.totalValue = round2(loc.totalValue);
    for (const l of FLAGGED_LEVELS)
      loc.levels[l].value = round2(loc.levels[l].value);
  }
  return result.sort(
    (a, b) =>
      b.levels.DEAD.value - a.levels.DEAD.value ||
      b.totalValue - a.totalValue ||
      a.name.localeCompare(b.name),
  );
}
