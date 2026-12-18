import type { RegimeStateName } from "../regime/types";
import type { FreeStrategy } from "./schema";

export interface FreeModePolicy {
  allowedStrategies: FreeStrategy[];
  reducedRisk: boolean;
  newSignals: boolean;
}

/**
 * FREE-mode counterpart of regimePolicy(). Kept separate on purpose: regimePolicy() belongs to CODE_REVIEW and is not touched.
 *  BULL / NEUTRAL: every category. BEAR: rebounds and reversals only, reduced risk. RISKY: no signals.
 */
export function freeModePolicy(state: RegimeStateName): FreeModePolicy {
  switch (state) {
    case "BULL":
    case "NEUTRAL":
      return { allowedStrategies: ["PULLBACK", "SWEEP", "BREAKOUT_RETEST", "REVERSAL", "BOUNCE", "OTHER"], reducedRisk: false, newSignals: true };
    case "BEAR":
      return { allowedStrategies: ["SWEEP", "REVERSAL", "BOUNCE"], reducedRisk: true, newSignals: true };
    case "RISKY":
      return { allowedStrategies: [], reducedRisk: true, newSignals: false };
  }
}
