import { getDb } from "../../lib/db/client";
import { lastClosed4hBoundary } from "../../lib/candles/closed";
import { hasScanForBoundary, markStaleRuns } from "../../lib/scan/runs";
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

/** On boot: scan the current 4H candle only if it has not been scanned yet (interrupted runs are retried). */
export async function runScan4hIfMissed() {
  const db = getDb();
  const closed = await markStaleRuns(db);
  if (closed) console.log(`[scan-4h] closed ${closed} interrupted run(s) from a previous worker`);
  if (!(await hasScanForBoundary(db, new Date(lastClosed4hBoundary())))) await runScan4hJob();
}
