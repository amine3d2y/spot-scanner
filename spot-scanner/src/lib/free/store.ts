import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { aiUsageFree, signals } from "../db/schema";
import type { FreeClaimMeta, FreeSignalPatch, FreeSignalStore } from "./pipeline";

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Postgres store for FREE signals (mode = FREE). The strategy is unknown before the model answers, so the slot
 * is claimed with the placeholder X and the real strategy is written on completion. Because of that the unique
 * index alone cannot stop a second analysis of the same candle: claim() refuses when ANY FREE row exists for it.
 */
export function createFreeDbStore(): FreeSignalStore {
  return {
    async claim(m: FreeClaimMeta) {
      const db = getDb();
      const at = new Date(m.candleCloseTime);
      const [existing] = await db.select({ id: signals.id }).from(signals)
        .where(and(eq(signals.symbol, m.symbol), eq(signals.timeframe, "4h"), eq(signals.candleCloseTime, at), eq(signals.mode, "FREE")))
        .limit(1);
      if (existing) return null;
      const [row] = await db.insert(signals).values({
        symbol: m.symbol, timeframe: "4h", candleCloseTime: at, strategy: "X", mode: "FREE",
        regimeState: m.regimeState as "BULL" | "NEUTRAL" | "BEAR" | "RISKY",
        reducedRisk: m.reducedRisk, promptVersion: m.promptVersion, model: m.model,
        status: "PENDING", codeLevels: m.codeLevels, rvol: m.rvol, distFromSupport: m.distFromSupportPct,
      }).onConflictDoNothing().returning({ id: signals.id });
      return row?.id ?? null;
    },
    async complete(id, p: FreeSignalPatch) {
      await getDb().update(signals).set({
        status: p.status, verdict: p.verdict ?? null,
        ...(p.strategy ? { strategy: p.strategy } : {}),
        ...(p.strategyName ? { strategyName: p.strategyName } : {}),
        entryLow: p.entryLow ?? null, entryHigh: p.entryHigh ?? null, stopLoss: p.stopLoss ?? null,
        t1: p.t1 ?? null, t2: p.t2 ?? null, t3: p.t3 ?? null, rr: p.rr ?? null, confidence: p.confidence ?? null,
        conditionsMet: p.conditionsMet ?? null, conditionsMissing: p.conditionsMissing ?? null,
        reasoning: p.reasoning ?? null, invalidation: p.invalidation ?? null, waitFor: p.waitFor ?? null,
        rejectReason: p.rejectReason ?? null, aiJson: p.aiJson ?? null,
        ...(p.codeLevels ? { codeLevels: p.codeLevels } : {}),
      }).where(eq(signals.id, id));
    },
    async release(id) { await getDb().delete(signals).where(eq(signals.id, id)); },
    async todayCalls() {
      const [row] = await getDb().select().from(aiUsageFree).where(eq(aiUsageFree.day, today()));
      return row?.calls ?? 0;
    },
    async addUsage(calls, tokensIn, tokensOut) {
      await getDb().insert(aiUsageFree).values({ day: today(), calls, tokensIn, tokensOut })
        .onConflictDoUpdate({
          target: aiUsageFree.day,
          set: {
            calls: sql`${aiUsageFree.calls} + ${calls}`,
            tokensIn: sql`${aiUsageFree.tokensIn} + ${tokensIn}`,
            tokensOut: sql`${aiUsageFree.tokensOut} + ${tokensOut}`,
          },
        });
    },
  };
}
