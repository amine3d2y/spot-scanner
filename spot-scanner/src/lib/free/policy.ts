import type { FreeStrategy } from "./types";

export type FreeRegime = "BULL" | "NEUTRAL" | "BEAR" | "RISKY";
export interface FreePolicy {
  allowedStrategies: FreeStrategy[];
  reducedRisk: boolean;
  newSignals: boolean;
}

/** Independent FREE policy. Do not replace or mutate regimePolicy used by CODE_REVIEW. */
export function freeModePolicy(state: FreeRegime): FreePolicy {
  if (state === "RISKY") return { allowedStrategies: [], reducedRisk: true, newSignals: false };
  if (state === "BEAR") return { allowedStrategies: ["SWEEP", "REVERSAL", "BOUNCE"], reducedRisk: true, newSignals: true };
  return {
    allowedStrategies: ["PULLBACK", "SWEEP", "BREAKOUT_RETEST", "REVERSAL", "BOUNCE", "OTHER"],
    reducedRisk: false,
    newSignals: true,
  };
}
