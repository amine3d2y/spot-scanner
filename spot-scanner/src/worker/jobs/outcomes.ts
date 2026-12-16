import { checkEntryZones, getAlertDeps, notifyOutcomeEvents, safeNotify } from "../../lib/alerts/notify";
import { getBinance } from "../../lib/binance";
import { getDb } from "../../lib/db/client";
import { trackOutcomes } from "../../lib/outcomes/tracker";
import { getSettings } from "../../lib/settings";

let running = false;

/** Re-evaluates open signals against closed 15m candles. Cheap: klines are cached per 15m boundary. */
export async function runOutcomesJob() {
  if (running) return;
  running = true;
  try {
    const settings = await getSettings();
    const client = getBinance();
    const exec = { fillModel: settings.fillModel, feePct: settings.feePct, slippagePct: settings.slippagePct };
    const { checked, events } = await trackOutcomes(getDb(), (symbol) => client.getClosedKlines(symbol, "15m", 800), settings.signalExpiryDays, undefined, exec);
    await safeNotify("entry-zones", async () => checkEntryZones(await getAlertDeps(), await client.getTickers()));
    if (events.length) await safeNotify("outcomes", async () => notifyOutcomeEvents(await getAlertDeps(), events));
    if (events.length) console.log(`[outcomes] checked=${checked} events=${events.map((e) => `${e.symbol}:${e.type}`).join(",")}`);
    return { checked, events };
  } finally { running = false; }
}
