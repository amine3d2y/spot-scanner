import type { Candle } from "../candles/types";
import { atr } from "../indicators/atr";
import { ema, lastValid } from "../indicators/ema";
import { rsi } from "../indicators/rsi";
import { findPivots } from "../indicators/swings";
import { activeZones, findDemandZones, findFVG, findOrderBlocks, type Zone } from "../detectors/zones";
import type { WatchPlan } from "./plan-view";

/** Movers are code-only watch items. They are never trade signals. */

export const WINDOW_MS = { "1h": 3_600_000, "4h": 14_400_000, "24h": 86_400_000 } as const;
export type MoverWindow = keyof typeof WINDOW_MS;
export type MoverTier = 5 | 10 | 15;
export type MoverClass = "EARLY" | "EXTENDED";

const M15 = 15 * 60_000;

export interface PullbackZone { low: number; high: number; basis: "OB" | "FVG" | "DEMAND" | "FIB" }

export interface MoverDetection {
  symbol: string;
  window: MoverWindow;
  changePct: number;
  tier: MoverTier;
  rvol: number | null;
  class: MoverClass;
  pullbackZone: PullbackZone | null;
  note: string;
  /** Item 4: filled by scanMovers (see plan.ts), never by evaluateMover. EARLY movers only. */
  watchPlan?: WatchPlan | null;
}

export function tierOf(pct: number): MoverTier | null {
  if (pct >= 15) return 15;
  if (pct >= 10) return 10;
  if (pct >= 5) return 5;
  return null;
}

/**
 * Reference price for a window = close of the newest CLOSED 15m candle that ended at or before
 * (now - window). Granularity is therefore up to 15 minutes. Returns null when the history has a gap there.
 */
export function refIndex(candles: Candle[], now: number, windowMs: number): number {
  const target = now - windowMs;
  for (let i = candles.length - 1; i >= 0; i--) {
    if (candles[i]!.closeTime <= target) return target - candles[i]!.closeTime <= 2 * M15 ? i : -1;
  }
  return -1;
}

export function windowChangePct(candles: Candle[], price: number, now: number, w: MoverWindow): number | null {
  const i = refIndex(candles, now, WINDOW_MS[w]);
  if (i < 0) return null;
  const ref = candles[i]!.close;
  return ref > 0 ? ((price - ref) / ref) * 100 : null;
}

/** Volume of the last hour (4 closed 15m candles) divided by the mean of the previous hourly blocks (up to 20). */
export function hourlyRvol(candles: Candle[], blockSize = 4, maxBlocks = 20): number | null {
  const blocks: number[] = [];
  for (let end = candles.length; end - blockSize >= 0 && blocks.length < maxBlocks + 1; end -= blockSize) {
    let s = 0;
    for (let k = end - blockSize; k < end; k++) s += candles[k]!.volume;
    blocks.push(s);
  }
  if (blocks.length < 6) return null;
  const [recent, ...prev] = blocks;
  const mean = prev.reduce((a, b) => a + b, 0) / prev.length;
  return mean > 0 ? recent! / mean : null;
}

export interface ClassifyInput { changePct: number; change24h: number; price: number; ema96: number | null; rsi15: number | null }

/** EXTENDED if the move already ran far; otherwise EARLY. Reasons are shown to the user. */
export function classify(i: ClassifyInput): { class: MoverClass; reasons: string[] } {
  const reasons: string[] = [];
  if (i.changePct >= 15) reasons.push("صعود 15%+ في النافذة");
  if (i.change24h >= 20) reasons.push("صعود 24س يتجاوز 20%");
  if (i.ema96 && i.price / i.ema96 - 1 >= 0.08) reasons.push("السعر أعلى من متوسط 24س بأكثر من 8%");
  // RSI(15m) spikes on any sharp hourly pump, so it only counts once the move is already 10%+
  if (i.rsi15 !== null && i.rsi15 >= 85 && i.changePct >= 10) reasons.push("RSI (15د) فوق 85");
  return { class: reasons.length ? "EXTENDED" : "EARLY", reasons };
}

/**
 * Where a pullback could be watched: the 38.2%-61.8% retracement of the impulse, tightened to an
 * active OB/FVG/Demand zone (15m) when one overlaps it. Always below the current price.
 */
export function pullbackZone(candles: Candle[], price: number, startIdx: number): PullbackZone | null {
  const slice = candles.slice(startIdx);
  if (slice.length < 3) return null;
  const low = Math.min(...slice.map((c) => c.low));
  const high = Math.max(...slice.map((c) => c.high));
  const range = high - low;
  if (!(range > 0) || low <= 0) return null;
  const fibLow = high - 0.618 * range, fibHigh = high - 0.382 * range;

  const atrArr = atr(candles, 14);
  const { lows } = findPivots(candles, 3, 3);
  const zones: Zone[] = activeZones(
    [...findFVG(candles, atrArr), ...findOrderBlocks(candles, atrArr), ...findDemandZones(candles, atrArr, lows.map((p) => p.index))],
    candles,
  ).filter((z) => z.index >= startIdx && z.low <= fibHigh && z.high >= fibLow && z.high < price);

  if (zones.length) {
    const z = zones.sort((a, b) => b.high - a.high)[0]!;
    return { low: Math.max(z.low, fibLow), high: Math.min(z.high, fibHigh), basis: z.kind };
  }
  return fibHigh < price ? { low: fibLow, high: fibHigh, basis: "FIB" } : null;
}

/** Pure: everything is decided from closed 15m candles plus the live price. */
export function evaluateMover(symbol: string, price: number, candles: Candle[], now: number): MoverDetection | null {
  if (candles.length < 30 || !(price > 0)) return null;

  let best: { w: MoverWindow; pct: number; tier: MoverTier } | null = null;
  const changes = {} as Record<MoverWindow, number | null>;
  for (const w of Object.keys(WINDOW_MS) as MoverWindow[]) {
    const pct = windowChangePct(candles, price, now, w);
    changes[w] = pct;
    const tier = pct === null ? null : tierOf(pct);
    if (pct !== null && tier && (!best || tier > best.tier || (tier === best.tier && pct > best.pct))) best = { w, pct, tier };
  }
  if (!best) return null;

  const closes = candles.map((c) => c.close);
  const cls = classify({
    changePct: best.pct,
    change24h: changes["24h"] ?? best.pct,
    price,
    ema96: lastValid(ema(closes, 96)),
    rsi15: lastValid(rsi(closes, 14)),
  });
  const rvol = hourlyRvol(candles);

  const startIdx = Math.max(0, refIndex(candles, now, WINDOW_MS[best.w]));
  const zone = pullbackZone(candles, price, startIdx);

  const parts = cls.class === "EXTENDED" ? ["لا تطارد — انتظر تراجعاً", ...cls.reasons] : ["راقب فقط"];
  if (rvol !== null && rvol < 1.5) parts.push("حجم ضعيف");
  return {
    symbol, window: best.w, changePct: Math.round(best.pct * 100) / 100, tier: best.tier,
    rvol: rvol === null ? null : Math.round(rvol * 100) / 100,
    class: cls.class, pullbackZone: zone, note: parts.join(" · "),
  };
}

/** Avoid spamming: record again only on a higher tier, or when an EARLY mover turns EXTENDED. */
export function shouldRecord(prev: { tier: number; class: MoverClass } | undefined, next: { tier: number; class: MoverClass }): boolean {
  if (!prev) return true;
  return next.tier > prev.tier || (prev.class === "EARLY" && next.class === "EXTENDED");
}
