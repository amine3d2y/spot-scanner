// One-off: npm run outcomes:recompute
// Re-evaluates all signals (open and closed) with the execution model in the settings (fill model + fees + slippage).
import { getBinance } from "../lib/binance";
import { closeDb, getDb } from "../lib/db/client";
import { runMigrations } from "../lib/db/migrate";
import { recomputeOutcomes } from "../lib/outcomes/recompute";
import { getSettings } from "../lib/settings";

async function main() {
  await runMigrations();
  const settings = await getSettings();
  const exec = { fillModel: settings.fillModel, feePct: settings.feePct, slippagePct: settings.slippagePct };
  console.log(`[recompute] model=${exec.fillModel} fee=${exec.feePct}% slippage=${exec.slippagePct}% expiry=${settings.signalExpiryDays}d`);
  const client = getBinance();
  const s = await recomputeOutcomes(
    getDb(),
    (symbol, from, to) => client.getClosedKlinesRange(symbol, "15m", from, to),
    settings.signalExpiryDays, exec, Date.now(), (m) => console.log(`[recompute] ${m}`),
  );
  console.log(`[recompute] done total=${s.total} recomputed=${s.recomputed} statusChanged=${s.statusChanged} failed=${s.failed}`);
  if (s.failed) console.log(`[recompute] failed: ${s.failedSymbols.join(", ")} (re-run to retry; the operation is idempotent)`);
}

main().then(() => closeDb()).then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
