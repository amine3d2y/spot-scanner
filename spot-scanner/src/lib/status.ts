import { desc, eq } from "drizzle-orm";
import type { AnyDb } from "./db/types";
import { aiUsage, scanRuns, settings } from "./db/schema";

export interface SystemStatus {
  lastScan4h: {
    at: Date; status: string; error: string | null; candidates: number;
    /** null when that run never reached the fetch phase (skipped, or older than item 3). */
    coverage: { passed: number; scanned: number; failed: number } | null;
  } | null;
  lastMovers: { at: Date; status: string } | null;
  aiCallsToday: number;
  aiCap: number | null;
}

async function lastRun(db: AnyDb, kind: "4H" | "MOVERS") {
  const [r] = await db.select().from(scanRuns).where(eq(scanRuns.kind, kind)).orderBy(desc(scanRuns.startedAt)).limit(1);
  return r ?? null;
}

/** What the worker has been doing: the first thing to look at when the page looks empty. */
export async function getSystemStatus(db: AnyDb): Promise<SystemStatus> {
  const [s4, mv] = await Promise.all([lastRun(db, "4H"), lastRun(db, "MOVERS")]);
  const [usage] = await db.select().from(aiUsage).where(eq(aiUsage.day, new Date().toISOString().slice(0, 10)));
  const [cfg] = await db.select({ cap: settings.dailyAiCap }).from(settings).where(eq(settings.id, 1));
  return {
    lastScan4h: s4 ? { at: s4.startedAt, status: s4.status, error: s4.error, candidates: s4.candidates,
      coverage: s4.symbolsPassed !== null && s4.symbolsFailed !== null ? { passed: s4.symbolsPassed, scanned: s4.symbolsScanned, failed: s4.symbolsFailed } : null,
    } : null,
    lastMovers: mv ? { at: mv.startedAt, status: mv.status } : null,
    aiCallsToday: usage?.calls ?? 0,
    aiCap: cfg?.cap ?? null,
  };
}
