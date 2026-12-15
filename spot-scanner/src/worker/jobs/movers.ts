import { getAlertDeps, notifyNewMovers, safeNotify } from "../../lib/alerts/notify";
import { getSettings } from "../../lib/settings";
import { runMoversScan } from "../../lib/movers/service";

let running = false;

/** Code-only scan (no AI). Skipped if the previous run is still going. */
export async function runMoversJob() {
  if (running) { console.log("[movers] previous run still active, skipping"); return; }
  running = true;
  const t0 = Date.now();
  try {
    const r = await runMoversScan();
    if (r.recorded.length) await safeNotify("movers", async () => notifyNewMovers(await getAlertDeps(), r.recorded));
    console.log(`[movers] scanned=${r.scanned} detected=${r.detected} recorded=${r.recorded.length} in ${Date.now() - t0}ms`);
  } finally { running = false; }
}

/** Self-rescheduling loop so the interval can be changed from settings without a restart. */
export function startMoversLoop() {
  const tick = async () => {
    let minutes = 3;
    try { await runMoversJob(); minutes = (await getSettings()).moversIntervalMinutes; }
    catch (e) { console.error("[movers] failed:", e instanceof Error ? e.message : e); }
    setTimeout(tick, Math.max(1, minutes) * 60_000);
  };
  void tick();
}
