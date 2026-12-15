import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/**
 * Small single-series line chart (P4.2), plain SVG, no chart library.
 * Follows the data-viz rules used in this app: one series → no legend, zero
 * baseline, 2px line, hairline solid grid, text in text colours (never the
 * series colour), crosshair + tooltip on hover and on keyboard focus
 * (arrow keys), and every value is also in the table view next to it.
 */
export interface ChartPoint {
  /** YYYY-MM-DD */
  date: string;
  value: number;
}

const SERIES = "#257de0"; // categorical slot 1 (validated reference palette)
const GRID = "#e3e3e3";
const TEXT_SECONDARY = "#616161";
const TEXT_PRIMARY = "#303030";
const SURFACE = "#ffffff";

const HEIGHT = 168;
const M = { top: 10, right: 16, bottom: 24, left: 52 };

const dayMs = (date: string) => Date.parse(`${date}T00:00:00Z`);
const shortDate = (date: string) =>
  new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" }).format(dayMs(date));

/** 0 and 2–4 "nice" steps (1, 2, 5 × 10ⁿ) covering max. */
function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const rough = max / 3;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough) ?? 10 * pow;
  const ticks: number[] = [];
  for (let t = 0; t < max + step; t += step) ticks.push(Math.round(t * 1e6) / 1e6);
  return ticks.length < 2 ? [0, step] : ticks;
}

export function TrendChart({
  label,
  points,
  format,
  axisFormat = format,
}: {
  /** What is plotted, e.g. "Dead variants" (used for the accessible name). */
  label: string;
  points: ChartPoint[];
  format: (n: number) => string;
  axisFormat?: (n: number) => string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  // Size to the container (the page is responsive; text must not scale with a viewBox).
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const plotW = Math.max(0, width - M.left - M.right);
  const plotH = HEIGHT - M.top - M.bottom;
  const ticks = niceTicks(Math.max(0, ...points.map((p) => p.value)));
  const yMax = ticks[ticks.length - 1];
  const t0 = points.length ? dayMs(points[0].date) : 0;
  const t1 = points.length ? dayMs(points[points.length - 1].date) : 0;
  const x = (date: string) => M.left + (t1 === t0 ? plotW / 2 : ((dayMs(date) - t0) / (t1 - t0)) * plotW);
  const y = (v: number) => M.top + plotH - (v / yMax) * plotH;

  const path = points.map((p, i) => `${i ? "L" : "M"}${x(p.date).toFixed(1)},${y(p.value).toFixed(1)}`).join("");
  const last = points.length - 1;
  const shown = active ?? null;

  const nearest = (clientX: number) => {
    const box = wrapRef.current?.getBoundingClientRect();
    if (!box || points.length === 0) return null;
    const px = clientX - box.left;
    let best = 0;
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(x(points[i].date) - px) < Math.abs(x(points[best].date) - px)) best = i;
    }
    return best;
  };

  const onKey = (e: KeyboardEvent) => {
    if (points.length === 0) return;
    const from = active ?? last;
    if (e.key === "ArrowLeft") setActive(Math.max(0, from - 1));
    else if (e.key === "ArrowRight") setActive(Math.min(last, from + 1));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(last);
    else if (e.key === "Escape") setActive(null);
    else return;
    e.preventDefault();
  };

  const tip = shown != null ? points[shown] : null;
  const tipLeft = tip ? Math.min(Math.max(x(tip.date), 70), width - 70) : 0;

  return (
    <div
      ref={wrapRef}
      style={{ position: "relative", width: "100%", height: HEIGHT, outlineOffset: 2 }}
      tabIndex={0}
      // A slider over the days: arrow keys move, screen readers read "Dec 14: 16".
      role="slider"
      aria-label={`${label}, by day`}
      aria-valuemin={0}
      aria-valuemax={Math.max(0, last)}
      aria-valuenow={active ?? Math.max(0, last)}
      aria-valuetext={
        points.length
          ? `${shortDate(points[active ?? last].date)}: ${format(points[active ?? last].value)}`
          : "No data yet"
      }
      onKeyDown={onKey}
      onFocus={() => setActive((a) => a ?? last)}
      onBlur={() => setActive(null)}
      onPointerMove={(e: PointerEvent) => setActive(nearest(e.clientX))}
      onPointerLeave={() => setActive(null)}
    >
      {width > 0 && (
        <svg width={width} height={HEIGHT} style={{ display: "block", fontSize: 12 }} aria-hidden="true">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={1} shapeRendering="crispEdges" />
              <text x={M.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fill={TEXT_SECONDARY}>
                {axisFormat(t)}
              </text>
            </g>
          ))}
          {points.length > 0 && (
            <>
              <text x={x(points[0].date)} y={HEIGHT - 6} textAnchor={points.length > 1 ? "start" : "middle"} fill={TEXT_SECONDARY}>
                {shortDate(points[0].date)}
              </text>
              {points.length > 1 && (
                <text x={x(points[last].date)} y={HEIGHT - 6} textAnchor="end" fill={TEXT_SECONDARY}>
                  {shortDate(points[last].date)}
                </text>
              )}
              {tip && (
                <line x1={x(tip.date)} x2={x(tip.date)} y1={M.top} y2={M.top + plotH} stroke={TEXT_SECONDARY} strokeWidth={1} shapeRendering="crispEdges" />
              )}
              <path d={path} fill="none" stroke={SERIES} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              {/* End marker, or the hovered point: ≥8px dot with a 2px surface ring. */}
              {[tip ?? points[last]].map((p) => (
                <circle key={p.date} cx={x(p.date)} cy={y(p.value)} r={4} fill={SERIES} stroke={SURFACE} strokeWidth={2} />
              ))}
            </>
          )}
        </svg>
      )}
      {tip && (
        <div
          style={{
            position: "absolute",
            top: 0,
            left: tipLeft,
            transform: "translateX(-50%)",
            background: SURFACE,
            border: `1px solid ${GRID}`,
            borderRadius: 8,
            padding: "4px 8px",
            boxShadow: "0 2px 6px rgba(0,0,0,0.12)",
            pointerEvents: "none",
            whiteSpace: "nowrap",
            fontSize: 12,
            color: TEXT_PRIMARY,
          }}
        >
          <strong>{format(tip.value)}</strong>
          <span style={{ color: TEXT_SECONDARY }}>{` · ${shortDate(tip.date)}`}</span>
        </div>
      )}
    </div>
  );
}
