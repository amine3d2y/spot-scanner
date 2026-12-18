import type { Candle } from "../candles/types";
import { buildMarketSnapshot, type MarketSnapshot } from "../ai/market-snapshot";
import { MAX_ENTRY_ABOVE_PRICE, MAX_ENTRY_BELOW_PRICE } from "../ai/validate";
import { MAX_RISK_PCT } from "../detectors/index";
import type { FreeAnchors } from "./anchors";
import type { FreeStrategy } from "./schema";

export interface FreePayloadInput {
  symbol: string;
  c4h: Candle[];
  c1h: Candle[];
  regime: { state: string; reducedRisk: boolean };
  allowedStrategies: FreeStrategy[];
  anchors: FreeAnchors;
  minRr: number;
}

/**
 * Facts the FREE model sees: the numeric market snapshot, the regime, the allowed categories and
 * code-computed anchors. No entry, stop, target or candidate: the model must find the setup itself.
 */
export function buildFreePayload(i: FreePayloadInput): Record<string, unknown> & MarketSnapshot {
  const last = i.c4h[i.c4h.length - 1]!;
  return {
    symbol: i.symbol,
    timeframe: "4h",
    as_of_close_time: last.closeTime,
    last_close: last.close,
    market_regime: i.regime.state,
    reduced_risk: i.regime.reducedRisk,
    allowed_strategies: i.allowedStrategies,
    min_rr: i.minRr,
    limits: {
      max_risk_pct: MAX_RISK_PCT,
      max_entry_above_price_pct: MAX_ENTRY_ABOVE_PRICE * 100,
      max_entry_below_price_pct: MAX_ENTRY_BELOW_PRICE * 100,
    },
    anchors: i.anchors,
    ...buildMarketSnapshot(i.c4h, i.c1h),
  };
}
