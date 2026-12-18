import type { Candle } from "../candles/types";
import { buildContext } from "../detectors/context";
import { rvolAt } from "../indicators/volume";

export type PrefilterLevel = "OFF" | "LOOSE" | "STRICT";
export type PrefilterReason = "FREEFALL" | "DEAD_VOLUME" | "FAR_FROM_SUPPORT";

export const PREFILTER_RVOL_WINDOW = 12;
export const PREFILTER_MIN_MEDIAN_RVOL = 0.6;
export const PREFILTER_FREEFALL_LOOKBACK = 20;
export const PREFILTER_MAX_SUPPORT_ATR = 6;

export interface PrefilterResult {
  /** null => worth a look. The filter only drops what does not deserve one; it never picks a strategy. */
  skip: PrefilterReason | null;
  /** Ranking inputs (not filters): relative volume of the last candle, and % distance down to the nearest support. */
  rvol: number;
  distFromSupportPct: number;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Cheap, code-only screen before any AI call. `c4h` must be CLOSED candles (at least 210).
 *  OFF:    nothing is dropped.
 *  LOOSE:  (a) free fall: below EMA200, DOWN structure and no confirmed swing low in the last 20 candles;
 *          (b) dead volume: median RVOL of the last 12 candles below 0.6.
 *  STRICT: LOOSE plus (c) price more than 6 ATR above the nearest structural support (no support below => not dropped).
 */
export function prefilterSymbol(c4h: Candle[], level: PrefilterLevel): PrefilterResult {
  const ctx = buildContext(c4h);
  const n = ctx.c.length, close = ctx.last.close;
  const supports = ctx.levels.filter((l) => l <= close);
  const nearest = supports.length ? Math.max(...supports) : null;
  const supportRef = nearest ?? Math.min(...ctx.c.slice(-48).map((k) => k.low));
  const out: Omit<PrefilterResult, "skip"> = { rvol: ctx.rvol, distFromSupportPct: ((close - supportRef) / close) * 100 };
  if (level === "OFF") return { skip: null, ...out };

  const noRecentLow = !ctx.lows.some((p) => p.index >= n - PREFILTER_FREEFALL_LOOKBACK);
  if (close < ctx.ema200 && ctx.structure === "DOWN" && noRecentLow) return { skip: "FREEFALL", ...out };

  const rv: number[] = [];
  for (let i = n - PREFILTER_RVOL_WINDOW; i < n; i++) { const v = rvolAt(ctx.c, i); if (Number.isFinite(v)) rv.push(v); }
  if (!rv.length || median(rv) < PREFILTER_MIN_MEDIAN_RVOL) return { skip: "DEAD_VOLUME", ...out };

  if (level === "STRICT" && nearest !== null && (close - nearest) / ctx.atr > PREFILTER_MAX_SUPPORT_ATR) return { skip: "FAR_FROM_SUPPORT", ...out };
  return { skip: null, ...out };
}
