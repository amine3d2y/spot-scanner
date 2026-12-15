import type { Candle } from "../candles/types";
import { ema, lastValid } from "../indicators/ema";
import type { Breadth } from "./types";

/** true/false if computable, null if the symbol has too little history (new listing). */
export function isAboveEma50(candles: Candle[]): boolean | null {
  if (candles.length < 55) return null;
  const closes = candles.map((c) => c.close);
  const e = lastValid(ema(closes, 50));
  return e === null ? null : closes[closes.length - 1]! > e;
}

export function computeBreadth(
  candles4hBySymbol: Map<string, Candle[]>,
  changes24h: number[],
): Breadth {
  let above = 0, sample = 0;
  for (const candles of candles4hBySymbol.values()) {
    const r = isAboveEma50(candles);
    if (r === null) continue;
    sample++;
    if (r) above++;
  }
  const up = changes24h.filter((c) => c > 0).length;
  return {
    pctAboveEma50: sample ? above / sample : 0,
    pctUp24h: changes24h.length ? up / changes24h.length : 0,
    sample,
    universe: changes24h.length,
  };
}
