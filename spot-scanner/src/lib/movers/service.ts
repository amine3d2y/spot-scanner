import { and, desc, eq, gte, lt } from "drizzle-orm";
import { getBinance } from "../binance";
import type { BinanceClient } from "../binance/client";
import { getUniverse } from "../binance/universe";
import { resolveAi } from "../ai/provider";
import { loadPrompt } from "../ai/prompt-loader";
import { getTodayCalls, recordUsage } from "../ai/usage";
import { getDb } from "../db/client";
import { movers, scanRuns } from "../db/schema";
import { getEnv } from "../env";
import { getLatestRegime } from "../regime/service";
import { getSettings } from "../settings";
import { evaluateMover, shouldRecord, type MoverDetection } from "./detect";
import { buildWatchPlan } from "./plan";
import type { WatchPlan } from "./plan-view";
import { reviewMoverPlans, type ReviewableMover } from "./review";

const TOP_BY_VOLUME = 150;
const MAX_HOT_EXTRA = 100;
const RETENTION_DAYS = 7;

/** Fetch + evaluate. No DB writes. Candidates: top coins by volume plus any coin already up 5%+ in 24h. */
export async function scanMovers(client: BinanceClient, minQuoteVolume: number, now = Date.now(), minRr = 2) {
  const universe = await getUniverse(client, { minQuoteVolume });
  const top = universe.symbols.slice(0, TOP_BY_VOLUME);
  const topSet = new Set(top.map((s) => s.symbol));
  const hot = universe.symbols
    .filter((s) => !topSet.has(s.symbol) && s.priceChangePercent >= 5)
    .sort((a, b) => b.priceChangePercent - a.priceChangePercent)
    .slice(0, MAX_HOT_EXTRA);
  const candidates = [...top, ...hot];

  const detections: MoverDetection[] = [];
  let failed = 0;
  await Promise.all(candidates.map(async (s) => {
    try {
      const candles = await client.getClosedKlines(s.symbol, "15m", 120);
      const d = evaluateMover(s.symbol, s.lastPrice, candles, now);
      if (d) {
        // Item 4: code-only watch plan for EARLY movers; dropped (null) when the stop is too far or RR too low.
        const p = buildWatchPlan(d, candles, s.lastPrice, now, minRr);
        d.watchPlan = "plan" in p ? p.plan : null;
        detections.push(d);
      }
    } catch { failed++; }
  }));
  return { scanned: candidates.length - failed, failed, detections };
}

/** Store only new/escalated movers (see shouldRecord) and report what was stored. */
export async function recordMovers(
  detections: MoverDetection[], cooldownMinutes: number, regimeState: typeof movers.$inferInsert["regimeState"],
): Promise<Array<MoverDetection & { id: number }>> {
  const db = getDb();
  const since = new Date(Date.now() - cooldownMinutes * 60_000);
  const recent = await db.select().from(movers).where(gte(movers.detectedAt, since));
  const prevBySymbol = new Map<string, { tier: number; class: "EARLY" | "EXTENDED" }>();
  for (const r of recent) {
    const p = prevBySymbol.get(r.symbol);
    if (!p || r.tier > p.tier || (r.class === "EXTENDED" && p.class === "EARLY")) prevBySymbol.set(r.symbol, { tier: r.tier, class: r.class });
  }
  const fresh = detections.filter((d) => shouldRecord(prevBySymbol.get(d.symbol), d));
  if (!fresh.length) return [];
  const rows = await db.insert(movers).values(fresh.map((d) => ({
    symbol: d.symbol, window: d.window, changePct: d.changePct, tier: d.tier, rvol: d.rvol,
    class: d.class, pullbackZone: d.pullbackZone, note: d.note, regimeState, watchPlan: d.watchPlan ?? null,
  }))).returning({ id: movers.id, symbol: movers.symbol });
  const idBySymbol = new Map(rows.map((r) => [r.symbol, r.id]));
  return fresh.map((d) => ({ ...d, id: idBySymbol.get(d.symbol)! }));
}

/**
 * Setting `moversAiReview` (off by default): the model reviews each newly recorded plan through the shared path and the
 * same daily cap. The review is stored inside the plan (watch_plan.aiReview). Never throws: a failure leaves the code plan as is.
 */
async function reviewRecorded(fresh: Array<MoverDetection & { id: number }>, minRr: number, dailyCap: number, regimeState: string | null) {
  const withPlan = fresh.filter((d): d is ReviewableMover => !!d.watchPlan);
  if (!withPlan.length) return;
  try {
    const env = getEnv();
    const resolved = resolveAi(env);
    if (!resolved) return;
    const bad = regimeState === "BEAR" || regimeState === "RISKY";
    const reviews = await reviewMoverPlans(withPlan, {
      client: getBinance(), ai: resolved.client, model: resolved.model, prompt: loadPrompt(env.PROMPT_VERSION),
      regime: { state: regimeState ?? "NEUTRAL", reducedRisk: bad }, minRr, dailyCap,
      usage: { todayCalls: getTodayCalls, addUsage: (calls, tin, tout) => recordUsage(tin, tout, calls) },
    });
    for (const m of withPlan) {
      const review = reviews.get(m.id);
      if (!review) continue;
      const plan: WatchPlan = { ...m.watchPlan, aiReview: review };
      m.watchPlan = plan;
      await getDb().update(movers).set({ watchPlan: plan }).where(eq(movers.id, m.id));
    }
  } catch (e) {
    console.warn("[movers] AI review skipped:", e instanceof Error ? e.message : e);
  }
}

export async function runMoversScan() {
  const db = getDb();
  const [run] = await db.insert(scanRuns).values({ kind: "MOVERS" }).returning();
  try {
    const settings = await getSettings();
    const { scanned, detections } = await scanMovers(getBinance(), settings.minQuoteVolume, Date.now(), settings.minRr);
    const regime = await getLatestRegime();
    const fresh = await recordMovers(detections, settings.cooldownMinutes, regime?.state ?? null);
    if (settings.moversAiReview) await reviewRecorded(fresh, settings.minRr, settings.dailyAiCap, regime?.state ?? null);
    await db.delete(movers).where(lt(movers.detectedAt, new Date(Date.now() - RETENTION_DAYS * 86_400_000)));
    await db.update(scanRuns).set({ finishedAt: new Date(), status: "OK", symbolsScanned: scanned, candidates: fresh.length })
      .where(eq(scanRuns.id, run!.id));
    return { scanned, detected: detections.length, recorded: fresh };
  } catch (e) {
    await db.update(scanRuns).set({ finishedAt: new Date(), status: "FAILED", error: e instanceof Error ? e.message : String(e) })
      .where(eq(scanRuns.id, run!.id));
    throw e;
  }
}

/** Latest row per symbol within `hours`, strongest first. */
export async function getRecentMovers(hours = 24) {
  const rows = await getDb().select().from(movers)
    .where(and(gte(movers.detectedAt, new Date(Date.now() - hours * 3_600_000))))
    .orderBy(desc(movers.detectedAt));
  const seen = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!seen.has(r.symbol)) seen.set(r.symbol, r);
  return [...seen.values()].sort((a, b) => b.tier - a.tier || b.changePct - a.changePct);
}
