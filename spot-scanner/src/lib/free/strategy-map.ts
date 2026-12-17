import type { FreeStrategy } from "./types";
import type { Strategy } from "../detectors/types";

const FREE_TO_DB: Record<FreeStrategy, Strategy> = {
  PULLBACK: "A",
  SWEEP: "B",
  BREAKOUT_RETEST: "C",
  REVERSAL: "D",
  BOUNCE: "E",
  OTHER: "X",
};

export function toStoredFreeStrategy(strategy: FreeStrategy): Strategy {
  return FREE_TO_DB[strategy];
}
