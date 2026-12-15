import type { Candle } from "../candles/types";
import { atr } from "../indicators/atr";
import { ema, lastValid } from "../indicators/ema";
import { classifyStructure, findPivots } from "../indicators/swings";
import type { TfAnalysis } from "./types";

/** Input must be CLOSED candles only (oldest -> newest), at least 200. */
export function analyzeTimeframe(candles: Candle[]): TfAnalysis {
  if (candles.length < 200) throw new Error(`يلزم 200 شمعة على الأقل لحساب EMA200 (متوفر ${candles.length})`);
  const closes = candles.map((c) => c.close);
  const ema50 = lastValid(ema(closes, 50));
  const ema200 = lastValid(ema(closes, 200));
  const atrV = lastValid(atr(candles, 14));
  if (ema50 === null || ema200 === null || atrV === null) throw new Error("تعذّر حساب المؤشرات");

  const last = candles[candles.length - 1]!;
  const { highs, lows } = findPivots(candles, 3, 3);
  return {
    structure: classifyStructure(highs, lows),
    close: last.close,
    ema50, ema200,
    atr: atrV,
    atrPct: (atrV / last.close) * 100,
    lastRange: last.high - last.low,
    aboveEma50: last.close > ema50,
    aboveEma200: last.close > ema200,
    ema50AboveEma200: ema50 > ema200,
    lastSwingHigh: highs.length ? highs[highs.length - 1]!.price : null,
    lastSwingLow: lows.length ? lows[lows.length - 1]!.price : null,
    candleCloseTime: last.closeTime,
  };
}
