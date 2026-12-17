export type FreeStrategy = "PULLBACK" | "SWEEP" | "BREAKOUT_RETEST" | "REVERSAL" | "BOUNCE" | "OTHER";
export type FreeWakeType = "PRICE_BELOW" | "PRICE_ABOVE" | "CLOSE_ABOVE" | "CLOSE_BELOW" | "RVOL_ABOVE";
export interface FreeWakeCondition { type: FreeWakeType; value: number; tf: "4h" }
export interface FreeAnchors {
  values: number[];
  sources: Array<{ price: number; source: string }>;
  atr: number;
  ema50: number | null;
  ema200: number | null;
  supports: number[];
  resistances: number[];
  activeZones: Array<{ kind: "FVG" | "OB" | "DEMAND"; low: number; high: number }>;
  rangeHigh: number;
  rangeLow: number;
}
