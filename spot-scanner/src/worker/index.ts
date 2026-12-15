import cron from "node-cron";
import { getEnv } from "../lib/env";
import { runMigrations } from "../lib/db/migrate";
import { runRegimeIfStale, runRegimeJob } from "./jobs/regime";
import { startMoversLoop } from "./jobs/movers";
import { runOutcomesJob } from "./jobs/outcomes";
import { runScan4hIfMissed, runScan4hJob } from "./jobs/scan-4h";

/**
 * Registered jobs:
 *   regime    (phase 3) 4H close + 15s
 *   scan-4h   (phase 4-6) 4H close
 *   movers    (phase 5) every few minutes, code only
 *   outcomes  (phase 7)
 */
const safe = (name: string, fn: () => Promise<unknown>) => async () => {
  try { await fn(); } catch (e) { console.error(`[${name}] failed:`, e instanceof Error ? e.message : e); }
};

async function main() {
  const env = getEnv();
  if (!env.WORKER_ENABLED) { console.log("[worker] disabled (WORKER_ENABLED=false)"); return; }
  await runMigrations();
  console.log("[worker] started");

  // seconds field: second 15 of minute 0 of every 4th hour (UTC)
  cron.schedule("15 0 0,4,8,12,16,20 * * *", safe("regime+scan-4h", async () => { await runRegimeJob(); await runScan4hJob(); }), { timezone: "UTC" });
  cron.schedule("20 */5 * * * *", safe("outcomes", runOutcomesJob), { timezone: "UTC" });
  cron.schedule("*/10 * * * *", () => console.log(`[worker] heartbeat ${new Date().toISOString()}`), { timezone: "UTC" });

  await safe("regime", runRegimeIfStale)();
  startMoversLoop();
  void safe("outcomes", runOutcomesJob)();
  await safe("scan-4h", runScan4hIfMissed)();
}

main().catch((e) => { console.error("[worker] fatal", e); process.exit(1); });
