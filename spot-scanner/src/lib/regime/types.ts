import type { Structure } from "../indicators/swings";

export type RegimeStateName = "BULL" | "NEUTRAL" | "BEAR" | "RISKY";
export type TradeableName = "YES" | "CAUTION" | "NO";

export interface TfAnalysis {
  structure: Structure;
  close: number;
  ema50: number;
  ema200: number;
  atr: number;
  atrPct: number;     // ATR / close * 100
  lastRange: number;  // high - low of the last closed candle
  aboveEma50: boolean;
  aboveEma200: boolean;
  ema50AboveEma200: boolean;
  lastSwingHigh: number | null;
  lastSwingLow: number | null;
  candleCloseTime: number;
}

export interface Breadth {
  pctAboveEma50: number; // 0..1 over the sampled symbols (4H)
  pctUp24h: number;      // 0..1 over the whole universe
  sample: number;
  universe: number;
}

export interface RegimePolicy {
  allowedStrategies: Array<"A" | "B" | "C" | "D">;
  reducedRisk: boolean;
  newSignals: boolean;
}

export interface RegimeDetails extends Record<string, unknown> {
  btc1d: TfAnalysis;
  btc4h: TfAnalysis;
  breadth: Breadth;
  components: { btc1d: number; btc4h: number; breadth: number };
  riskyTriggers: string[];
  policy: RegimePolicy;
}

export interface RegimeResult {
  state: RegimeStateName;
  score: number;
  tradeable: TradeableName;
  reason: string;
  details: RegimeDetails;
}
