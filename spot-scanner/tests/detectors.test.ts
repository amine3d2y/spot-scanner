import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/candles/types";
import { buildContext } from "@/lib/detectors/context";
import { detectPullback } from "@/lib/detectors/pullback";
import { detectSweep } from "@/lib/detectors/sweep";
import { detectBreakout } from "@/lib/detectors/breakout";
import { detectReversal } from "@/lib/detectors/reversal";
import { assemble, detectCandidates } from "@/lib/detectors";
import { computeRR } from "@/lib/detectors/levels";
import { regimePolicy } from "@/lib/regime/score";
import { bullish1h, fromCloses, path, REGIME_ALL, setVolume, zigzag } from "./helpers";

// ---------- fixtures (deterministic, synthetic) ----------
const UP = zigzag(210, 100, 0.002, 0.03, 8);
const P = UP[UP.length - 1]!;
const DOWN = zigzag(210, 300, -0.003, 0.03, 8);
const D0 = DOWN[DOWN.length - 1]!;
const R = { rangePct: 0.004 };

/** A: uptrend, impulse creates OB/FVG/demand, then a pullback back into the zone. */
function fixtureA(): Candle[] {
  return fromCloses([...UP, ...path(P, [[P * 0.99, 1], [P * 0.99 * 1.08, 3], [P * 1.12, 8], [P * 1.005, 10]])], R);
}
/** B: swing low at L, rally, then a last candle that wicks below L and closes back above it. */
const L_B = P * 0.95;
function fixtureB(opts: { reclaim?: boolean; volume?: number } = {}): Candle[] {
  const c = fromCloses([...UP, ...path(P, [[L_B, 6], [P * 1.03, 8], [P * 1.04, 4], [P * 0.955, 8]])], R);
  const last = c[c.length - 1]!;
  const close = opts.reclaim === false ? L_B * 0.99 : L_B * 1.004;
  c[c.length - 1] = { ...last, low: L_B * 0.985, close, high: Math.max(last.open, close) * 1.002, volume: opts.volume ?? last.volume };
  return c;
}
/** C: 30-candle range (base..base*1.04, 5 touches), breakout candle on volume, retest of the range high. */
const BASE = P;
function rangePart() {
  return path(BASE, Array.from({ length: 5 }, () => [[BASE * 1.04, 3], [BASE, 3]] as Array<[number, number]>).flat());
}
function fixtureC(tail: Array<[number, number]> = [[BASE * 1.075, 1], [BASE * 1.09, 3], [BASE * 1.045, 4]]): Candle[] {
  const c = fromCloses([...UP, ...rangePart(), ...path(BASE, tail)], R);
  setVolume(c, 240, 400, 241); // breakout candle (index 210+30)
  return c;
}
/** D: downtrend, sharp low l1, lower-high bounce, gentler lower low l2 (RSI divergence), then a volume break above the lower high. */
function fixtureD(opts: { volume?: number; higherLow?: boolean } = {}): Candle[] {
  // higherLow: the second dip does NOT make a lower low => not a reversal-after-decline setup.
  const legs: Array<[number, number]> = opts.higherLow
    ? [[D0 * 0.9, 6], [D0 * 0.94, 6], [D0 * 0.92, 12], [D0 * 0.97, 5]]
    : [[D0 * 0.9, 6], [D0 * 0.94, 6], [D0 * 0.89, 12], [D0 * 0.96, 5]];
  const c = fromCloses([...DOWN, ...path(D0, legs)], R);
  setVolume(c, c.length - 4, opts.volume ?? 500);
  return c;
}

const ctxOf = (c: Candle[]) => buildContext(c);

describe("A: pullback into demand/OB/FVG (uptrend)", () => {
  const c = fixtureA();
  it("detects a setup with a sane zone below/around price", () => {
    const out = detectPullback(ctxOf(c), bullish1h(P));
    expect("setup" in out).toBe(true);
    if (!("setup" in out)) return;
    const s = out.setup;
    expect(s.strategy).toBe("A");
    expect(s.entryLow).toBeLessThan(s.entryHigh);
    expect(s.stopLoss).toBeLessThan(s.entryLow);
    expect(c[c.length - 1]!.close).toBeGreaterThanOrEqual(s.entryLow);
    expect(s.conditionsMet.join(" ")).toContain("اتجاه صاعد");
    expect(s.confirmation.ok).toBe(true);
  });
  it("flags missing 1H confirmation instead of hiding the setup", () => {
    const out = detectPullback(ctxOf(c), bullish1h(P, false));
    expect("setup" in out && out.setup.confirmation.ok).toBe(false);
    expect("setup" in out && out.setup.conditionsMissing).toContain("تأكيد 1H");
  });
  it("rejects in a downtrend", () => {
    const out = detectPullback(ctxOf(fromCloses([...DOWN, ...path(D0, [[D0 * 0.9, 10], [D0 * 0.95, 5]])], R)), []);
    expect(out).toEqual({ reason: "الهيكل على 4H ليس صاعداً" });
  });
  it("rejects when there is no pullback (price at its highs)", () => {
    const top = fromCloses([...UP, ...path(P, [[P * 1.1, 10]])], R);
    expect("reason" in detectPullback(ctxOf(top), [])).toBe(true);
  });
});

describe("B: liquidity sweep + reclaim", () => {
  it("detects sweep of the prior low and reclaim; SL under the sweep wick", () => {
    const c = fixtureB();
    const out = detectSweep(ctxOf(c), bullish1h(L_B));
    expect("setup" in out).toBe(true);
    if (!("setup" in out)) return;
    expect(out.setup.strategy).toBe("B");
    expect(out.setup.entryLow).toBeCloseTo(L_B, 0);
    expect(out.setup.stopLoss).toBeLessThan(c[c.length - 1]!.low);
    expect(out.setup.conditionsMet).toContain("كنس سيولة تحت قاع سابق");
  });
  it("no setup if the last candle closes back BELOW the low (breakdown, not a sweep)", () => {
    expect("reason" in detectSweep(ctxOf(fixtureB({ reclaim: false })), [])).toBe(true);
  });
  it("weak volume on the sweep candle is reported as missing", () => {
    const out = detectSweep(ctxOf(fixtureB({ volume: 50 })), bullish1h(L_B));
    expect("setup" in out && out.setup.conditionsMissing).toContain("حجم شمعة الكنس ضعيف");
  });
});

describe("C: range breakout + retest", () => {
  it("detects breakout, volume, and completed retest; adds a measured-move target", () => {
    const out = detectBreakout(ctxOf(fixtureC()), bullish1h(BASE * 1.04));
    expect("setup" in out).toBe(true);
    if (!("setup" in out)) return;
    expect(out.setup.strategy).toBe("C");
    expect(out.setup.conditionsMet).toContain("تم Retest لقمة النطاق وثبت فوقها");
    expect(out.setup.conditionsMet).toContain("حجم مرتفع عند الاختراق");
    expect(out.setup.extraTargets?.[0]).toBeGreaterThan(out.setup.entryHigh);
    expect(out.setup.stopLoss).toBeLessThan(out.setup.entryLow);
  });
  it("rejects a failed breakout (closes back inside the range)", () => {
    const failed = fixtureC([[BASE * 1.075, 1], [BASE * 1.09, 3], [BASE * 0.99, 6]]);
    expect("reason" in detectBreakout(ctxOf(failed), [])).toBe(true);
  });
  it("rejects when there is no range at all (pure trend)", () => {
    const trend = fromCloses([...UP, ...path(P, [[P * 1.3, 40]])], R);
    expect("reason" in detectBreakout(ctxOf(trend), [])).toBe(true);
  });
});

describe("D: reversal (divergence + volume + CHoCH)", () => {
  it("detects, marks LOW base confidence, SL under the last low", () => {
    const c = fixtureD();
    const out = detectReversal(ctxOf(c), bullish1h(D0 * 0.94));
    expect("setup" in out).toBe(true);
    if (!("setup" in out)) return;
    expect(out.setup.baseConfidence).toBe("LOW");
    expect(out.setup.conditionsMet.join(" ")).toContain("تباعد");
    expect(out.setup.stopLoss).toBeLessThan(Math.min(...c.slice(-20).map((x) => x.low)));
  });
  it("requires the volume surge", () => {
    expect(detectReversal(ctxOf(fixtureD({ volume: 100 })), [])).toEqual({ reason: "لا يوجد ارتفاع حجم مصاحب للانعكاس" });
  });
  it("a higher-low bounce (no lower low / no divergence) is not a D setup", () => {
    expect("reason" in detectReversal(ctxOf(fixtureD({ higherLow: true })), [])).toBe(true);
  });
  it("rejects in an uptrend (nothing to reverse)", () => {
    expect("reason" in detectReversal(ctxOf(fixtureA()), [])).toBe(true);
  });
});

describe("detectCandidates (pipeline)", () => {
  const c = fixtureC();
  const now = c[c.length - 1]!.closeTime + 1;
  const base = { symbol: "TESTUSDT", c4h: c, c1h: bullish1h(BASE * 1.04), policy: REGIME_ALL, minRr: 2, now };

  it("returns fully-populated, internally consistent candidates", () => {
    const { candidates } = detectCandidates(base);
    const k = candidates.find((x) => x.strategy === "C");
    expect(k).toBeDefined();
    if (!k) return;
    expect(k.timeframe).toBe("4h");
    expect(k.candleCloseTime).toBe(c[c.length - 1]!.closeTime);
    expect(k.stopLoss).toBeLessThan(k.entryLow);
    expect(k.targets[0]).toBeGreaterThan(k.entryHigh);
    expect(k.targets[1]).toBeGreaterThan(k.targets[0]);
    expect(k.targets[2]).toBeGreaterThan(k.targets[1]);
    expect(k.rr).toBeCloseTo(computeRR(k.entryLow, k.entryHigh, k.stopLoss, k.targets[1]), 10);
    expect(k.rr).toBeGreaterThanOrEqual(2);
    expect(Number.isFinite(k.rvol)).toBe(true);
    expect(k.distFromSupportPct).toBeGreaterThanOrEqual(0);
    expect(k.reducedRisk).toBe(false);
  });
  it("applies the minimum RR filter and records why", () => {
    const r = detectCandidates({ ...base, minRr: 1000 });
    expect(r.candidates).toHaveLength(0);
    expect(r.rejections.some((x) => /العائد\/المخاطرة/.test(x.reason))).toBe(true);
  });
  it("RISKY regime => no signals at all", () => {
    const r = detectCandidates({ ...base, policy: regimePolicy("RISKY") });
    expect(r.candidates).toHaveLength(0);
    expect(r.rejections[0]).toEqual({ strategy: "ALL", reason: "حالة السوق لا تسمح بإشارات جديدة" });
  });
  it("BEAR regime => only B/D, and they carry reducedRisk", () => {
    const bear = detectCandidates({ symbol: "X", c4h: fixtureD(), c1h: bullish1h(D0 * 0.94), policy: regimePolicy("BEAR"), minRr: 2, now: fixtureD().at(-1)!.closeTime + 1 });
    for (const k of bear.candidates) { expect(["B", "D"]).toContain(k.strategy); expect(k.reducedRisk).toBe(true); }
    expect(bear.rejections.filter((x) => x.reason.includes("غير مسموح")).map((x) => x.strategy).sort()).toEqual(["A", "C"]);
    expect(bear.candidates.map((x) => x.strategy)).toContain("D");
  });
  it("never uses a candle that has not closed yet", () => {
    // 'now' is before the last candle closes => it must be dropped and the previous one is used.
    const early = c[c.length - 1]!.closeTime - 1;
    const r = detectCandidates({ ...base, now: early });
    for (const k of r.candidates) expect(k.candleCloseTime).toBe(c[c.length - 2]!.closeTime);
    expect(r.candidates.every((k) => k.price === c[c.length - 2]!.close)).toBe(true);
  });
  it("too little history => rejected cleanly, no throw", () => {
    const r = detectCandidates({ ...base, c4h: c.slice(0, 100) });
    expect(r.candidates).toHaveLength(0);
    expect(r.rejections[0]!.strategy).toBe("ALL");
  });
});

describe("assemble sanity checks", () => {
  const ctx = buildContext(fixtureC());
  const raw = (o: Partial<Parameters<typeof assemble>[1]>) => ({
    strategy: "A" as const, strategyName: "x", zoneKind: "OB", entryLow: 100, entryHigh: 102, stopLoss: 98,
    conditionsMet: [], conditionsMissing: [], confirmation: { tf: "1h" as const, ok: true, detail: "" }, baseConfidence: "NORMAL" as const, ...o,
  });
  it("rejects stop above entry", () => {
    expect(assemble(ctx, raw({ stopLoss: 101 }), "X", false)).toEqual({ reason: "الوقف ليس تحت منطقة الدخول" });
  });
  it("rejects an inverted/NaN entry zone", () => {
    expect("reason" in assemble(ctx, raw({ entryLow: 103 }), "X", false)).toBe(true);
    expect("reason" in assemble(ctx, raw({ entryLow: NaN }), "X", false)).toBe(true);
  });
  it("rejects a stop that is too far (> 12%)", () => {
    expect("reason" in assemble(ctx, raw({ stopLoss: 80 }), "X", false)).toBe(true);
  });
});
