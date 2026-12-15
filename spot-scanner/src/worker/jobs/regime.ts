import { getAlertDeps, notifyRegimeChange, safeNotify } from "../../lib/alerts/notify";
import { computeAndStoreRegime, getLatestRegime } from "../../lib/regime/service";

const FOUR_H = 4 * 60 * 60 * 1000;

/** Recompute the market regime (run right after each 4H close). */
export async function runRegimeJob() {
  const t0 = Date.now();
  const { row, previous, changed } = await computeAndStoreRegime();
  console.log(`[regime] ${row.state} score=${row.score} tradeable=${row.tradeable}${changed ? " (CHANGED)" : ""} in ${Date.now() - t0}ms`);
  if (changed && previous) {
    await safeNotify("regime", async () => notifyRegimeChange(await getAlertDeps(), previous.state, row.state, row.reason));
  }
  return { row, changed };
}

/** On boot: compute if there is none, or the latest one predates the last 4H boundary. */
export async function runRegimeIfStale() {
  const latest = await getLatestRegime();
  const boundary = Math.floor(Date.now() / FOUR_H) * FOUR_H;
  if (!latest || latest.computedAt.getTime() < boundary) await runRegimeJob();
}
