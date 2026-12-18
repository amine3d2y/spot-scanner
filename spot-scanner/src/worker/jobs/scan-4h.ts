import { getDb } from "../../lib/db/client";
import { lastClosed4hBoundary } from "../../lib/candles/closed";
import { flushNewSignalAlerts, type NewSignalInfo } from "../../lib/alerts/notify";
import { hasFreeScanForBoundary, runFreeScan4h } from "../../lib/free/scan";
import { hasScanForBoundary, markStaleRuns } from "../../lib/scan/runs";
import { runScan4h } from "../../lib/scan/scan4h";
import { getSettings } from "../../lib/settings";

let running = false;

/** FREE mode (experimental, off by default). Never throws: a failure here must not affect the CODE_REVIEW scan. */
async function runFreeScan4hJob() {
  const t0 = Date.now();
  try {
    const r = await runFreeScan4h();
    if ("skipped" in r) console.log(`[free-4h] skipped (${r.skipped})`);
    else console.log(`[free-4h] scanned=${r.scanned} queued=${r.queued} ${JSON.stringify(r.summary)} in ${Date.now() - t0}ms`);
  } catch (e) {
    console.error("[free-4h] failed:", e instanceof Error ? e.message : e);
  }
}

/** Only when FREE mode is on do CODE_REVIEW alerts wait for the FREE scan (to merge agreeing signals). Off => unchanged. */
async function freeModeOn(): Promise<boolean> {
  try { return (await getSettings()).freeModeEnabled === true; } catch { return false; }
}

/** 4H scan: detectors -> AI -> validation -> DB (CODE_REVIEW), then the FREE scan. Runs right after the regime job. */
export async function runScan4hJob() {
  if (running) { console.log("[scan-4h] previous run still active, skipping"); return; }
  running = true;
  const t0 = Date.now();
  const deferred: NewSignalInfo[] = [];
  try {
    let failure: unknown = null;
    try {
      const r = await runScan4h((await freeModeOn()) ? { deferAlerts: deferred } : {});
      if ("skipped" in r) console.log(`[scan-4h] skipped (${r.skipped})`);
      else console.log(`[scan-4h] scanned=${r.scanned} candidates=${r.candidates} ${JSON.stringify(r.summary)} in ${Date.now() - t0}ms`);
    } catch (e) { failure = e; }
    await runFreeScan4hJob();
    // Held-back CODE_REVIEW alerts go out now (also when either scan failed). One alert per symbol: see findAgreement().
    try { await flushNewSignalAlerts(deferred); } catch (e) { console.error("[scan-4h] alert flush failed:", e instanceof Error ? e.message : e); }
    if (failure) throw failure;
  } finally { running = false; }
}

/** On boot: scan the current 4H candle only if it has not been scanned yet (interrupted runs are retried). */
export async function runScan4hIfMissed() {
  const db = getDb();
  const closed = await markStaleRuns(db);
  if (closed) console.log(`[scan-4h] closed ${closed} interrupted run(s) from a previous worker`);
  const boundary = new Date(lastClosed4hBoundary());
  if (!(await hasScanForBoundary(db, boundary))) { await runScan4hJob(); return; }   // runs the FREE scan too
  // CODE_REVIEW already covered this candle: catch up on the FREE scan alone if it was missed.
  if (running || (await hasFreeScanForBoundary(db, boundary))) return;
  running = true;
  try { await runFreeScan4hJob(); } finally { running = false; }
}
