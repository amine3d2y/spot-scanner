import type { Candle } from "../candles/types";

export type ZoneKind = "FVG" | "OB" | "DEMAND";
export interface Zone {
  kind: ZoneKind;
  low: number;
  high: number;
  /** Candle index of the zone's origin. */
  index: number;
  /** Index from which "has price come back to it already?" is evaluated (end of the impulse). */
  formedAt: number;
}

/** Bullish fair-value gap: candle[i].low > candle[i-2].high. Active until price trades through its bottom. */
export function findFVG(c: Candle[], atrArr: number[], minAtr = 0.2): Zone[] {
  const out: Zone[] = [];
  for (let i = 2; i < c.length; i++) {
    const low = c[i - 2]!.high, high = c[i]!.low;
    if (!(high > low)) continue;
    const a = atrArr[i] ?? NaN;
    if (Number.isFinite(a) && high - low < minAtr * a) continue;
    out.push({ kind: "FVG", low, high, index: i - 1, formedAt: i });
  }
  return out;
}

/**
 * Bullish order block: the last bearish candle before an up-impulse that closes at least 1 ATR
 * above that candle's high within 3 candles. Zone = lower wick to body top.
 */
export function findOrderBlocks(c: Candle[], atrArr: number[]): Zone[] {
  const out: Zone[] = [];
  for (let i = 1; i < c.length - 1; i++) {
    const k = c[i]!;
    const a = atrArr[i] ?? NaN;
    if (!Number.isFinite(a) || !(k.close < k.open)) continue;
    for (let j = i + 1; j <= Math.min(i + 3, c.length - 1); j++) {
      if (c[j]!.close >= k.high + a) {
        out.push({ kind: "OB", low: k.low, high: k.open, index: i, formedAt: j });
        break;
      }
    }
  }
  return out;
}

/** Demand: a confirmed swing-low candle that launched a rally of >= 2 ATR within 6 candles. */
export function findDemandZones(c: Candle[], atrArr: number[], pivotLowIdx: number[]): Zone[] {
  const out: Zone[] = [];
  for (const p of pivotLowIdx) {
    const a = atrArr[p] ?? NaN;
    if (!Number.isFinite(a)) continue;
    const end = Math.min(p + 6, c.length - 1);
    let maxHigh = -Infinity;
    for (let j = p + 1; j <= end; j++) maxHigh = Math.max(maxHigh, c[j]!.high);
    const k = c[p]!;
    if (maxHigh - k.low >= 2 * a) out.push({ kind: "DEMAND", low: k.low, high: Math.max(k.open, k.close), index: p, formedAt: end });
  }
  return out;
}

/**
 * Zones still valid at the last candle:
 *  - never closed below the zone's bottom after forming, and
 *  - untouched between the end of the impulse and the candle BEFORE the last
 *    (the last closed candle is allowed to be the first return).
 */
export function activeZones(zones: Zone[], c: Candle[]): Zone[] {
  const n = c.length;
  return zones.filter((z) => {
    for (let k = z.formedAt + 1; k < n; k++) {
      if (c[k]!.close < z.low) return false;
      if (k < n - 1 && c[k]!.low <= z.high) return false;
    }
    return true;
  });
}

export const overlaps = (a: Zone, b: Zone) => a.low <= b.high && b.low <= a.high;
