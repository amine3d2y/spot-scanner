import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../../lib/db/client";
import { scanRuns } from "../../lib/db/schema";
import { lastClosed4hBoundary } from "../../lib/candles/closed";
import { runScan4h } from "../../lib/scan/scan4h";

let running = false;

/** 4H scan: detectors -> AI -> validation -> DB. Runs right after the regime job. */
export async function runScan4hJob() {
  if (running) { console.log("[scan-4h] previous run still active, skipping"); return; }
  running = true;
  const t0 = Date.now();
  try {
    const r = await runScan4h();
    if ("skipped" in r) console.log(`[scan-4h] skipped (${r.skipped})`);
    else console.log(`[scan-4h] scanned=${r.scanned} candidates=${r.candidates} ${JSON.stringify(r.summary)} in ${Date.now() - t0}ms`);
  } finally { running = false; }
}

/** On boot: scan the current 4H candle only if it has not been scanned yet. */
export async function runScan4hIfMissed() {
  const boundary = new Date(lastClosed4hBoundary());
  const done = await getDb().select({ id: scanRuns.id }).from(scanRuns)
    .where(and(eq(scanRuns.kind, "4H"), eq(scanRuns.candleCloseTime, boundary), inArray(scanRuns.status, ["OK", "RUNNING"]))).limit(1);
  if (done.length === 0) await runScan4hJob();
}
