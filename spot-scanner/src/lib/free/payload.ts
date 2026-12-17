import type { Candle } from "../candles/types";
import { buildMarketSnapshot } from "../ai/market-snapshot";
import { buildFreeAnchors } from "./anchors";
import { freeModePolicy, type FreeRegime } from "./policy";

export function buildFreePayload(input: {
  symbol: string; c4h: Candle[]; c1h: Candle[]; regime: FreeRegime;
}) {
  const { symbol, c4h, c1h, regime } = input;
  if (!c4h.length) throw new Error("لا توجد شموع 4H مغلقة");
  const candles = c4h.slice(-120);
  const anchors = buildFreeAnchors(c4h);
  const policy = freeModePolicy(regime);
  return {
    mode: "FREE" as const,
    symbol,
    timeframe: "4h" as const,
    candle_close_time: candles.at(-1)!.closeTime,
    last_close: candles.at(-1)!.close,
    market_regime: regime,
    reduced_risk: policy.reducedRisk,
    allowed_strategies: policy.allowedStrategies,
    anchors,
    market_snapshot: buildMarketSnapshot(c4h, c1h),
    recent_candles_4h_ohlc: candles.map(c => ({
      open_time: c.openTime, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume,
    })),
  };
}
