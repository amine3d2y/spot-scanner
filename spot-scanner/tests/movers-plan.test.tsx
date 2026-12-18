import { describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { sql, getTableColumns } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import MoverCard from "@/components/MoverCard";
import * as M from "@/lib/alerts/messages";
import type { AiClient } from "@/lib/ai/analyze";
import type { BinanceClient } from "@/lib/binance/client";
import { MAX_RISK_PCT } from "@/lib/detectors/index";
import { buildTargets, computeRR } from "@/lib/detectors/levels";
import { atr } from "@/lib/indicators/atr";
import { lastValid } from "@/lib/indicators/ema";
import { evaluateMover, type MoverDetection } from "@/lib/movers/detect";
import { buildWatchPlan, STOP_ATR_MULT } from "@/lib/movers/plan";
import { PLAN_LABEL_CODE, type WatchPlan } from "@/lib/movers/plan-view";
import { reviewMoverPlans, type ReviewableMover, type ReviewDeps } from "@/lib/movers/review";
import { scanMovers } from "@/lib/movers/service";
import { settings } from "@/lib/db/schema";
import { settingsPatchSchema } from "@/lib/settings-schema";
import { fromCloses, zigzag } from "./helpers";

const M15 = 15 * 60_000;
const NOW = Date.UTC(2026, 0, 10, 12, 0, 0);
const flat = (n: number, p = 100) => Array.from({ length: n }, () => p);
const series = (closes: number[], now = NOW) => fromCloses(closes, { step: M15, startTime: now - closes.length * M15, rangePct: 0.004 });

/** Quiet day, then +6% in the last hour on strong volume: an EARLY mover with a pullback zone. */
function earlyCandles() {
  const c = series([...flat(116), 102, 104, 105, 106]);
  for (let i = 116; i < 120; i++) c[i]!.volume = 400;
  return c;
}
const extendedCandles = () => series([...flat(100), ...Array.from({ length: 20 }, (_, i) => 100 + i * 1.5)]);

describe("buildWatchPlan (code only)", () => {
  const candles = earlyCandles();
  const det = evaluateMover("AAAUSDT", 106, candles, NOW)!;

  it("builds entry = zone, stop = zone.low - 0.25 ATR(15m), targets via buildTargets, RR via computeRR", () => {
    expect(det.class).toBe("EARLY");
    const r = buildWatchPlan(det, candles, 106, NOW, 2);
    expect("plan" in r).toBe(true);
    const p = (r as { plan: WatchPlan }).plan;
    const z = det.pullbackZone!, a = lastValid(atr(candles, 14))!;
    expect(p.entryLow).toBe(z.low);
    expect(p.entryHigh).toBe(z.high);
    expect(p.stopLoss).toBeCloseTo(z.low - STOP_ATR_MULT * a, 10);
    expect(STOP_ATR_MULT).toBe(0.25);
    const mid = (z.low + z.high) / 2;
    expect(p.rr).toBeCloseTo(computeRR(z.low, z.high, p.stopLoss, p.t2), 10);
    // every target is at least 1R above the midpoint, exactly what buildTargets guarantees
    expect(p.t1).toBeGreaterThanOrEqual(mid + (mid - p.stopLoss) - 1e-9);
    expect([p.t1, p.t2, p.t3]).toEqual(buildTargets(mid, p.stopLoss, [p.t1, p.t2, p.t3]));
    expect(p.riskPct).toBeLessThanOrEqual(MAX_RISK_PCT);
    expect(p.aiReview ?? null).toBeNull();
  });

  it("keeps the prices in chronological/price order: stop < entry < t1 < t2 < t3", () => {
    const p = (buildWatchPlan(det, candles, 106, NOW, 2) as { plan: WatchPlan }).plan;
    expect(p.stopLoss).toBeLessThan(p.entryLow);
    expect(p.entryLow).toBeLessThan(p.entryHigh);
    expect(p.entryHigh).toBeLessThan(p.t1);
    expect(p.t1).toBeLessThan(p.t2);
    expect(p.t2).toBeLessThan(p.t3);
    expect(p.entryHigh).toBeLessThan(106); // the zone is below the live price
  });

  it("rejects the plan when the stop is farther than MAX_RISK_PCT", () => {
    const wide: MoverDetection = { ...det, pullbackZone: { low: 70, high: 100, basis: "FIB" } };
    const r = buildWatchPlan(wide, series(flat(120)), 130, NOW, 2);
    expect("reason" in r && r.reason).toContain(String(MAX_RISK_PCT));
  });

  it("rejects the plan when RR is below the minimum", () => {
    const r = buildWatchPlan(det, candles, 106, NOW, 50);
    expect("reason" in r && r.reason).toContain("العائد/المخاطرة");
  });

  it("never plans an EXTENDED mover, even with a zone", () => {
    const ext = evaluateMover("CCCUSDT", 130, extendedCandles(), NOW)!;
    expect(ext.class).toBe("EXTENDED");
    expect(ext.pullbackZone).not.toBeNull();
    const r = buildWatchPlan(ext, extendedCandles(), 130, NOW, 2);
    expect("reason" in r).toBe(true);
  });

  it("does not change the classification or the detection fields (evaluateMover adds no plan)", () => {
    expect(det.watchPlan).toBeUndefined();
    expect(det.note).toContain("راقب فقط");
  });
});

describe("scanMovers attaches plans", () => {
  const tickers = [
    { symbol: "EARLYUSDT", lastPrice: 106, priceChangePercent: 6, quoteVolume: 5e6 },
    { symbol: "RUNUSDT", lastPrice: 130, priceChangePercent: 30, quoteVolume: 4e6 },
  ];
  const client = {
    getExchangeSymbols: async () => tickers.map((t) => ({ symbol: t.symbol, status: "TRADING", baseAsset: t.symbol.replace("USDT", ""), quoteAsset: "USDT", isSpotTradingAllowed: true })),
    getTickers: async () => tickers,
    getClosedKlines: async (s: string) => (s === "EARLYUSDT" ? earlyCandles() : extendedCandles()),
  } as unknown as BinanceClient;

  it("gives EARLY a plan and EXTENDED none", async () => {
    const r = await scanMovers(client, 1_000_000, NOW);
    const by = Object.fromEntries(r.detections.map((d) => [d.symbol, d]));
    expect(by.EARLYUSDT!.class).toBe("EARLY");
    expect(by.EARLYUSDT!.watchPlan).not.toBeNull();
    expect(by.RUNUSDT!.class).toBe("EXTENDED");
    expect(by.RUNUSDT!.watchPlan).toBeNull();
  });

  it("drops the plan (null) when minRr is not met, keeping the mover itself", async () => {
    const r = await scanMovers(client, 1_000_000, NOW, 50);
    expect(r.detections.find((d) => d.symbol === "EARLYUSDT")!.watchPlan).toBeNull();
  });
});

describe("AI review of a plan (moversAiReview)", () => {
  const plan: WatchPlan = { price: 100, entryLow: 96, entryHigh: 98, stopLoss: 95, t1: 101, t2: 103, t3: 105, rr: 3, riskPct: 2.06, atr15: 0.4, basis: "FIB", aiReview: null };
  const mover = (id: number, tier: 5 | 10 | 15 = 5): ReviewableMover => ({
    id, symbol: `C${id}USDT`, window: "1h", changePct: 6, tier, rvol: 2, class: "EARLY", pullbackZone: { low: 96, high: 98, basis: "FIB" }, note: "", watchPlan: plan,
  });
  const reply = (over: Record<string, unknown> = {}) => JSON.stringify({
    verdict: "WATCH", confidence: 60, entry_low: 96, entry_high: 98, stop_loss: 95, t1: 101, t2: 103, t3: 105, rr: 3,
    conditions_met: ["a"], conditions_missing: [], reasoning: "ok", invalidation: "x", wait_for: "y", evidence: ["e"], concerns: ["c"], ...over,
  });
  const deps = (text: string, startCalls = 0, dailyCap = 40) => {
    const complete = vi.fn(async () => ({ text, tokensIn: 10, tokensOut: 5 }));
    const state = { calls: startCalls, tin: 0, tout: 0 };
    const c4h = fromCloses(zigzag(260, 100, 0, 0.02));
    const d: ReviewDeps = {
      client: { getClosedKlines: async () => c4h } as unknown as ReviewDeps["client"],
      ai: { complete } as AiClient, model: "m", prompt: { version: "v2", schemaVersion: 2, system: "s", marketSnapshot: false },
      regime: { state: "NEUTRAL", reducedRisk: false }, minRr: 2, dailyCap,
      usage: { todayCalls: async () => state.calls, addUsage: async (n, i, o) => { state.calls += n; state.tin += i; state.tout += o; } },
    };
    return { d, complete, state };
  };

  it("reviews through analyzeCandidate + validateAiOutput and counts the usage", async () => {
    const { d, complete, state } = deps(reply());
    const out = await reviewMoverPlans([mover(1)], d);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(out.get(1)).toMatchObject({ status: "OK", verdict: "WATCH", confidence: 60, rejectReason: null, concerns: ["c"] });
    expect(state).toMatchObject({ calls: 1, tin: 10, tout: 5 });
  });

  it("rejects a reply whose price is not one the code sent", async () => {
    const { d } = deps(reply({ stop_loss: 94.2 }));
    const out = await reviewMoverPlans([mover(1)], d);
    expect(out.get(1)!.status).toBe("REJECTED");
    expect(out.get(1)!.rejectReason).toContain("stop_loss");
  });

  it("respects the shared daily cap and reviews the strongest movers first", async () => {
    const { d, complete } = deps(reply(), 39, 40);
    const out = await reviewMoverPlans([mover(1, 5), mover(2, 15), mover(3, 10)], d);
    expect(complete).toHaveBeenCalledTimes(1);
    expect([...out.keys()]).toEqual([2]);
  });

  it("makes no call at all when the cap is already used", async () => {
    const { d, complete } = deps(reply(), 40, 40);
    expect((await reviewMoverPlans([mover(1)], d)).size).toBe(0);
    expect(complete).not.toHaveBeenCalled();
  });

  it("a failing symbol does not stop the others", async () => {
    const { d, complete } = deps(reply());
    const good = d.client.getClosedKlines;
    d.client = { getClosedKlines: async (s: string, i: never, l?: number) => { if (s === "C1USDT") throw new Error("boom"); return good(s, i, l); } } as unknown as ReviewDeps["client"];
    const out = await reviewMoverPlans([mover(1, 15), mover(2, 10)], d);
    expect([...out.keys()]).toEqual([2]);
    expect(complete).toHaveBeenCalledTimes(1);
  });
});

describe("defaults keep today's behaviour", () => {
  it("moversAiReview is off by default and accepted by the settings schema", () => {
    expect(getTableColumns(settings).moversAiReview.default).toBe(false);
    expect(settingsPatchSchema.safeParse({ moversAiReview: true }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ moversAiReview: "yes" }).success).toBe(false);
  });

  it("migration 0006 adds the columns without touching existing rows", async () => {
    const db = drizzle(new PGlite());
    await migrate(db, { migrationsFolder: "./drizzle" });
    await db.execute(sql`INSERT INTO settings (id) VALUES (1)`);
    await db.execute(sql`INSERT INTO movers (symbol, "window", change_pct, tier, class) VALUES ('AAAUSDT', '1h', 6, 5, 'EARLY')`);
    const s = await db.execute(sql`SELECT movers_ai_review FROM settings WHERE id = 1`);
    const m = await db.execute(sql`SELECT watch_plan FROM movers`);
    expect(s.rows[0]).toMatchObject({ movers_ai_review: false });
    expect(m.rows[0]).toMatchObject({ watch_plan: null });
  });
});

describe("card and alert wording", () => {
  const plan: WatchPlan = { price: 106, entryLow: 102.5, entryHigh: 103.8, stopLoss: 102.1, t1: 106.2, t2: 107.3, t3: 108.1, rr: 4.2, riskPct: 0.8, atr15: 0.4, basis: "FIB", aiReview: null };
  const view = { symbol: "AAAUSDT", window: "1h", changePct: 6, tier: 5, rvol: 3, pullbackZone: { low: 102.5, high: 103.8, basis: "FIB" }, note: "راقب فقط", detectedAt: new Date() };

  it("MoverCard labels the plan as not analysed by AI", () => {
    const html = renderToStaticMarkup(<MoverCard m={{ ...view, class: "EARLY", watchPlan: plan }} />);
    expect(html).toContain(PLAN_LABEL_CODE);
    expect(html).toContain("watch-plan");
  });
  it("MoverCard shows no plan for EXTENDED and keeps 'لا تطارد' wording", () => {
    const html = renderToStaticMarkup(<MoverCard m={{ ...view, class: "EXTENDED", note: "لا تطارد — انتظر تراجعاً", watchPlan: plan }} />);
    expect(html).not.toContain("watch-plan");
    expect(html).toContain("لا تطارد");
  });
  it("MoverCard without a plan renders as before", () => {
    expect(renderToStaticMarkup(<MoverCard m={{ ...view, class: "EARLY" }} />)).not.toContain("watch-plan");
  });
  it("an AI-reviewed plan says so, and a rejected review is flagged", () => {
    const ok = { ...plan, aiReview: { status: "OK" as const, verdict: "WATCH" as const, confidence: 60, reasoning: "r", evidence: [], concerns: [], rejectReason: null, promptVersion: "v2", model: "m" } };
    expect(renderToStaticMarkup(<MoverCard m={{ ...view, class: "EARLY", watchPlan: ok }} />)).toContain("راجعها الذكاء الاصطناعي");
    const bad = { ...ok, aiReview: { ...ok.aiReview, status: "REJECTED" as const, rejectReason: "سعر مخترع" } };
    expect(renderToStaticMarkup(<MoverCard m={{ ...view, class: "EARLY", watchPlan: bad }} />)).toContain("سعر مخترع");
  });
  it("the mover alert carries the plan only for EARLY", () => {
    const early = M.newMover({ ...view, class: "EARLY", watchPlan: plan });
    expect(early.body).toContain(PLAN_LABEL_CODE);
    expect(early.body).toContain("RR: 4.20");
    expect(M.newMover({ ...view, class: "EXTENDED", watchPlan: plan }).body).not.toContain(PLAN_LABEL_CODE);
    expect(M.newMover({ ...view, class: "EARLY" }).body).not.toContain(PLAN_LABEL_CODE);
  });
});
