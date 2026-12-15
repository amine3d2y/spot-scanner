import type { Candle } from "../candles/types";
import { atr as atrFn } from "../indicators/atr";
import { ema, lastValid } from "../indicators/ema";
import { findPivots, classifyStructure, type Pivot, type Structure } from "../indicators/swings";
import { rvolAt } from "../indicators/volume";

export interface Ctx {
  c: Candle[];
  last: Candle;
  atr: number;
  atrArr: number[];
  ema50: number;
  ema200: number;
  highs: Pivot[];
  lows: Pivot[];
  structure: Structure;
  /** Clustered S/R levels (from confirmed pivots, last 150 candles), ascending. */
  levels: number[];
  rvol: number;
}

/** Merge prices closer than `tol` into their average. Input need not be sorted. */
export function clusterLevels(prices: number[], tol: number): number[] {
  const s = [...prices].sort((a, b) => a - b);
  const out: number[] = [];
  let group: number[] = [];
  for (const p of s) {
    if (group.length && p - group[group.length - 1]! > tol) {
      out.push(group.reduce((a, b) => a + b, 0) / group.length);
      group = [];
    }
    group.push(p);
  }
  if (group.length) out.push(group.reduce((a, b) => a + b, 0) / group.length);
  return out;
}

/** `c` must be CLOSED candles only, oldest -> newest, at least 210. */
export function buildContext(c: Candle[]): Ctx {
  if (c.length < 210) throw new Error(`يلزم 210 شمعة على الأقل (متوفر ${c.length})`);
  const closes = c.map((x) => x.close);
  const atrArr = atrFn(c, 14);
  const atr = lastValid(atrArr)!;
  const ema50 = lastValid(ema(closes, 50))!;
  const ema200 = lastValid(ema(closes, 200))!;
  const { highs, lows } = findPivots(c, 3, 3);
  const recent = [...highs, ...lows].filter((p) => p.index >= c.length - 150).map((p) => p.price);
  return {
    c, last: c[c.length - 1]!, atr, atrArr, ema50, ema200, highs, lows,
    structure: classifyStructure(highs, lows),
    levels: clusterLevels(recent, 0.4 * atr),
    rvol: rvolAt(c, c.length - 1),
  };
}
