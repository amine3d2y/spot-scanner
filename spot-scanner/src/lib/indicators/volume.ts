import type { Candle } from "../candles/types";

/** Relative volume of candle `i` = its volume / mean volume of the `period` candles BEFORE it. */
export function rvolAt(candles: Candle[], i: number, period = 20): number {
  if (i < 1) return NaN;
  const from = Math.max(0, i - period);
  let sum = 0;
  for (let j = from; j < i; j++) sum += candles[j]!.volume;
  const mean = sum / (i - from);
  return mean > 0 ? candles[i]!.volume / mean : NaN;
}
