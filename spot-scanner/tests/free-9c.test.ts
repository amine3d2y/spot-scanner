import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/lib/db/schema";
import type { AnyDb } from "@/lib/db/types";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db/client", () => ({ getDb: () => h.db }));

import type { AiClient } from "@/lib/ai/analyze";
import { BinanceClient } from "@/lib/binance/client";
import { lastClosed4hBoundary } from "@/lib/candles/closed";
import type { Candle } from "@/lib/candles/types";
import { prefilterSymbol } from "@/lib/free/prefilter";
import { loadWatch, nextReviewCloseTime, pruneWatch, upsertWatch, decideSchedule, evaluateWake, H4_MS, type WatchRow } from "@/lib/free/schedule";
import { hasFreeScanForBoundary, loadActiveFreeSymbols, planFreeScan, rankFreeQueue, runFreeScan4h } from "@/lib/free/scan";
import type { WakeCondition } from "@/lib/free/schema";
import { fromCloses, path as pricePath, setVolume, zigzag } from "./helpers";

const BOUNDARY = lastClosed4hBoundary();
const EXPECTED = BOUNDARY - 1;               // closeTime of the 4H candle that just closed
const endingNow = (closes: number[], opts: { rangePct?: number } = {}) =>
  fromCloses(closes, { ...opts, startTime: BOUNDARY - closes.length * H4_MS });

// flat 100 -> 90 -> 100 -> 104: has a swing low at ~89.55 far below the price, and normal volume
const structured = () => endingNow(pricePath(100, [[100, 150], [90, 30], [100, 30], [104, 20]]), { rangePct: 0.01 });
// a downtrend with pivots, then 25 straight candles down: below EMA200, DOWN, and no confirmed low in the last 20
const freefall = () => endingNow([...zigzag(200, 200, -0.004, 0.05, 6), ...pricePath(0, [])].concat(
  pricePath(zigzag(200, 200, -0.004, 0.05, 6).at(-1)!, [[zigzag(200, 200, -0.004, 0.05, 6).at(-1)! * 0.8, 30]]),
), { rangePct: 0.01 });
const quiet = () => { const c = endingNow(zigzag(230, 100, 0, 0.02, 8), { rangePct: 0.01 }); setVolume(c, c.length - 12, 10); return c; };

const wake = (type: WakeCondition["type"], value: number): WakeCondition => ({ type, value, tf: "4h" });
const watchRow = (over: Partial<WatchRow> = {}): WatchRow => ({
  symbol: "AAAUSDT", lastAnalyzedCloseTime: EXPECTED - 2 * H4_MS, nextReviewCloseTime: EXPECTED + 2 * H4_MS, wakeConditions: [], lastReason: null, ...over,
});

describe("nextReviewCloseTime / decideSchedule", () => {
  const c = structured();
  it("adds N 4H candles to the analysed candle (at least 1)", () => {
    expect(nextReviewCloseTime(EXPECTED, 3)).toBe(EXPECTED + 3 * H4_MS);
    expect(nextReviewCloseTime(EXPECTED, 0)).toBe(EXPECTED + H4_MS);
  });
  it("a symbol never seen is analysed", () => expect(decideSchedule(null, c, EXPECTED)).toEqual({ analyze: true, why: "NEW" }));
  it("is skipped until next_review, with no wake condition", () => {
    expect(decideSchedule(watchRow(), c, EXPECTED)).toEqual({ analyze: false, why: "NOT_DUE" });
  });
  it("is analysed again on the first close at or after next_review (the 'N candles later' end)", () => {
    expect(decideSchedule(watchRow({ nextReviewCloseTime: EXPECTED }), c, EXPECTED)).toMatchObject({ analyze: true, why: "DUE" });
    expect(decideSchedule(watchRow({ nextReviewCloseTime: EXPECTED - H4_MS }), c, EXPECTED)).toMatchObject({ analyze: true, why: "DUE" });
    expect(decideSchedule(watchRow({ nextReviewCloseTime: EXPECTED + 1 }), c, EXPECTED)).toMatchObject({ analyze: false });
  });
  it("a wake condition brings it back early", () => {
    const d = decideSchedule(watchRow({ wakeConditions: [wake("CLOSE_ABOVE", 100)] }), c, EXPECTED);
    expect(d).toMatchObject({ analyze: true, why: "WOKEN", woken: { type: "CLOSE_ABOVE" } });
  });
});

describe("evaluateWake (closed candles since the last analysis)", () => {
  // 3 candles after the last analysis: highs 105/106/107, lows 99/98/97, closes 104/105/106
  const base = structured().slice(0, -3);
  const mk = (i: number, o: Partial<Candle>): Candle => {
    const prev = base.at(-1)!;
    const openTime = prev.openTime + (i + 1) * H4_MS;
    return { openTime, closeTime: openTime + H4_MS - 1, open: 104, high: 105, low: 99, close: 104, volume: 100, quoteVolume: 1, ...o };
  };
  const tail = [mk(0, { high: 105, low: 99, close: 104 }), mk(1, { high: 106, low: 98, close: 105 }), mk(2, { high: 107, low: 97, close: 106 })];
  const all = [...base, ...tail];
  const since = base.at(-1)!.closeTime, asOf = tail.at(-1)!.closeTime;
  const ev = (w: WakeCondition) => evaluateWake([w], all, since, asOf);

  it("PRICE_BELOW / PRICE_ABOVE count a wick as a touch", () => {
    expect(ev(wake("PRICE_BELOW", 97.5))).toMatchObject({ type: "PRICE_BELOW" });   // lowest low is 97
    expect(ev(wake("PRICE_BELOW", 96.9))).toBeNull();
    expect(ev(wake("PRICE_ABOVE", 106.5))).toMatchObject({ type: "PRICE_ABOVE" });  // highest high is 107
    expect(ev(wake("PRICE_ABOVE", 107.1))).toBeNull();
  });
  it("a wick does NOT satisfy CLOSE_ABOVE / CLOSE_BELOW", () => {
    expect(ev(wake("CLOSE_ABOVE", 106.5))).toBeNull();                              // wick reached 107, no close above 106
    expect(ev(wake("CLOSE_ABOVE", 105.5))).toMatchObject({ type: "CLOSE_ABOVE" });
    expect(ev(wake("CLOSE_BELOW", 103))).toBeNull();
    expect(ev(wake("CLOSE_BELOW", 104.5))).toMatchObject({ type: "CLOSE_BELOW" });
  });
  it("RVOL_ABOVE uses the relative volume of the new candles", () => {
    const spiked = [...base, ...tail.slice(0, 2), { ...tail[2]!, volume: 1000 }];
    expect(evaluateWake([wake("RVOL_ABOVE", 3)], spiked, since, asOf)).toMatchObject({ type: "RVOL_ABOVE" });
    expect(evaluateWake([wake("RVOL_ABOVE", 3)], all, since, asOf)).toBeNull();
  });
  it("ignores candles at or before the last analysis, and returns the first condition met", () => {
    // older candles dipped to ~90: they are not "since" the analysis (the new ones only reach 97)
    expect(evaluateWake([wake("PRICE_BELOW", 96)], all, since, asOf)).toBeNull();
    expect(evaluateWake([wake("CLOSE_BELOW", 1), wake("PRICE_ABOVE", 100)], all, since, asOf)).toMatchObject({ type: "PRICE_ABOVE" });
    expect(evaluateWake([wake("PRICE_ABOVE", 100)], all, asOf, asOf)).toBeNull();   // nothing new yet
  });
});

describe("prefilterSymbol", () => {
  it("OFF drops nothing, even a dead-volume or free-falling symbol", () => {
    expect(prefilterSymbol(quiet(), "OFF").skip).toBeNull();
    expect(prefilterSymbol(freefall(), "OFF").skip).toBeNull();
  });
  it("drops a free fall (below EMA200, DOWN structure, no confirmed low in 20 candles) in LOOSE and STRICT", () => {
    const c = freefall();
    expect(prefilterSymbol(c, "LOOSE").skip).toBe("FREEFALL");
    expect(prefilterSymbol(c, "STRICT").skip).toBe("FREEFALL");
  });
  it("drops dead volume (median RVOL of the last 12 candles < 0.6)", () => {
    expect(prefilterSymbol(quiet(), "LOOSE").skip).toBe("DEAD_VOLUME");
  });
  it("drops a price more than 6 ATR above the nearest support only in STRICT", () => {
    const c = structured();
    expect(prefilterSymbol(c, "LOOSE").skip).toBeNull();
    expect(prefilterSymbol(c, "STRICT").skip).toBe("FAR_FROM_SUPPORT");
  });
  it("returns ranking metrics", () => {
    const r = prefilterSymbol(structured(), "LOOSE");
    expect(Number.isFinite(r.rvol)).toBe(true);
    expect(r.distFromSupportPct).toBeGreaterThan(0);
  });
});

describe("planFreeScan / rankFreeQueue", () => {
  const sym = (symbol: string, c4h: Candle[] = structured()) => ({ symbol, c4h });
  const plan = (over: Partial<Parameters<typeof planFreeScan>[0]> = {}) => planFreeScan({
    symbols: [sym("A"), sym("B")], active: new Set(), watch: new Map(), level: "LOOSE", expectedCloseTime: EXPECTED, ...over,
  });

  it("queues new symbols", () => {
    const r = plan();
    expect(r.queue.map((q) => q.symbol)).toEqual(["A", "B"]);
    expect(r.stats).toMatchObject({ fresh: 2, due: 0, woken: 0, activeSignal: 0, scheduleSkipped: 0, noData: 0 });
  });
  it("skips a symbol with an active FREE signal before anything else", () => {
    const r = plan({ active: new Set(["A"]), watch: new Map([["A", watchRow({ symbol: "A", nextReviewCloseTime: EXPECTED })]]) });
    expect(r.queue.map((q) => q.symbol)).toEqual(["B"]);
    expect(r.stats.activeSignal).toBe(1);
  });
  it("skips by schedule, and counts due / woken", () => {
    const watch = new Map([
      ["A", watchRow({ symbol: "A" })],                                                          // not due
      ["B", watchRow({ symbol: "B", wakeConditions: [wake("PRICE_ABOVE", 100)] })],              // woken
      ["C", watchRow({ symbol: "C", nextReviewCloseTime: EXPECTED })],                            // due
    ]);
    const r = plan({ symbols: [sym("A"), sym("B"), sym("C")], watch });
    expect(r.queue.map((q) => q.symbol)).toEqual(["B", "C"]);
    expect(r.stats).toMatchObject({ scheduleSkipped: 1, woken: 1, due: 1 });
  });
  it("counts each prefilter reason separately", () => {
    const r = plan({ symbols: [sym("A", quiet()), sym("B", freefall()), sym("C")], level: "LOOSE" });
    expect(r.queue.map((q) => q.symbol)).toEqual(["C"]);
    expect(r.stats.prefilter).toEqual({ FREEFALL: 1, DEAD_VOLUME: 1, FAR_FROM_SUPPORT: 0 });
    expect(plan({ symbols: [sym("C")], level: "STRICT" }).stats.prefilter.FAR_FROM_SUPPORT).toBe(1);
    expect(plan({ symbols: [sym("A", quiet())], level: "OFF" }).queue.length).toBe(1);
  });
  it("counts too-short and stale data as noData", () => {
    const stale = endingNow(pricePath(100, [[104, 230]])).map((c) => ({ ...c, openTime: c.openTime - H4_MS, closeTime: c.closeTime - H4_MS }));
    const r = plan({ symbols: [sym("A", structured().slice(0, 100)), sym("B", stale), sym("C")] });
    expect(r.stats.noData).toBe(2);
    expect(r.queue.map((q) => q.symbol)).toEqual(["C"]);
  });
  it("ranks by RVOL (highest first), then by closeness to support", () => {
    const q = [
      { symbol: "a", rvol: 1, distFromSupportPct: 5 }, { symbol: "b", rvol: 3, distFromSupportPct: 9 },
      { symbol: "c", rvol: 1, distFromSupportPct: 2 }, { symbol: "d", rvol: NaN, distFromSupportPct: 1 },
    ];
    expect(rankFreeQueue(q).map((x) => x.symbol)).toEqual(["b", "c", "a", "d"]);
  });
});

describe("FREE scan against a real schema", () => {
  const pg = new PGlite();
  const db = drizzle(pg, { schema }) as unknown as AnyDb;
  const names = (n: number) => Array.from({ length: n }, (_, i) => `C${i}USDT`);
  const noTrade = (o: Record<string, unknown> = {}) => JSON.stringify({
    verdict: "NO_TRADE", strategy: null, confidence: 20, entry_low: null, entry_high: null, stop_loss: null, t1: null, t2: null, t3: null, rr: null,
    reasoning: "لا إعداد واضح", recheck_after_candles: 3, wake_conditions: [{ type: "CLOSE_ABOVE", value: 110, tf: "4h" }], ...o,
  });
  const fakeAi = (text: string) => { const calls: string[] = []; const ai: AiClient = { complete: async (r) => { calls.push(r.userText); return { text, tokensIn: 100, tokensOut: 40 }; } }; return { ai, calls }; };
  const c4h = structured();
  const c1h = fromCloses(Array.from({ length: 40 }, () => 104), { step: 3_600_000, rangePct: 0.002, startTime: BOUNDARY - 40 * 3_600_000 });
  const fakeClient = (total: number, failing: string[] = []) => {
    const c = new BinanceClient({ maxConcurrent: 4 });
    vi.spyOn(c, "getExchangeSymbols").mockResolvedValue(names(total).map((symbol) => ({ symbol, baseAsset: symbol.replace("USDT", ""), quoteAsset: "USDT", status: "TRADING" })) as never);
    vi.spyOn(c, "getTickers").mockResolvedValue(names(total).map((symbol, i) => ({ symbol, lastPrice: 1, priceChangePercent: 0, quoteVolume: 1e9 - i })));
    vi.spyOn(c, "getClosedKlines").mockImplementation(async (s, interval) => { if (failing.includes(s)) throw new Error("boom"); return interval === "1h" ? c1h : c4h; });
    return c;
  };
  const freeRuns = () => db.select().from(schema.scanRuns);
  const setFree = (p: Partial<typeof schema.settings.$inferInsert> = {}) => db.insert(schema.settings).values({ id: 1, freeModeEnabled: true, ...p }).onConflictDoUpdate({ target: schema.settings.id, set: { freeModeEnabled: true, ...p } });

  beforeAll(async () => {
    h.db = db;
    vi.stubEnv("DATABASE_URL", "postgres://unused@localhost/unused");
    await migrate(drizzle(pg), { migrationsFolder: "drizzle" });
  });
  afterAll(async () => { vi.unstubAllEnvs(); await pg.close(); });
  beforeEach(async () => {
    for (const t of [schema.scanRuns, schema.signals, schema.aiWatch, schema.aiUsageFree, schema.settings, schema.marketRegimes]) await db.delete(t);
    await db.insert(schema.marketRegimes).values({ state: "BULL", score: 80, tradeable: "YES", reason: "t", details: {} });
  });

  it("does nothing, and writes no run, when FREE mode is disabled (the default)", async () => {
    const { ai, calls } = fakeAi(noTrade());
    expect(await runFreeScan4h({ client: fakeClient(3), ai })).toEqual({ skipped: "disabled" });
    expect(await freeRuns()).toEqual([]);
    expect(calls.length).toBe(0);
  });

  it("analyses new symbols, stores ai_watch from the model's recheck/wake, and logs the run", async () => {
    await setFree({ scanTopN: 3 });
    const { ai, calls } = fakeAi(noTrade());
    const r = await runFreeScan4h({ client: fakeClient(10), ai });
    expect(r).toMatchObject({ scanned: 3, queued: 3, summary: { analyzed: 3, noTrade: 3, aiCalls: 3 } });
    expect(calls.length).toBe(3);

    const watch = await loadWatch(db);
    expect([...watch.keys()].sort()).toEqual(["C0USDT", "C1USDT", "C2USDT"]);
    expect(watch.get("C0USDT")).toMatchObject({
      lastAnalyzedCloseTime: EXPECTED, nextReviewCloseTime: EXPECTED + 3 * H4_MS,
      wakeConditions: [{ type: "CLOSE_ABOVE", value: 110, tf: "4h" }], lastReason: "لا إعداد واضح",
    });
    const [run] = await freeRuns();
    expect(run).toMatchObject({ kind: "FREE_4H", status: "OK", symbolsPassed: 10, symbolsScanned: 3, symbolsFailed: 0, candidates: 3, aiCalls: 3 });
    expect(run!.freeStats).toMatchObject({ universe: 10, fetched: 3, fresh: 3, queued: 3, analyzed: 3, noTrade: 3, aiCalls: 3, tokensIn: 300, tokensOut: 120, scheduleSkipped: 0 });
    // FREE usage is counted in its own table
    expect((await pg.query("SELECT calls FROM ai_usage_free")).rows).toEqual([{ calls: 3 }]);
    expect((await pg.query("SELECT calls FROM ai_usage")).rows).toEqual([]);
  });

  it("skips analysed symbols until next_review (no model call), then re-analyses them", async () => {
    await setFree({ scanTopN: 3 });
    const first = fakeAi(noTrade());
    await runFreeScan4h({ client: fakeClient(3), ai: first.ai });
    // second run on the same candle: everything is scheduled in the future
    const second = fakeAi(noTrade());
    const r = await runFreeScan4h({ client: fakeClient(3), ai: second.ai });
    expect(second.calls.length).toBe(0);
    expect(r).toMatchObject({ queued: 0, stats: { scheduleSkipped: 3 } });
    // time passes: next_review arrives for one symbol
    // (the same candle's claim is removed to stand in for "a later candle": one candle can only be analysed once)
    await db.update(schema.aiWatch).set({ nextReviewCloseTime: new Date(EXPECTED) }).where(eq(schema.aiWatch.symbol, "C1USDT"));
    await db.delete(schema.signals).where(eq(schema.signals.symbol, "C1USDT"));
    const third = fakeAi(noTrade());
    const r3 = await runFreeScan4h({ client: fakeClient(3), ai: third.ai });
    expect(third.calls.length).toBe(1);
    expect(r3).toMatchObject({ queued: 1, stats: { due: 1, scheduleSkipped: 2 } });
  });

  it("a wake condition met by a candle's wick wakes the symbol before next_review", async () => {
    await setFree({ scanTopN: 2 });
    await upsertWatch(db, watchRow({ symbol: "C0USDT", lastAnalyzedCloseTime: EXPECTED - H4_MS, nextReviewCloseTime: EXPECTED + 5 * H4_MS, wakeConditions: [wake("PRICE_ABOVE", 104.4)] }));   // last candle's high is 104.52
    await upsertWatch(db, watchRow({ symbol: "C1USDT", lastAnalyzedCloseTime: EXPECTED - H4_MS, nextReviewCloseTime: EXPECTED + 5 * H4_MS, wakeConditions: [wake("CLOSE_ABOVE", 104.4)] })); // the close is only 104
    const { ai, calls } = fakeAi(noTrade());
    const r = await runFreeScan4h({ client: fakeClient(2), ai });
    expect(calls.length).toBe(1);
    expect(r).toMatchObject({ queued: 1, stats: { woken: 1, scheduleSkipped: 1 } });
  });

  it("does not re-analyse a symbol that has an active FREE signal", async () => {
    await setFree({ scanTopN: 2 });
    await db.insert(schema.signals).values([
      { symbol: "C0USDT", timeframe: "4h", candleCloseTime: new Date(EXPECTED - 8 * H4_MS), strategy: "X", mode: "FREE", status: "PENDING" },
      { symbol: "C1USDT", timeframe: "4h", candleCloseTime: new Date(EXPECTED - 8 * H4_MS), strategy: "X", mode: "FREE", status: "WON" },
    ]);
    expect([...(await loadActiveFreeSymbols(db))]).toEqual(["C0USDT"]);
    const { ai, calls } = fakeAi(noTrade());
    const r = await runFreeScan4h({ client: fakeClient(2), ai });
    expect(calls.length).toBe(1);
    expect(r).toMatchObject({ stats: { activeSignal: 1, queued: 1 } });
  });

  it("applies the prefilter level and reports each reason", async () => {
    await setFree({ scanTopN: 2, prefilterLevel: "STRICT" });
    const { ai, calls } = fakeAi(noTrade());
    const r = await runFreeScan4h({ client: fakeClient(2), ai });
    expect(calls.length).toBe(0);
    expect(r).toMatchObject({ stats: { prefilter: { FAR_FROM_SUPPORT: 2 }, queued: 0 } });
    expect((await freeRuns())[0]!.freeStats).toMatchObject({ prefilter: { FREEFALL: 0, DEAD_VOLUME: 0, FAR_FROM_SUPPORT: 2 } });
  });

  it("stops at freeDailyAiCap", async () => {
    await setFree({ scanTopN: 4, freeDailyAiCap: 2 });
    const { ai, calls } = fakeAi(noTrade());
    const r = await runFreeScan4h({ client: fakeClient(4), ai });
    expect(calls.length).toBe(2);
    expect(r).toMatchObject({ summary: { analyzed: 2, capped: 2 } });
    // capped symbols are left without a watch row: they are retried on the next close
    expect((await loadWatch(db)).size).toBe(2);
  });

  it("cleans ai_watch of symbols that left the universe, and survives a failing symbol", async () => {
    await setFree({ scanTopN: 3 });
    await upsertWatch(db, watchRow({ symbol: "GONEUSDT" }));
    const { ai } = fakeAi(noTrade());
    const r = await runFreeScan4h({ client: fakeClient(3, ["C1USDT"]), ai });
    expect(r).toMatchObject({ scanned: 2, stats: { watchPruned: 1, fetchFailed: 1, analyzed: 2 } });
    expect([...(await loadWatch(db)).keys()].sort()).toEqual(["C0USDT", "C2USDT"]);
  });

  it("records a SKIPPED run in a RISKY market and never calls the model", async () => {
    await setFree({ scanTopN: 2 });
    await db.insert(schema.marketRegimes).values({ state: "RISKY", score: 10, tradeable: "NO", reason: "t", details: {} });
    const { ai, calls } = fakeAi(noTrade());
    expect(await runFreeScan4h({ client: fakeClient(2), ai })).toEqual({ skipped: "regime" });
    expect(calls.length).toBe(0);
    expect((await freeRuns())[0]).toMatchObject({ kind: "FREE_4H", status: "SKIPPED" });
  });

  it("hasFreeScanForBoundary: OK/RUNNING block a re-run, SKIPPED/FAILED do not", async () => {
    const b = new Date(BOUNDARY);
    expect(await hasFreeScanForBoundary(db, b)).toBe(false);
    await db.insert(schema.scanRuns).values({ kind: "FREE_4H", candleCloseTime: b, status: "FAILED" });
    expect(await hasFreeScanForBoundary(db, b)).toBe(false);
    await db.insert(schema.scanRuns).values({ kind: "FREE_4H", candleCloseTime: b, status: "OK" });
    expect(await hasFreeScanForBoundary(db, b)).toBe(true);
    // the CODE_REVIEW 4H run of the same candle does not count
    await db.delete(schema.scanRuns);
    await db.insert(schema.scanRuns).values({ kind: "4H", candleCloseTime: b, status: "OK" });
    expect(await hasFreeScanForBoundary(db, b)).toBe(false);
  });

  it("pruneWatch never wipes the table on an empty universe", async () => {
    await upsertWatch(db, watchRow({ symbol: "AAAUSDT" }));
    expect(await pruneWatch(db, [])).toBe(0);
    expect((await loadWatch(db)).size).toBe(1);
  });
});
