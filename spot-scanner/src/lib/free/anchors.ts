import type { Candle } from "../candles/types";
import { atr as calcAtr } from "../indicators/atr";
import { ema } from "../indicators/ema";
import type { FreeAnchors } from "./types";

const finite = (n: number) => Number.isFinite(n) && n > 0;
const uniqueSorted = (values: number[]) => [...new Set(values.filter(finite))].sort((a, b) => a - b);

function pivots(candles: Candle[], side: "high" | "low", radius = 2): number[] {
  const out: number[] = [];
  for (let i = radius; i < candles.length - radius; i++) {
    const v = candles[i]![side];
    let extreme = true;
    for (let j = i - radius; j <= i + radius; j++) {
      if (j === i) continue;
      if (side === "high" ? candles[j]![side] >= v : candles[j]![side] <= v) { extreme = false; break; }
    }
    if (extreme) out.push(v);
  }
  return out;
}

function cluster(values: number[], tolerance: number): number[] {
  const sorted = uniqueSorted(values);
  const groups: number[][] = [];
  for (const value of sorted) {
    const last = groups.at(-1);
    if (last && value - last[last.length - 1]! <= tolerance) last.push(value);
    else groups.push([value]);
  }
  return groups.map(g => g.reduce((a, b) => a + b, 0) / g.length);
}

/** Structural prices are computed only from the supplied closed candles. */
export function buildFreeAnchors(candles: Candle[]): FreeAnchors {
  if (candles.length < 3) throw new Error("يلزم ثلاث شموع 4H على الأقل لحساب anchors");
  const recent = candles.slice(-120);
  const closes = candles.map(c => c.close);
  const atrSeries = calcAtr(candles, 14);
  const atr = atrSeries.at(-1)!;
  if (!finite(atr)) throw new Error("بيانات غير كافية لحساب ATR");
  const ema50v = ema(closes, 50).at(-1)!;
  const ema200v = ema(closes, 200).at(-1)!;
  const highs = pivots(recent, "high"), lows = pivots(recent, "low");
  const tolerance = Math.max(atr * 0.25, recent.at(-1)!.close * 0.001);
  const levels = cluster([...highs, ...lows], tolerance);
  const price = recent.at(-1)!.close;
  const supports = levels.filter(x => x <= price).sort((a,b)=>b-a);
  const resistances = levels.filter(x => x > price).sort((a,b)=>a-b);

  const zones: FreeAnchors["activeZones"] = [];
  // Unfilled bullish fair-value gaps in the recent closed-candle history.
  for (let i = Math.max(2, recent.length - 80); i < recent.length; i++) {
    const a = recent[i - 2]!, c = recent[i]!;
    if (c.low > a.high && c.low - a.high <= atr * 3) {
      const gapLow = a.high;
      const laterCandles = recent.slice(i + 1);
      const fullyFilled = laterCandles.some(candle => candle.low <= gapLow);
      if (!fullyFilled) zones.push({ kind: "FVG", low: gapLow, high: c.low });
    }
  }
  // Recent bearish candle immediately preceding a bullish expansion: a conservative demand/OB proxy.
  for (let i = Math.max(1, recent.length - 40); i < recent.length; i++) {
    const prev = recent[i - 1]!, cur = recent[i]!;
    if (prev.close < prev.open && cur.close > cur.open && cur.close - cur.open >= atr * 0.8 && cur.close > prev.high) {
      zones.push({ kind: "OB", low: prev.low, high: prev.open });
    }
  }
  const tail = recent.slice(-40);
  const rangeHigh = Math.max(...tail.map(c => c.high));
  const rangeLow = Math.min(...tail.map(c => c.low));
  const sources: FreeAnchors["sources"] = [];
  const add = (priceValue: number, source: string) => { if (finite(priceValue)) sources.push({ price: priceValue, source }); };
  highs.forEach(v => add(v, "confirmed_swing_high"));
  lows.forEach(v => add(v, "confirmed_swing_low"));
  levels.forEach(v => add(v, "clustered_level"));
  if (finite(ema50v)) add(ema50v, "ema50");
  if (finite(ema200v)) add(ema200v, "ema200");
  zones.forEach(z => { add(z.low, `${z.kind}_low`); add(z.high, `${z.kind}_high`); });
  add(rangeHigh, "recent_range_high"); add(rangeLow, "recent_range_low");
  const values = uniqueSorted([...sources.map(x => x.price), ...recent.flatMap(c => [c.open, c.high, c.low, c.close])]);
  return {
    values, sources, atr, ema50: finite(ema50v) ? ema50v : null, ema200: finite(ema200v) ? ema200v : null,
    supports, resistances, activeZones: zones.slice(-12), rangeHigh, rangeLow,
  };
}
