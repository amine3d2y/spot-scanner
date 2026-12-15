import type { Candle } from "../candles/types";

export interface Pivot { index: number; price: number; time: number }

/**
 * Confirmed pivots only: a pivot needs `right` candles after it, so the newest `right`
 * candles can never be pivots (no look-ahead, no repainting).
 * High: strictly higher than the `left` candles before, and >= the `right` candles after.
 */
export function findPivots(candles: Candle[], left = 3, right = 3): { highs: Pivot[]; lows: Pivot[] } {
  const highs: Pivot[] = [];
  const lows: Pivot[] = [];
  for (let i = left; i < candles.length - right; i++) {
    const c = candles[i]!;
    let isHigh = true, isLow = true;
    for (let j = 1; j <= left; j++) {
      if (!(c.high > candles[i - j]!.high)) isHigh = false;
      if (!(c.low < candles[i - j]!.low)) isLow = false;
    }
    for (let j = 1; j <= right; j++) {
      if (!(c.high >= candles[i + j]!.high)) isHigh = false;
      if (!(c.low <= candles[i + j]!.low)) isLow = false;
    }
    if (isHigh) highs.push({ index: i, price: c.high, time: c.openTime });
    if (isLow) lows.push({ index: i, price: c.low, time: c.openTime });
  }
  return { highs, lows };
}

export type Structure = "UP" | "DOWN" | "RANGE";

/** UP = higher high + higher low; DOWN = lower high + lower low; otherwise RANGE. */
export function classifyStructure(highs: Pivot[], lows: Pivot[]): Structure {
  if (highs.length < 2 || lows.length < 2) return "RANGE";
  const [h1, h2] = [highs[highs.length - 2]!, highs[highs.length - 1]!];
  const [l1, l2] = [lows[lows.length - 2]!, lows[lows.length - 1]!];
  if (h2.price > h1.price && l2.price > l1.price) return "UP";
  if (h2.price < h1.price && l2.price < l1.price) return "DOWN";
  return "RANGE";
}
