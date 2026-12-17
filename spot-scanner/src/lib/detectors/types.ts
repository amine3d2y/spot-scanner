export type Strategy = "A" | "B" | "C" | "D" | "E" | "X";

export interface Confirmation {
  tf: "1h";
  ok: boolean;
  detail: string;
  /** Informational (alerts/UI only, never sent to the model). Absent on signals stored before item 7. */
  refLevel?: number;
  /** High of the last closed 1H candle: the next 1H candle must close above this too. */
  lastHigh?: number;
  /** closeTime (ms) of the last closed 1H candle used. */
  lastCloseTime?: number;
}

/** What a detector produces before shared level math (targets, RR, ...) is applied. */
export interface RawSetup {
  strategy: Strategy;
  strategyName: string;
  zoneKind: string;
  entryLow: number;
  entryHigh: number;
  stopLoss: number;
  /** Extra target levels computed by the detector (e.g. measured move). */
  extraTargets?: number[];
  conditionsMet: string[];
  conditionsMissing: string[];
  confirmation: Confirmation;
  baseConfidence: "NORMAL" | "LOW";
}

export interface Candidate extends Omit<RawSetup, "extraTargets"> {
  symbol: string;
  timeframe: "4h";
  candleCloseTime: number; // closeTime (ms) of the last CLOSED 4H candle used
  price: number;           // last closed 4H close
  targets: [number, number, number];
  /** Reward/risk to T2, measured from the entry-zone midpoint. See computeRR(). */
  rr: number;
  rvol: number;
  /** % distance from the last close down to the nearest support at/below it. */
  distFromSupportPct: number;
  reducedRisk: boolean;
  levels: { supports: number[]; resistances: number[]; ema50: number; ema200: number; atr: number };
}

export type SetupOutcome = { setup: RawSetup } | { reason: string };
