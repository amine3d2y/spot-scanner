import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/lib/db/schema";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db/client", () => ({ getDb: () => h.db }));

import type { AiClient } from "@/lib/ai/analyze";
import { renderFreeChartPng } from "@/lib/ai/chart-image-free";
import { loadPrompt } from "@/lib/ai/prompt-loader";
import { buildTargets, computeRR } from "@/lib/detectors/levels";
import { computeFreeAnchors } from "@/lib/free/anchors";
import { buildFreePayload } from "@/lib/free/payload";
import { analyzeFreeBatch, analyzeFreeSymbol, type FreeDeps, type FreeSignalPatch, type FreeSignalStore } from "@/lib/free/pipeline";
import { freeModePolicy } from "@/lib/free/policy";
import { loadFreePrompt } from "@/lib/free/prompt";
import { parseFreeText, sanitizeWakeConditions } from "@/lib/free/schema";
import { createFreeDbStore } from "@/lib/free/store";
import { normalizeRecheck, validateFreeOutput, type FreeValidationContext } from "@/lib/free/validate";
import { regimePolicy } from "@/lib/regime/score";
import type { RegimeStateName } from "@/lib/regime/types";
import { fromCloses, path as pricePath } from "./helpers";

const reply = (o: Record<string, unknown> = {}) => JSON.stringify({
  verdict: "BUY_ZONE", strategy: "PULLBACK", strategy_label: "", confidence: 78,
  entry_low: 98, entry_high: 100, stop_loss: 95, t1: 105, t2: 110, t3: 115, rr: 2.75,
  conditions_met: ["a"], conditions_missing: [], reasoning: "سبب", invalidation: "كسر 95", wait_for: "",
  evidence: ["ev"], concerns: [], recheck_after_candles: 2, wake_conditions: [], ...o,
});

// Unit-level validation context: flat candles around 101, so only the listed anchors can match 95..115.
const flat = fromCloses(Array(260).fill(101), { rangePct: 0.002 });
const vctx = (state: RegimeStateName = "NEUTRAL", over: Partial<FreeValidationContext> = {}): FreeValidationContext => ({
  c4h: flat, price: 101, atr: 2, anchorPrices: [95, 98, 100, 105, 110, 115], regimeState: state, policy: freeModePolicy(state),
  minRr: 2, defaultRecheckCandles: 2, maxRecheckCandles: 6, ...over,
});
const run = (o: Record<string, unknown>, state: RegimeStateName = "NEUTRAL", over: Partial<FreeValidationContext> = {}) =>
  validateFreeOutput(parseFreeText(reply(o)), vctx(state, over));

describe("FREE schema", () => {
  it("parses a full reply and applies defaults to a minimal one", () => {
    expect(parseFreeText(reply()).strategy).toBe("PULLBACK");
    const min = parseFreeText(JSON.stringify({ verdict: "NO_TRADE", confidence: 20, reasoning: "لا شيء" }));
    expect(min).toMatchObject({ strategy: null, evidence: [], concerns: [], recheck_after_candles: null, wake_conditions: [] });
  });
  it("rejects unknown strategies and more than 4 evidence items", () => {
    expect(() => parseFreeText(reply({ strategy: "A" }))).toThrow();
    expect(() => parseFreeText(reply({ evidence: ["1", "2", "3", "4", "5"] }))).toThrow();
  });
  it("sanitizes wake conditions: drops malformed ones, keeps at most 3", () => {
    const good = { type: "CLOSE_ABOVE", value: 105, tf: "4h" };
    const out = sanitizeWakeConditions([
      good, { type: "FOO", value: 1 }, { type: "PRICE_BELOW", value: "x" }, { type: "PRICE_ABOVE", value: 105, tf: "1h" },
      { type: "RVOL_ABOVE", value: 99 }, { type: "PRICE_BELOW", value: 5 }, { type: "RVOL_ABOVE", value: 2 },
      { type: "CLOSE_BELOW", value: 96 }, { type: "PRICE_ABOVE", value: 106 }, null,
    ], 101);
    expect(out).toEqual([good, { type: "RVOL_ABOVE", value: 2, tf: "4h" }, { type: "CLOSE_BELOW", value: 96, tf: "4h" }]);
    expect(sanitizeWakeConditions("nope")).toEqual([]);
  });
});

describe("freeModePolicy", () => {
  it("allows every category in BULL/NEUTRAL", () => {
    for (const s of ["BULL", "NEUTRAL"] as const) expect(freeModePolicy(s)).toMatchObject({ reducedRisk: false, newSignals: true, allowedStrategies: expect.arrayContaining(["PULLBACK", "BREAKOUT_RETEST", "OTHER"]) });
  });
  it("BEAR: only SWEEP/REVERSAL/BOUNCE with reduced risk; RISKY: nothing", () => {
    expect(freeModePolicy("BEAR")).toEqual({ allowedStrategies: ["SWEEP", "REVERSAL", "BOUNCE"], reducedRisk: true, newSignals: true });
    expect(freeModePolicy("RISKY")).toEqual({ allowedStrategies: [], reducedRisk: true, newSignals: false });
  });
  it("leaves regimePolicy untouched", () => {
    expect(regimePolicy("BEAR").allowedStrategies).toEqual(["B", "D"]);
  });
});

describe("validateFreeOutput", () => {
  it("accepts a valid signal, recomputes RR in code and maps the strategy to its DB letter", () => {
    const r = run({ rr: 2.9 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.signal).toMatchObject({ verdict: "BUY_ZONE", dbStrategy: "A", targetsSource: "MODEL", t2: 110, confidence: 78 });
    expect(r.signal.rr).toBeCloseTo(computeRR(98, 100, 95, 110), 10);
  });
  it("rejects an invented price", () => {
    const r = run({ entry_low: 97.3 });
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.reason).toContain("entry_low");
  });
  it("rejects a stop above the entry, a bad zone and a stop that is too far", () => {
    expect(run({ stop_loss: 98 })).toMatchObject({ ok: false });            // stop == entry_low
    expect(run({ entry_low: 100, entry_high: 98 })).toMatchObject({ ok: false });
    const tooFar = run({ stop_loss: 80 }, "NEUTRAL", { anchorPrices: [80, 98, 100, 105, 110, 115] });
    expect(!tooFar.ok && tooFar.reason).toContain("بعيد");
  });
  it("rejects an entry zone too far from the current price (imported limits)", () => {
    expect(run({}, "NEUTRAL", { price: 90 })).toMatchObject({ ok: false });   // entry_low 98 > 90 * 1.02
    expect(run({}, "NEUTRAL", { price: 130 })).toMatchObject({ ok: false });  // mid 99 < 130 * 0.88
  });
  it("applies the strategy policy of the regime", () => {
    const pull = run({ strategy: "PULLBACK" }, "BEAR");
    expect(!pull.ok && pull.reason).toContain("غير مسموح");
    expect(run({ strategy: "BOUNCE" }, "BEAR").ok).toBe(true);
    expect(run({ strategy: "SWEEP" }, "BEAR").ok).toBe(true);
    expect(run({ strategy: "OTHER", strategy_label: "نمط خاص" }, "NEUTRAL")).toMatchObject({ ok: true, signal: { dbStrategy: "X", strategyName: "نمط خاص" } });
    expect(run({}, "RISKY")).toMatchObject({ ok: false });
    expect(run({ strategy: null })).toMatchObject({ ok: false });
  });
  it("caps REVERSAL confidence in BEAR only", () => {
    const bear = run({ strategy: "REVERSAL", confidence: 90 }, "BEAR");
    expect(bear.ok && bear.signal.confidence).toBe(65);
    const neutral = run({ strategy: "REVERSAL", confidence: 90 }, "NEUTRAL");
    expect(neutral.ok && neutral.signal.confidence).toBe(90);
  });
  it("fills the targets with R multiples when none matches a real price", () => {
    const r = run({ t1: 120, t2: 130, t3: 140, rr: 9 }, "NEUTRAL", { minRr: 2 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const expected = buildTargets(99, 95, []);
    expect([r.signal.t1, r.signal.t2, r.signal.t3]).toEqual(expected);
    expect(r.signal.targetsSource).toBe("CODE");
    expect(r.signal.rr).toBeCloseTo(2, 9);          // the model's rr=9 is ignored for code-filled targets
    const noTargets = run({ t1: null, t2: null, t3: null });
    expect(noTargets.ok && noTargets.signal.targetsSource).toBe("CODE");
  });
  it("rejects targets that are partly real and partly invented", () => {
    expect(run({ t3: 123 })).toMatchObject({ ok: false });
  });
  it("rejects non-ascending model targets", () => {
    expect(run({ t1: 110, t2: 105, t3: 115 })).toMatchObject({ ok: false });
  });
  it("enforces RR: model/code mismatch and below the minimum", () => {
    const mismatch = run({ rr: 4 });
    expect(!mismatch.ok && mismatch.reason).toContain("RR");
    const low = run({ rr: 2.75 }, "NEUTRAL", { minRr: 3 });
    expect(!low.ok && low.reason).toContain("أقل من الحد");
  });
  it("accepts NO_TRADE without prices and gives missing recheck the default", () => {
    const r = run({ verdict: "NO_TRADE", strategy: null, entry_low: null, entry_high: null, stop_loss: null, t1: null, t2: null, t3: null, rr: null, recheck_after_candles: null }, "NEUTRAL", { defaultRecheckCandles: 3 });
    expect(r).toMatchObject({ ok: true, signal: { verdict: "NO_TRADE", rr: null, entryLow: null, recheckAfterCandles: 3, targetsSource: null } });
  });
  it("normalizes recheck: default when absent, clamped to 1..max", () => {
    expect(normalizeRecheck(null, 2, 6)).toBe(2);
    expect(normalizeRecheck(undefined, 9, 6)).toBe(6);
    expect(normalizeRecheck(0, 2, 6)).toBe(1);
    expect(normalizeRecheck(99, 2, 4)).toBe(4);
    expect(normalizeRecheck(2.6, 2, 6)).toBe(3);
  });
  it("matches a price against a real candle even when it is not an anchor", () => {
    const k = flat[200]!;
    const r = run({ entry_low: k.low, entry_high: k.high, stop_loss: 95, t1: 105, t2: 110, t3: 115, rr: 1.5 }, "NEUTRAL", { anchorPrices: [95, 105, 110, 115], minRr: 1 });
    expect(r.ok).toBe(true);
  });
});

// A structured series: flat at 100, a drop to 90, a recovery to 100 and a small climb to 104.
const closes = pricePath(100, [[100, 150], [90, 30], [100, 30], [104, 20]]);
const c4h = fromCloses(closes, { rangePct: 0.01 });
const c1h = fromCloses(Array.from({ length: 40 }, () => 104), { step: 3_600_000, rangePct: 0.002 });
const ZONE_LOW = c4h[120]!.low, ZONE_HIGH = c4h[120]!.high; // a real flat candle: 99.5 .. 100.5

class FakeStore implements FreeSignalStore {
  claims: Array<Parameters<FreeSignalStore["claim"]>[0]> = []; completes: Array<{ id: number; patch: FreeSignalPatch }> = [];
  released: number[] = []; usage = { calls: 0, tin: 0, tout: 0 }; calls: number; nextId = 1; taken = new Set<string>();
  constructor(calls = 0) { this.calls = calls; }
  async claim(m: Parameters<FreeSignalStore["claim"]>[0]) {
    const k = `${m.symbol}:${m.candleCloseTime}`;
    if (this.taken.has(k)) return null;
    this.taken.add(k); this.claims.push(m); return this.nextId++;
  }
  async complete(id: number, patch: FreeSignalPatch) { this.completes.push({ id, patch }); }
  async release(id: number) { this.released.push(id); }
  async todayCalls() { return this.calls; }
  async addUsage(c: number, i: number, o: number) { this.usage.calls += c; this.usage.tin += i; this.usage.tout += o; this.calls += c; }
}
const fakeAi = (replies: Array<string | Error>) => {
  const seen: Array<{ userText: string; imagePng: Buffer; system: string }> = [];
  const client: AiClient = {
    async complete(r) {
      seen.push({ userText: r.userText, imagePng: r.imagePng, system: r.system });
      const x = replies[Math.min(seen.length - 1, replies.length - 1)]!;
      if (x instanceof Error) throw x;
      return { text: x, tokensIn: 100, tokensOut: 50 };
    },
  };
  return { client, seen };
};
const deps = (store: FreeSignalStore, ai: AiClient, over: Partial<FreeDeps> = {}): FreeDeps => ({
  store, ai, model: "m", prompt: loadFreePrompt(), regime: { state: "NEUTRAL", reducedRisk: false },
  minRr: 2, dailyCap: 60, chartBars: 80, defaultRecheckCandles: 2, maxRecheckCandles: 6, ...over,
});
const anchorsOf = computeFreeAnchors(c4h);
const goodSetup = () => reply({
  entry_low: ZONE_LOW, entry_high: ZONE_HIGH, stop_loss: anchorsOf.anchors.swing_lows.at(-1)!,
  t1: 120, t2: 130, t3: 140, rr: 2,                                   // invented -> the code fills the targets
});

describe("anchors / payload / image", () => {
  it("computes structural anchors and a flat price list from closed candles", () => {
    const a = anchorsOf.anchors;
    expect(a.swing_lows.length).toBeGreaterThan(0);
    expect(a.levels.length).toBeGreaterThan(0);
    expect(a.range_high).toBeGreaterThan(a.range_low);
    for (const p of [...a.swing_highs, ...a.swing_lows, ...a.levels, a.ema50, a.ema200, a.range_high, a.range_low]) expect(anchorsOf.prices).toContain(p);
    expect(anchorsOf.price).toBe(c4h.at(-1)!.close);
  });
  it("needs 210 candles", () => expect(() => computeFreeAnchors(c4h.slice(0, 100))).toThrow());
  it("builds a payload with the snapshot, regime, categories and anchors, and no hint of an answer", () => {
    const p = buildFreePayload({ symbol: "AAAUSDT", c4h, c1h, regime: { state: "NEUTRAL", reducedRisk: false }, allowedStrategies: freeModePolicy("NEUTRAL").allowedStrategies, anchors: anchorsOf.anchors, minRr: 2 });
    expect(p).toMatchObject({ symbol: "AAAUSDT", market_regime: "NEUTRAL", min_rr: 2, last_close: c4h.at(-1)!.close });
    expect(Array.isArray(p.recent_candles_4h) && p.recent_candles_4h.length).toBe(48);
    expect(p.recent_candles_1h.length).toBe(24);
    expect(p.limits).toMatchObject({ max_risk_pct: 12 });
    for (const k of ["entry_zone", "stop_loss", "targets", "allowed_prices", "strategy", "conditions_met"]) expect(p).not.toHaveProperty(k);
  });
  it("renders a PNG; levels are drawn only when explicitly enabled", () => {
    const base = renderFreeChartPng(c4h, 80);
    expect(base.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    const withLevelsOff = renderFreeChartPng(c4h, 80, { levels: anchorsOf.anchors.levels });
    const withLevelsOn = renderFreeChartPng(c4h, 80, { drawLevelsInFreeImage: true, levels: anchorsOf.anchors.levels });
    expect(withLevelsOff.equals(base)).toBe(true);
    expect(withLevelsOn.equals(base)).toBe(false);
    expect(renderFreeChartPng(c4h, 9999).length).toBeGreaterThan(0);  // bars are clamped, not an error
  });
});

describe("FREE prompt", () => {
  it("loads free-v1 and carries the mandatory rules", () => {
    const p = loadFreePrompt();
    expect(p).toMatchObject({ version: "free-v1", marketSnapshot: true });
    expect(p.system).toContain("NO_TRADE");
    expect(p.system).toContain("ممنوع اختراع أسعار");
    expect(p.system).toContain("JSON فقط");
  });
  it("rejects path tricks and keeps CODE_REVIEW's loader closed to it", () => {
    expect(() => loadFreePrompt("../x")).toThrow();
    expect(() => loadFreePrompt("v1")).toThrow();
    expect(() => loadPrompt("free-v1")).toThrow();
  });
});

describe("FREE pipeline", () => {
  it("analyses a symbol, validates by code, fills targets and stores a FREE signal", async () => {
    const store = new FakeStore(), ai = fakeAi([goodSetup()]);
    const onSignal = vi.fn(async () => {});
    const r = await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h, c1h }, deps(store, ai.client, { onSignal }), { used: 0 });
    expect(r).toMatchObject({ status: "PENDING", verdict: "BUY_ZONE", aiCalls: 1, recheckAfterCandles: 2 });
    const patch = store.completes[0]!.patch;
    expect(patch).toMatchObject({ status: "PENDING", strategy: "A", entryLow: ZONE_LOW, entryHigh: ZONE_HIGH });
    expect((patch.aiJson as Record<string, unknown>)._targets_source).toBe("CODE");
    expect(patch.t1!).toBeGreaterThan(ZONE_HIGH);
    expect(patch.t2!).toBeGreaterThan(patch.t1!);
    expect(patch.rr).toBeCloseTo(2, 9);
    const cl = patch.codeLevels as { mode: string; confirmation?: { tf: string; ok: boolean } };
    expect(cl.mode).toBe("FREE");
    expect(cl.confirmation).toMatchObject({ tf: "1h" });
    expect(store.claims[0]).toMatchObject({ symbol: "AAAUSDT", promptVersion: "free-v1", candleCloseTime: c4h.at(-1)!.closeTime });
    expect(store.usage).toEqual({ calls: 1, tin: 100, tout: 50 });
    expect(onSignal).toHaveBeenCalledTimes(1);
  });
  it("sends the image and a payload with no levels / candidate to the model", async () => {
    const store = new FakeStore(), ai = fakeAi([goodSetup()]);
    await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h, c1h }, deps(store, ai.client), { used: 0 });
    const sent = ai.seen[0]!;
    expect(sent.imagePng.subarray(0, 4).toString("hex")).toBe("89504e47");
    expect(sent.userText).toContain("anchors");
    expect(sent.userText).not.toContain("allowed_prices");
    expect(sent.userText).not.toContain("entry_zone");
    expect(sent.system).toContain("ممنوع اختراع أسعار");
  });
  it("stores NO_TRADE with the model's recheck and wake conditions", async () => {
    const store = new FakeStore();
    const ai = fakeAi([reply({ verdict: "NO_TRADE", strategy: null, entry_low: null, entry_high: null, stop_loss: null, t1: null, t2: null, t3: null, rr: null, recheck_after_candles: 4, wake_conditions: [{ type: "CLOSE_ABOVE", value: 105, tf: "4h" }, { type: "BAD", value: 1 }] })]);
    const r = await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h, c1h }, deps(store, ai.client), { used: 0 });
    expect(r).toMatchObject({ status: "NO_TRADE", recheckAfterCandles: 4, wakeConditions: [{ type: "CLOSE_ABOVE", value: 105, tf: "4h" }] });
    expect(store.completes[0]!.patch.status).toBe("NO_TRADE");
  });
  it("keeps a rejected reply as REJECTED with the reason (and still returns scheduling data)", async () => {
    const store = new FakeStore();
    const ai = fakeAi([reply({ entry_low: ZONE_LOW, entry_high: ZONE_HIGH, stop_loss: 88.8, recheck_after_candles: 3 })]);
    const r = await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h, c1h }, deps(store, ai.client), { used: 0 });
    expect(r).toMatchObject({ status: "REJECTED", recheckAfterCandles: 3 });
    expect(store.completes[0]!.patch).toMatchObject({ status: "REJECTED" });
    expect(store.completes[0]!.patch.rejectReason).toContain("stop_loss");
  });
  it("retries once on invalid JSON, then stores REJECTED and counts 2 calls", async () => {
    const store = new FakeStore(), ai = fakeAi(["ليس JSON"]);
    const r = await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h, c1h }, deps(store, ai.client), { used: 0 });
    expect(ai.seen.length).toBe(2);
    expect(ai.seen[1]!.userText).toContain("لم يكن JSON صالحاً");
    expect(r).toMatchObject({ status: "REJECTED", aiCalls: 2 });
    expect(store.usage.calls).toBe(2);
  });
  it("releases the slot on a network error", async () => {
    const store = new FakeStore(), ai = fakeAi([new Error("HTTP 500")]);
    const r = await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h, c1h }, deps(store, ai.client), { used: 0 });
    expect(r).toMatchObject({ status: "ERROR", aiCalls: 0 });
    expect(store.released).toEqual([1]);
    expect(store.completes).toEqual([]);
  });
  it("does not call the model twice for the same candle", async () => {
    const store = new FakeStore(), ai = fakeAi([goodSetup()]);
    await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h, c1h }, deps(store, ai.client), { used: 0 });
    const again = await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h, c1h }, deps(store, ai.client), { used: 0 });
    expect(again.status).toBe("DUPLICATE");
    expect(ai.seen.length).toBe(1);
  });
  it("respects the FREE daily cap and skips RISKY / short history without calling the model", async () => {
    const ai = fakeAi([goodSetup()]);
    const capped = await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h, c1h }, deps(new FakeStore(), ai.client, { dailyCap: 5 }), { used: 5 });
    expect(capped.status).toBe("CAPPED");
    const risky = await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h, c1h }, deps(new FakeStore(), ai.client, { regime: { state: "RISKY", reducedRisk: true } }), { used: 0 });
    expect(risky.status).toBe("SKIPPED");
    const short = await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h: c4h.slice(0, 100), c1h }, deps(new FakeStore(), ai.client), { used: 0 });
    expect(short.status).toBe("SKIPPED");
    expect(ai.seen.length).toBe(0);
  });
  it("uses closed candles only: a still-open candle never reaches the payload", async () => {
    const store = new FakeStore(), ai = fakeAi([goodSetup()]);
    const last = c4h.at(-1)!;
    const open = { ...last, openTime: last.closeTime + 1, closeTime: last.closeTime + 4 * 3_600_000, close: 987654.321, high: 987655.5, low: 90 };
    const now = last.closeTime + 3_600_000;               // one hour into the open candle
    await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h: [...c4h, open], c1h }, deps(store, ai.client, { now }), { used: 0 });
    expect(ai.seen[0]!.userText).not.toContain("987654");
    expect(store.claims[0]!.candleCloseTime).toBe(last.closeTime);
  });
  it("in BEAR the model is told only the allowed categories and a PULLBACK is rejected", async () => {
    const store = new FakeStore(), ai = fakeAi([goodSetup()]);
    const r = await analyzeFreeSymbol({ symbol: "AAAUSDT", c4h, c1h }, deps(store, ai.client, { regime: { state: "BEAR", reducedRisk: true } }), { used: 0 });
    expect(ai.seen[0]!.userText).toContain('"allowed_strategies":["SWEEP","REVERSAL","BOUNCE"]');
    expect(r.status).toBe("REJECTED");
  });
  it("runs a batch in order, stops at the cap and summarises", async () => {
    const store = new FakeStore(1), ai = fakeAi([goodSetup()]);
    const items = ["AAAUSDT", "BBBUSDT", "CCCUSDT"].map((symbol) => ({ symbol, c4h, c1h }));
    const { summary, results } = await analyzeFreeBatch(items, deps(store, ai.client, { dailyCap: 3 }));
    expect(results.map((r) => r.status)).toEqual(["PENDING", "PENDING", "CAPPED"]);
    expect(summary).toMatchObject({ analyzed: 2, ok: 2, capped: 1, aiCalls: 2 });
  });
});

describe("FREE DB store (PGlite)", () => {
  const pg = new PGlite();
  beforeAll(async () => {
    const db = drizzle(pg, { schema });
    await migrate(db, { migrationsFolder: "drizzle" });
    h.db = db;
  });
  afterAll(async () => { await pg.close(); });

  const meta = { symbol: "AAAUSDT", candleCloseTime: 1_800_000_000_000, regimeState: "NEUTRAL", reducedRisk: false, promptVersion: "free-v1", model: "m", rvol: 1.5, distFromSupportPct: 2, codeLevels: { mode: "FREE" } };
  it("claims once per symbol/candle, whatever strategy the model later picks", async () => {
    const s = createFreeDbStore();
    const id = await s.claim(meta);
    expect(id).not.toBeNull();
    await s.complete(id!, { status: "PENDING", verdict: "BUY_ZONE", strategy: "E", strategyName: "ارتداد", confidence: 70 });
    expect(await s.claim(meta)).toBeNull();                         // even though the row's strategy is no longer X
    const { rows } = await pg.query("SELECT mode, strategy, strategy_name, status FROM signals WHERE symbol = 'AAAUSDT'");
    expect(rows).toEqual([{ mode: "FREE", strategy: "E", strategy_name: "ارتداد", status: "PENDING" }]);
  });
  it("lets CODE_REVIEW and FREE both analyse the same candle", async () => {
    await pg.exec(`INSERT INTO signals (symbol, timeframe, candle_close_time, strategy) VALUES ('BBBUSDT', '4h', to_timestamp(1800000000), 'A')`);
    const id = await createFreeDbStore().claim({ ...meta, symbol: "BBBUSDT" });
    expect(id).not.toBeNull();
  });
  it("releases a slot so it can be claimed again", async () => {
    const s = createFreeDbStore();
    const id = await s.claim({ ...meta, symbol: "CCCUSDT" });
    await s.release(id!);
    expect(await s.claim({ ...meta, symbol: "CCCUSDT" })).not.toBeNull();
  });
  it("counts FREE usage in its own table, not in ai_usage", async () => {
    const s = createFreeDbStore();
    await s.addUsage(2, 100, 40); await s.addUsage(1, 10, 5);
    expect(await s.todayCalls()).toBe(3);
    expect((await pg.query("SELECT calls, tokens_in, tokens_out FROM ai_usage_free")).rows).toEqual([{ calls: 3, tokens_in: 110, tokens_out: 45 }]);
    expect((await pg.query("SELECT * FROM ai_usage")).rows).toEqual([]);
  });
});
