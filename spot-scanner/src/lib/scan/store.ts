import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { signals } from "../db/schema";
import { getTodayCalls, recordUsage } from "../ai/usage";
import type { SignalPatch, SignalStore } from "./pipeline";

/** Postgres store. The unique index (symbol, timeframe, candle_close_time, strategy) is the idempotency guard. */
export function createDbStore(): SignalStore {
  return {
    async claim(c, meta) {
      const [row] = await getDb().insert(signals).values({
        symbol: c.symbol, timeframe: c.timeframe, candleCloseTime: new Date(c.candleCloseTime),
        strategy: c.strategy, strategyName: c.strategyName,
        regimeState: meta.regimeState as "BULL" | "NEUTRAL" | "BEAR" | "RISKY",
        reducedRisk: meta.reducedRisk, promptVersion: meta.promptVersion, model: meta.model,
        status: "PENDING", codeLevels: c as unknown as Record<string, unknown>,
        rvol: c.rvol, distFromSupport: c.distFromSupportPct,
      }).onConflictDoNothing().returning({ id: signals.id });
      return row?.id ?? null;
    },
    async complete(id, p: SignalPatch) {
      await getDb().update(signals).set({
        status: p.status, verdict: p.verdict ?? null,
        entryLow: p.entryLow ?? null, entryHigh: p.entryHigh ?? null, stopLoss: p.stopLoss ?? null,
        t1: p.t1 ?? null, t2: p.t2 ?? null, t3: p.t3 ?? null, rr: p.rr ?? null, confidence: p.confidence ?? null,
        conditionsMet: p.conditionsMet ?? null, conditionsMissing: p.conditionsMissing ?? null,
        reasoning: p.reasoning ?? null, invalidation: p.invalidation ?? null, waitFor: p.waitFor ?? null,
        rejectReason: p.rejectReason ?? null, aiJson: p.aiJson ?? null,
      }).where(eq(signals.id, id));
    },
    async release(id) { await getDb().delete(signals).where(eq(signals.id, id)); },
    todayCalls: getTodayCalls,
    addUsage: (calls, tin, tout) => recordUsage(tin, tout, calls),
  };
}
