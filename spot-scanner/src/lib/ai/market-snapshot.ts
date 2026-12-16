import type { Candle } from "../candles/types";
import { ema } from "../indicators/ema";
import { rsi } from "../indicators/rsi";

export const SNAPSHOT_BARS_4H = 48;
export const SNAPSHOT_BARS_1H = 24;
/** Indicator series are context for the last stretch only, to keep the payload small. */
export const SNAPSHOT_INDICATOR_BARS = 12;

/** [openTime, open, high, low, close, volume] */
export type CompactCandle = [number, number, number, number, number, number];

export interface MarketSnapshot {
  recent_candles_4h: CompactCandle[];
  recent_candles_1h: CompactCandle[];
  ema50_4h?: number[];
  rsi14_4h?: number[];
  ema50_1h?: number[];
  rsi14_1h?: number[];
}

const round = (v: number, decimals: number) => Number(v.toFixed(decimals));

/** Decimal places needed to represent `v` as Binance quoted it (ignores float noise). */
function decimalsOf(v: number): number {
  for (let d = 0; d < 12; d++) {
    if (Math.abs(round(v, d) - v) <= Math.abs(v) * 1e-12) return d;
  }
  return 12;
}

function priceDecimals(candles: Candle[]): number {
  let max = 0;
  for (const c of candles) max = Math.max(max, decimalsOf(c.open), decimalsOf(c.high), decimalsOf(c.low), decimalsOf(c.close));
  return max;
}

/** The last `n` values, or undefined unless all `n` are available (indicator warmed up). */
function readyTail(series: number[], n: number, decimals: number): number[] | undefined {
  if (series.length < n) return undefined;
  const tail = series.slice(-n);
  return tail.every(Number.isFinite) ? tail.map((v) => round(v, decimals)) : undefined;
}

function frame(candles: Candle[], bars: number) {
  const recent = candles.slice(-bars);
  const decimals = priceDecimals(recent);
  const closes = candles.map((c) => c.close);
  return {
    candles: recent.map((c): CompactCandle => [
      c.openTime, round(c.open, decimals), round(c.high, decimals), round(c.low, decimals), round(c.close, decimals), round(c.volume, 2),
    ]),
    // Computed on the full history, then trimmed, so the values are properly warmed up.
    ema50: readyTail(ema(closes, 50), SNAPSHOT_INDICATOR_BARS, decimals),
    rsi14: readyTail(rsi(closes, 14), SNAPSHOT_INDICATOR_BARS, 1),
  };
}

/**
 * Compact numeric view of the market, shared by CODE_REVIEW and (later) FREE mode.
 * Inputs must be closed candles in ascending order. 1h candles that closed after the
 * last 4h candle are dropped (a late or catch-up scan would otherwise leak them in).
 * These numbers are context only: they are never part of allowed_prices.
 */
export function buildMarketSnapshot(c4h: Candle[], c1h: Candle[]): MarketSnapshot {
  const asOf = c4h.at(-1)?.closeTime ?? -Infinity;
  const h4 = frame(c4h, SNAPSHOT_BARS_4H);
  const h1 = frame(c1h.filter((c) => c.closeTime <= asOf), SNAPSHOT_BARS_1H);
  return {
    recent_candles_4h: h4.candles,
    recent_candles_1h: h1.candles,
    ...(h4.ema50 && { ema50_4h: h4.ema50 }),
    ...(h4.rsi14 && { rsi14_4h: h4.rsi14 }),
    ...(h1.ema50 && { ema50_1h: h1.ema50 }),
    ...(h1.rsi14 && { rsi14_1h: h1.rsi14 }),
  };
}
