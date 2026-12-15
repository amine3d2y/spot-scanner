import cron from "node-cron";
import { getEnv } from "../lib/env";
import { runMigrations } from "../lib/db/migrate";
import { runRegimeIfStale, runRegimeJob } from "./jobs/regime";
import { startMoversLoop } from "./jobs/movers";
import { runOutcomesJob } from "./jobs/outcomes";
import { runScan4hIfMissed, runScan4hJob } from "./jobs/scan-4h";
import { startHttpServer } from "./http";

/**
 * Registered jobs:
 *   regime + scan-4h  at every 4H close (+15s): market regime, then detectors -> AI -> validation
 *   movers            every `movers_interval_minutes` (default 3), code only
 *   outcomes          every 5 minutes: signal tracking + live entry-zone alerts
 * On boot: migrations, then catch up on anything missed for the current 4H candle.
 */
const safe = (name: string, fn: () => Promise<unknown>) => async () => {
  try { await fn(); } catch (e) { console.error(`[${name}] failed:`, e instanceof Error ? e.message : e); }
};

async function main() {
  // Bind the port FIRST so Render's port scan / health check passes while migrations and the first scan run.
  const server = startHttpServer();
  const shutdown = (sig: string) => {
    console.log(`[worker] ${sig} received, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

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
