import type { AnyDb } from "../db/types";
import { listSignals } from "../signals/queries";
import { readConfirm1h } from "../signals/confirm-1h";
import { computeStats, type SignalMode, type StatRow } from "./compute";

type Outcome = Awaited<ReturnType<typeof listSignals>>[number]["outcome"];

/**
 * Legacy-model baseline of one outcome. Rows written before the execution-model columns existed (TOUCH, no costs)
 * ARE the baseline; newer rows carry it in touch_entered_at / touch_r_gross.
 */
export function touchBaseline(o: Outcome): Pick<StatRow, "touchEntered" | "rResultTouchGross"> {
  if (!o) return { touchEntered: false, rResultTouchGross: null };
  if (o.fillModel === "TOUCH" && o.costPct === 0) return { touchEntered: !!o.enteredZoneAt, rResultTouchGross: o.rResult };
  return { touchEntered: !!o.touchEnteredAt, rResultTouchGross: o.touchRGross };
}

export async function getStats(db: AnyDb, mode: SignalMode = "CODE_REVIEW") {
  // The mode filter must run in SQL: otherwise newer rows of the other mode would push this mode's rows past the limit.
  const items = await listSignals(db, { limit: 5000, mode });
  const rows: StatRow[] = items.map(({ signal: s, outcome: o, review: r }) => ({
    mode: s.mode, status: s.status, verdict: s.verdict, strategy: s.strategy, regimeState: s.regimeState, confidence: s.confidence,
    entered: !!o?.enteredZoneAt, rResult: o?.rResult ?? null, durationMinutes: o?.durationMinutes ?? null,
    review: r?.action ?? null,
    confirmed1h: readConfirm1h(s.codeLevels)?.ok ?? null,
    ...touchBaseline(o),
  }));
  return computeStats(rows, mode);
}
