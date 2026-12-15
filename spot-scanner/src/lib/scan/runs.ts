import { and, eq, inArray, lt } from "drizzle-orm";
import type { AnyDb } from "../db/types";
import { scanRuns } from "../db/schema";

export const STALE_RUN_MINUTES = 30;

/**
 * A worker that died mid-run (deploy, crash) leaves a RUNNING row behind. Without this, the next boot would
 * believe that 4H candle was already scanned and skip it. Returns how many rows were closed.
 */
export async function markStaleRuns(db: AnyDb, now = Date.now()): Promise<number> {
  const rows = await db.update(scanRuns)
    .set({ status: "FAILED", finishedAt: new Date(now), error: "انقطع التشغيل قبل الانتهاء (إعادة تشغيل العامل)" })
    .where(and(eq(scanRuns.status, "RUNNING"), lt(scanRuns.startedAt, new Date(now - STALE_RUN_MINUTES * 60_000))))
    .returning({ id: scanRuns.id });
  return rows.length;
}

/** True when this 4H candle already has a finished (OK) or still-running scan. SKIPPED/FAILED runs are retried. */
export async function hasScanForBoundary(db: AnyDb, boundary: Date): Promise<boolean> {
  const done = await db.select({ id: scanRuns.id }).from(scanRuns)
    .where(and(eq(scanRuns.kind, "4H"), eq(scanRuns.candleCloseTime, boundary), inArray(scanRuns.status, ["OK", "RUNNING"])))
    .limit(1);
  return done.length > 0;
}
