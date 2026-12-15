import { desc } from "drizzle-orm";
import { getBinance } from "../binance";
import type { BinanceClient } from "../binance/client";
import { getUniverse } from "../binance/universe";
import { getDb } from "../db/client";
import { marketRegimes } from "../db/schema";
import { getSettings } from "../settings";
import { computeBreadth } from "./breadth";
import { analyzeTimeframe } from "./btc-structure";
import { computeRegime } from "./score";
import type { RegimeResult } from "./types";

const BREADTH_SAMPLE = 150; // top symbols by volume
const MIN_BREADTH_SAMPLE = 20;

/** Fetch (closed candles only) + compute. No DB writes. */
export async function calculateMarketRegime(client: BinanceClient, minQuoteVolume: number): Promise<RegimeResult> {
  const [btc1dC, btc4hC, universe] = await Promise.all([
    client.getClosedKlines("BTCUSDT", "1d", 300),
    client.getClosedKlines("BTCUSDT", "4h", 300),
    getUniverse(client, { minQuoteVolume }),
  ]);

  const sample = universe.symbols.slice(0, BREADTH_SAMPLE);
  const bySymbol = new Map<string, Awaited<ReturnType<BinanceClient["getClosedKlines"]>>>();
  await Promise.all(
    sample.map(async (s) => {
      try { bySymbol.set(s.symbol, await client.getClosedKlines(s.symbol, "4h", 120)); }
      catch { /* skip a failing symbol; breadth uses what it got */ }
    }),
  );

  const breadth = computeBreadth(bySymbol, universe.symbols.map((s) => s.priceChangePercent));
  if (breadth.sample < MIN_BREADTH_SAMPLE) {
    throw new Error(`عيّنة الاتساع صغيرة (${breadth.sample}) — لا يمكن حساب حالة السوق بثقة`);
  }
  return computeRegime({ btc1d: analyzeTimeframe(btc1dC), btc4h: analyzeTimeframe(btc4hC), breadth });
}

export async function getLatestRegime() {
  const [row] = await getDb().select().from(marketRegimes).orderBy(desc(marketRegimes.computedAt)).limit(1);
  return row ?? null;
}

/** Compute, store, and report whether the state changed (consumed by alerts in phase 8). */
export async function computeAndStoreRegime() {
  const settings = await getSettings();
  const previous = await getLatestRegime();
  const result = await calculateMarketRegime(getBinance(), settings.minQuoteVolume);
  const [row] = await getDb().insert(marketRegimes).values({
    state: result.state, score: result.score, tradeable: result.tradeable,
    reason: result.reason, details: result.details,
  }).returning();
  return { row: row!, previous, changed: !!previous && previous.state !== result.state };
}
