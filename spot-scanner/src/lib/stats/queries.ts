import type { AnyDb } from "../db/types";
import { listSignals } from "../signals/queries";
import { computeStats, type StatRow } from "./compute";

export async function getStats(db: AnyDb) {
  const items = await listSignals(db, { limit: 5000 });
  const rows: StatRow[] = items.map(({ signal: s, outcome: o, review: r }) => ({
    status: s.status, verdict: s.verdict, strategy: s.strategy, regimeState: s.regimeState, confidence: s.confidence,
    entered: !!o?.enteredZoneAt, rResult: o?.rResult ?? null, durationMinutes: o?.durationMinutes ?? null,
    review: r?.action ?? null,
  }));
  return computeStats(rows);
}
